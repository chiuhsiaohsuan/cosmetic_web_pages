import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';
import { fadingNotice } from '../admin-notice';

interface TierSetting { tier: 'blue' | 'red'; name: string; minSpend: number; freeShippingMin: number | null; version: string; }
interface TierForm { tier: 'blue' | 'red'; name: string; minSpend: string; freeShippingMin: string; version: string; }

/** 後台 › 會員等級 (084): the 12-month spend each tier needs and its own 免運門檻. */
@Component({
  selector: 'app-member-tiers-admin',
  imports: [FormsModule, RouterLink],
  template: `<section class="tier-admin">
    <header class="page-header"><div><h1>會員等級</h1></div></header>
    @if (error()) { <p class="notice error" role="alert">{{ error() }} <button type="button" (click)="load()" class="refresh-btn" aria-label="重新載入" title="重新載入">↻</button></p> }
    @if (message()) { <p class="notice success" role="status">{{ message() }}</p> }
    @if (loading() && !rows().length) { <p class="muted">讀取中…</p> }
    @else if (rows().length) {
      <form class="admin-list-card" (ngSubmit)="save()">
        <header class="admin-list-header"><h2>升級門檻與免運</h2><span>以會員近 12 個月「已完成」訂單的實付商品金額計算（不含運費，扣除退款）</span></header>
        <div class="admin-table-scroll" tabindex="0">
          <table class="tier-table">
            <thead><tr><th>等級</th><th>近 12 個月消費滿（NT$）</th><th>免運門檻（NT$）</th></tr></thead>
            <tbody>
              <tr><td><strong>白鑽會員</strong><small>一般會員，註冊即是</small></td><td>—</td><td>依一般免運規則</td></tr>
              @for (r of rows(); track r.tier) {
                <tr>
                  <td><strong [class]="'name-' + r.tier">{{ r.name }}</strong><small>{{ r.tier === 'blue' ? 'VIP' : 'VVIP' }}</small></td>
                  <td><input type="number" min="1" step="1" inputmode="numeric" [name]="r.tier + '-min'" [(ngModel)]="r.minSpend" [attr.aria-label]="r.name + '升級門檻'" required /></td>
                  <td><input type="number" min="0" step="1" inputmode="numeric" [name]="r.tier + '-ship'" [(ngModel)]="r.freeShippingMin" [attr.aria-label]="r.name + '免運門檻'" placeholder="留空：依一般規則" />
                    <small>0 表示全館免運</small></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <ul class="rules">
          <li>達到門檻即自動升級，等級保留 12 個月；期滿依近 12 個月消費重新評估（續保或調整）。</li>
          <li>升級所依據的訂單退款後未達門檻，會調整回符合的等級。</li>
          <li>升級禮券請到「<a routerLink="/admin/coupons">優惠券</a>」建立自動發放「藍鑽升級禮」/「紅鑽升級禮」；等級專屬活動在「<a routerLink="/admin/promotions">行銷活動</a>」選擇適用對象；限定兌換在「<a routerLink="/admin/points-mall">點數商城</a>」設定。</li>
          <li>個別會員的等級可在「<a routerLink="/admin/members">會員管理</a>」查看並手動調整。</li>
        </ul>
        <div class="form-actions"><button type="submit" class="primary" [disabled]="saving()">{{ saving() ? '儲存中…' : '儲存設定' }}</button></div>
      </form>
    }
  </section>`,
  styles: `
    .tier-admin { display: grid; gap: 16px; }
    .tier-table th, .tier-table td { text-align: center; vertical-align: middle; }
    .tier-table td strong { display: block; font-weight: 500; }
    .tier-table td small { display: block; margin-top: 2px; color: #6b766e; font-size: 12px; }
    .tier-table input { width: 160px; text-align: center; }
    .name-blue { color: #2c4f7c; } .name-red { color: #9e2f26; }
    .rules { margin: 12px 16px; padding-left: 20px; color: #4f5b53; font-size: 13px; line-height: 1.8; }
    .form-actions { display: flex; justify-content: center; padding: 0 16px 16px; }
  `,
})
export class MemberTiersAdmin {
  private http = inject(HttpClient);
  private readonly url = `${environment.adminApiUrl}/member-tiers/settings`;
  rows = signal<TierForm[]>([]);
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = fadingNotice();
  constructor() { this.load(); }
  private apply(tiers: TierSetting[]) {
    this.rows.set(tiers.map((t) => ({ tier: t.tier, name: t.name, minSpend: String(t.minSpend), freeShippingMin: t.freeShippingMin === null ? '' : String(t.freeShippingMin), version: t.version })));
  }
  load() {
    this.loading.set(true); this.error.set('');
    this.http.get<{ tiers: TierSetting[] }>(this.url).subscribe({
      next: (r) => { this.loading.set(false); this.apply(r.tiers); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '會員等級設定載入失敗'); },
    });
  }
  save() {
    if (this.saving()) return;
    this.saving.set(true); this.error.set('');
    const tiers = this.rows().map((r) => ({ tier: r.tier, minSpend: String(r.minSpend ?? '').trim(), freeShippingMin: String(r.freeShippingMin ?? '').trim(), version: r.version }));
    this.http.put<{ tiers: TierSetting[] }>(this.url, { tiers }).subscribe({
      next: (r) => { this.saving.set(false); this.apply(r.tiers); this.message.set('已儲存會員等級設定'); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.error.set(e.error?.message || '儲存失敗，請稍後再試'); },
    });
  }
}
