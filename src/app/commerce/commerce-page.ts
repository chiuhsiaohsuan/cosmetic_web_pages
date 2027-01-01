import { HELP, HelpTip } from '../shared/help-tip';
import { OrderReviews } from './order-reviews';
import { OrderExchange } from './order-exchange';
import { BuyAgain } from '../orders/buy-again';
import { RefundRequestDialog } from './refund-request';
import { contactOf } from '../shared/member-contact';
import { OrderShipping } from './order-shipping';
import { PayNumber } from './pay-number';
import { MoneyPipe } from '../shared/money.pipe';
import { Component, ElementRef, Injector, effect, inject, signal, computed, viewChild } from '@angular/core';
import { MemberPageHeader } from '../member/member-page-header';
import { ProductContent, ProductFacts } from '../shared/product-content-v2';
import { CatalogApi } from '../catalog/catalog-api';
import { ORDER_CATEGORIES, categoryFor } from '../orders/order-category';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { DatePipe, DecimalPipe, DOCUMENT, NgTemplateOutlet } from '@angular/common';
import { focusField } from '../shared/form-guard';
import { RouterLink } from '@angular/router';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { AuthService } from '../services/auth';
import { ServiceCartStore } from './service-cart';
import { SkuCartStore } from '../catalog/sku-cart';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { cancelMallParts, mallCancelLeft, submitMallShipping } from './payment-group-mall';
import { StoredValueApi, storedValuePayLabel } from '../services/stored-value';
import { StoredValueOffer } from './stored-value-offer';
import { EcpayPaymentApi, EcpayPayment, EcpayMethod, EcpayOutcome, ECPAY_ACTION, ONLINE_NOTICE, isEcpayMethod } from '../services/ecpay-payment';

import { OrderNoPipe, orderRefs } from '../shared/order-no';
export function taipeiInputToUtc(input: string): string {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(input)) throw Error('請輸入台北日期與時間');
  const date = new Date(input + (input.length===16?':00':'') + '+08:00');
  if (!Number.isFinite(date.getTime()) || new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, input.length) !== input) throw Error('日期不正確');
  return date.toISOString();
}
export { ONLINE_NOTICE };
export function paymentDeadlineForDisplay(exclusiveUtc: unknown): string | null {
  if(typeof exclusiveUtc!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(exclusiveUtc))return null;
  const instant=new Date(exclusiveUtc);
  if(!Number.isFinite(instant.getTime())||instant.toISOString()!==exclusiveUtc)return null;
  return instant.toISOString();
}
@Component({
  selector: 'app-commerce-page', imports: [HelpTip, OrderNoPipe, MoneyPipe, FormsModule, RouterLink, DatePipe, DecimalPipe, NgTemplateOutlet, MemberPageHeader, ProductContent, ProductFacts, OrderShipping, PayNumber, OrderReviews, OrderExchange, BuyAgain, RefundRequestDialog, StoredValueOffer],
  templateUrl: './commerce-page.html', styleUrls: ['../orders/orders.css','./commerce-page.css','./service-storefront.css'],
})
export class CommercePage {
  readonly help = HELP;
  private document = inject(DOCUMENT);
  browseServices(){this.document.querySelector('#commerce-services-panel')?.scrollIntoView({behavior:'smooth',block:'start'});}
  readonly orderCategories = [...ORDER_CATEGORIES.slice(0,2),{id:'services',label:'療程'},...ORDER_CATEGORIES.slice(2)];
  memberOrderCategory(o:any):string {
    if(o.refund_state && o.refund_state !== 'none')return 'after_sales';
    if(o.order_status==='已取消'||o.order_status==='已完成')return categoryFor(o);
    if(o.kind==='service' && o.payment_status==='已付款')return 'services';
    return categoryFor(o);
  }
  canBookService(o:any):boolean {
    return o.kind==='service' && o.payment_status==='已付款' && o.order_status==='已成立' && (!o.refund_state||o.refund_state==='none');
  }
  orderCategory = signal('all');
  orderSearch = signal('');
  filteredMemberOrders = computed(() => this.orders().filter(o => {
    const matches = this.orderCategory() === 'all' || this.memberOrderCategory(o) === this.orderCategory();
    const q = this.orderSearch().trim().replace(/^#/,'').toUpperCase();
    return matches && (!q || String(o.order_no ?? '').includes(q) || String(o.order_id) === q);
  }));
  private router = inject(Router);
  catalogMode() { return /^\/services(?:\/[^/]+)?$/.test(this.router.url.split(/[?#]/)[0]); }
  serviceDetailMode() { return /^\/services\/[^/]+$/.test(this.router.url.split(/[?#]/)[0]); }
  serviceReturnUrl(){const path=this.router.url.split(/[?#]/)[0];return /^\/services\/[1-9]\d{0,19}$/.test(path)?path:'/services';}
  selectedService(){const id=this.serviceReturnUrl().split('/')[2];return this.services().find(s=>String(s.id)===id&&s.status==='active')||null;}
  adminTab = signal<'orders'|'appointments'|'services'|'refunds'|'settings'|'notifications'>('orders');
  readonly adminTabs = [
    {key:'orders',label:'訂單與核款'}, {key:'appointments',label:'療程預約'}, {key:'refunds',label:'退款審核'},
    {key:'services',label:'療程商品'}, {key:'settings',label:'配送設定'}, {key:'notifications',label:'通知紀錄'},
  ] as const;
  readonly paymentDeadlineForDisplay=paymentDeadlineForDisplay;
  private http = inject(HttpClient);
  auth = inject(AuthService);
  readonly base = environment.apiUrl + '/commerce';
  busy = signal(false); error = signal(''); notice = signal(''); unknown = signal(false);
  private catalogApi = inject(CatalogApi);
  /** Treatment images (main and introduction) through the public catalogue asset URL. */
  img(value: string | null) { return this.catalogApi.image(value); }
  images(service: { mediaUrls?: string[] }) { return (service.mediaUrls ?? []).map((u) => this.catalogApi.image(u)); }
  capabilities = signal<any>(null); services = signal<any[]>([]); orders = signal<any[]>([]); refunds = signal<any[]>([]); notifications = signal<any[]>([]);
  selected = signal<any>(null); quote = signal<any>(null);
  /** Treatments are bought from the cart (own checkout there); the detail page only adds them. */
  serviceCart = inject(ServiceCartStore);
  private skuCart = inject(SkuCartStore);
  /** Same number as the navbar cart icon: goods, treatments and points items. */
  readonly cartCount = this.skuCart.badgeCount;
  serviceAdded = signal(false);
  /** 包堂: the plan chosen on the treatment page ('' = 單堂). */
  planChoice = signal('');
  plansOf(s: any): any[] { return (s?.packages ?? []).filter((p: any) => p.status !== 'inactive'); }
  chosenPlan(s: any) { const id = this.planChoice(); return this.plansOf(s).find((p) => String(p.id) === id) ?? null; }
  unitPrice(s: any) { return Number(s.member_price || s.price); }
  planPrice(p: any) { return Number(p.member_price || p.price); }
  /** 每堂均價 (rounded) and what the plan saves against buying the sessions one by one. */
  planAverage(p: any) { return Math.round(this.planPrice(p) / p.sessions); }
  planSaving(s: any, p: any) { return Math.max(0, this.unitPrice(s) * p.sessions - this.planPrice(p)); }
  choosePlan(id: string) { this.planChoice.set(id); this.serviceAdded.set(false); }
  inCart(s: any) { const p = this.chosenPlan(s); return this.serviceCart.hasPlan(String(s.id), p ? String(p.id) : null); }
  private serviceItem(s: any) {
    const p = this.chosenPlan(s);
    if (p) return { serviceId: String(s.id), name: s.name + '（' + p.sessions + ' 堂' + (p.bonus_sessions ? '＋加贈 ' + p.bonus_sessions + ' 堂' : '') + '）', price: Number(p.price), memberPrice: p.member_price ? Number(p.member_price) : null, imageUrl: s.imageUrl ?? null, packageId: String(p.id), sessions: Number(p.sessions) + Number(p.bonus_sessions || 0) };
    return { serviceId: String(s.id), name: s.name, price: Number(s.price), memberPrice: s.member_price ? Number(s.member_price) : null, imageUrl: s.imageUrl ?? null };
  }
  addService(s: any) { if (this.serviceCart.add(this.serviceItem(s))) this.serviceAdded.set(true); }
  buyNow(s: any) { if (this.serviceCart.add(this.serviceItem(s))) void this.router.navigate(['/cart'], { fragment: 'cart-treatments' }); }
  name = ''; phone = ''; email = ''; amount = ''; payerName = ''; accountLast5 = '';
  bankReceivedAt = ''; appointmentStart = ''; appointmentEnd = ''; refundReference = ''; cancelReason = ''; paymentRejectReason = '';
  serviceForm = { name: '', description: '', code: '', categoryId: '', mainAssetId: '', price: '', memberPrice: '' };
  familyId = ''; familyVersion = '';
  private pendingKey: string | null = null;
  user() { return this.auth.getUser(); }
  admin() { return this.user()?.role === 'admin' && !this.catalogMode(); }
  /** 訪客結帳 buyer: the account is named 訪客, so the transfer form starts from the order's recipient name instead. */
  guest() { return this.user()?.role === 'guest'; }
  private route = inject(ActivatedRoute);
  async ngOnInit() {
    if(!this.user())try{await firstValueFrom(this.auth.restoreSession());}catch{}
    if(!this.admin()){const me=contactOf(this.user());this.name||=me.name;this.phone||=me.phone;this.email||=me.email;if(!this.guest())this.payerName||=me.name;}
    await this.load();
    // Right after checkout (/orders?orderId=…&created=1[&group=…]) open that order so the payment details are in view.
    const q=this.route.snapshot?.queryParamMap, id=q?.get('orderId');
    if(id&&/^[1-9][0-9]*$/.test(id)&&!this.catalogMode()&&!this.admin()&&await this.onlineReturn(id,q?.get('pay')??null,q?.get('payment')??null))return;
    if(!id&&q?.get('payment')==='error'&&!this.admin())this.notice.set(ONLINE_NOTICE.error);
    if(id&&/^[1-9][0-9]*$/.test(id)&&!this.catalogMode()&&!this.admin()){await this.detail(id);if(q?.get('created'))this.notice.set(q.get('guest')==='sent'?'訂單已建立。確認信（含匯款資訊與訂單查詢連結）已寄到您填寫的 Email，完成匯款後請在下方回報。':q.get('guest')==='failed'?'訂單 #'+id+' 已建立，但確認信未能寄出。請記下訂單編號，依下方資訊匯款並回報；如需協助請聯絡客服。':q.get('group')?'訂單已建立。請依下方「合併匯款」金額一次匯款並回報。':'訂單已建立，請依下方資訊匯款並回報。');}
  }
  async load() {
    if (this.busy()) return; this.busy.set(true); this.error.set('');
    try {
      const cap = await firstValueFrom(this.http.get<any>(this.base + '/capabilities')); this.capabilities.set(cap);
      // 綠界金流: the online methods are read only when the API says online payment is open.
      if (cap.onlinePayment === true && !this.admin() && !this.catalogMode()) void this.ecpay.load();
      if (!cap.enabled) return;
      this.services.set((await firstValueFrom(this.http.get<any>(this.base + '/services'))).items);
      if (this.user() && !this.catalogMode()) {
        this.orders.set((await firstValueFrom(this.http.get<any>(this.base + '/orders'))).items);
        this.loadStoredValue();
        if (this.admin()) {
          this.services.set((await firstValueFrom(this.http.get<any>(this.base + '/admin/services'))).items);
          this.refunds.set((await firstValueFrom(this.http.get<any>(this.base + '/admin/refunds'))).items);
          this.notifications.set((await firstValueFrom(this.http.get<any>(this.base + '/admin/notifications'))).items);
        }
      }
    } catch (e) { this.showError(e); } finally { this.busy.set(false); }
  }
  /** Members see the order detail in a pop-up (the list can be long); admins keep it in the page. */
  private orderDialog = viewChild<ElementRef<HTMLDialogElement>>('orderDialog');
  private showDialog = effect(() => {
    const el = this.orderDialog()?.nativeElement;
    if (el && this.selected() && !this.admin() && !el.open) { if (typeof el.showModal === 'function') el.showModal(); else el.setAttribute('open', ''); }
  });
  /** 申請退款 opens in its own window over the order detail. */
  readonly refundOpen = signal(false);
  openRefund() { this.error.set(''); this.refundOpen.set(true); }
  closeRefund() { this.refundOpen.set(false); this.error.set(''); }
  dialogClosed() { if (this.selected() && !this.admin()) this.closeDetail(); }
  backdropClick(e: MouseEvent) { if (e.target === e.currentTarget && !this.admin()) this.closeDetail(); }
  /** 查看 / 收合訂單明細. */
  toggleDetail(id: string) { if (String(this.selected()?.order?.order_id) === String(id)) this.closeDetail(); else void this.detail(id); }
  closeDetail() { const id = this.selected()?.order?.order_id; this.refundOpen.set(false); this.selected.set(null); this.online.set([]);
    if (id) setTimeout(() => this.document.querySelector<HTMLButtonElement>('#order-card-' + id + ' .order-footer button')?.focus({ preventScroll: false }), 0); }
  /** 滿額優惠 recorded with the order (in every line's snapshot); its discount is already in 商品金額. */
  orderPromotion(d: any): { name: string; discount: string; freeShipping: boolean } | null {
    for (const i of d?.items ?? []) {
      let snap = i.product_snapshot;
      try { if (typeof snap === 'string') snap = JSON.parse(snap); } catch { snap = null; }
      if (snap?.orderPromotion?.name) return snap.orderPromotion;
    }
    return null;
  }
  /** 滿額贈 (075): the gift packed with the order, from the order's snapshot. */
  orderGift(d: any): { giftName: string; quantity: number } | null {
    for (const i of d?.items ?? []) {
      let snap = i.product_snapshot;
      try { if (typeof snap === 'string') snap = JSON.parse(snap); } catch { snap = null; }
      if (snap?.orderGift?.giftName) return snap.orderGift;
    }
    return null;
  }
  refundStatusLabel(status: string) { return ({ requested: '審核中', approved: '已核准', rejected: '未核准' } as Record<string, string>)[status] ?? status; }
  refundLabel(state: string) { return ({ none: '無', requested: '退款申請審核中', processing: '退款處理中', partial: '已部分退款', full: '已全額退款' } as Record<string, string>)[state] ?? state; }
  // ---------- 綠界金流 (online payment of an unpaid order) ----------
  readonly ecpay = inject(EcpayPaymentApi);
  readonly ecpayAction = ECPAY_ACTION;
  /** The open order's online payments (newest first). */
  readonly online = signal<EcpayPayment[]>([]);
  private loadOnline(id: string) {
    this.online.set([]);
    if (this.admin() || this.capabilities()?.onlinePayment !== true) return;
    this.ecpay.forOrder(id).then((items) => { if (String(this.selected()?.order?.order_id) === String(id)) this.online.set(items); }).catch(() => this.online.set([]));
  }
  /** An ATM account or 超商代碼 still waiting to be paid. */
  pendingNumber(): EcpayPayment | null {
    return this.online().find((p) => p.status === 'awaiting_payment' && (!p.expireAt || Date.parse(p.expireAt) > Date.now())) ?? null;
  }
  /** Online payments worth listing: paid, or a number taken. */
  onlineRecords() { return this.online().filter((p) => p.status === 'paid' || p.status === 'awaiting_payment'); }
  canPayOnline(d: any): boolean {
    return !this.admin() && !!this.ecpay.methods().length && d.order.payment_status === '未付款' && d.order.order_status === '待付款' && !this.pendingNumber();
  }
  payLabel(o: any): string { return storedValuePayLabel(o?.stored_value, o?.payment_method === 'cash_on_delivery' ? '超商取貨付款' : o?.online_payment?.methodName || '銀行匯款'); }
  // ---------- 儲值金 (091) ----------
  private storedValue = inject(StoredValueApi);
  /** The member's balance (null: none, not a member, or before 091). */
  readonly svBalance = signal<number | null>(null);
  useSv = true;
  private loadStoredValue() {
    if (this.admin() || !this.user() || this.guest()) { this.svBalance.set(null); return; }
    this.storedValue.view().then((v) => this.svBalance.set(v.available && (v.total ?? 0) > 0 ? v.total! : null)).catch(() => this.svBalance.set(null));
  }
  /** What is left to pay for the order (its total less what the balance paid). */
  due(d: any): number { return d?.stored_value ? Number(d.stored_value.due) : Number(d?.order?.total_amount ?? 0); }
  canUseStoredValue(d: any): boolean {
    return !this.admin() && !!this.svBalance() && d?.order?.kind === 'service' && !d.stored_value && !d.payment_group && d.order.payment_status === '未付款' && d.order.order_status === '待付款' && !this.pendingNumber();
  }
  async useStoredValue(orderId: string) {
    if (this.busy() || this.unknown()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try {
      const r = await this.storedValue.useForOrder(String(orderId));
      this.busy.set(false);
      await this.load(); await this.detail(String(orderId));
      this.notice.set(r.paid ? '已使用儲值金 NT$ ' + r.used.toLocaleString('en-US') + ' 付款，訂單已成立，可以前往預約。' : '已使用儲值金折抵 NT$ ' + r.used.toLocaleString('en-US') + '，尚需付款 NT$ ' + r.due.toLocaleString('en-US') + '。');
    } catch (e) { this.busy.set(false); this.showError(e); }
  }
  /** Leave for ECPay's payment page (信用卡) or to take an ATM account / 超商代碼. */
  async payOnline(orderId: string, method: EcpayMethod) {
    if (this.busy() || this.unknown()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('正在前往付款頁面…');
    try { await this.ecpay.start(String(orderId), method, (why) => this.backFromPayment(String(orderId), why)); }
    catch (e) { this.notice.set(''); this.showError(e); this.busy.set(false); }
  }
  /** Back from ECPay with 上一頁, or the browser never left: unlock the buttons and show the order as it is now. */
  private async backFromPayment(orderId: string, why: 'back' | 'stalled') {
    this.busy.set(false);
    this.notice.set(why === 'stalled' ? '尚未前往付款頁面，請再按一次付款；若仍無法開啟，請改用瀏覽器（Safari / Chrome）開啟本網站。' : '');
    await this.load(); await this.detail(orderId);
  }
  /**
   * Right after checkout with an online method (?pay=…) go on to ECPay; back from ECPay (?payment=…) say how it went
   * (asking ECPay once when the result is not known yet). Returns true when nothing else is to be done (leaving for
   * ECPay, or the outcome is shown); false to open the order as usual (e.g. ECPay could not be started).
   */
  private async onlineReturn(id: string, pay: string | null, outcome: string | null): Promise<boolean> {
    if (pay || outcome) void this.router.navigate([], { relativeTo: this.route, queryParams: { orderId: id }, replaceUrl: true });
    if (pay && isEcpayMethod(pay) && this.capabilities()?.onlinePayment === true) {
      await this.ecpay.load();
      if (this.ecpay.methods().some((m) => m.code === pay)) {
        await this.payOnline(id, pay);
        if (!this.error()) return true;
        const message = this.error(); await this.detail(id); this.error.set(message); return true;
      }
    }
    if (!outcome || !(outcome in ONLINE_NOTICE)) return false;
    let result = outcome as EcpayOutcome;
    if (result === 'pending') {
      try { const r = await this.ecpay.refresh(id); result = r.status === 'paid' ? 'paid' : r.status === 'awaiting_payment' ? 'issued' : 'pending'; } catch { /* keep pending */ }
    }
    await this.load();
    await this.detail(id);
    this.notice.set(ONLINE_NOTICE[result]);
    return true;
  }
  async detail(id: string) { this.error.set('');try { const r = await firstValueFrom(this.http.get<any>(this.base + '/orders/' + encodeURIComponent(id)));this.selected.set(r);if(this.guest())this.payerName||=String(r?.order?.receiver_name||'').trim();this.loadOnline(id);this.amount = String(Math.round(Number(r.payment_group ? r.payment_group.total : this.due(r)))); } catch (e) { this.showError(e); } }
  async getQuote(id: string) { this.error.set('');try { this.quote.set(await firstValueFrom(this.http.post<any>(this.base + '/services/' + encodeURIComponent(id) + '/quote', {})));setTimeout(()=>this.document.getElementById('service-quote')?.scrollIntoView({behavior:'smooth',block:'start'}),0); } catch (e) { this.showError(e); } }
  async mutate(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST') {
    if (this.busy() || this.unknown()) return; this.busy.set(true); this.error.set('');this.notice.set('');
    let succeeded=false;
    // Keep the key on unknown; never automatically resubmit or manufacture a new one.
    this.pendingKey ||= crypto.randomUUID();
    try {
      const response = await firstValueFrom(this.http.request<any>(method, this.base + path, { body, headers: { 'Idempotency-Key': this.pendingKey } }));
      succeeded=true;
      this.pendingKey = null; this.notice.set('操作已完成，請重新核對資料。'); this.selected.set(null); this.quote.set(null);return response;
    } catch (e) {
      if (!(e instanceof HttpErrorResponse) || e.status === 0 || e.status >= 500 || e.error?.outcome === 'unknown') { this.unknown.set(true);this.error.set('操作結果尚未確認。請停止操作並保留請求鍵：' + this.pendingKey); }
      else { this.pendingKey = null;this.showError(e); }
    } finally { this.busy.set(false);if (succeeded&&!this.unknown()) await this.load(); }
  }
  async buy() { const q = this.quote();if(q)await this.mutate('/service-orders', { quoteToken: q.quoteToken, name: this.name, phone: this.phone, email: this.email, ...(this.useSv && this.svBalance() ? { useStoredValue: true } : {}) }); }
  /** 合併匯款: one report for every order in the group (amount = group total). */
  transferredAt = '';
  // Only needed for a combined report that includes a redemption; resolved lazily so the page does not start the points service.
  private injector = inject(Injector);
  mallParts(g: any): { orderId: string; amount: string }[] { return (g?.parts ?? []).filter((p: any) => p.kind === 'points_shipping'); }
  async reportGroup(groupId: string) {
    const parts = this.mallParts(this.selected()?.payment_group);
    let transferredAt = '';
    if (parts.length) {
      const d = new Date(this.transferredAt + ':00+08:00');
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(this.transferredAt) || !Number.isFinite(d.getTime()) || d.getTime() > Date.now()) { this.error.set('請填寫正確的匯款時間（台北時間）。'); return; }
      transferredAt = d.toISOString();
    }
    const last5 = this.accountLast5;
    const r = await this.mutate('/payment-groups/' + encodeURIComponent(groupId) + '/payment', { amount: this.amount, payerName: this.payerName, accountLast5: last5 });
    // The shipping part of a points-mall redemption is reported through the mall checkout with the same transfer.
    const mall = (r as { mallSubmits?: { orderId: string; amount: string }[] } | undefined)?.mallSubmits ?? [];
    if (!mall.length) return;
    try { await submitMallShipping(this.injector.get(PointsMallCheckoutApi), mall, { transferredAt, accountLast5: last5 }); this.notice.set('合併匯款已回報，包含點數兌換的運費。'); }
    catch { this.error.set('一般訂單已回報；點數兌換運費的回報未完成，請到「點數商城 › 我的兌換訂單」以同一筆匯款資料回報，或稍後重試。'); }
  }
  otherOrders(g: { orderIds: string[] }, id: string | number) { return orderRefs(g, 'orderIds', id).join('、'); }
  async report(id: string) { await this.mutate('/orders/' + id + '/payment', { amount: this.amount, payerName: this.payerName, accountLast5: this.accountLast5 }); }
  async confirm(id: string) {
    if(this.busy()||this.unknown())return;
    this.error.set('');this.notice.set('');
    try {
      const order=this.selected()?.order,bankReceivedAt=taipeiInputToUtc(this.bankReceivedAt);
      if(!order||String(order.order_id)!==String(id))throw Error('請先載入此訂單明細，再確認入帳時間。');
      const created=Date.parse(order.created_at),due=Date.parse(order.payment_due_at),received=Date.parse(bankReceivedAt);
      if(!Number.isFinite(created)||!Number.isFinite(due)||created>=due)throw Error('訂單時間資料尚未確認，請先重新載入明細。');
      if(received<created)throw Error('銀行入帳時間不可早於訂單建立時間。');
      if(received>=due)throw Error('銀行入帳時間已超過本單付款期限。請核對實際入帳時間，不能使用後台核帳時間代替。');
      if(received>Date.now())throw Error('銀行入帳時間不可晚於目前時間。');
      await this.mutate('/admin/orders/' + id + '/confirm-payment', { bankReceivedAt });
    } catch (e) { this.showError(e); }
  }
  async rejectPayment(id: string) { await this.mutate('/admin/orders/' + id + '/reject-payment', { reason: this.paymentRejectReason }); }
  async cancel(id: string) {
    const reason = this.cancelReason;
    const r = await this.mutate('/orders/' + id + '/cancel', { reason });
    if (!r?.groupId) return;
    // 合併付款: the whole group was cancelled; its redemptions are cancelled through the points mall.
    const left = r.mallCancels?.length ? await cancelMallParts(this.injector.get(PointsMallCheckoutApi), r.mallCancels, reason) : [];
    if (left.length) this.error.set(mallCancelLeft(left, r));
    this.notice.set(`合併付款 #${r.groupId} 的訂單 ${[...orderRefs(r, 'cancelledOrderIds'), ...(r.mallOrderIds ? orderRefs(r, 'mallOrderIds') : (r.mallCancels ?? []).map((x: string) => '#' + x))].join('、')} 已取消。`);
  }
  async lookup() {if(!this.pendingKey||this.busy())return;this.busy.set(true);try{const result=await firstValueFrom(this.http.get<any>(this.base+'/requests/'+this.pendingKey));if(result.status==='committed'){this.unknown.set(false);this.pendingKey=null;this.error.set('');this.notice.set('已查到原請求提交紀錄；未重送交易。');}else this.error.set('原請求尚無可確認的提交紀錄，請保留現場，不要重送。');}catch(e){this.showError(e);}finally{this.busy.set(false);if(!this.unknown())await this.load();}}
  canRequestRefund(detail: any) {
    const order=detail.order;
    const shippingRemaining=Number(order.shipping_paid)-Number(order.refunded_shipping);
    return detail.order.payment_status==='已付款'&&detail.order.order_status!=='已取消'&&
      (['none','partial'].includes(detail.order.refund_state)||
        detail.order.refund_state==='full'&&Number.isSafeInteger(shippingRemaining)&&shippingRemaining>0)&&
      !(detail.refunds||[]).some((refund:any)=>refund.status==='requested')&&
      // 包堂: only the sessions not used yet can be refunded.
      !(detail.sessions?.total>1&&(detail.sessions.used>=detail.sessions.total||!(Number(detail.sessions.unusedValue)>0)));
  }
  /** Paid by credit card: a refund goes back to the card, so no bank account is asked for. */
  paidByCard(order: any): boolean {
    const id = String(order?.order_id), row = this.orders().find((o) => String(o.order_id ?? o.id) === id);
    return this.online().some((p) => p.status === 'paid' && p.method === 'Credit')
      || (row?.online_payment?.status === 'paid' && row.online_payment.method === 'Credit');
  }
  async requestRefund(detail: any, body: Record<string, unknown>) {
    await this.mutate('/orders/' + detail.order.order_id + '/refunds', body);
  }
  /** Shows the message and takes the admin to the field to fill. */
  private needField(id: string, message: string) {
    this.error.set(message);
    const el = this.document.getElementById(id);
    if (el) focusField(el);
  }
  async decide(id: string, approved: boolean) {
    if (approved && !this.refundReference.trim()) { this.needField('refund-reference', '請填寫實際退款憑證或參考號碼。'); return; }
    await this.mutate('/admin/refunds/' + id + '/decision', { approved, ...(approved ? { refundReference: this.refundReference } : {}) }); }
  async appointment(order: any, cancel = false) {
    if (!cancel && !this.appointmentStart) { this.needField('appointment-start', '請填寫預約開始時間。'); return; }
    if (!cancel && !this.appointmentEnd) { this.needField('appointment-end', '請填寫預約結束時間。'); return; }
    try { await this.mutate('/admin/orders/' + order.order_id + '/appointment', { expectedVersion: order.appointment_version || null, ...(cancel ? { cancel: true } : { startsAt: taipeiInputToUtc(this.appointmentStart), endsAt: taipeiInputToUtc(this.appointmentEnd) }) }); } catch (e) { this.showError(e); }
  }
  async complete(order: any) { await this.mutate((this.admin() && order.kind === 'service' ? '/admin/orders/' : '/orders/') + order.order_id + (order.kind === 'service' ? '/complete-service' : '/complete'), {}); }
  /** 包堂加贈 (087): 後台 records that the plan's gift was handed over. */
  async giftGiven(order: any) { const id = String(order.order_id); if (await this.mutate('/admin/orders/' + encodeURIComponent(id) + '/gift-given', {})) await this.detail(id); }
  async createService() { await this.mutate('/admin/services', { ...this.serviceForm, memberPrice: this.serviceForm.memberPrice || null }); }
  async setServiceStatus(service: any) { await this.mutate('/admin/services/' + service.id + '/status', { expectedVersion: service.sku_version, status: service.status === 'active' ? 'inactive' : 'active' }, 'PATCH'); }
  async approveDelivery() { if (!/^[1-9]\d*$/.test(this.familyId) || !/^[1-9]\d*$/.test(this.familyVersion)) { this.error.set('請輸入有效主檔 ID 與版本');return; }await this.mutate('/admin/families/' + this.familyId + '/delivery', { expectedVersion: this.familyVersion }); }
  private showError(e: unknown) { this.error.set(e instanceof HttpErrorResponse ? e.error?.message || '資料載入失敗，請停止操作並核對連線。' : e instanceof Error ? e.message : '操作失敗'); }
}
