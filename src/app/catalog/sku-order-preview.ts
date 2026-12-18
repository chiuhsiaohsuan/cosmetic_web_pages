import { AuthService } from '../services/auth';
import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { SkuCartStore, QuoteRecipient } from './sku-cart';
import { BUSINESS_DEMO } from '../shared/business-divisions';
import { environment } from '../../enviroments/enviroment';
import { MallCartStore } from '../points-mall/mall-cart';
import { ServiceCartStore } from '../commerce/service-cart';
import { GuestCheckoutService } from '../services/guest-checkout';
import { EcpayPaymentApi, ECPAY_ACTION, isEcpayMethod } from '../services/ecpay-payment';
import { OrderNoPipe } from '../shared/order-no';
/** One line under each way to pay at checkout. */
const PAY_NOTE: Record<string, string> = {
  bank_transfer: '下單後匯款並回報，確認收款後出貨',
  Credit: '線上刷卡，付款完成後自動確認',
  ATM: '取得專屬帳號，在期限內轉帳即可',
  CVS: '取得繳費代碼，到超商櫃檯或機台繳費',
  cash_on_delivery: '取件時在超商門市付款',
};
@Component({
  selector: 'app-sku-order-preview',
  imports: [OrderNoPipe, FormsModule, DecimalPipe, RouterLink],
  template: `
    @if (enabled()) {
      <section class="order-preview">
        <h3>{{ demo ? 'D2-D 訂單模擬' : '付款與聯絡資料' }}</h3>
        @if (demo) {
          <p>模擬資料 / 非真實交易。僅示範銀行轉帳待付款，不會核款或發訊息。</p>
        }
        @if (!result() && !pending()) {
          <label
            >聯絡 Email<input type="email" aria-label="訂單聯絡 Email" [(ngModel)]="email" required
          /></label>
          @if (email && !validEmail()) { <p role="alert">請填寫有效的聯絡 Email。</p> }
          @if (guest.isGuest()) { <p class="field-hint">訂單確認信、匯款資訊與訂單查詢連結會寄到這個 Email，請確認正確。</p> }
          <fieldset class="pay-options">
            <legend>付款方式</legend>
            @for (o of options(); track o.value) {
              <label class="pay-option" [class.on]="paymentMethod === o.value">
                <input type="radio" name="paymentMethod" [value]="o.value" [checked]="paymentMethod === o.value" (change)="choose(o.value)" />
                <span class="pay-text"><strong>{{ o.label }}</strong><small>{{ o.note }}</small></span>
              </label>
            }
          </fieldset>
          @if (paymentMethod === 'cash_on_delivery') { <p class="field-hint">取件時在超商門市付款，包裹逾期未取會退回，訂單將自動取消。</p> }
          @else if (codReason(); as why) { <p class="field-hint">超商取貨付款：{{ why }}</p> }
          @if (online()) { <p class="field-hint">送出訂單後會前往付款頁面{{ online() === 'Credit' ? '完成刷卡' : '取得繳費資訊' }}；付款完成後自動確認，不需要回報。</p> }
          @if (services.items().length) {
            <p class="group-note">購物車中的 {{ services.items().length }} 項療程會一起建立訂單（療程不收運費），與商品<strong>合併一次{{ online() ? '付款' : '匯款' }}</strong>：商品 NT$ {{ cart.quote()?.total | number: '1.0-0' }}＋療程 NT$ {{ services.total() | number: '1.0-0' }}＝<strong>NT$ {{ (+(cart.quote()?.total ?? 0) + services.total()) | number: '1.0-0' }}</strong>。</p>
          }
          <button class="action-center"
            (click)="submit()"
            [disabled]="busy() || !cart.quote()?.quoteToken || cart.quote()?.quoteToken === rejectedQuoteToken || !!cart.quote()?.blockers?.length || !validEmail() || !methodAllowed()"
          >
            {{ demo ? '模擬建立 SKU 訂單' : '送出訂單' }}
          </button>
        }
        @if (busy()) { <p role="status" aria-live="polite">正在處理訂單，請勿重複送出…</p> }
        @if (pending() && !busy()) {
          <p role="status">
            {{ pending() === 'create' ? '訂單' : '取消' }}結果不明，請保留原請求鍵
            {{ pending() === 'create' ? key : cancelKey }}。不會自動重送。
          </p>
          <button class="action-center" (click)="lookup()" [disabled]="busy()">查詢訂單處理結果</button>
        }
        @if (error()) {
          <p role="alert">{{ error() }}</p>
        }
        @if (serviceError()) { <p role="alert" class="mall-error">{{ serviceError() }} <a [routerLink]="['/orders']">查看我的訂單</a></p> }
        @if (mallError()) { <p role="alert" class="mall-error">{{ mallError() }} <a [routerLink]="['/orders']">查看我的訂單</a></p> }
        @if (result(); as r) {
          <div class="order-result">
            <h4>訂單 {{ r | orderNo }}</h4>
            <p>
              {{ details()?.order_status || r.orderStatus }} ·
              {{ details()?.payment_status || r.paymentStatus }} · NT$
              {{ r.total | number: '1.0-0' }}
            </p>
            @if (r.paymentDueAt) {
              <p>請於當日付款期限前匯款。<a routerLink="/member/commerce">查看付款期限、回報匯款與退款</a></p>
            } @else { <p>取消不代表退款完成；舊版訂單退款請聯繫客服。</p> }
            @for (i of details()?.items || []; track i.orderItemId) {
              <div class="snapshot">
                <strong>{{ i.snapshot?.name || '歷史商品' }}</strong>
                <p>
                  {{ i.snapshot?.label || '規格未記錄' }} · {{ i.quantity }} 件
                  · 單價 NT$ {{ i.unitPrice | number: '1.0-0' }}
                </p>
              </div>
            }
            @if (demo) {
              <button (click)="replay()" [disabled]="busy() || !!pending()">
                重送相同請求（驗證冪等）
              </button>
            }
            @if (!cancelled()) {
              <label>取消原因<input aria-label="訂單取消原因" [(ngModel)]="reason" /></label
              ><button (click)="cancel()" [disabled]="busy() || !reason || !!pending()">
                {{ demo ? '模擬取消並回補原 SKU' : '取消未付款訂單' }}
              </button>
            } @else {
              <p role="status">訂單已取消。如已付款，請聯絡客服確認退款。</p>
            }
          </div>
        }
      </section>
    } @else {
      <button disabled>正式下單尚未開放</button>
    }
  `,
  styles: [
    `
      .pay-options { display: grid; gap: 8px; margin: 16px 0; padding: 0; border: 0; min-width: 0; }
      .pay-options legend { padding: 0; margin-bottom: 8px; }
      .pay-option { display: flex; align-items: flex-start; gap: 10px; margin: 0; padding: 12px 14px; border: 1px solid #cbd5c6; border-radius: 10px; background: #fff; cursor: pointer; transition: border-color .15s, background .15s; }
      .pay-option:hover { border-color: #8fa58f; }
      .pay-option.on { border-color: #35563f; background: #f3f7f1; box-shadow: inset 0 0 0 1px #35563f; }
      .pay-option input { width: 18px; min-height: 18px; height: 18px; margin: 2px 0 0; padding: 0; flex: none; accent-color: #35563f; }
      .pay-option input:focus-visible { outline: 2px solid #4c6f50; outline-offset: 2px; }
      .pay-text { display: grid; gap: 2px; }
      .pay-text small { color: #66705f; font-size: 13px; line-height: 1.5; }
      .group-note { margin: 12px 0; padding: 10px 14px; border: 1px solid #ead9b0; border-radius: 10px; background: #fffaf0; color: #5f4a16; font-size: 14px; line-height: 1.7; }
      .order-preview {
        margin-top: 24px;
        border-top: 1px solid #dbe1d5;
        padding-top: 20px;
        overflow-wrap: anywhere;
      }
      label {
        display: grid;
        gap: 8px;
        margin: 16px 0;
      }
      input, select {
        min-height: 44px;
        padding: 10px;
        border: 1px solid #cbd5c6;
        border-radius: 6px;
        font: inherit;
        box-sizing: border-box;
        max-width: 100%;
        width: 100%;
      }
      button {
        min-height: 44px;
        padding: 10px 18px;
        border: 1px solid #cbd5c6;
        border-radius: 6px;
        background: #35563f;
        color: #fff;
        font: inherit;
        margin: 8px 12px 8px 0;
        cursor: pointer;
      }
      button:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      button:focus-visible,
      input:focus-visible {
        outline: 2px solid #4c6f50;
        outline-offset: 3px;
      }
      .snapshot {
        padding: 12px 0;
        border-bottom: 1px solid #e2e7dd;
      }
      [role='alert'] {
        color: #93463e;
      }
    `,
  ],
})
export class SkuOrderPreview {
  cart = inject(SkuCartStore);
  readonly guest = inject(GuestCheckoutService);
  private auth = inject(AuthService);
  /** The signed-in member's own Email, to start the 聯絡 Email field from (guest buyers type theirs). */
  private memberEmail() {
    const u = this.auth.getUser();
    return u && u.role !== 'guest' && typeof u.email === 'string' ? u.email.trim() : '';
  }
  private http = inject(HttpClient);
  private router = inject(Router);
  demo = inject(BUSINESS_DEMO);
  recipient = input<QuoteRecipient | null>(null);
  // Methods mode only: the admin-managed shipping method chosen at quote time.
  deliveryCode = input<string | null>(null);
  /** Mixed cart: recipient in the points-mall format; the cart's points items are redeemed with this order. */
  mallDestination = input<Record<string, unknown> | null>(null);
  private mall = inject(MallCartStore);
  /** Treatments in the same cart: created right after the goods order and paid with the same transfer (合併匯款). */
  readonly services = inject(ServiceCartStore);
  readonly serviceError = signal('');
  readonly mallResult = signal<{ orderId: string } | null>(null);
  readonly mallError = signal('');
  /** After the general order: create the linked redemption (points held until this order is paid). */
  private async afterCreate(orderId: string, orderNo?: string | null) {
    // 優惠券 (063): used by this order; the next checkout starts without one.
    this.cart.coupon.set(null);
    const destination = this.mallDestination(), code = this.deliveryCode();
    if (destination && code && this.mall.items().length && !this.demo) {
      try {
        const r = await this.mall.redeem(code, destination, orderId);
        this.mallResult.set({ orderId: r.orderId });
      } catch (e) {
        const reason = (e as { error?: { code?: string } })?.error?.code || '';
        this.mallError.set('一般商品訂單 ' + (orderNo || '#' + orderId) + ' 已成立，但兌換商品未能一起送出' + (reason ? '（' + reason + '）' : '') +
          '。兌換商品仍在購物車，可稍後單獨兌換。');
        return;
      }
    }
    let groupId: string | null = null;
    if (!this.demo && this.services.items().length && (this.paymentMethod === 'bank_transfer' || this.online())) {
      const who = this.recipient();
      const r = await this.services.checkout({ name: who?.name ?? '', phone: who?.phone ?? '', email: this.email });
      const ids = [orderId, ...r.created.map((c) => c.orderId).filter((x): x is string => !!x)];
      if (r.failed.length) this.serviceError.set('商品訂單已成立；以下療程未能一起建立：' + r.failed.map((x) => x.name + '（' + x.message + '）').join('、') + ' 療程仍在購物車，可稍後再結帳。');
      if (ids.length > 1) {
        try { groupId = (await this.services.createGroup(ids)).groupId; }
        catch { this.serviceError.set('訂單都已成立，但未能設定合併匯款，請到「我的訂單」分別匯款，或聯絡客服協助合併。'); }
      }
      if (this.serviceError()) return;
    }
    // 訪客結帳: e-mail the order and its access link (the guest has no member center to come back to).
    let guestMail: string | null = null;
    if (!this.demo && this.guest.isGuest()) {
      try { guestMail = (await this.guest.mailOrder(orderId)).sent ? 'sent' : 'failed'; }
      catch { guestMail = 'failed'; }
    }
    // 綠界金流: the order page takes the buyer on to ECPay (?pay=Credit / ATM / CVS); a 合併付款 group is paid in one go.
    const pay = this.online();
    if (!this.demo) this.router.navigate(['/orders'], { queryParams: { orderId, created: '1', ...(guestMail ? { guest: guestMail } : {}), ...(groupId ? { group: groupId } : {}), ...(this.mallResult() ? { mallOrderId: this.mallResult()!.orderId } : {}), ...(pay ? { pay } : {}) } });
  }
  enabled = signal(false);
  busy = signal(false);
  error = signal('');
  pending = signal<'create' | 'cancel' | null>(null);
  result = signal<any>(null);
  details = signal<any>(null);
  cancelled = signal(false);
  email = '';
  paymentMethods = signal<string[]>([]);
  paymentMethod = 'bank_transfer';
  /** The member chose a method themselves (until then the first one offered is the choice). */
  picked = false;
  /** 綠界金流: 信用卡 / ATM / 超商代碼, wherever a bank transfer is offered (treatments in the cart are paid with it in one go). */
  readonly ecpay = inject(EcpayPaymentApi);
  readonly ecpayAction = ECPAY_ACTION;
  onlineAllowed() { return !this.demo && this.paymentMethods().includes('bank_transfer'); }
  /** 後台 › 付款方式 (068): 銀行轉帳 may be switched off (online payment still uses the transfer-type order). */
  bankTransfer = signal(true);
  codMax = signal(20000);
  /** Why this member may not use 超商取貨付款 ('' = may); the order is checked again when submitted. */
  codBlocked = signal('');
  private readonly codServices = new Set(['UNIMARTC2C', 'FAMIC2C', 'HILIFEC2C']);
  /** Why 超商取貨付款 cannot be used for this cart now ('' = it can, or it is not offered at all). */
  codReason(): string {
    if (this.demo || !this.paymentMethods().includes('cash_on_delivery')) return '';
    if (this.codBlocked()) return this.codBlocked();
    const option = this.cart.deliveryOptions().find((o) => o.code === this.deliveryCode());
    if (!option?.ecpay || !this.codServices.has(option.ecpay)) return '只能搭配超商取貨（7-11 / 全家 / 萊爾富）';
    if (this.services.items().length || this.mall.items().length) return '購物車有療程或兌換商品時無法使用';
    if (Number(this.cart.quote()?.total ?? 0) > this.codMax()) return '金額超過 NT$ ' + this.codMax().toLocaleString('en-US') + '，請改用其他付款方式';
    return '';
  }
  codAllowed() { return !this.demo && this.paymentMethods().includes('cash_on_delivery') && !this.codReason(); }
  /** The ways to pay offered for this cart, in order: 銀行轉帳, 綠界金流, 超商取貨付款. */
  options(): { value: string; label: string; note: string }[] {
    const list: { value: string; label: string; note: string }[] = [];
    if (this.paymentMethods().includes('bank_transfer') && (this.bankTransfer() || this.demo)) list.push({ value: 'bank_transfer', label: '銀行轉帳', note: PAY_NOTE['bank_transfer'] });
    if (this.onlineAllowed()) for (const m of this.ecpay.methods()) list.push({ value: 'ecpay:' + m.code, label: this.ecpayAction[m.code], note: PAY_NOTE[m.code] });
    if (this.codAllowed()) list.push({ value: 'cash_on_delivery', label: '超商取貨付款', note: PAY_NOTE['cash_on_delivery'] });
    return list;
  }
  choose(value: string) { this.paymentMethod = value; this.picked = true; }
  /** The chosen online method, or null for a bank transfer / cash on delivery. */
  online() { const m = this.paymentMethod.startsWith('ecpay:') ? this.paymentMethod.slice(6) : ''; return isEcpayMethod(m) && this.onlineAllowed() && this.ecpay.methods().some((x) => x.code === m) ? m : null; }
  methodAllowed() { return this.options().some((o) => o.value === this.paymentMethod); }
  validEmail() { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.email.trim()); }
  reason = '';
  key = crypto.randomUUID();
  cancelKey = crypto.randomUUID();
  private body: any = null;
  rejectedQuoteToken: string | null = null;
  private epoch = 0;
  private base = environment.apiUrl + '/v2';
  private identity = this.cart.identityEpoch();
  private save() {
    if (this.identity !== this.cart.identityEpoch()) return;
    this.cart.orderMemory = {
      identity: this.identity,
      key: this.key,
      cancelKey: this.cancelKey,
      body: this.body,
      pending: this.pending(),
      result: this.result(),
      details: this.details(),
      cancelled: this.cancelled(),
      email: this.email,
      reason: this.reason,
    };
  }
  constructor() {
    const memory = this.cart.orderMemory;
    if (memory && memory.identity === this.identity &&
      (memory.pending || memory.body?.quoteToken === this.cart.quote()?.quoteToken)) {
      this.key = memory.key;
      this.cancelKey = memory.cancelKey;
      this.body = memory.body;
      this.pending.set(memory.pending);
      this.result.set(memory.result);
      this.details.set(memory.details);
      this.cancelled.set(memory.cancelled);
      this.email = memory.email;
      this.reason = memory.reason;
    }
    if (!this.email) this.email = this.memberEmail();
    if (!this.demo) void this.ecpay.load();
    inject(DestroyRef).onDestroy(() => {
      this.save();
      this.epoch++;
    });
    this.http.get<any>(this.base + '/orders/capabilities').subscribe({
      next: (c) => {
        this.enabled.set(c.checkoutEnabled === true && c.serviceCheckoutEnabled === false);
        const methods = Array.isArray(c.paymentMethods) ? c.paymentMethods : (this.demo ? ['bank_transfer'] : []);
        this.paymentMethods.set(methods.filter((x: string) => ['bank_transfer', 'cash_on_delivery'].includes(x)));
        this.bankTransfer.set(c.bankTransfer !== false);
        if (Number.isSafeInteger(c.codMax) && c.codMax > 0) this.codMax.set(c.codMax);
        // 棄單控管: a member with several parcels returned unclaimed sees why 超商取貨付款 is not offered.
        if (!this.demo && methods.includes('cash_on_delivery'))
          this.http.get<{ blocked?: boolean; reason?: string }>(this.base + '/orders/cod-eligibility').subscribe({
            next: (e) => this.codBlocked.set(e?.blocked === true ? (typeof e.reason === 'string' && e.reason ? e.reason : '目前無法使用') : ''),
            error: () => this.codBlocked.set(''),
          });
      },
      error: () => this.enabled.set(false),
    });
    // Keep the choice valid as the cart, the delivery and the open methods change (first offered = the default).
    effect(() => {
      const list = this.options();
      if (list.length && (!this.picked || !list.some((o) => o.value === this.paymentMethod))) this.paymentMethod = list[0].value;
    });
    effect(() => {
      const identity = this.cart.identityEpoch();
      if (identity === this.identity) return;
      this.identity = identity;
      this.epoch++;
      this.pending.set(null);
      this.result.set(null);
      this.details.set(null);
      this.cancelled.set(false);
      this.error.set('');
      this.busy.set(false);
      this.email = this.memberEmail();
      this.reason = '';
      this.body = null;
      this.key = crypto.randomUUID();
      this.cancelKey = crypto.randomUUID();
    });
  }
  submit() {
    if (
      !this.enabled() ||
      this.busy() ||
      this.pending() ||
      this.result() ||
      !this.validEmail() ||
      !this.methodAllowed() ||
      !this.recipient() ||
      !this.cart.quote()?.quoteToken ||
      this.cart.quote()?.quoteToken === this.rejectedQuoteToken ||
      this.cart.quote()?.blockers?.length
    )
      return;
    this.body = {
      items: this.cart.quote()!.lines.map((i) => ({ skuId: i.skuId, quantity: i.quantity })),
      quoteToken: this.cart.quote()!.quoteToken,
      recipient: this.recipient(),
      ...(this.deliveryCode() ? { deliveryCode: this.deliveryCode() } : {}),
      // An online payment is made on the order afterwards: the order itself is a prepaid (transfer-type) order.
      paymentMethod: this.online() ? 'bank_transfer' : this.paymentMethod,
      receiverEmail: this.email.trim(),
    };
    this.send();
  }
  private send() {
    const e = this.epoch;
    this.busy.set(true);
    this.pending.set('create');
    this.cart.orderPending.set(true);
    this.save();
    this.error.set('');
    this.http
      .post<any>(this.base + '/orders', this.body, { headers: { 'Idempotency-Key': this.key } })
      .subscribe({
        next: (r) => {
          if (e !== this.epoch) return;
          this.busy.set(false);
          if (typeof r.orderId !== 'string' || r.paymentStatus !== '未付款') {
            this.pending.set('create');
            this.cart.orderPending.set(true);
            this.error.set('結果無法驗證，請依原請求鍵查詢');
            this.save();
            return;
          }
          this.result.set(r);
          this.pending.set(null);
          this.cart.orderPending.set(false);
          this.save();
          this.read();
          void this.afterCreate(r.orderId, (r as { orderNo?: string | null }).orderNo);
        },
        error: (err) => {
          if (e !== this.epoch) return;
          this.busy.set(false);
          if (err.status === 0 || err.status >= 500 || err.error?.outcome === 'unknown') {
            this.pending.set('create');
            this.cart.orderPending.set(true);
          } else {
            this.pending.set(null);
            this.cart.orderPending.set(false);
            if (err.status === 409) this.rejectedQuoteToken = this.body.quoteToken;
            // A definite rejection ends this attempt; a revised order needs its own key.
            this.key = crypto.randomUUID();
          }
          this.error.set(err.error?.message || '訂單未能確認，請查詢原請求鍵');
          this.save();
        },
      });
  }
  replay() {
    if (this.demo && this.body && this.result() && !this.pending() && !this.busy()) this.send();
  }
  private read() {
    const e = this.epoch;
    this.http.get<any>(this.base + '/orders/' + this.result().orderId).subscribe({
      next: (d) => {
        if (e !== this.epoch) return;
        this.details.set(d);
        this.cancelled.set(d.order_status === '已取消');
        this.save();
      },
      error: () => {
        if (e === this.epoch) this.error.set('訂單明細讀取失敗，請保留原請求鍵');
      },
    });
  }
  lookup() {
    const kind = this.pending(),
      e = this.epoch;
    if (!kind || this.busy()) return;
    this.busy.set(true);
    this.http
      .get<any>(
        this.base +
          '/orders/' +
          (kind === 'cancel' ? 'cancellations/' : '') +
          'by-request/' +
          (kind === 'cancel' ? this.cancelKey : this.key),
      )
      .subscribe({
        next: (r) => {
          if (e !== this.epoch) return;
          this.busy.set(false);
          if (r.status !== 'committed') {
            this.error.set('原請求尚無可確認結果，保持未知；請交客服查核');
            return;
          }
          if (!r.result || typeof r.result.orderId !== 'string') {
            this.error.set('原請求結果無法驗證，保持未知');
            return;
          }
          this.pending.set(null);
          this.cart.orderPending.set(false);
          this.error.set('');
          if (kind === 'create') this.result.set(r.result);
          else this.cancelled.set(true);
          this.save();
          this.read();
          if (kind === 'create') void this.afterCreate(r.result.orderId, (r.result as { orderNo?: string | null }).orderNo);
        },
        error: () => {
          if (e === this.epoch) {
            this.busy.set(false);
            this.error.set('查詢失敗，保持未知；不會自動重送');
          }
        },
      });
  }
  cancel() {
    if (!this.enabled() || this.busy() || this.pending() || !this.result() || !this.reason) return;
    const e = this.epoch;
    this.busy.set(true);
    this.pending.set('cancel');
    this.cart.orderPending.set(true);
    this.save();
    this.http
      .post<any>(
        this.base + '/orders/' + this.result().orderId + '/cancel',
        { reason: this.reason },
        { headers: { 'Idempotency-Key': this.cancelKey } },
      )
      .subscribe({
        next: () => {
          if (e === this.epoch) {
            this.busy.set(false);
            this.cancelled.set(true);
            this.pending.set(null);
            this.cart.orderPending.set(false);
            this.save();
            this.read();
          }
        },
        error: (err) => {
          if (e !== this.epoch) return;
          this.busy.set(false);
          if (err.status === 0 || err.error?.outcome === 'unknown') this.pending.set('cancel');
          else {
            this.pending.set(null);
            this.cart.orderPending.set(false);
          }
          this.error.set(err.error?.message || '取消未能確認，請查詢原請求鍵');
          this.save();
        },
      });
  }
}
