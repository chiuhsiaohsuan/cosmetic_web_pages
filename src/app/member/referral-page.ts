import { Component, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { environment } from '../../enviroments/enviroment';
import { CouponTerms, couponTerms } from '../services/coupons';

interface ReferralOffer extends CouponTerms { name: string; validDays: number; }
interface Referral { code: string; invited: number; rewarded: number; welcome: ReferralOffer | null; reward: ReferralOffer | null;
  /** 獎勵點數 (094), given when the friend's first order is completed (0 = none). */
  points?: { referrer: number; referee: number }; }

/** 推薦好友 (schema 075): the member's code and link, what a friend and the member get, and how many friends joined. */
@Component({
  selector: 'app-referral-page',
  imports: [RouterLink],
  template: `<section class="ref-page" aria-labelledby="ref-title">
    <h2 id="ref-title">推薦好友</h2>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    @if (!data() && !error()) { <p role="status">正在讀取…</p> }
    @if (data(); as d) {
      <div class="card">
        <p class="label">我的推薦碼</p>
        <p class="code">{{ d.code }}</p>
        <p class="link">{{ link(d.code) }}</p>
        <div class="actions">
          <button type="button" (click)="copy(d.code)">{{ copied() ? '已複製' : '複製推薦連結' }}</button>
          <a class="line" [href]="lineUrl(d.code)" target="_blank" rel="noopener">分享到 LINE</a>
        </div>
      </div>
      <ul class="offers">
        <li><strong>好友</strong>：@if (d.welcome; as w) { 以推薦碼註冊即獲得「{{ w.name }}」（{{ terms(w) }}，{{ w.validDays }} 天內有效）。 }
          @if (d.points?.referee) { 第一筆訂單完成後獲得 {{ pts(d.points!.referee) }} 點。 }
          @if (!d.welcome && !d.points?.referee) { 目前沒有新會員禮。 }</li>
        <li><strong>您</strong>：@if (d.reward || d.points?.referrer) { 好友第一筆訂單完成後，獲得{{ yours(d) }}，每位好友一次。 } @else { 目前沒有推薦獎勵。 }</li>
      </ul>
      <p class="stats">已有 <strong>{{ d.invited }}</strong> 位好友以您的推薦碼註冊，其中 <strong>{{ d.rewarded }}</strong> 位已完成第一筆訂單。</p>
      <p class="note">優惠券會放在「<a routerLink="/member/coupons">我的優惠券</a>」，點數會直接存入「<a routerLink="/member/points">我的點數</a>」並可立即使用。好友須是新註冊的會員，且不能推薦自己。</p>
    }
  </section>`,
  styles: `
    .ref-page h2 { margin: 0 0 16px; }
    .card { padding: 20px; border: 1px solid #dce2d8; border-radius: 12px; background: #fff; text-align: center; }
    .label { margin: 0; color: #5d6b60; font-size: 14px; }
    .code { margin: 6px 0; font-size: 28px; font-weight: 700; letter-spacing: .18em; color: #2f4b3c; }
    .link { margin: 0 0 14px; color: #5d6b60; font-size: 13px; overflow-wrap: anywhere; }
    .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
    .line { display: inline-flex; align-items: center; padding: 8px 16px; border-radius: 8px; background: #06c755; color: #fff; text-decoration: none; font-weight: 600; }
    .offers { margin: 16px 0 0; padding-left: 20px; line-height: 1.8; }
    .stats, .note { margin: 12px 0 0; }
    .note { color: #5d6b60; font-size: 14px; }
    .error { color: #b3261e; }
  `,
})
export class ReferralPage {
  private http = inject(HttpClient);
  data = signal<Referral | null>(null);
  error = signal('');
  copied = signal(false);
  readonly terms = couponTerms;
  constructor() {
    this.http.get<Referral>(`${environment.apiUrl}/member/referral`).subscribe({
      next: (r) => this.data.set(r),
      error: (e: HttpErrorResponse) => this.error.set(e.error?.message || '推薦好友暫時無法使用，請稍後再試'),
    });
  }
  pts(n: number) { return n.toLocaleString('en-US'); }
  /** 「coupon」（terms）and / or N 點. */
  yours(d: Referral) {
    const parts = [];
    if (d.reward) parts.push('「' + d.reward.name + '」（' + this.terms(d.reward) + '，' + d.reward.validDays + ' 天內有效）');
    if (d.points?.referrer) parts.push(this.pts(d.points.referrer) + ' 點');
    return parts.join('與 ');
  }
  link(code: string) { return `${location.origin}/register?ref=${code}`; }
  lineUrl(code: string) { return 'https://line.me/R/msg/text/?' + encodeURIComponent(`我在承檍購物，用我的推薦碼 ${code} 註冊會員有優惠：${this.link(code)}`); }
  async copy(code: string) {
    try { await navigator.clipboard.writeText(this.link(code)); this.copied.set(true); setTimeout(() => this.copied.set(false), 2000); }
    catch { this.error.set('無法複製，請手動選取連結'); }
  }
}
