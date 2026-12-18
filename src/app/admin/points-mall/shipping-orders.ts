import { MoneyPipe } from '../../shared/money.pipe';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout } from 'rxjs';
import { PointsService } from '../../services/points';
import { PointsMallShippingApi, ShippingAdminAction, ShippingCapabilities, ShippingLookup, ShippingOrder } from '../../services/points-mall-shipping';

export function taipeiBankInstant(local: string, now = Date.now()): string {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) throw Error('請填寫有效的台北入帳時間');
  const value = new Date(local + ':00+08:00');
  if (!Number.isFinite(value.getTime()) || value.getTime() > now ||
      new Date(value.getTime() + 8 * 3600000).toISOString().slice(0,16) !== local)
    throw Error('入帳時間無效或晚於目前時間');
  return value.toISOString();
}
function safeText(value: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1f\x7f<>]/.test(value))
    throw Error('請核對參考碼或配送單號');
  return value.trim();
}
type Review = { action: ShippingAdminAction; orderId: string; expectedVersion: string;
  amount?: string; bankReceivedAt?: string; reference?: string; carrierCode?: string; trackingNumber?: string };
import { OrderNoPipe } from '../../shared/order-no';
@Component({
  selector: 'app-points-mall-shipping-orders', imports: [MoneyPipe, FormsModule, RouterLink, DatePipe, DecimalPipe, OrderNoPipe],
  styleUrl: '../../points-mall/redemption.css',
  template: `<main class="redeem"><a routerLink="/admin/points-mall">← 點數商城管理</a><h1>點數商城運費與配送核對</h1>
    @if(!canWrite()){<p class="notice" role="status">目前只供核對。核款、出貨及取消交易尚未開放，不會變更付款、庫存或點數。</p>}
    @if(notice()){<p role="status">{{notice()}}</p>}
    @if(unknown()){<p role="alert">結果尚未確認，請保留原請求鍵 {{requestKey()}}，不要重送。</p>}
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (capabilities()?.readEnabled && !identityChanged()) {
      <section><h2>讀取訂單</h2><label>訂單編號<input inputmode="numeric" [disabled]="submitting()||unknown()" [ngModel]="orderId()" (ngModelChange)="changeOrderId($event)" /></label>
        <button type="button" [disabled]="loading() || !validId()" (click)="load()">{{ loading() ? '讀取中…' : '讀取最新訂單' }}</button></section>
    }
    @if (order(); as o) {
      <section aria-label="最新點數訂單"><h2>訂單 {{ o | orderNo }}</h2><p>核對版本 {{ o.version }} · SKU #{{ o.skuId }}</p>
        <p>{{ o.pointsEach | number }} 點 × {{ o.quantity }} 件 = {{ o.pointsSpent | number }} 點；商品現金金額 0 元。</p>
        <p>{{ deliveryLabel(o.deliveryCode) }} · 運費 {{ o.shippingFee | money }} 元 · {{ o.shippingPaymentStatus === 'paid' ? '已核款' : '未核款' }} · {{ statusLabel(o.fulfillmentStatus) }}</p>
        <p>{{ o.destination.recipientName }} · {{ o.destination.phone }}</p>
        @if (o.destination.kind === 'store') { <p>{{ o.destination.storeId }} · {{ o.destination.storeName }} · {{ o.destination.storeAddress }}</p> }
        @else { <p>{{ o.destination.postalCode }} {{ o.destination.county }}{{ o.destination.district }}{{ o.destination.detail }}</p> }
        @if (o.receipt; as r) { <h3>人工核款紀錄</h3><p>入帳 {{ r.bankReceivedAt | date:'yyyy/MM/dd HH:mm':'GMT+8' }}（台北） · {{ r.amount | money }} 元</p>
          <p>參考碼 {{ r.reference }} · 核對人 #{{ r.confirmedBy }}</p> }
        @if (o.cancellation; as c) { <h3>取消紀錄</h3><p>{{ c.reason }} · {{ c.cancelledAt | date:'yyyy/MM/dd HH:mm':'GMT+8' }}（台北）</p>
          <p>恢復可用 {{ c.restoredPoints | number }} 點；原批次已到期 {{ c.expiredPoints | number }} 點，不恢復可用額。</p> }
        @if (o.refundReviewRequired) { <p class="notice">運費已收款，取消後須另行人工核定退款；此畫面不代表已退款。</p> }
      </section>
      @if (o.fulfillmentStatus === 'pending' && o.shippingPaymentStatus === 'unpaid') {
        <section><h2>核款資料草稿</h2><p>只核對運費 {{ o.shippingFee | money }} 元，不產生商品或運費累點。</p>
          <label>銀行入帳時間（台北）<input type="datetime-local" [disabled]="submitting()||unknown()" [ngModel]="bankLocal()" (ngModelChange)="changeBank($event)" /></label>
          <label>入帳參考碼<input maxlength="100" [disabled]="submitting()||unknown()" [ngModel]="reference()" (ngModelChange)="changeReference($event)" /></label>
          <button type="button" (click)="reviewPayment()">核對草稿內容</button>
        </section>
      }
      @if (o.fulfillmentStatus === 'pending' && o.shippingPaymentStatus === 'paid') {
        <section><h2>配送資料草稿</h2><p>配送商固定為下單時的 {{ deliveryLabel(o.deliveryCode) }}。</p>
          <label>配送單號<input maxlength="100" [disabled]="submitting()||unknown()" [ngModel]="trackingNumber()" (ngModelChange)="changeTracking($event)" /></label>
          <button type="button" (click)="reviewShipment()">核對配送草稿</button>
        </section>
      }
      @if (review(); as r) {
        <section aria-label="操作草稿確認"><h2>{{ r.action === 'ship' ? '出貨' : '核款' }}草稿確認</h2><p>訂單 #{{ r.orderId }} · 版本 {{ r.expectedVersion }}</p>
          @if (r.action === 'confirm_payment') { <p>{{ r.amount | money }} 元 · 台北 {{ r.bankReceivedAt | date:'yyyy/MM/dd HH:mm':'GMT+8' }} · {{ r.reference }}</p> }
          @else { <p>{{ deliveryLabel(r.carrierCode!) }} · {{ r.trackingNumber }}</p> }
          <p>這是未儲存草稿，尚未變更訂單；正式提交前須重新核對最新版本。</p><button type="button" [disabled]="!canWrite()||submitting()||unknown()||loading()||lookupBusy()" (click)="submit()">{{canWrite()?'確認並提交操作':'確認操作（尚未開放）'}}</button>
        </section>
      }
    }
    @if (capabilities()?.lookupEnabled && !identityChanged()) {
      <section><h2>查詢原請求結果</h2><p>結果不明時只查原請求，不產生新請求或自動重試。</p>
        <label>原操作<select [disabled]="submitting()||unknown()" [ngModel]="lookupAction()" (ngModelChange)="changeLookupAction($event)"><option value="confirm_payment">人工核款</option><option value="ship">出貨</option></select></label>
        <label>原請求鍵<input maxlength="100" [disabled]="submitting()||unknown()" [ngModel]="requestKey()" (ngModelChange)="changeKey($event)" /></label>
        <button type="button" [disabled]="lookupBusy() || !validKey()" (click)="lookup()">查詢原結果</button>
        @if (lookupResult(); as result) {
          @if (result.status === 'committed') { <p role="status">原請求已確認提交，訂單 #{{ result.result!.orderId }}。這是當時操作結果，最新狀態請重新讀取訂單。</p> }
          @else { <p role="status">尚未查得提交結果，不代表操作已回滾。請保留原請求鍵並人工核對，不要重新提交。</p> }
        }
      </section>
    }
  </main>`,
})
export class PointsMallShippingOrders {
  private api = inject(PointsMallShippingApi); private points = inject(PointsService); private destroy = inject(DestroyRef);
  private generation = 0; private lookupGeneration = 0;
  private pending:{key:string;action:ShippingAdminAction;orderId:string;expectedVersion:string}|null=null;
  submitting=signal(false);unknown=signal(false);notice=signal('');
  canWrite(){return this.api.writes===true&&this.capabilities()?.submissionEnabled===true&&this.capabilities()?.lookupEnabled===true&&!this.identityChanged();}
  capabilities = signal<ShippingCapabilities | null>(null); order = signal<ShippingOrder | null>(null);
  orderId = signal(''); loading = signal(false); error = signal(''); identityChanged = signal(false);
  bankLocal = signal(''); reference = signal(''); trackingNumber = signal(''); review = signal<Review | null>(null);
  lookupAction = signal<ShippingAdminAction>('confirm_payment'); requestKey = signal(''); lookupBusy = signal(false); lookupResult = signal<ShippingLookup | null>(null);
  constructor() { this.points.watchIdentity(() => { if(this.pending)this.unknown.set(true);this.submitting.set(false);this.notice.set('');this.identityChanged.set(true); this.clearOrder(); this.orderId.set('');
    this.clearLookup(); this.requestKey.set(this.pending?.key||''); this.capabilities.set(null); this.error.set('登入身分已變更，請重新進入管理頁。'); }, this.destroy); }
  ngOnInit() { this.api.capabilities().pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: value => {
    if (this.identityChanged()) return; this.capabilities.set(value);
    if (!value.readEnabled) this.error.set('訂單核對尚未開放。');
  }, error: () => this.error.set('暫時無法確認點數商城政策。') }); }
  validId() { return /^[1-9]\d{0,9}$/.test(this.orderId()) && BigInt(this.orderId()) <= 2147483647n; }
  validKey() { return /^[a-zA-Z0-9-]{16,100}$/.test(this.requestKey()); }
  deliveryLabel(code: string) { return this.capabilities()?.delivery.find(d => d.code === code)?.label ?? '未知配送商'; }
  statusLabel(status: string) { return ({ pending: '待出貨', shipped: '已出貨', cancelled: '已取消' } as Record<string,string>)[status] ?? '狀態未確認'; }
  private clearOrder() { this.generation++; this.order.set(null); this.loading.set(false); this.bankLocal.set(''); this.reference.set(''); this.trackingNumber.set(''); this.review.set(null); }
  private clearLookup() { this.lookupGeneration++; this.lookupResult.set(null); this.lookupBusy.set(false); }
  changeOrderId(value: string) { if(this.submitting()||this.unknown())return;this.orderId.set(value); this.clearOrder(); this.error.set(''); }
  changeBank(value: string) { if(this.submitting()||this.unknown())return;this.bankLocal.set(value); this.review.set(null); }
  changeReference(value: string) { if(this.submitting()||this.unknown())return;this.reference.set(value); this.review.set(null); }
  changeTracking(value: string) { if(this.submitting()||this.unknown())return;this.trackingNumber.set(value); this.review.set(null); }
  changeLookupAction(value: ShippingAdminAction) { if(this.submitting()||this.unknown())return;this.lookupAction.set(value); this.clearLookup(); }
  changeKey(value: string) { if(this.submitting()||this.unknown())return;this.requestKey.set(value); this.clearLookup(); }
  load() {
    if (this.submitting()||this.unknown()||!this.capabilities()?.readEnabled || this.identityChanged() || !this.validId() || this.loading()) return;
    this.clearOrder(); this.error.set(''); const generation = this.generation; this.loading.set(true);
    this.api.adminOrder(this.orderId()).pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: value => {
      if (generation === this.generation) { this.order.set(value); this.loading.set(false); }
    }, error: () => { if (generation === this.generation) { this.loading.set(false); this.error.set('無法取得一致的最新訂單，請稍後重查；沒有變更資料。'); } } });
  }
  reviewPayment() {
    if(this.submitting()||this.unknown())return;
    const order = this.order(); this.review.set(null); this.error.set('');
    if (!order || order.fulfillmentStatus !== 'pending' || order.shippingPaymentStatus !== 'unpaid' || this.identityChanged()) return;
    try { this.review.set({ action: 'confirm_payment', orderId: order.orderId, expectedVersion: order.version,
      amount: order.shippingFee, bankReceivedAt: taipeiBankInstant(this.bankLocal()), reference: safeText(this.reference(),100) }); }
    catch (error) { this.error.set(error instanceof Error ? error.message : '請檢查核款草稿'); }
  }
  reviewShipment() {
    if(this.submitting()||this.unknown())return;
    const order = this.order(); this.review.set(null); this.error.set('');
    if (!order || order.fulfillmentStatus !== 'pending' || order.shippingPaymentStatus !== 'paid' || !order.receipt || this.identityChanged()) return;
    try { this.review.set({ action: 'ship', orderId: order.orderId, expectedVersion: order.version,
      carrierCode: order.deliveryCode, trackingNumber: safeText(this.trackingNumber(),100) }); }
    catch { this.error.set('請填寫有效的配送單號'); }
  }
  lookup() {
    if (this.submitting()||!this.capabilities()?.lookupEnabled || this.identityChanged() || !this.validKey() || this.lookupBusy()) return;
    this.clearLookup(); this.error.set(''); const generation = this.lookupGeneration; this.lookupBusy.set(true);
    this.api.adminLookup(this.lookupAction(), this.requestKey()).pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: value => {
      if (generation === this.lookupGeneration) { this.lookupBusy.set(false);
        if(this.pending&&value.status==='committed'&&(value.result?.orderId!==this.pending.orderId||value.result?.version!==String(BigInt(this.pending.expectedVersion)+1n))){this.error.set('原請求回覆不符，請保留現場，不要重送。');return;}
        this.lookupResult.set(value);
        if(this.pending&&value.status==='committed'){this.pending=null;this.unknown.set(false);this.clearOrder();this.notice.set('原操作已確認提交，請讀取最新訂單後再操作；沒有重送交易。');}
      }
    }, error: () => { if (generation === this.lookupGeneration) { this.lookupBusy.set(false); this.error.set('無法確認原請求結果，請保留原請求鍵；不要重新提交。'); } } });
  }
  submit(){const r=this.review(),o=this.order();if(!this.canWrite()||this.submitting()||this.unknown()||this.loading()||this.lookupBusy()||!r||!o||r.orderId!==o.orderId||r.expectedVersion!==o.version)return;
    const {action,orderId,...body}=structuredClone(r),key=crypto.randomUUID();
    this.pending={key,action,orderId,expectedVersion:r.expectedVersion};this.lookupAction.set(action);this.requestKey.set(key);this.lookupResult.set(null);this.submitting.set(true);this.error.set('');this.notice.set('');
    this.api.adminCommand(action,orderId,body,key).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({
      next:()=>{this.submitting.set(false);if(this.identityChanged())return;this.pending=null;this.clearOrder();this.notice.set('操作已提交，請讀取最新訂單核對；不要重複提交。');},
      error:e=>{this.submitting.set(false);this.unknown.set(e.status==null||e.status===0||e.status>=500||e.error?.outcome==='unknown');
        this.error.set(this.unknown()?'操作結果不明，只能查詢原請求，請勿重送。':'操作未完成，請讀取最新訂單後重新核對草稿。');
        if(!this.unknown()){this.pending=null;this.clearOrder();}
      }
    });
  }
}
