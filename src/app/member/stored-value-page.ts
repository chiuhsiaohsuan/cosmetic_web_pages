import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MemberPageHeader } from './member-page-header';
import { PayNumber } from '../commerce/pay-number';
import { ECPAY_ACTION, EcpayMethod, EcpayPayment, EcpayPaymentApi } from '../services/ecpay-payment';
import { ENTRY_LABEL, StoredValueApi, StoredValueEntry, StoredValueTopup, StoredValueView } from '../services/stored-value';

/** What the page says when the member comes back from 綠界 (?payment=…). */
const RETURN_NOTICE: Record<string, string> = {
  paid: '儲值成功，儲值金已加入您的餘額。',
  issued: '已取得繳費資訊，請在期限內繳費；繳費後儲值金會自動加入，不需要回報。',
  failed: '付款沒有完成，這次沒有儲值，可以重新選擇方案儲值。',
  pending: '正在確認付款結果，確認後儲值金會自動加入，請稍後重新整理。',
  error: '無法確認付款結果，請稍後重新整理；如已扣款，系統確認後會自動加入儲值金。',
};

/**
 * 我的儲值金 (schema 091): the balance (本金 + 贈送金), the 儲值方案 to top up online, a top-up number waiting to be
 * paid, and every change. The balance pays treatments (會員中心 › 我的療程 / 療程結帳).
 */
@Component({
  selector: 'app-member-stored-value',
  imports: [DatePipe, DecimalPipe, RouterLink, MemberPageHeader, PayNumber],
  styleUrl: './stored-value-page.css',
  template: `
    <app-member-page-header title="我的儲值金" description="儲值享優惠，儲值金可用於支付療程費用。" eyebrow="MEMBER / STORED VALUE"><a class="member-button" routerLink="/services">選購療程</a></app-member-page-header>
    @if (state() === 'loading') {
      <div class="member-state" role="status">正在載入儲值金…</div>
    } @else if (state() === 'error') {
      <p role="alert">儲值金暫時無法載入，請稍後再試。</p>
      <button type="button" (click)="load()" class="refresh-btn" aria-label="重新載入" title="重新載入">↻</button>
    } @else if (!view().available) {
      <section class="member-section-card"><p class="empty-note">儲值功能尚未開放，敬請期待。</p></section>
    } @else {
      @if (notice()) { <p class="sv-notice" role="status">{{ notice() }}</p> }
      @if (error()) { <p class="sv-error" role="alert">{{ error() }}</p> }
      <section class="member-section-card sv-balance" aria-labelledby="sv-balance-title">
        <h2 id="sv-balance-title">可用餘額</h2>
        <p class="sv-total">NT$ {{ view().total ?? 0 | number: '1.0-0' }}</p>
        <p class="meta">本金 NT$ {{ view().principal ?? 0 | number: '1.0-0' }}・贈送金 NT$ {{ view().bonus ?? 0 | number: '1.0-0' }}</p>
      </section>

      @if (openTopup(); as t) {
        <section class="member-section-card" aria-labelledby="sv-open-title">
          <h2 id="sv-open-title">待繳費的儲值</h2>
          <p class="meta">{{ t.planName || '儲值' }}：繳費 NT$ {{ t.payAmount | number: '1.0-0' }}，完成後加入 NT$ {{ t.payAmount + t.bonusAmount | number: '1.0-0' }}。</p>
          <app-pay-number [info]="payInfo(t)" />
        </section>
      }

      <section class="member-section-card" aria-labelledby="sv-plans-title">
        <h2 id="sv-plans-title">儲值方案</h2>
        @if (view().plans?.length) {
          <div class="sv-plans" role="radiogroup" aria-label="儲值方案">
            @for (p of view().plans; track p.id) {
              <button type="button" class="sv-plan" role="radio" [attr.aria-checked]="planId() === p.id" [class.selected]="planId() === p.id" (click)="planId.set(p.id)">
                <span class="sv-plan-name">{{ p.name }}</span>
                <span class="sv-plan-pay">儲值 NT$ {{ p.payAmount | number: '1.0-0' }}</span>
                @if (p.bonusAmount) { <span class="sv-plan-bonus">加贈 NT$ {{ p.bonusAmount | number: '1.0-0' }}</span> }
                <span class="sv-plan-get">可用 NT$ {{ p.payAmount + p.bonusAmount | number: '1.0-0' }}</span>
              </button>
            }
          </div>
          @if (ecpay.methods().length) {
            @if (openTopup()) {
              <p class="meta">請先完成上方的繳費，或等繳費期限過後再儲值。</p>
            } @else {
              <div class="sv-pay">
                @for (m of ecpay.methods(); track m.code) {
                  <button type="button" (click)="topup(m.code)" [disabled]="busy() || !planId()">{{ ecpayAction[m.code] }}</button>
                }
              </div>
              @if (!planId()) { <p class="meta">請先選擇儲值方案。</p> }
              @if (ecpay.inAppHint; as h) { <p class="meta in-app-hint">{{ h }}</p> }
            }
          } @else {
            <p class="meta">目前暫停線上儲值，歡迎至門市儲值。</p>
          }
        } @else {
          <p class="empty-note">目前沒有開放的儲值方案。</p>
        }
      </section>

      <section class="member-section-card" aria-labelledby="sv-rules-title">
        <h2 id="sv-rules-title">使用說明</h2>
        <ul class="sv-rules">
          <li>儲值金可以支付療程費用（單堂與包堂），結帳時勾選「使用儲值金」即可；也可以在「我的訂單」為尚未付款的療程訂單使用。</li>
          <li>儲值金不足時，會先扣儲值金，剩餘金額再以其他付款方式支付。</li>
          <li>每次使用時，先扣本金，本金用完再扣贈送金。</li>
          <li>訂單在付款前取消，已使用的儲值金會退回；療程退款時，以儲值金支付的部分退回儲值金。</li>
          <li>如需退還儲值金，請聯繫我們，退還金額為已儲值本金扣除已使用金額；贈送金不退還。</li>
          <li>儲值金沒有使用期限。儲值本身不累積點數與會員等級消費，使用儲值金購買療程時照常累積。</li>
        </ul>
      </section>

      <section class="member-section-card" aria-labelledby="sv-history-title">
        <h2 id="sv-history-title">儲值紀錄</h2>
        @if (view().entries?.length) {
          <ul class="sv-history">
            @for (e of view().entries; track e.id) {
              <li>
                <span class="sv-history-what">{{ label(e) }}
                  @if (e.orderId) { <a [routerLink]="['/orders']" [queryParams]="{ orderId: e.orderId }">訂單 {{ e.orderNo || '#' + e.orderId }}</a> }
                  <small>{{ e.createdAt | date: 'yyyy/MM/dd HH:mm' : '+0800' }}@if (e.bonus) {・{{ e.bonus > 0 ? '含贈送金' : '其中贈送金' }} NT$ {{ abs(e.bonus) | number: '1.0-0' }}}</small>
                </span>
                <span class="sv-history-amount" [class.minus]="e.amount < 0">{{ e.amount < 0 ? '−' : '＋' }}NT$ {{ abs(e.amount) | number: '1.0-0' }}<small>餘額 NT$ {{ e.balance | number: '1.0-0' }}</small></span>
              </li>
            }
          </ul>
        } @else {
          <p class="empty-note">尚無儲值紀錄。</p>
        }
      </section>
    }
  `,
})
export class MemberStoredValue {
  private api = inject(StoredValueApi);
  readonly ecpay = inject(EcpayPaymentApi);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  readonly ecpayAction = ECPAY_ACTION;
  readonly state = signal<'loading' | 'ok' | 'error'>('loading');
  readonly view = signal<StoredValueView>({ available: false });
  readonly planId = signal<string | null>(null);
  readonly busy = signal(false);
  readonly notice = signal('');
  readonly error = signal('');
  /** An ATM account / 超商代碼 taken for a top-up and not paid yet (before its deadline). */
  readonly openTopup = computed<StoredValueTopup | null>(() => this.view().topups?.find((t) => t.status === 'awaiting_payment' && !t.expired) ?? null);
  readonly abs = Math.abs;

  constructor() { void this.start(); }
  private async start() {
    void this.ecpay.load();
    const outcome = this.route.snapshot?.queryParamMap?.get('payment');
    if (outcome) {
      void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
      let result = outcome in RETURN_NOTICE ? outcome : 'error';
      if (result === 'pending') {
        try { const r = await this.api.refresh(); result = r.status === 'paid' ? 'paid' : r.status === 'awaiting_payment' ? 'issued' : 'pending'; } catch { /* keep pending */ }
      }
      this.notice.set(RETURN_NOTICE[result]);
    }
    await this.load();
  }
  async load() {
    this.state.set('loading');
    try {
      const v = await this.api.view();
      this.view.set(v);
      const plans = v.plans ?? [];
      if (!plans.some((p) => p.id === this.planId())) this.planId.set(plans.length === 1 ? plans[0].id : null);
      this.state.set('ok');
    } catch { this.state.set('error'); }
  }
  async topup(method: EcpayMethod) {
    const plan = this.planId();
    if (!plan || this.busy()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('正在前往付款頁面…');
    try {
      await this.ecpay.startTopup(plan, method, (why) => {
        this.busy.set(false);
        this.notice.set(why === 'stalled' ? '尚未前往付款頁面，請再按一次；若仍無法開啟，請改用瀏覽器（Safari / Chrome）開啟本網站。' : '');
        void this.load();
      });
    } catch (e) {
      this.busy.set(false); this.notice.set('');
      this.error.set((e as { error?: { message?: string } })?.error?.message || '儲值暫時無法進行，請稍後再試。');
    }
  }
  label(e: StoredValueEntry) { return ENTRY_LABEL[e.kind] ?? e.kind; }
  /** The top-up's number, in the shape the order page's 繳費資訊 box reads. */
  payInfo(t: StoredValueTopup): EcpayPayment {
    return { id: t.id, method: t.method as EcpayPayment['method'], methodName: '', amount: t.payAmount, status: 'awaiting_payment', bankCode: t.bankCode,
      vAccount: t.vAccount, paymentNo: t.paymentNo, expireAt: t.expireAt, paidAt: null, cardLast4: null, createdAt: t.createdAt };
  }
}
