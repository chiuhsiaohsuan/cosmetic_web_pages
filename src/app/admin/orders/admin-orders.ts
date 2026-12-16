import { parseMoneyToCents } from '../../shared/money';
import { dialogs } from '../../shared/dialog';
import { pointsOrderLabel } from '../../shared/points-order-label';
import { shipmentTimeLabel } from '../../shared/shipment-time';
import { Component, signal, inject, DestroyRef, ElementRef, ViewChild, OnDestroy } from '@angular/core';
import { DatePipe, DecimalPipe, DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, take, timeout, throwIfEmpty } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { RouterLink, ActivatedRoute } from '@angular/router';
import { AdminOrderService } from '../../services/admin-order';
import { Order, Shipment } from '../../services/order';
import { COMMERCE_RELEASE_UI } from '../../commerce/commerce-features';
import { AdminLogisticsPanel } from './admin-logistics-panel';
import { logisticsStageLabel } from './logistics-stage';
import { AdminLogisticsBatch } from './admin-logistics-batch';
import { AdminCodReport } from './admin-cod-report';

/** Order types the list accepts from ?type= (the 訂單類型 select). */
const ORDER_TYPES = ['cash', 'points_redemption', 'cod', 'cod_awaiting', 'cod_returned'];
import { AFTER_DISPATCH_STATUSES, CARRIERS, CarrierPreset, carrierForDelivery } from './carriers';

@Component({
  selector: 'app-admin-orders',
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink, AdminLogisticsPanel, AdminLogisticsBatch, AdminCodReport],
  templateUrl: './admin-orders.html',
  styleUrl: './admin-orders.css',
})
export class AdminOrders implements OnDestroy {
  private readonly dialog = dialogs;
  readonly pointsOrderLabel = pointsOrderLabel;
  readonly shipmentTimeLabel = shipmentTimeLabel;
  releaseUI=inject(COMMERCE_RELEASE_UI);
  private route=inject(ActivatedRoute);
  @ViewChild('dispatchDialog', { static: true }) private dispatchDialog!: ElementRef<HTMLDialogElement>;
  private document = inject(DOCUMENT);
  private destroyRef = inject(DestroyRef);
  private element = inject<ElementRef<HTMLElement>>(ElementRef);
  private dispatchGeneration = 0;
  private dispatchSnapshot = '';
  private dispatchOpener: HTMLElement | null = null;
  private previousOverflow: string | null = null;
  private uncertainDispatchIds = new Set<number>();
  showDispatchModal = signal(false);
  dispatchOrder = signal<Order | null>(null);
  dispatchChecking = signal(false);
  dispatchBlocked = signal(true);
  dispatchAcknowledged = signal(false);
  dispatchMessage = signal('');
  dispatchOutcomeUnknown = signal(false);
  dispatchCompleted = signal(false);

  private shipmentFields(order: Order) {
    const s = order.shipments?.[0];
    return {
      carrier_name: s?.carrier_name || '', carrier_code: s?.carrier_code || '',
      tracking_number: s?.tracking_number || '', tracking_url: s?.tracking_url || '',
      logistics_status: s?.logistics_status || '待交寄',
    };
  }
  private shipmentDirty(order: Order) {
    const saved = this.shipmentFields(order);
    return (Object.keys(saved) as (keyof typeof saved)[]).some(key => this.shipmentForm[key] !== saved[key]);
  }
  private validSavedShipment(order: Order) {
    const s = order.shipments?.[0];
    if (!s || !Number.isSafeInteger(Number(s.id)) || Number(s.id) < 1) return false;
    for (const value of [s.carrier_name, s.tracking_number]) {
      if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) return false;
    }
    if ((s.carrier_code || '').length > 200 || (s.tracking_url || '').length > 2048 || s.logistics_status !== '待交寄') return false;
    if (s.tracking_url) {
      try { const u = new URL(s.tracking_url); if (u.protocol !== 'https:' || u.username || u.password) return false; }
      catch { return false; }
    }
    return true;
  }
  private dispatched(order: Order) {
    return !!order.shipped_at || ['已出貨', '已完成'].includes(order.order_status) || !!order.shipments?.some(s => s.shipped_at);
  }
  private eligibleForDispatch(order: Order) {
    return order.order_status === '已成立' && !this.dispatched(order) &&
      typeof order.dispatch_version === 'string' && /^[a-f0-9]{64}$/.test(order.dispatch_version) &&
      this.paymentReady(order) && this.validSavedShipment(order);
  }
  paymentReady(order: Order) {
    if (order.payment_method === 'points') return parseMoneyToCents(order.total_amount) === 0n && order.redemption?.shipping_mode === 'free' &&
      Number(order.redemption.shipping_fee) === 0 && order.redemption.shipping_payment_status === 'not_required';
    return order.payment_method === 'cash_on_delivery' || order.payment_status === '已付款';
  }
  orderType = signal('all');
  /** Delivery method filter ('' = all, 'none' = not recorded) and the per-method counts for the current list. */
  deliveryFilter = signal('');
  deliveries = signal<{ code: string; label: string; total: number }[]>([]);
  readonly carriers = CARRIERS;
  readonly afterDispatchStatuses = AFTER_DISPATCH_STATUSES;
  isDispatched(order: Order) { return this.dispatched(order); }
  deliveryTotal() { return this.deliveries().reduce((sum, d) => sum + d.total, 0); }
  changeDelivery(code: string) { if (this.saving() || this.loading()) return; this.deliveryFilter.set(code); this.currentPage.set(1); this.loadOrders(); }
  /** Fills carrier name and tracking page from a preset; both stay editable. */
  pickCarrier(preset: CarrierPreset) {
    this.shipmentForm = { ...this.shipmentForm, carrier_name: preset.name, tracking_url: preset.trackingUrl };
  }
  setLogisticsStatus(status: Shipment['logistics_status']) { this.shipmentForm = { ...this.shipmentForm, logistics_status: status }; }
  paymentMethodLabel(order: Order) {
    const note = this.paymentMethodNote(order);
    return this.paymentMethodName(order) + (note ? '（' + note + '）' : '');
  }
  paymentMethodName(order: Order) {
    if (order.payment_method === 'points') return '點數兌換';
    if (order.payment_method === 'cash_on_delivery') return '超商取貨付款';
    return order.online_payment?.methodName || '銀行匯款';
  }
  /** 待繳費 (an ATM account / 超商代碼 not paid yet) and 合併 #G (one payment for a 合併付款 group). */
  paymentMethodNote(order: Order) {
    if (order.payment_method === 'points' || order.payment_method === 'cash_on_delivery') return '';
    const notes = [];
    if (order.online_payment?.status === 'awaiting_payment') notes.push('待繳費');
    if (order.payment_group) notes.push('合併 #' + order.payment_group.groupId);
    return notes.join('・');
  }
  orderIdSearch=signal('');
  private queriedId = signal('');
  private queriedType = signal('all');
  hasAppliedFilters() {
    return !!this.queriedId() || this.queriedType() !== 'all' || !!this.deliveryFilter();
  }
  hasDraftFilters() {
    return !!this.orderIdSearch().trim() || this.orderType() !== 'all' || !!this.deliveryFilter();
  }
  scopeLabel() {
    if (this.scope() === 'all') return '全部';
    return this.scope() === 'history' ? '已完成收貨' : this.scope() === 'cancelled' ? '已取消' : this.scope() === 'to_ship' ? '待出貨' : '進行中';
  }
  clearSearch() {
    if (this.loading() || this.saving()) return;
    this.orderIdSearch.set('');
    this.orderType.set('all');
    this.deliveryFilter.set('');
    this.currentPage.set(1);
    this.loadOrders();
  }
  /** Live search: the list follows the order number as it is typed (short pause, then one request). */
  private searchTimer?: ReturnType<typeof setTimeout>;
  private listSub?: Subscription;
  queueOrderSearch(value: string) {
    this.orderIdSearch.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.searchById(), 350);
  }
  searchById(){clearTimeout(this.searchTimer);if(this.saving())return;this.currentPage.set(1);this.loadOrders();}
  changeType(type: string) {
    if (this.saving() || this.loading()) return;
    this.orderType.set(type);
    // 取貨付款・已退回 orders are cancelled: show them on the 已取消訂單 tab.
    if (type === 'cod_returned') this.scope.set('cancelled');
    this.currentPage.set(1); this.loadOrders();
  }
  private dispatchFingerprint(order: Order) {
    return JSON.stringify([order.id, order.order_status, this.dispatched(order),
      order.dispatch_version, this.shipmentFields(order),
      this.paymentReady(order)]);
  }
  private currentDispatch(generation: number) {
    return this.showDispatchModal() && generation === this.dispatchGeneration && !this.destroyRef.destroyed;
  }
  private applyDispatchDetail(detail: Order) {
    this.selectedOrder.set(detail);
    this.setShipmentForm(detail);
    this.dispatchOrder.set(detail);
    this.orders.update(rows => rows.map(row => row.id === detail.id ? detail : row));
  }
  private focusShipmentEditor() {
    this.element.nativeElement.querySelector<HTMLInputElement>('input[name="carrier"]')?.focus();
  }
  openDispatchConfirmation(event?: Event) {
    const order = this.selectedOrder();
    if (!order || this.saving() || this.showDispatchModal()) return;
    if (this.shipmentDirty(order) || !this.validSavedShipment(order)) {
      this.shipmentMessage.set('請先填寫並儲存宅配公司與託運單號，再確認出貨。');
      this.focusShipmentEditor();
      return;
    }
    if (!this.eligibleForDispatch(order)) {
      this.shipmentMessage.set('訂單已出貨或不符合出貨資格，請重新開啟明細確認。');
      return;
    }
    this.dispatchOpener = event?.currentTarget instanceof HTMLElement ? event.currentTarget : this.document.activeElement as HTMLElement;
    this.dispatchSnapshot = this.dispatchFingerprint(order);
    this.dispatchOrder.set(structuredClone(order));
    this.dispatchAcknowledged.set(false);
    this.dispatchBlocked.set(true);
    this.dispatchChecking.set(true);
    this.dispatchCompleted.set(false);
    this.dispatchOutcomeUnknown.set(this.uncertainDispatchIds.has(order.id));
    this.dispatchMessage.set('正在讀取最新訂單與已儲存的物流資料…');
    const generation = ++this.dispatchGeneration;
    this.showDispatchModal.set(true);
    this.previousOverflow = this.document.body.style.overflow;
    this.document.body.style.overflow = 'hidden';
    this.dispatchDialog.nativeElement.showModal();
    this.dispatchDialog.nativeElement.querySelector<HTMLButtonElement>('[data-dispatch-close]')?.focus();
    this.orderService.getOrder(order.id).pipe(take(1), timeout(10000), throwIfEmpty(), takeUntilDestroyed(this.destroyRef)).subscribe({
      next: detail => {
        if (!this.currentDispatch(generation)) return;
        this.dispatchChecking.set(false);
        if (detail.id !== order.id) { this.dispatchMessage.set('訂單資料不符，請返回並重新讀取明細。'); return; }
        const changed = this.dispatchFingerprint(detail) !== this.dispatchSnapshot;
        this.applyDispatchDetail(detail);
        if (changed || !this.eligibleForDispatch(detail)) {
          this.dispatchMessage.set('訂單或物流資料已變更、已出貨或不符合資格；已重新整理，請返回檢查。');
          return;
        }
        if (this.dispatchOutcomeUnknown()) {
          this.dispatchMessage.set('先前出貨結果尚未確認，僅可查詢狀態，請勿再次確認出貨。');
          return;
        }
        this.dispatchBlocked.set(false);
        this.dispatchMessage.set('資料已更新，請核對下列內容並勾選確認。');
      },
      error: () => {
        if (!this.currentDispatch(generation)) return;
        this.dispatchChecking.set(false);
        this.dispatchMessage.set('無法讀取最新訂單，尚未送出出貨請求。請返回後重新讀取明細。');
      },
    });
  }
  confirmDispatch() {
    const order = this.dispatchOrder();
    if (!order || !this.dispatchAcknowledged() || this.dispatchBlocked() || this.dispatchChecking() || this.saving() || this.uncertainDispatchIds.has(order.id)) return;
    this.saving.set(true);
    this.dispatchChecking.set(true);
    this.dispatchMessage.set('提交前再次核對訂單狀態…');
    this.dispatchDialog.nativeElement.focus();
    const generation = this.dispatchGeneration;
    // Read again after the administrator's review; no automatic retry of POST.
    this.orderService.getOrder(order.id).pipe(take(1), timeout(10000), throwIfEmpty(), takeUntilDestroyed(this.destroyRef)).subscribe({
      next: latest => {
        if (!this.currentDispatch(generation)) return;
        if (latest.id !== order.id || this.selectedOrder()?.id !== order.id ||
            this.dispatchFingerprint(latest) !== this.dispatchSnapshot || this.shipmentDirty(latest) || !this.eligibleForDispatch(latest)) {
          if (latest.id === order.id) this.applyDispatchDetail(latest);
          this.dispatchBlocked.set(true); this.dispatchAcknowledged.set(false);
          this.dispatchChecking.set(false); this.saving.set(false);
          this.dispatchMessage.set('訂單或物流資料已變更，已重新整理；未送出出貨請求，請返回檢查。');
          return;
        }
        this.dispatchChecking.set(false);
        this.dispatchMessage.set('正在確認出貨，請勿重複操作…');
        this.orderService.dispatch(order.id, latest.dispatch_version!).pipe(take(1), timeout(10000), throwIfEmpty(), takeUntilDestroyed(this.destroyRef)).subscribe({
          next: () => this.readBackDispatch(order.id, generation, true),
          error: err => {
            if (!this.currentDispatch(generation)) return;
            const status = Number(err?.status);
            const unknown = !status || status < 400 || status === 408 || status >= 500;
            if (unknown) this.uncertainDispatchIds.add(order.id);
            const message = typeof err?.error?.message === 'string' ? err.error.message.slice(0, 200) : '';
            this.readBackDispatch(order.id, generation, false, unknown ? '出貨請求逾時或結果不明' : `確認出貨失敗${message ? '：' + message : ''}`);
          },
        });
      },
      error: () => {
        if (!this.currentDispatch(generation)) return;
        this.saving.set(false); this.dispatchChecking.set(false); this.dispatchBlocked.set(true);
        this.dispatchAcknowledged.set(false);
        this.dispatchMessage.set('提交前查詢失敗，未送出出貨請求。請返回並重新讀取明細。');
      },
    });
  }
  private readBackDispatch(id: number, generation: number, acknowledged: boolean, failure = '') {
    if (!this.currentDispatch(generation)) return;
    this.dispatchBlocked.set(true); this.dispatchAcknowledged.set(false); this.dispatchChecking.set(true);
    this.dispatchMessage.set('正在唯讀查詢最新出貨狀態，不會重新送出出貨請求…');
    this.orderService.getOrder(id).pipe(take(1), timeout(10000), throwIfEmpty(), takeUntilDestroyed(this.destroyRef)).subscribe({
      next: detail => {
        if (!this.currentDispatch(generation)) return;
        this.saving.set(false); this.dispatchChecking.set(false);
        if (detail.id !== id) { this.markDispatchUnknown(id, '回讀訂單不符，結果尚未確認；請勿重新送出。'); return; }
        this.applyDispatchDetail(detail);
        if (this.dispatched(detail)) {
          this.dispatchCompleted.set(true); this.dispatchOutcomeUnknown.set(false);
          this.dispatchMessage.set('已確認訂單已出貨。LINE 通知依設定處理，不代表顧客已收到。');
          this.shipmentMessage.set('訂單已出貨；LINE 通知與顧客收訊狀態需另行確認。');
          this.loadOrders();
        } else if (acknowledged || this.uncertainDispatchIds.has(id)) {
          this.markDispatchUnknown(id, `${failure || '伺服器已回應成功'}；目前尚未確認訂單已出貨。請稍後僅查詢狀態，勿重新送出。`);
        } else {
          this.dispatchMessage.set(`${failure}。已重新讀取訂單，請返回檢查。`);
        }
      },
      error: () => {
        if (!this.currentDispatch(generation)) return;
        this.saving.set(false); this.dispatchChecking.set(false);
        this.markDispatchUnknown(id, `${failure || '伺服器已回應成功'}，但狀態回讀失敗。結果尚未確認，請勿重新送出。`);
      },
    });
  }
  private markDispatchUnknown(id: number, message: string) {
    this.uncertainDispatchIds.add(id);
    this.dispatchOutcomeUnknown.set(true); this.dispatchBlocked.set(true);
    this.dispatchMessage.set(message);
    this.shipmentMessage.set('出貨結果尚未確認，請僅查詢狀態，勿重新確認出貨。');
  }
  refreshDispatchStatus() {
    const order = this.dispatchOrder();
    if (!order || this.saving() || this.dispatchChecking() || !this.dispatchOutcomeUnknown()) return;
    this.saving.set(true);
    this.readBackDispatch(order.id, this.dispatchGeneration, false, '先前出貨結果不明');
  }
  closeDispatchConfirmation(edit = false) {
    if (this.saving()) return;
    this.showDispatchModal.set(false); ++this.dispatchGeneration;
    this.dispatchChecking.set(false); this.dispatchAcknowledged.set(false);
    if (this.dispatchDialog?.nativeElement.open) this.dispatchDialog.nativeElement.close();
    this.restoreDispatchFocus();
    if (edit) this.focusShipmentEditor();
  }
  onDispatchDialogClosed() {
    if (this.showDispatchModal() && !this.saving()) this.closeDispatchConfirmation();
  }
  onDispatchCancel(event: Event) {
    event.preventDefault();
    this.closeDispatchConfirmation();
  }
  onDispatchKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); this.closeDispatchConfirmation(); return; }
    if (event.key !== 'Tab') return;
    const dialog = this.dispatchDialog.nativeElement;
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]'));
    const first = controls[0], last = controls.at(-1), active = this.document.activeElement;
    if (!first) { event.preventDefault(); dialog.focus(); return; }
    if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && (active === last || active === dialog || !dialog.contains(active))) { event.preventDefault(); first.focus(); }
  }
  private restoreDispatchFocus() {
    if (this.previousOverflow !== null) this.document.body.style.overflow = this.previousOverflow;
    this.previousOverflow = null;
    if (this.dispatchOpener?.isConnected) this.dispatchOpener.focus();
    this.dispatchOpener = null;
  }
  ngOnDestroy() {
    clearTimeout(this.searchTimer);
    this.listSub?.unsubscribe();
    ++this.dispatchGeneration;
    if (this.dispatchDialog?.nativeElement.open) this.dispatchDialog.nativeElement.close();
    this.restoreDispatchFocus();
  }
  scope = signal('ongoing');
  changeScope(scope: string) {
    if (this.saving() || this.loading()) return;
    this.scope.set(scope);
    this.currentPage.set(1);
    this.loadOrders();
  }
  canConfirmPayment(order: Order) {
    if (this.releaseUI || order.payment_method === 'points') return false;
    return order.payment_status !== '已付款' && (order.payment_method === 'cash_on_delivery'
      ? ['已出貨', '已完成'].includes(order.order_status) : order.order_status === '待付款');
  }
  saving = signal(false);
  shipmentMessage = signal('');
  shipmentForm: Pick<
    Shipment,
    'carrier_name' | 'carrier_code' | 'tracking_number' | 'tracking_url' | 'logistics_status'
  > = {
    carrier_name: '',
    carrier_code: '',
    tracking_number: '',
    tracking_url: '',
    logistics_status: '待交寄',
  };
  logisticsStatuses = ['待交寄', '運送中', '配送中', '已送達', '配送異常', '退回'];
  /** What each status means (shown under the picker). */
  /** 綠界物流 progress under the order status in the list ('' for other orders). */
  stageLabel(o: Order) { return logisticsStageLabel(o); }
  readonly logisticsHint: Record<string, string> = {
    運送中: '運送中：已交給物流，包裹在轉運途中（確認出貨後的預設狀態）。',
    配送中: '配送中：包裹已到最後一站，司機正在送往收件地址，或已到店等待取貨。',
    已送達: '已送達：顧客已收到或已取貨，系統會記錄送達時間。',
    配送異常: '配送異常：地址錯誤、聯絡不到收件人等問題，請聯繫顧客或物流。',
    退回: '退回：包裹被退回公司。',
  };
  saveDelivery(dispatch = false) {
    if (dispatch) { this.openDispatchConfirmation(); return; }
    const order = this.selectedOrder();
    if (!order || this.saving() || this.showDispatchModal()) return;
    if (!dispatch && this.shipmentForm.tracking_url) {
      try {
        const url = new URL(this.shipmentForm.tracking_url);
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
      } catch {
        this.shipmentMessage.set('查件網址必須是有效 HTTPS 網址');
        return;
      }
    }
    this.saving.set(true);
    this.shipmentMessage.set('');
    const request = this.orderService.saveShipment(order.id, this.shipmentForm);
    request.subscribe({
      next: () => {
        this.orderService.getOrder(order.id).subscribe({
          next: (detail) => {
            this.selectedOrder.set(detail);
            this.setShipmentForm(detail);
            this.saving.set(false);
            this.shipmentMessage.set(dispatch ? '已確認出貨' : '配送資料已儲存');
            this.loadOrders();
          },
          error: () => {
            this.saving.set(false);
            this.shipmentMessage.set('操作已完成，但重新讀取失敗，請重開明細確認');
          },
        });
      },
      error: (err) => {
        this.saving.set(false);
        this.shipmentMessage.set(err.error?.message || '操作失敗');
      },
    });
  }
  setShipmentForm(order: Order) {
    const s = order.shipments?.[0];
    // Nothing saved yet: start from the carrier that matches the customer's delivery method.
    const preset = !s?.carrier_name && !s?.tracking_url ? carrierForDelivery(order.delivery?.code, order.delivery?.label) : null;
    this.shipmentForm = {
      carrier_name: s?.carrier_name || preset?.name || '',
      carrier_code: s?.carrier_code || '',
      tracking_number: s?.tracking_number || '',
      tracking_url: s?.tracking_url || preset?.trackingUrl || '',
      logistics_status: s?.logistics_status || '待交寄',
    };
  }
  private orderService = inject(AdminOrderService);

  orders = signal<Order[]>([]);
  currentPage = signal(1);
  totalPages = signal(1);
  total = signal(0);
  loading = signal(false);
  errorMessage = signal('');
  selectedOrder = signal<Order | null>(null);
  detailLoading = signal(false);
  detailError = signal('');
  showDetailModal = signal(false);
  showCancelModal = signal(false);
  selectedCancelOrder = signal<Order | null>(null);
  cancelReason = signal('');
  cancelReasonError = signal('');

  ngOnInit() {
    const type=this.route.snapshot.queryParamMap.get('type');if(type&&ORDER_TYPES.includes(type)){this.orderType.set(type);if(type==='cod_returned')this.scope.set('cancelled');}
    // Links from other pages (兌換訂單, 付款核對): ?orderId= lists that order.
    const id=this.route.snapshot.queryParamMap.get('orderId');if(id&&/^[1-9]\d{0,9}$/.test(id)){this.orderIdSearch.set(id);this.scope.set('all');}
    this.loadOrders();
  }

  loadOrders() {
    this.loading.set(true);
    this.errorMessage.set('');
    this.queriedId.set(this.orderIdSearch().trim());
    this.queriedType.set(this.orderType());

    const listing = this.orderService.getOrders(this.currentPage(), 10, this.scope(), this.orderType(), this.orderIdSearch().trim(), this.deliveryFilter());
    // Only the latest request may fill the list (typing sends several).
    this.listSub?.unsubscribe();
    this.listSub = listing.subscribe({
      next: (res) => {
        this.orders.set(res.data);
        this.deliveries.set(res.deliveries ?? []);
        this.totalPages.set(res.totalPages);
        this.total.set(res.total);
        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('讀取訂單失敗，請稍後再試。');
        this.loading.set(false);
      },
    });
  }

  nextPage() {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.update((page) => page + 1);
      this.loadOrders();
    }
  }

  prevPage() {
    if (this.currentPage() > 1) {
      this.currentPage.update((page) => page - 1);
      this.loadOrders();
    }
  }

  async updatePaymentStatus(order: Order, status: string) {
    if (this.saving() || order.payment_status === status) {
      return;
    }
    if (!this.canConfirmPayment(order)) return;
    if (!(await this.dialog.confirm(order.payment_method === 'cash_on_delivery'
      ? `確認訂單 #${order.id} 已依物流收現 / 結算紀錄收到 ${order.total_amount} 元？`
      : `確認訂單 #${order.id} 已核對銀行入帳 ${order.total_amount} 元？`, { title: '確認收款', okText: '確認收款' }))) return;
    if (this.saving() || order.payment_status === status) return;

    this.saving.set(true);
    this.orderService
      .updateStatus(order.id, {
        payment_status: status,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.loadOrders();
        },
        error: (err) => {
          this.saving.set(false);
          this.errorMessage.set(err.error?.message || '付款更新失敗');
        },
      });
  }
  openCancelModal(order: Order) {
    if (order.payment_method === 'points') return;
    this.selectedCancelOrder.set(order);

    this.cancelReason.set('');

    this.cancelReasonError.set('');

    this.showCancelModal.set(true);
  }
  closeCancelModal() {
    this.showCancelModal.set(false);

    this.selectedCancelOrder.set(null);

    this.cancelReason.set('');

    this.cancelReasonError.set('');
  }
  confirmCancelOrder() {
    if (this.saving()) return;
    const order = this.selectedCancelOrder();
    const reason = this.cancelReason().trim();

    if (!order) {
      return;
    }

    if (!reason) {
      this.cancelReasonError.set('請輸入取消原因');
      return;
    }

    this.saving.set(true);
    this.orderService
      .updateStatus(order.id, {
        order_status: '已取消',
        cancel_reason: reason,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.closeCancelModal();
          this.loadOrders();
        },

        error: (err) => {
          this.saving.set(false);
          this.cancelReasonError.set(err.error?.message || '取消訂單失敗');
          console.error('取消訂單失敗', err);
        },
      });
  }
  showOrderDetail(order: Order) {
    if (this.saving()) return;
    this.selectedOrder.set(null);
    this.detailError.set('');
    this.detailLoading.set(true);
    this.showDetailModal.set(true);

    this.orderService.getOrder(order.id).subscribe({
      next: (detail) => {
        this.selectedOrder.set(detail);
        this.setShipmentForm(detail);
        this.shipmentMessage.set('');
        this.detailLoading.set(false);
      },
      error: () => {
        this.detailError.set('讀取訂單明細失敗，請稍後再試。');
        this.detailLoading.set(false);
      },
    });
  }

  /** 綠界批次出貨 panel (several orders booked / printed at once). */
  batchOpen = signal(false);
  codOpen = signal(false);
  reloadAfterBatch() { if (this.selectedOrder()) this.reloadSelected(); else this.loadOrders(); }
  /** 綠界物流 changed the order (booked, status refreshed): read it again and refresh the list. */
  reloadSelected() {
    const current = this.selectedOrder();
    if (!current) return;
    this.orderService.getOrder(current.id).subscribe({
      next: (detail) => {
        if (this.selectedOrder()?.id !== detail.id) return;
        this.selectedOrder.set(detail);
        this.setShipmentForm(detail);
        this.loadOrders();
      },
      error: () => this.shipmentMessage.set('重新讀取訂單失敗，請重開明細確認。'),
    });
  }
  /** 合併付款: the other orders of the group (shown by searching for one). */
  groupOthers(order: Order) { return (order.payment_group?.parts ?? []).filter((p) => p.orderId !== String(order.id)); }
  showOrder(id: string) {
    if (this.saving() || this.showDispatchModal()) return;
    this.closeDetailModal(); this.scope.set('all'); this.orderType.set('all'); this.deliveryFilter.set(''); this.orderIdSearch.set(id); this.currentPage.set(1); this.loadOrders();
  }
  closeDetailModal() {
    if (this.saving() || this.showDispatchModal()) return;
    this.showDetailModal.set(false);
    this.selectedOrder.set(null);
  }
}
