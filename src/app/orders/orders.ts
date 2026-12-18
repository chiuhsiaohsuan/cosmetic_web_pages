import { MemberPageHeader } from '../member/member-page-header';
import { dialogs } from '../shared/dialog';
import { pointsOrderLabel } from '../shared/points-order-label';
import {
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
  ViewChild,
  ElementRef,
} from '@angular/core';
import { CurrencyPipe, DatePipe, DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink, ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { finalize, Subscription } from 'rxjs';
import { BuyAgain } from './buy-again';
import { OrderService, Order } from '../services/order';
import { ORDER_CATEGORIES, OrderCategory, categoryFor } from './order-category';

@Component({
  selector: 'app-orders',
  imports: [BuyAgain, MemberPageHeader, DatePipe, CurrencyPipe, RouterLink, FormsModule],
  templateUrl: './orders.html',
  styleUrl: './orders.css',
})
export class Orders {
  private readonly dialog = dialogs;
  readonly pointsOrderLabel = pointsOrderLabel;
  private service = inject(OrderService);
  private route=inject(ActivatedRoute);
  private linkedOrderOpened=false;
  private destroy = inject(DestroyRef);
  private document = inject(DOCUMENT);
  private previousOverflow: string | null = null;
  private listRequest?: Subscription;
  private detailRequest?: Subscription;
  @ViewChild('cancelDialog') cancelDialog?: ElementRef<HTMLDialogElement>;
  readonly categories = ORDER_CATEGORIES;
  category = signal<OrderCategory>('all');
  orders = signal<Order[]>([]);
  loading = signal(true);
  errorMessage = signal('');
  actionMessage = signal('');
  search = signal('');
  page = signal(1);
  readonly pageSize = 8;
  filteredOrders = computed(() =>
    this.orders().filter(
      (o) =>
        !this.search().trim() ||
        String(o.id).includes(this.search().trim()) ||
        o.items.some((i) =>
          i.product_name?.toLowerCase().includes(this.search().trim().toLowerCase()),
        ),
    ),
  );
  totalPages = computed(() => Math.max(1, Math.ceil(this.filteredOrders().length / this.pageSize)));
  visibleOrders = computed(() =>
    this.filteredOrders().slice((this.page() - 1) * this.pageSize, this.page() * this.pageSize),
  );
  selectedOrder = signal<Order | null>(null);
  // ---------- 再買一次 ----------
  /** 再買一次 for a goods order (not a points redemption). */
  canBuyAgain(o: Order) { return !o.redemption && o.payment_method !== 'points'; }
  detailId = signal<number | null>(null);
  detailLoading = signal(false);
  detailError = signal('');
  mutating = signal(false);
  selectedCancelOrder = signal<Order | null>(null);
  cancelReason = '';
  otherReason = '';
  constructor() {
    this.destroy.onDestroy(() => {
      this.listRequest?.unsubscribe();
      this.detailRequest?.unsubscribe();
      this.unlockScroll();
    });
  }
  ngOnInit() {
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params=>{
      this.linkedOrderOpened=false;
      if(params.has('orderId')){this.category.set('all');this.search.set('');this.page.set(1);}
      if(params.get('created')==='1') this.actionMessage.set('訂單已建立，請核對以下訂單明細。');
      this.loadOrders();
    });
  }
  selectCategory(value: OrderCategory) {
    this.category.set(value);
    this.page.set(1);
    this.loadOrders();
  }
  setSearch(value: string) {
    this.search.set(value);
    this.page.set(1);
  }
  loadOrders() {
    this.listRequest?.unsubscribe();
    this.detailRequest?.unsubscribe();
    this.loading.set(true);
    this.errorMessage.set('');
    this.orders.set([]);
    this.detailId.set(null);
    this.selectedOrder.set(null);
    this.detailLoading.set(false);
    this.listRequest = this.service.getMyOrders(this.category()).subscribe({
      next: (rows) => {
        this.orders.set(rows);
        const linked=this.route.snapshot.queryParamMap.get('orderId');
        if(!this.linkedOrderOpened&&linked&&/^[1-9][0-9]{0,14}$/.test(linked)){
          this.linkedOrderOpened=true;const target=rows.find(o=>String(o.id)===linked);
          if(target){this.page.set(Math.floor(rows.indexOf(target)/this.pageSize)+1);this.toggleDetails(target);}
          else this.actionMessage.set('找不到此筆本人訂單，請確認訂單紀錄。');
        }
        this.page.set(Math.min(this.page(), this.totalPages()));
        this.loading.set(false);
      },
      error: (err) => {
        this.orders.set([]);
        this.loading.set(false);
        this.errorMessage.set(
          err.status === 401 ? '登入已逾時，請重新登入。' : '無法載入訂單，請稍後重新整理。',
        );
      },
    });
  }
  toggleDetails(order: Order) {
    this.detailRequest?.unsubscribe();
    if (this.detailId() === order.id) {
      this.detailId.set(null);
      this.selectedOrder.set(null);
      return;
    }
    this.detailId.set(order.id);
    this.selectedOrder.set(null);
    this.detailError.set('');
    this.detailLoading.set(true);
    this.detailRequest = this.service.getOrder(order.id).subscribe({
      next: (fresh) => {
        this.selectedOrder.set(fresh);
        this.detailLoading.set(false);
      },
      error: () => {
        this.detailLoading.set(false);
        this.detailError.set('無法讀取訂單詳情，請重新整理後再試。');
      },
    });
  }
  categoryLabel(order: Order) {
    return this.categories.find((c) => c.id === categoryFor(order))?.label ?? '狀態待確認';
  }
  canPay(order: Order) {
    return (
      (order.payment_method ?? 'bank_transfer') === 'bank_transfer' &&
      order.order_status === '待付款' &&
      order.payment_status === '未付款'
    );
  }
  canCancel(order: Order) {
    return order.payment_method !== 'points' && ['待付款', '已成立'].includes(order.order_status);
  }
  paymentMethod(order: Order) {
    if (order.payment_method === 'points') return '點數兌換';
    return order.payment_method === 'cash_on_delivery' ? '貨到付款' : '銀行匯款';
  }
  trackingLink(value: string): string {
    // Exact carrier-host allowlisting is enforced by the member API.
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port
        ? url.href
        : '';
    } catch {
      return '';
    }
  }
  async completeOrder(order: Order) {
    if (
      this.mutating() ||
      order.order_status !== '已出貨' ||
      !(await this.dialog.confirm('請確認您已實際收到商品。確認後將完成此訂單。', { title: '確認收貨', okText: '已收到商品' }))
    )
      return;
    this.mutate(() => this.service.updateStatus(order.id, '已完成'), '已記錄您確認收貨。');
  }
  openCancelModal(order: Order) {
    if (this.mutating() || !this.canCancel(order)) return;
    this.selectedCancelOrder.set(order);
    this.cancelReason = '';
    this.otherReason = '';
    this.cancelDialog?.nativeElement.showModal();
    this.previousOverflow = this.document.body.style.overflow;
    this.document.body.style.overflow = 'hidden';
  }
  private unlockScroll() {
    if (this.previousOverflow !== null) {
      this.document.body.style.overflow = this.previousOverflow;
      this.previousOverflow = null;
    }
  }
  closeCancelModal() {
    if (this.mutating()) return;
    this.cancelDialog?.nativeElement.close();
    this.unlockScroll();
    this.selectedCancelOrder.set(null);
  }
  /** Spaces only: marked invalid so the submit stops on this field (an empty one is caught by `required`). */
  otherReasonBlank() { return this.otherReason.length > 0 && !this.otherReason.trim(); }
  confirmCancel() {
    const order = this.selectedCancelOrder(),
      reason = this.cancelReason === '其他' ? this.otherReason.trim() : this.cancelReason;
    if (this.mutating() || !order || !this.canCancel(order) || !reason || reason.length > 255)
      return;
    this.mutate(
      () => order.items.some(item => item.snapshot_status === 'captured' || !!item.sku_snapshot)
        ? this.service.cancelOrder(order.id, reason, true)
        : this.service.cancelOrder(order.id, reason),
      '訂單已取消；若已付款，退款仍需另行聯絡客服確認。',
    );
  }
  private mutate(send: () => ReturnType<OrderService['updateStatus']>, success: string) {
    this.mutating.set(true);
    this.actionMessage.set('');
    send()
      .pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => this.mutating.set(false)),
      )
      .subscribe({
        next: () => {
          this.cancelDialog?.nativeElement.close();
          this.unlockScroll();
          this.selectedCancelOrder.set(null);
          this.actionMessage.set(success);
          this.loadOrders();
        },
        error: (err) => {
          this.cancelDialog?.nativeElement.close();
          this.unlockScroll();
          this.selectedCancelOrder.set(null);
          this.actionMessage.set(
            err.status === 0 || err.status >= 500 || err.name === 'TimeoutError'
              ? '操作結果尚未確認，正在重新查詢訂單。請核對狀態，系統不會自動重送。'
              : err.status === 409
                ? '訂單狀態已變更，請重新核對。'
                : '操作未完成，請重新核對訂單或聯絡客服。',
          );
          this.loadOrders();
        },
      });
  }
}
