import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MemberPageHeader } from './member-page-header';
import { CouponsApi, SOURCE_LABEL, Wallet, WalletCoupon, couponTerms } from '../services/coupons';

import { OrderNoPipe } from '../shared/order-no';
const STATUS_LABEL: Record<WalletCoupon['status'], string> = { available: '可使用', used: '已使用', expired: '已過期', disabled: '已停用' };

/** 我的優惠券 (schema 063): the member's 生日券 / 首購券 / coupons given in 後台. 優惠代碼 are typed at checkout. */
@Component({
  selector: 'app-member-coupons',
  imports: [OrderNoPipe, DatePipe, RouterLink, MemberPageHeader],
  styleUrl: './coupons.css',
  template: `
    <app-member-page-header title="我的優惠券" description="生日券、首購券與會員專屬優惠，結帳時可直接選用。" eyebrow="MEMBER / COUPONS"><a class="member-button" routerLink="/products">去購物</a></app-member-page-header>
    @if (state() === 'loading') {
      <div class="member-state" role="status">正在載入優惠券…</div>
    } @else if (state() === 'error') {
      <p role="alert">優惠券暫時無法載入，請稍後再試。</p>
      <button type="button" (click)="load()" class="refresh-btn" aria-label="重新載入" title="重新載入">↻</button>
    } @else {
      <section class="member-section-card" aria-labelledby="usable-title">
        <h2 id="usable-title">可使用（{{ wallet().available.length }}）</h2>
        @if (wallet().available.length) {
          <ul class="coupon-list">
            @for (c of wallet().available; track c.id) {
              <li class="coupon">
                <div class="coupon-value">{{ value(c) }}</div>
                <div class="coupon-body">
                  <span class="badge">{{ sourceLabel[c.source] }}</span>
                  <h3>{{ c.name }}</h3>
                  <p class="terms">{{ terms(c) }}</p>
                  <p class="meta">使用期限至 {{ c.validUntil | date: 'yyyy/MM/dd HH:mm' : '+0800' }}{{ c.source === 'first_order' ? '・限第一筆訂單' : '' }}</p>
                </div>
              </li>
            }
          </ul>
        } @else {
          <p class="empty-note">目前沒有可使用的優惠券。</p>
        }
        <p class="meta">每筆訂單可使用一張優惠券，可與行銷活動同時使用；療程與點數商城不適用。訂單在付款前取消，優惠券會退回；付款後取消或退貨則不退回。</p>
      </section>
      @if (wallet().others.length) {
        <section class="member-section-card" aria-labelledby="past-title">
          <h2 id="past-title">已使用・已過期</h2>
          <ul class="past-list">
            @for (c of wallet().others; track c.id) {
              <li>
                <span class="past-name">{{ c.name }}<small>{{ terms(c) }}</small></span>
                <span class="past-status">{{ statusLabel[c.status] }}
                  @if (c.status === 'used' && c.usedOrderId) { <a [routerLink]="['/orders']" [queryParams]="{ orderId: c.usedOrderId }">訂單 {{ c | orderNo: 'usedOrderId' }}</a> }
                  @else if (c.status === 'expired') { <small>{{ c.validUntil | date: 'yyyy/MM/dd' : '+0800' }}</small> }
                </span>
              </li>
            }
          </ul>
        </section>
      }
    }
  `,
})
export class MemberCoupons {
  private api = inject(CouponsApi);
  readonly state = signal<'loading' | 'ok' | 'error'>('loading');
  readonly wallet = signal<Wallet>({ available: [], others: [] });
  readonly sourceLabel = SOURCE_LABEL;
  readonly statusLabel = STATUS_LABEL;
  readonly terms = couponTerms;
  constructor() { this.load(); }
  load() {
    this.state.set('loading');
    this.api.wallet().subscribe({
      next: (w) => { this.wallet.set(w); this.state.set('ok'); },
      error: () => this.state.set('error'),
    });
  }
  /** The big figure on the coupon: NT$100 / 85 折 / 免運. */
  value(c: WalletCoupon) {
    if (c.discountType === 'amount') return 'NT$' + (c.amountOff ?? 0).toLocaleString('en-US');
    if (c.discountType === 'percent') { const paid = 100 - (c.percentOff ?? 0); return (paid % 10 === 0 ? paid / 10 : paid) + ' 折'; }
    return '免運';
  }
}
