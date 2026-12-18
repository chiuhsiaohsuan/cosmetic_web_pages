import { contactOf, defaultAddress } from '../shared/member-contact';
import { MemberApi } from '../member/member-api';
import { MoneyPipe } from '../shared/money.pipe';
import { Component, DestroyRef, OnInit, computed, inject, signal, ChangeDetectorRef } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { cancelMallParts, mallCancelLeft } from '../commerce/payment-group-mall';
import { environment } from '../../enviroments/enviroment';
import { AddressFields, emptyAddress } from '../member/address-fields';
import { StoreRepick } from '../catalog/ecpay-store-repick';
import { RecipientAddress } from '../member/member-api';
import { AuthService } from '../services/auth';
import { PointsService } from '../services/points';
import { CVS_STORES, ECPAY_ACTION, EcpayMethod, EcpayOutcome, EcpayPayment, EcpayPaymentApi, MALL_ONLINE_NOTICE, isEcpayMethod, onlineStateLabel, queryNotice } from '../services/ecpay-payment';
import {
  BatchResult, CHECKOUT_ACTIONS, CheckoutCapabilities, ExpirableList, CheckoutOrder, CheckoutProduct, CheckoutQuote, PointsMallCheckoutApi,
  actionLabel, checkoutMessage, definiteFailure, orderStatusLabel, safeTrackingUrl,
} from '../services/points-mall-checkout';

import { OrderNoPipe, orderRefs } from '../shared/order-no';
type Pending = { key: string; action: string; admin: boolean; orderId?: string };
const taipeiLocal = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19);
type View = 'catalog' | 'list' | 'detail';
const MEMBER_FILTERS = [['', '全部'], ['awaiting_payment', '待匯款'], ['awaiting_review', '待核帳'], ['cancelled', '已取消']] as const;
const ADMIN_FILTERS = [['awaiting_dispatch', '待出貨'], ['awaiting_review', '待核帳'], ['paid', '運費已核帳'], ['paid_online', '運費已線上付款'], ['no_payment_required', '免運已成立'], ['linked', '合併寄送'], ['awaiting_payment', '待匯款'],
  ['cancelled', '已取消'], ['expired', '已逾期'], ['', '全部']] as const;

// One page for the checkout-v2 flows, reusing the member/admin layouts. It never computes
// prices, fees, stock or deadlines: it renders API values and the API's allowed actions.
@Component({
  selector: 'app-points-checkout-page',
  imports: [OrderNoPipe, MoneyPipe, FormsModule, RouterLink, DatePipe, DecimalPipe, AddressFields, StoreRepick],
  templateUrl: './checkout-page.html',
  styleUrl: './checkout-page.css',
})
export class PointsCheckoutPage implements OnInit {
  private api = inject(PointsMallCheckoutApi); private auth = inject(AuthService); private points = inject(PointsService);
  private memberApi = inject(MemberApi); private cd = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute); private router = inject(Router); private destroy = inject(DestroyRef);
  readonly admin = this.route.snapshot.data['checkoutAdmin'] === true;
  readonly orderId = this.route.snapshot.paramMap.get('orderId');
  readonly view: View = this.route.snapshot.data['checkoutMode'] === 'catalog' ? 'catalog' : this.orderId ? 'detail' : 'list';
  readonly filters = this.admin ? ADMIN_FILTERS : MEMBER_FILTERS;
  readonly label = actionLabel; readonly status = orderStatusLabel; readonly trackingUrl = safeTrackingUrl;
  readonly submitLabel = (a: string) => ({ submit: '送出匯款資訊', cancel: '確定取消訂單', confirm: '確定核帳無誤', reject: '確定退回報帳',
    refund: '確定整單退款', delivery: '儲存配送資料', ship: '確定出貨' } as Record<string, string>)[a] || '確定';

  cap = signal<CheckoutCapabilities | null>(null); products = signal<CheckoutProduct[]>([]); orders = signal<CheckoutOrder[]>([]);
  quote = signal<CheckoutQuote | null>(null); quantities = signal<Record<string, number>>({});
  busy = signal(false); loading = signal(false); error = signal(''); notice = signal(''); identityChanged = signal(false);
  pending = signal<Pending | null>(null); nextCatalog = signal<string | null>(null); nextOrders = signal<string | null>(null);
  selected = signal<{ orderId: string; action: string } | null>(null); filter = signal(this.admin ? 'awaiting_dispatch' : '');
  tick = signal(Date.now()); private serverOffset = 0;

  delivery = 'post'; address = emptyAddress(); store = { recipientName: '', phone: '', storeId: '', storeName: '', storeAddress: '' };
  amount = ''; bankTime = ''; minTime = ''; last5 = ''; private readyAt = 0; private readyTimer?: ReturnType<typeof setTimeout>; reference = ''; reason = '';
  carrierName = ''; carrierCode = ''; trackingNumber = ''; trackingUrlInput = '';
  private storageKey = '';

  selectedLines = computed(() => this.products().filter(p => (this.quantities()[p.skuId] ?? 0) > 0)
    .map(p => ({ ...p, quantity: this.quantities()[p.skuId] })));
  selectedUnits = computed(() => this.selectedLines().reduce((n, l) => n + l.quantity, 0));
  locked = computed(() => this.busy() || !!this.pending() || !!this.batchPending() || this.identityChanged());
  // Admin batch expiry (phase 1). Candidates come from the server; each order is re-checked server-side.
  expiry = signal<ExpirableList | null>(null); picked = signal<Record<string, boolean>>({}); batchResult = signal<BatchResult | null>(null);
  batchPending = signal<{ key: string; orderIds: string[] } | null>(null);
  pickedIds = computed(() => (this.expiry()?.due ?? []).filter(d => this.picked()[d.orderId]).map(d => d.orderId));
  private batchKey = '';

  constructor() {
    this.points.watchIdentity(() => {
      this.identityChanged.set(true); this.orders.set([]); this.products.set([]); this.quote.set(null); this.selected.set(null); this.busy.set(false);
    }, this.destroy);
    const timer = setInterval(() => this.tick.set(Date.now()), 30_000);
    this.destroy.onDestroy(() => { clearInterval(timer); clearTimeout(this.readyTimer); });
  }
  ngOnInit() {
    this.storageKey = 'p4-checkout-pending:' + (this.admin ? 'admin:' : 'member:') + String(this.auth.getUser()?.id);
    try {
      const p = JSON.parse(sessionStorage.getItem(this.storageKey) || 'null');
      if (p && typeof p.key === 'string' && CHECKOUT_ACTIONS.includes(p.action) && p.admin === this.admin) this.pending.set(p);
    } catch { /* storage unavailable: nothing pending to recover */ }
    if (this.admin) {
      this.batchKey = 'p4-checkout-batch:' + String(this.auth.getUser()?.id);
      try { const b = JSON.parse(sessionStorage.getItem(this.batchKey) || 'null'); if (b && typeof b.key === 'string' && Array.isArray(b.orderIds)) this.batchPending.set(b); } catch { /* ignore */ }
    }
    if (!this.admin && this.view === 'catalog') this.prefillRecipient();
    this.loading.set(true);
    this.api.capabilities().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: c => {
        if (this.identityChanged()) return;
        if (c.protocol !== 'checkout-v2' || !c.enabled) { this.loading.set(false); this.error.set('點數交易尚未開放。'); return; }
        // 綠界 store pickup needs the store map, which only the cart has: this page offers the other methods.
        if (this.view === 'catalog') c = { ...c, delivery: c.delivery.filter(d => !(d.ecpay && d.destination === 'store')) };
        this.cap.set(c); this.delivery = c.delivery.find(d => d.code === 'post')?.code ?? c.delivery[0]?.code ?? '';
        this.view === 'catalog' ? this.loadCatalog() : this.reload();
      },
      error: e => { this.loading.set(false); this.error.set(checkoutMessage(e)); },
    });
  }

  /** Start the recipient from the member: name / phone, and the default saved address. */
  private prefillRecipient() {
    const me = contactOf(this.auth.getUser());
    this.store = { ...this.store, recipientName: me.name, phone: me.phone };
    this.address = { ...this.address, recipientName: me.name, phone: me.phone };
    if (!this.memberApi.features.addresses) return;
    this.memberApi.addresses().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (list) => {
        const a = defaultAddress(list);
        if (!a || this.identityChanged() || this.address.county || this.address.detail) return;
        this.address = { ...emptyAddress(), recipientName: a.recipientName, phone: a.phone, county: a.county, district: a.district, postalCode: a.postalCode, detail: a.detail };
        this.cd.markForCheck();
      },
      error: () => undefined,
    });
  }
  // ---------- catalog ----------
  max(p: CheckoutProduct) { return Math.max(0, Math.min(p.perOrderLimit, p.stock, 99)); }
  setQuantity(p: CheckoutProduct, value: number) {
    const q = Math.max(0, Math.min(this.max(p), Math.trunc(Number(value) || 0)));
    this.quantities.update(m => ({ ...m, [p.skuId]: q })); this.quote.set(null);
  }
  addressDelivery() { return this.cap()?.delivery.find(d => d.code === this.delivery)?.destination === 'address'; }
  changeDelivery(code: string) { this.delivery = code; this.quote.set(null); }
  changeAddress(a: RecipientAddress) { this.address = a; this.quote.set(null); }
  touched() { this.quote.set(null); }
  loadCatalog(before: string | null = null) {
    this.loading.set(true);
    this.api.catalog(before).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: r => {
        this.products.set(before ? [...this.products(), ...r.data] : r.data); this.nextCatalog.set(r.nextBefore); this.loading.set(false);
        const id = this.route.snapshot.paramMap.get('productId'), p = r.data.find(x => x.skuId === id);
        if (p && !this.quantities()[p.skuId] && this.max(p) > 0) this.setQuantity(p, 1);
      },
      error: e => { this.loading.set(false); this.error.set(checkoutMessage(e)); },
    });
  }
  review() {
    if (this.locked() || !this.cap()) return;
    if (!this.selectedLines().length) { this.error.set('請至少選擇一項商品。'); return; }
    this.busy.set(true); this.error.set(''); this.notice.set(''); this.quote.set(null);
    const items = this.selectedLines().map(l => ({ skuId: l.skuId, quantity: l.quantity }));
    const destination = this.addressDelivery() ? this.address : this.store;
    this.api.quote({ items, deliveryCode: this.delivery, destination }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: q => { this.quote.set(q); this.busy.set(false); },
      error: e => { this.error.set(checkoutMessage(e)); this.busy.set(false); },
    });
  }
  redeem() { const q = this.quote(); if (q && !this.locked()) this.write('redeem', q.request); }

  // ---------- orders ----------
  setFilter(value: string) { if (this.locked()) return; this.filter.set(value); this.selected.set(null); this.closeExpiry(); this.reload(); }
  /** Hides the overdue panel (kept while a batch result is still unconfirmed, so it can be resent safely). */
  closeExpiry() { if (this.batchPending()) return; this.expiry.set(null); this.batchResult.set(null); this.picked.set({}); }
  /** 合併匯款: this redemption's shipping fee is paid with the other orders of its checkout (reported in 我的訂單). */
  private http = inject(HttpClient);
  readonly paymentGroup = signal<{ groupId: string; orderIds: string[]; total: string; parts?: { orderId: string; kind: string }[] } | null>(null);
  groupCashOrder() { return this.paymentGroup()?.parts?.find((p) => p.kind === 'cash')?.orderId ?? null; }
  /** 合併付款 (member): a cash order of the group, through which the whole group is cancelled; null when none. */
  readonly idTag = (x: string) => '#' + x;
  groupCash(): string | null {
    const g = this.paymentGroup();
    return g?.parts?.find((p) => p.kind === 'cash')?.orderId ?? null;
  }
  private groupCancelKey: string | null = null;
  /** Cancel the whole 合併付款 group: its cash orders (我的訂單's cancel), then its redemptions here. */
  private async cancelGroup(cashId: string, reason: string) {
    if (this.locked()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('');
    this.groupCancelKey ??= crypto.randomUUID();
    try {
      const r = await firstValueFrom(this.http.post<{ groupId?: string; cancelledOrderIds?: string[]; mallCancels?: string[]; mallOrderIds?: string[]; mallOrderNos?: (string | null)[] }>(
        environment.apiUrl + '/commerce/orders/' + encodeURIComponent(cashId) + '/cancel', { reason }, { headers: { 'Idempotency-Key': this.groupCancelKey } }));
      this.groupCancelKey = null;
      const left = await cancelMallParts(this.api, r.mallCancels ?? [], reason);
      if (left.length) this.error.set(mallCancelLeft(left, r));
      this.notice.set(`合併付款 #${r.groupId ?? cashId} 的訂單 ${[...orderRefs(r, 'cancelledOrderIds'), ...(r.mallOrderIds ? orderRefs(r, 'mallOrderIds') : (r.mallCancels ?? []).map((x) => '#' + x))].join('、')} 已取消。`);
      this.selected.set(null);
    } catch (e) {
      if (e instanceof HttpErrorResponse && e.status >= 400 && e.status < 500) this.groupCancelKey = null;
      this.error.set(e instanceof HttpErrorResponse && typeof e.error?.message === 'string' ? e.error.message : checkoutMessage(e));
    } finally { this.busy.set(false); this.reload(); }
  }
  visibleActions(o: CheckoutOrder) { return !this.admin && this.paymentGroup() ? o.actions.filter((a) => a !== 'submit') : o.actions; }
  reload(before: string | null = null) {
    if (this.orderId && !this.admin) this.http.get<{ group: any }>(environment.apiUrl + '/commerce/payment-groups/of/' + encodeURIComponent(this.orderId))
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: (r) => this.paymentGroup.set(r.group ?? null), error: () => this.paymentGroup.set(null) });
    this.loading.set(true);
    const done = (list: CheckoutOrder[], serverNow: string | undefined) => {
      if (serverNow) this.serverOffset = Date.parse(serverNow) - Date.now();
      this.orders.set(list); this.loading.set(false); this.tick.set(Date.now());
    };
    const fail = (e: any) => { this.loading.set(false); this.error.set(checkoutMessage(e)); };
    if (this.orderId) {
      this.api.order(this.orderId, this.admin).pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: o => { done([o], o.serverNow); void this.afterOrder(o); }, error: fail });
      return;
    }
    this.api.list(this.admin, this.filter() || null, before).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: r => { done(before ? [...this.orders(), ...r.data] : r.data, r.serverNow); this.nextOrders.set(r.nextBefore); }, error: fail,
    });
  }
  // ---------- 綠界金流: this redemption's shipping fee online (a 合併付款 group is paid in 我的訂單) ----------
  readonly ecpay = inject(EcpayPaymentApi);
  readonly ecpayAction = ECPAY_ACTION;
  readonly cvsStores = CVS_STORES;
  readonly online = signal<EcpayPayment[]>([]);
  private onlineHandled = false;
  /** An ATM account or 超商代碼 still waiting to be paid. */
  pendingNumber(): EcpayPayment | null {
    return this.online().find((p) => p.status === 'awaiting_payment' && (!p.expireAt || Date.parse(p.expireAt) > Date.now())) ?? null;
  }
  canPayOnline(o: CheckoutOrder) {
    return !this.admin && this.view === 'detail' && !o.groupId && !this.paymentGroup() && !!this.ecpay.methods().length &&
      o.paymentState === 'awaiting_payment' && o.orderStatus === '已成立' && o.actions.includes('submit');
  }
  /** Leave for ECPay's payment page (信用卡) or to take an ATM account / 超商代碼. */
  async payOnline(orderId: string, method: EcpayMethod) {
    if (this.locked()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('正在前往付款頁面…');
    try {
      await this.ecpay.start(orderId, method, (why) => {
        this.busy.set(false);
        this.notice.set(why === 'stalled' ? '尚未前往付款頁面，請再按一次付款；若仍無法開啟，請改用瀏覽器（Safari / Chrome）開啟本網站。' : '');
        this.reload();
      });
    }
    catch (e: any) { this.notice.set(''); this.error.set(e?.error?.message || '線上付款暫時無法使用，請稍後再試'); this.busy.set(false); }
  }
  /**
   * A member's redemption that owes its shipping fee: read the online methods and payments; right after checkout
   * (?pay=…) go on to ECPay; back from ECPay (?payment=…) say how it went (once per visit).
   */
  private async afterOrder(o: CheckoutOrder) {
    if (this.admin || this.view !== 'detail') return;
    const q = this.route.snapshot.queryParamMap, pay = q?.get('pay') ?? null, outcome = q?.get('payment') ?? null;
    const owes = o.paymentState === 'awaiting_payment' && o.shippingFee !== '0.00';
    if (!owes && !outcome) return;
    const first = !this.onlineHandled; this.onlineHandled = true;
    if (first && (pay || outcome)) void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    await this.ecpay.load();
    this.online.set(await this.ecpay.forOrder(o.orderId).catch(() => []));
    if (!first) return;
    if (pay && isEcpayMethod(pay) && this.ecpay.methods().some((m) => m.code === pay) && this.canPayOnline(o)) { await this.payOnline(o.orderId, pay); return; }
    if (!outcome || !(outcome in MALL_ONLINE_NOTICE)) return;
    let result = outcome as EcpayOutcome;
    if (result === 'pending') {
      try { const r = await this.ecpay.refresh(o.orderId); result = r.status === 'paid' ? 'paid' : r.status === 'awaiting_payment' ? 'issued' : 'pending'; } catch { /* keep pending */ }
    }
    this.notice.set(MALL_ONLINE_NOTICE[result]);
    if (result === 'paid' || result === 'issued') this.reload();
  }
  // ---------- 綠界金流 (admin list): a redemption's online payments on demand, and 向綠界查詢 ----------
  readonly onlineState = onlineStateLabel;
  readonly adminOnline = signal<Record<string, EcpayPayment[]>>({});
  readonly querying = signal<string | null>(null);
  /** Only a redemption that owes (or paid online) its shipping fee can have online payments. */
  hasOnline(o: CheckoutOrder) { return this.admin && o.shippingFee !== '0.00' && ['awaiting_payment', 'paid_online'].includes(o.paymentState); }
  async toggleOnline(o: CheckoutOrder) {
    const id = o.orderId, all = { ...this.adminOnline() };
    if (all[id]) { delete all[id]; this.adminOnline.set(all); return; }
    const items = await this.ecpay.forOrder(id).catch(() => [] as EcpayPayment[]);
    this.adminOnline.set({ ...this.adminOnline(), [id]: items });
  }
  async queryOnline(o: CheckoutOrder, p: EcpayPayment) {
    if (this.querying() || this.locked()) return;
    this.querying.set(p.id); this.error.set(''); this.notice.set('');
    try {
      const { item, applied } = await this.ecpay.query(p.id);
      this.notice.set(queryNotice(item, applied, true));
      const items = await this.ecpay.forOrder(o.orderId).catch(() => [] as EcpayPayment[]);
      this.adminOnline.set({ ...this.adminOnline(), [o.orderId]: items });
      if (item.status === 'paid') this.reload();
    } catch (e) { this.error.set(checkoutMessage(e)); }
    finally { this.querying.set(null); }
  }
  /** Recipient name and pickup store or city, for the admin list. */
  recipient(o: CheckoutOrder): string {
    const d = (o.destination ?? {}) as Record<string, unknown>;
    const name = typeof d['recipientName'] === 'string' ? d['recipientName'] : '';
    const where = typeof d['storeName'] === 'string' ? d['storeName'] : typeof d['city'] === 'string' ? d['city'] : '';
    return [name, where].filter(Boolean).join('・');
  }
  remaining(due: string | null) {
    if (!due) return null;
    const ms = Date.parse(due) - (this.tick() + this.serverOffset);
    if (ms <= 0) return '已到期';
    const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
    return `剩餘 ${h} 小時 ${m} 分`;
  }
  // True only within the order's creation second (estimated server clock), for time-bearing actions.
  notYet(o: CheckoutOrder) { this.tick(); return this.isSelected(o) && this.readyAt > Date.now() + this.serverOffset; }
  isSelected(o: CheckoutOrder, action?: string) { const s = this.selected(); return !!s && s.orderId === o.orderId && (!action || s.action === action); }
  select(o: CheckoutOrder, action: string) {
    if (this.locked() || !o.actions.includes(action)) return;
    this.error.set(''); this.notice.set('');
    if (this.isSelected(o, action)) { this.selected.set(null); return; }
    const current = o.payments.find(p => p.paymentId === o.paymentId);
    this.selected.set({ orderId: o.orderId, action });
    this.amount = action === 'confirm' ? current?.amount ?? o.shippingFee : o.shippingFee;
    // Convenience default only (editable; the API validates createdAt <= time <= server now).
    // A second-precision value in that range exists only once the creation second has passed, so
    // the default is the first valid second and sending waits until the server clock reaches it.
    const exact = Date.now() + this.serverOffset;
    this.readyAt = (action === 'submit' || action === 'confirm') && o.createdAt ? Math.ceil(Date.parse(o.createdAt) / 1000) * 1000 : 0;
    this.minTime = this.readyAt ? taipeiLocal(this.readyAt) : '';
    this.bankTime = taipeiLocal(Math.max(Math.floor(exact / 1000) * 1000, this.readyAt)); this.last5 = '';
    clearTimeout(this.readyTimer);
    if (this.readyAt > exact) this.readyTimer = setTimeout(() => this.tick.set(Date.now()), this.readyAt - exact + 20); this.reference = ''; this.reason = '';
    this.carrierName = o.shipment?.carrierName ?? ''; this.carrierCode = o.shipment?.carrierCode ?? '';
    this.trackingNumber = o.shipment?.trackingNumber ?? ''; this.trackingUrlInput = o.shipment?.trackingUrl ?? '';
  }
  command(o: CheckoutOrder) {
    const s = this.selected();
    if (!s || s.orderId !== o.orderId || this.locked() || !o.actions.includes(s.action) || this.notYet(o)) return;
    const b: Record<string, unknown> = { expectedState: o.paymentState, ...(o.paymentId ? { paymentId: o.paymentId } : {}) };
    if (s.action === 'submit' || s.action === 'confirm') {
      const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(:\d\d)?$/.exec(this.bankTime), d = new Date((m ? m[1] + (m[2] ?? ':00') : '') + '+08:00');
      if (!m || !Number.isFinite(d.getTime())) { this.error.set('請輸入有效的台北時間。'); return; }
      if (o.createdAt && d.getTime() < Date.parse(o.createdAt)) { this.error.set('時間不可早於訂單成立時間（' + this.minTime.replace('T', ' ') + '）。'); return; }
      b['amount'] = this.amount.trim(); b[s.action === 'submit' ? 'transferredAt' : 'bankReceivedAt'] = d.toISOString();
    }
    if (s.action === 'submit') { if (!/^\d{5}$/.test(this.last5)) { this.error.set('請輸入匯款帳號末五碼。'); return; } b['accountLast5'] = this.last5; }
    if (s.action === 'confirm') { if (!this.reference.trim()) { this.error.set('請輸入核帳參考碼。'); return; } b['reference'] = this.reference.trim(); }
    if (['cancel', 'reject', 'refund'].includes(s.action)) { if (!this.reason.trim()) { this.error.set('請輸入原因。'); return; } b['reason'] = this.reason.trim(); }
    const cash = this.groupCash();
    if (s.action === 'cancel' && !this.admin && cash) { void this.cancelGroup(cash, this.reason.trim()); return; }
    if (s.action === 'delivery') {
      if (!this.carrierName.trim() || !this.trackingNumber.trim()) { this.error.set('請輸入物流公司與託運單號。'); return; }
      Object.assign(b, { carrierName: this.carrierName.trim(), trackingNumber: this.trackingNumber.trim(),
        ...(this.carrierCode.trim() ? { carrierCode: this.carrierCode.trim() } : {}),
        ...(this.trackingUrlInput.trim() ? { trackingUrl: this.trackingUrlInput.trim() } : {}),
        expectedDispatchVersion: o.shipment?.dispatchVersion ?? null });
    }
    if (s.action === 'ship') b['expectedDispatchVersion'] = o.shipment?.dispatchVersion ?? null;
    this.write(s.action, b, o.orderId);
  }

  // ---------- admin batch expiry ----------
  loadExpiry() {
    if (!this.admin || this.loading()) return;
    this.loading.set(true); this.error.set('');
    this.api.expirable().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: r => { this.expiry.set(r); this.picked.set(Object.fromEntries(r.due.map(d => [d.orderId, true]))); this.loading.set(false); },
      error: e => { this.loading.set(false); this.error.set(checkoutMessage(e)); } });
  }
  pick(id: string, on: boolean) { this.picked.update(m => ({ ...m, [id]: on })); }
  runBatch(resend = false) {
    if (this.busy() || this.identityChanged() || (!resend && (this.pending() || this.batchPending()))) return;
    const p = resend ? this.batchPending() : { key: crypto.randomUUID(), orderIds: this.pickedIds() };
    if (!p || !p.orderIds.length) return;
    try { sessionStorage.setItem(this.batchKey, JSON.stringify(p)); } catch { this.error.set('無法保存批次識別碼，尚未送出。'); return; }
    this.batchPending.set(p); this.busy.set(true); this.error.set(''); this.notice.set(''); this.batchResult.set(null);
    this.api.expireBatch(p.orderIds, p.key).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: r => { this.clearBatch(); this.busy.set(false); this.batchResult.set(r); this.expiry.set(null); this.reload(); },
      error: e => { this.busy.set(false);
        if (definiteFailure(e)) { this.clearBatch(); this.error.set(checkoutMessage(e)); }
        else this.error.set('批次結果未確認。請按「以同一批次重新送出」：已完成的訂單只會重播結果，不會重複處理。'); } });
  }
  private clearBatch() { try { sessionStorage.removeItem(this.batchKey); } catch { /* ignore */ } this.batchPending.set(null); }
  batchSummary(r: BatchResult) {
    const c = r.counts;
    return r.complete ? `已逾期關閉 ${c.expired} 筆（共 ${c.requested} 筆）。`
      : `部分完成：成功 ${c.expired}、跳過 ${c.skipped}、失敗 ${c.failed}、未處理 ${c.notAttempted}（共 ${c.requested} 筆）。`;
  }
  resultReason(code?: string) { return code ? checkoutMessage({ error: { code } }) : ''; }

  // ---------- writes: one Idempotency-Key per user intent, recoverable after unknown outcomes ----------
  private write(action: string, body: unknown, orderId?: string) {
    const p: Pending = { action, admin: this.admin, key: crypto.randomUUID(), ...(orderId ? { orderId } : {}) };
    try { sessionStorage.setItem(this.storageKey, JSON.stringify(p)); } catch { this.error.set('無法保存請求識別碼，尚未提交。'); return; }
    this.pending.set(p); this.busy.set(true); this.error.set(''); this.notice.set('');
    this.api.write(this.admin, action, body, p.key, orderId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: r => this.completed(p, r),
      error: e => {
        this.busy.set(false);
        if (definiteFailure(e)) {
          this.clearPending(); this.error.set(checkoutMessage(e));
          if (this.view === 'catalog') this.quote.set(null);
          else if (e.status === 409) { this.selected.set(null); this.reload(); }
        } else this.error.set(checkoutMessage(e) + '請按「查詢原請求結果」確認是否已完成，請勿重新提交。');
      },
    });
  }
  private clearPending() { try { sessionStorage.removeItem(this.storageKey); } catch { /* ignore */ } this.pending.set(null); }
  private completed(p: Pending, r: Record<string, unknown>) {
    this.clearPending(); this.busy.set(false); this.selected.set(null); this.quote.set(null);
    const id = String(r['orderId'] ?? p.orderId ?? '');
    this.notice.set(`${p.action === 'redeem' ? '兌換已成立' : this.label(p.action) + '完成'}：訂單 ${r['orderNo'] ? String(r['orderNo']) : '#' + id}` +
      (r['shippingRefundRequired'] ? '。運費現金退款需另行處理，系統未標示為已退款。' : '。'));
    if (p.action === 'redeem' && /^\d+$/.test(id)) { this.router.navigate(['/member/points/mall/orders', id]); return; }
    if (this.view !== 'catalog') this.reload();
  }
  recover() {
    const p = this.pending(); if (!p || this.busy() || this.identityChanged()) return;
    this.busy.set(true); this.error.set('');
    this.api.lookup(p.admin, p.action, p.key).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: r => {
        this.busy.set(false);
        if (r.status === 'committed' && r.result) this.completed(p, r.result);
        else if (r.status === 'not_found') {
          this.clearPending(); this.quote.set(null); this.selected.set(null);
          this.notice.set('原請求未成立，資料未變更。請重新核對後再操作。'); if (this.view !== 'catalog') this.reload();
        } else this.error.set('請求仍在確認中，請稍後再查詢；若持續無法確認請聯絡管理員（請求鍵 ' + p.key + '）。');
      },
      error: e => { this.busy.set(false); this.error.set(checkoutMessage(e)); },
    });
  }
}
