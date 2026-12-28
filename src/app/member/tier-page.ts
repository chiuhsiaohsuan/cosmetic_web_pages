import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { TierGem } from '../shared/tier-gem';
import { environment } from '../../enviroments/enviroment';

export type MemberTier = 'white' | 'blue' | 'red';
export const TIER_NAMES: Record<MemberTier, string> = { white: '白鑽會員', blue: '藍鑽會員', red: '紅鑽會員' };
/** 藍鑽以上 / 紅鑽: the label shown on tier-limited offers, coupons and points-mall items. */
export const TIER_LIMIT_LABEL: Record<string, string> = { blue: '藍鑽以上會員', red: '紅鑽會員' };

interface TierRow { tier: MemberTier; name: string; minSpend: number; freeShippingMin: number | null; }
interface TierEvent { from: MemberTier; to: MemberTier; reason: 'upgrade' | 'renew' | 'downgrade' | 'refund' | 'manual'; at: string; }
export interface TierSummary {
  available: boolean;
  tier?: MemberTier; name?: string; since?: string | null; until?: string | null; spend?: number;
  next?: { tier: MemberTier; name: string; minSpend: number; missing: number } | null;
  tiers?: TierRow[]; history?: TierEvent[];
}

const REASONS: Record<TierEvent['reason'], string> = { upgrade: '升級', renew: '續保', downgrade: '重新評估', refund: '退款後調整', manual: '專人調整' };

/** 會員等級 (schema 084): the member's tier, the last 12 months' 消費額, progress to the next tier and each tier's 權益. */
@Component({
  selector: 'app-member-tier-page',
  imports: [RouterLink, TierGem],
  template: `<section class="tier-page" aria-labelledby="tier-title">
    <h2 id="tier-title">會員等級</h2>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    @if (!data() && !error()) { <p role="status">正在讀取…</p> }
    @if (data(); as d) {
      @if (!d.available) { <p class="note">會員等級即將推出，敬請期待。</p> }
      @else {
        <div [class]="'card tier-' + d.tier">
          <p class="label">目前等級</p>
          <p class="name"><app-tier-gem class="gem" />{{ d.name }}</p>
          <p class="meta">
            @if (d.until) { 等級保留至 {{ date(d.until) }}，屆時依近 12 個月消費重新評估 }
            @else { 近 12 個月消費達門檻即自動升級 }
          </p>
          <p class="spend">近 12 個月消費 <strong>NT$ {{ money(d.spend ?? 0) }}</strong></p>
          @if (d.next; as n) {
            <div class="progress" role="progressbar" [attr.aria-valuenow]="percent()" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="'升級' + n.name + '進度'">
              <span [style.width.%]="percent()"></span>
            </div>
            <p class="next">再消費 <strong>NT$ {{ money(n.missing) }}</strong> 即可升級為{{ n.name }}</p>
          } @else { <p class="next">您已是最高等級，感謝您的支持！</p> }
        </div>

        <h3>等級與權益</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th scope="col">等級</th><th scope="col">近 12 個月消費</th><th scope="col">免運門檻</th><th scope="col">專屬權益</th></tr></thead>
            <tbody>
              @for (t of d.tiers ?? []; track t.tier) {
                <tr [class.current]="t.tier === d.tier">
                  <th scope="row"><app-tier-gem [class]="'dot tier-' + t.tier" />{{ t.name }}@if (t.tier === d.tier) {<small>（目前）</small>}</th>
                  <td>{{ t.tier === 'white' ? '註冊即享' : 'NT$ ' + money(t.minSpend) + ' 以上' }}</td>
                  <td>{{ shipping(t) }}</td>
                  <td>{{ t.tier === 'white' ? '會員價、點數回饋、生日禮' : '升級禮券、等級專屬活動與優惠券、點數商城限定兌換' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>

        <h3>等級說明</h3>
        <ul class="rules">
          <li>消費額以近 12 個月內「已完成」訂單的實付商品金額計算（不含運費；退款會扣除；點數商城兌換不計入）。</li>
          <li>達到門檻即自動升級，升級後等級保留 12 個月；期滿時依當時近 12 個月消費重新評估，達標即續保，未達標則調整為符合的等級。</li>
          <li>若升級所依據的訂單退款後未達門檻，等級將調整回符合的等級。</li>
          <li>升級禮券會放在「<a routerLink="/member/coupons">我的優惠券</a>」，等級變動時會另行通知。</li>
        </ul>

        @if ((d.history ?? []).length) {
          <h3>等級紀錄</h3>
          <ul class="history">
            @for (e of d.history; track $index) { <li><time>{{ date(e.at) }}</time>{{ reason(e) }}：{{ name(e.from) }} → {{ name(e.to) }}</li> }
          </ul>
        }
      }
    }
  </section>`,
  styles: `
    .tier-page h2 { margin: 0 0 16px; }
    .tier-page h3 { margin: 28px 0 10px; font-size: 17px; }
    .card { padding: 22px; border: 1px solid #dce2d8; border-radius: 12px; background: #fff; text-align: center; }
    .card.tier-white { background: linear-gradient(135deg, #fff, #f1f3f1); }
    .card.tier-blue { border-color: #b9cde6; background: linear-gradient(135deg, #fff, #eaf1fa); }
    .card.tier-red { border-color: #e6bcb8; background: linear-gradient(135deg, #fff, #fbecea); }
    .label { margin: 0; color: #5d6b60; font-size: 14px; }
    .name { margin: 6px 0; font-size: 26px; font-weight: 700; color: #2f4b3c; }
    .gem { margin-right: 8px; }
    .tier-white .gem, .dot.tier-white { color: #9aa3a0; }
    .tier-blue .gem, .dot.tier-blue { color: #2f6db5; }
    .tier-red .gem, .dot.tier-red { color: #b3261e; }
    .meta { margin: 0 0 12px; color: #5d6b60; font-size: 14px; }
    .spend { margin: 0 0 12px; }
    .progress { height: 10px; max-width: 420px; margin: 0 auto 8px; border-radius: 999px; background: #e6ebe4; overflow: hidden; }
    .progress span { display: block; height: 100%; border-radius: 999px; background: #5f7f6a; }
    .next { margin: 0; color: #38443d; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; background: #fff; font-size: 14px; }
    th, td { padding: 10px 12px; border-bottom: 1px solid #e6ebe4; text-align: center; }
    thead th { background: #f4f6f2; font-weight: 600; }
    tbody th { font-weight: 600; white-space: nowrap; }
    tbody th small { margin-left: 4px; color: #5d6b60; font-weight: 400; }
    tr.current { background: #f8faf6; }
    .dot { margin-right: 6px; }
    .rules { margin: 0; padding-left: 20px; line-height: 1.8; color: #38443d; }
    .history { margin: 0; padding: 0; list-style: none; }
    .history li { padding: 8px 0; border-bottom: 1px solid #eef1ec; }
    .history time { display: inline-block; min-width: 110px; color: #5d6b60; }
    .note { color: #5d6b60; }
    .error { color: #b3261e; }
    td:nth-child(2), td:nth-child(3), thead th { white-space: nowrap; }
    @media (max-width: 720px) { table { min-width: 600px; } th, td { padding: 8px 8px; font-size: 13px; } td:last-child { min-width: 200px; } }
  `,
})
export class MemberTierPage {
  private http = inject(HttpClient);
  data = signal<TierSummary | null>(null);
  error = signal('');
  readonly percent = computed(() => {
    const d = this.data(), n = d?.next;
    if (!n || !n.minSpend) return 100;
    return Math.max(0, Math.min(100, Math.floor(((d?.spend ?? 0) / n.minSpend) * 100)));
  });
  constructor() {
    this.http.get<TierSummary>(`${environment.apiUrl}/member/tier`).subscribe({
      next: (r) => this.data.set(r),
      error: (e: HttpErrorResponse) => this.error.set(e.error?.message || '會員等級暫時無法使用，請稍後再試'),
    });
  }
  money(n: number) { return Number(n || 0).toLocaleString('en-US'); }
  /** Taipei calendar date. */
  date(iso: string) { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '/') : ''; }
  name(t: MemberTier) { return TIER_NAMES[t] ?? t; }
  reason(e: TierEvent) { return REASONS[e.reason] ?? '調整'; }
  shipping(t: TierRow) {
    if (t.tier === 'white' || t.freeShippingMin === null) return '依一般免運規則';
    return t.freeShippingMin === 0 ? '全館免運' : `滿 NT$ ${this.money(t.freeShippingMin)} 免運`;
  }
}
