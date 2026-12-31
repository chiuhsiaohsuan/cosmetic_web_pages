import { Component, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';

interface Count { label: string; count: number; }
export interface MemberAnalysis {
  asOf: string;
  totals: { members: number; active: number; buyers: number; buyerRate: number; newThisMonth: number; lineBound: number; lineReachable: number };
  registrations: { months: { month: string; count: number }[]; before: number } | null;
  tiers: { key: string; label: string; count: number; share: number }[] | null;
  sources: { key: string; label: string; count: number }[] | null;
  occupations: { top: Count[]; answered: number; unanswered: number } | null;
  ages: Count[];
  birthMonths: { month: number; count: number }[];
  counties: { top: Count[]; unknown: number };
  recency: Count[];
  bySource: { key: string; label: string; members: number; buyers: number; orders: number; revenue: number; perMember: number }[];
  /** 儲值會員 (null before 091; missing from an older server). */
  storedValue?: { holders: number; principal: number; bonus: number; average: number; idle: Count[] } | null;
}

/** 後台 › 會員管理 › 會員分析: who the members are (as of now), read only. */
@Component({
  selector: 'app-admin-member-analysis',
  imports: [DecimalPipe],
  styleUrls: ['../reports/sales-report.css'],
  styles: `
    .analysis { gap: 16px; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .head p { margin: 0; color: var(--text-secondary); font-size: 13px; }
    .bars li { grid-template-columns: 120px 1fr 64px; }
    .bars.months li { grid-template-columns: 76px 1fr 48px; }
    td.text { text-align: left; }
    td { white-space: nowrap; }
    .panel h2.sub { margin-top: 22px; }
    @media (max-width: 600px) { .bars li { grid-template-columns: 96px 1fr 56px; } }
  `,
  template: `<div class="sales-report analysis">
    <div class="head">
      <p>@if (data(); as d) { 統計至 {{ time(d.asOf) }}，不含已刪除的帳號與訪客結帳。 }</p>
      <button type="button" class="refresh-btn secondary" (click)="load()" [disabled]="loading()" aria-label="重新整理會員分析" title="重新整理會員分析">↻</button>
    </div>
    @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
    @if (data(); as d) {
      <div class="tiles" [class.dim]="loading()">
        <div class="tile"><span>會員總數</span><strong>{{ d.totals.members | number }}</strong>@if (d.totals.members - d.totals.active) {<small>停權 {{ d.totals.members - d.totals.active }} 位</small>}</div>
        <div class="tile"><span>本月新註冊</span><strong>{{ d.registrations ? (d.totals.newThisMonth | number) : '—' }}</strong></div>
        <div class="tile"><span>曾消費會員</span><strong>{{ d.totals.buyers | number }}</strong><small>占 {{ d.totals.buyerRate }}%</small></div>
        <div class="tile"><span>已綁定 LINE</span><strong>{{ d.totals.lineBound | number }}</strong><small>可推播 {{ d.totals.lineReachable }} 位</small></div>
      </div>

      <div class="split" [class.dim]="loading()">
        <section class="panel" aria-labelledby="ma-reg">
          <h2 id="ma-reg">每月新註冊（近 12 個月）</h2>
          @if (d.registrations; as r) {
            <ul class="bars months">
              @for (m of r.months; track m.month) {
                <li><span class="name">{{ month(m.month) }}</span><span class="track">@if (m.count) {<span class="fill" [style.width.%]="pct(m.count, max(r.months))"></span>}</span><span class="value">{{ m.count }}</span></li>
              }
            </ul>
            <p class="note">從 2026/12/25 起記錄註冊時間；更早註冊的 {{ r.before }} 位會員不列入每月統計。</p>
          } @else { <p class="empty">資料庫尚未套用 088，還沒有註冊時間。</p> }
        </section>

        <section class="panel" aria-labelledby="ma-tier">
          <h2 id="ma-tier">會員等級</h2>
          @if (d.tiers; as tiers) {
            <ul class="bars">
              @for (t of tiers; track t.key) {
                <li><span class="name">{{ t.label }}</span><span class="track">@if (t.count) {<span class="fill" [style.width.%]="pct(t.count, max(tiers))"></span>}</span><span class="value">{{ t.count }}<small>{{ t.share }}%</small></span></li>
              }
            </ul>
          } @else { <p class="empty">資料庫尚未套用 084（會員等級）。</p> }
          <h2 class="sub">最近一次消費</h2>
          <ul class="bars">
            @for (r of d.recency; track r.label) {
              <li><span class="name">{{ r.label }}</span><span class="track">@if (r.count) {<span class="fill" [style.width.%]="pct(r.count, max(d.recency))"></span>}</span><span class="value">{{ r.count }}</span></li>
            }
          </ul>
          <p class="note">以已付款、未取消的訂單計算（點數兌換不算）。</p>
        </section>
      </div>

      @if (d.storedValue; as sv) {
        <section class="panel" aria-labelledby="ma-sv" [class.dim]="loading()">
          <h2 id="ma-sv">儲值會員</h2>
          <div class="tiles">
            <div class="tile"><span>有儲值金餘額</span><strong>{{ sv.holders | number }}</strong><small>位會員</small></div>
            <div class="tile"><span>未使用本金</span><strong>NT$ {{ sv.principal | number }}</strong></div>
            <div class="tile"><span>未使用贈送金</span><strong>NT$ {{ sv.bonus | number }}</strong></div>
            <div class="tile"><span>平均餘額</span><strong>NT$ {{ sv.average | number }}</strong></div>
          </div>
          @if (sv.holders) {
            <h2 class="sub">最近一次使用儲值金</h2>
            <ul class="bars">
              @for (r of sv.idle; track r.label) {
                <li><span class="name">{{ r.label }}</span><span class="track">@if (r.count) {<span class="fill" [style.width.%]="pct(r.count, max(sv.idle))"></span>}</span><span class="value">{{ r.count }}</span></li>
              }
            </ul>
            <p class="note">只算目前仍有餘額的會員。久未使用的會員可在「儲值金」頁查看明細，或主動聯繫安排療程。</p>
          }
        </section>
      }

      <div class="split" [class.dim]="loading()">
        <section class="panel" aria-labelledby="ma-src">
          <h2 id="ma-src">得知管道</h2>
          @if (d.sources; as sources) {
            <ul class="bars">
              @for (s of sources; track s.key) {
                <li><span class="name">{{ s.label }}</span><span class="track">@if (s.count) {<span class="fill" [style.width.%]="pct(s.count, max(sources))"></span>}</span><span class="value">{{ s.count }}</span></li>
              }
            </ul>
            @if (d.bySource.length) {
              <div class="table-scroll"><table>
                <thead><tr><th scope="col">得知管道</th><th scope="col">會員</th><th scope="col">曾消費</th><th scope="col">累計消費</th><th scope="col">平均每位</th></tr></thead>
                <tbody>
                  @for (s of d.bySource; track s.key) {
                    <tr><td class="text">{{ s.label }}</td><td>{{ s.members }}</td><td>{{ s.buyers }}</td><td>NT$ {{ s.revenue | number }}</td><td>NT$ {{ s.perMember | number }}</td></tr>
                  }
                </tbody>
              </table></div>
            }
            <p class="note">得知管道從 2026/12/28 起於註冊時填寫；更早的會員列為「未填寫」。</p>
          } @else { <p class="empty">資料庫尚未套用 086（註冊問卷）。</p> }
        </section>

        <section class="panel" aria-labelledby="ma-job">
          <h2 id="ma-job">職業（前 10 名）</h2>
          @if (d.occupations; as o) {
            @if (o.top.length) {
              <ul class="bars">
                @for (j of o.top; track j.label) {
                  <li><span class="name">{{ j.label }}</span><span class="track"><span class="fill" [style.width.%]="pct(j.count, max(o.top))"></span></span><span class="value">{{ j.count }}</span></li>
                }
              </ul>
            } @else { <p class="empty">還沒有會員填寫職業。</p> }
            <p class="note">職業為選填：{{ o.answered }} 位有填、{{ o.unanswered }} 位未填；依會員填寫的文字統計。</p>
          } @else { <p class="empty">資料庫尚未套用 086（註冊問卷）。</p> }
        </section>
      </div>

      <div class="split" [class.dim]="loading()">
        <section class="panel" aria-labelledby="ma-age">
          <h2 id="ma-age">年齡</h2>
          <ul class="bars">
            @for (a of d.ages; track a.label) {
              <li><span class="name">{{ a.label }}</span><span class="track">@if (a.count) {<span class="fill" [style.width.%]="pct(a.count, max(d.ages))"></span>}</span><span class="value">{{ a.count }}</span></li>
            }
          </ul>
        </section>
        <section class="panel" aria-labelledby="ma-bday">
          <h2 id="ma-bday">生日月份</h2>
          <ul class="bars months">
            @for (b of d.birthMonths; track b.month) {
              <li><span class="name">{{ b.month }} 月</span><span class="track">@if (b.count) {<span class="fill" [style.width.%]="pct(b.count, maxMonth(d.birthMonths))"></span>}</span><span class="value">{{ b.count }}</span></li>
            }
          </ul>
          <p class="note">可用來預估每月的生日券發放數量。</p>
        </section>
      </div>

      <section class="panel" aria-labelledby="ma-county" [class.dim]="loading()">
        <h2 id="ma-county">居住縣市</h2>
        @if (d.counties.top.length) {
          <ul class="bars">
            @for (c of d.counties.top; track c.label) {
              <li><span class="name">{{ c.label }}</span><span class="track"><span class="fill" [style.width.%]="pct(c.count, max(d.counties.top))"></span></span><span class="value">{{ c.count }}</span></li>
            }
          </ul>
        } @else { <p class="empty">還沒有會員儲存收件地址。</p> }
        <p class="note">依會員的預設收件地址（沒有預設時用最新一筆）；{{ d.counties.unknown }} 位會員沒有儲存地址。</p>
      </section>
    } @else if (loading()) { <p role="status">正在載入…</p> }
  </div>`,
})
export class AdminMemberAnalysis {
  private http = inject(HttpClient);
  data = signal<MemberAnalysis | null>(null);
  loading = signal(false);
  error = signal('');
  constructor() { this.load(); }
  load() {
    this.loading.set(true); this.error.set('');
    this.http.get<MemberAnalysis>(`${environment.adminApiUrl}/member-analysis`).subscribe({
      next: (r) => { this.data.set(r); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '會員分析暫時無法載入，請稍後再試'); },
    });
  }
  max(rows: { count: number }[]) { return Math.max(1, ...rows.map((r) => r.count)); }
  maxMonth(rows: { count: number }[]) { return this.max(rows); }
  pct(n: number, max: number) { return (n / max) * 100; }
  month(m: string) { return m.slice(0, 4) + '/' + m.slice(5); }
  time(iso: string) { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/') : ''; }
}
