import { Component, effect, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TierGem } from '../../shared/tier-gem';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';

type Tier = 'white' | 'blue' | 'red';
interface TierHistory { from: Tier; to: Tier; reason: string; spend: number; note: string; actor: string | null; at: string; }
export const ADMIN_TIER_NAMES: Record<Tier, string> = { white: '白鑽會員', blue: '藍鑽會員', red: '紅鑽會員' };
const REASONS: Record<string, string> = { upgrade: '自動升級', renew: '期滿續保', downgrade: '期滿調整', refund: '退款後調整', manual: '後台調整' };

/** 會員等級 (084) in 後台 › 會員管理 › 查看: the tier, when it is reviewed, its history and a manual change. */
@Component({
  selector: 'app-member-tier-panel',
  imports: [DatePipe, FormsModule, TierGem],
  template: `<section class="tier-panel" aria-labelledby="tier-panel-title">
    <h4 id="tier-panel-title">會員等級</h4>
    <p class="now"><app-tier-gem [class]="'gem tier-' + (tier() || 'white')" />{{ name(tier() || 'white') }}
      @if (until()) { <small>保留至 {{ until() | date: 'yyyy/MM/dd' : '+0800' }}</small> }</p>
    <form class="change" (ngSubmit)="save()">
      <label>調整為
        <select name="tier" [(ngModel)]="target" [disabled]="busy()">
          @for (t of tiers; track t) { <option [value]="t">{{ name(t) }}</option> }
        </select>
      </label>
      <label>備註 <input name="note" [(ngModel)]="note" maxlength="100" placeholder="選填，例如：VIP 客戶" [disabled]="busy()" /></label>
      <button type="submit" [disabled]="busy() || target === (tier() || 'white')">{{ busy() ? '處理中…' : '調整等級' }}</button>
    </form>
    <p class="hint">手動調整的等級同樣保留 12 個月，期滿後依消費重新評估；調整為白鑽則不設期限。</p>
    @if (error()) { <p class="admin-field-error" role="alert">{{ error() }}</p> }
    @if (done()) { <p class="ok" role="status">{{ done() }}</p> }
    @if (history().length) {
      <table class="history">
        <thead><tr><th>時間</th><th>變動</th><th>原因</th><th>近 12 個月消費</th><th>備註</th></tr></thead>
        <tbody>
          @for (h of history(); track $index) {
            <tr><td>{{ h.at | date: 'yyyy/MM/dd HH:mm' : '+0800' }}</td><td>{{ short(h.from) }} → {{ short(h.to) }}</td>
              <td>{{ reason(h.reason) }}@if (h.actor) {（{{ h.actor }}）}</td><td>NT$ {{ h.spend.toLocaleString('en-US') }}</td><td>{{ h.note || '—' }}</td></tr>
          }
        </tbody>
      </table>
    } @else if (!loading()) { <p class="hint">尚無等級紀錄。</p> }
  </section>`,
  styles: `
    .tier-panel { margin-top: 18px; padding-top: 14px; border-top: 1px solid #e6ebe4; }
    .tier-panel h4 { margin: 0 0 8px; }
    .now { margin: 0 0 10px; font-weight: 600; }
    .now small { margin-left: 8px; color: #5d6b60; font-weight: 400; }
    .gem { margin-right: 6px; }
    .gem.tier-white { color: #9aa3a0; } .gem.tier-blue { color: #2f6db5; } .gem.tier-red { color: #b3261e; }
    .change { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 10px; }
    .change label { display: inline-flex; align-items: center; gap: 6px; }
    .change input { width: 200px; }
    .hint { margin: 8px 0 0; color: #5d6b60; font-size: 13px; }
    .ok { color: #2f6b45; }
    .history { width: 100%; margin-top: 10px; border-collapse: collapse; font-size: 13px; }
    .history th, .history td { padding: 6px 8px; border-bottom: 1px solid #eef1ec; text-align: center; }
  `,
})
export class MemberTierPanel {
  private http = inject(HttpClient);
  userId = input.required<number | string>();
  tier = input<Tier | null | undefined>('white');
  until = input<string | null | undefined>(null);
  changed = output<{ tier: Tier; until: string | null }>();
  readonly tiers: Tier[] = ['white', 'blue', 'red'];
  target: Tier = 'white';
  note = '';
  history = signal<TierHistory[]>([]);
  loading = signal(false);
  busy = signal(false);
  error = signal('');
  done = signal('');
  private readonly base = `${environment.adminApiUrl}/member-tiers/members`;
  constructor() {
    effect(() => {
      const id = this.userId();
      this.target = this.tier() || 'white';
      this.load(id);
    });
  }
  name(t: Tier) { return ADMIN_TIER_NAMES[t] ?? t; }
  short(t: Tier) { return (ADMIN_TIER_NAMES[t] ?? t).replace('會員', ''); }
  reason(r: string) { return REASONS[r] ?? r; }
  load(id = this.userId()) {
    this.loading.set(true);
    this.http.get<{ items: TierHistory[] }>(`${this.base}/${id}/history`).subscribe({
      next: (r) => { this.history.set(r.items ?? []); this.loading.set(false); },
      error: () => { this.history.set([]); this.loading.set(false); },
    });
  }
  save() {
    if (this.busy()) return;
    this.busy.set(true); this.error.set(''); this.done.set('');
    this.http.put<{ tier: Tier; name: string; until: string | null }>(`${this.base}/${this.userId()}`, { tier: this.target, note: this.note.trim() }).subscribe({
      next: (r) => {
        this.busy.set(false); this.note = '';
        this.done.set(`已調整為${r.name}`);
        this.changed.emit({ tier: r.tier, until: r.until }); // the parent passes the new tier back: the history reloads
      },
      error: (e: HttpErrorResponse) => { this.busy.set(false); this.error.set(e.error?.message || '調整失敗，請稍後再試'); },
    });
  }
}
