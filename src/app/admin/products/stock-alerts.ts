import { Component, OnInit, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../enviroments/enviroment';
import { AdminTodos } from '../admin-todos';

export interface StockAlertItem { skuId: string; familyId: string; name: string; label: string | null; code: string | null; stock: number; waiting: number }
export interface StockAlerts { threshold: number; saved: boolean; available: boolean; low: number; soldOut: number; more: boolean; items: StockAlertItem[] }
export const STOCK_ALERTS_API = environment.apiUrl + '/v2/admin/stock-alerts';

/**
 * 庫存提醒: product options on sale whose stock is at or below the threshold (已售完 first), with how many members
 * wait for 到貨通知. The threshold is set here; 今日待辦 counts the same list.
 */
@Component({
  selector: 'app-stock-alerts',
  imports: [FormsModule, RouterLink, DecimalPipe],
  template: `
    <section class="stock-alerts">
      <header class="page-header">
        <div><h1>庫存提醒</h1></div>
        <div class="header-actions">
          <a class="admin-secondary-link admin-action-link" routerLink="/admin/products">商品管理</a>
          <a class="admin-secondary-link admin-action-link" routerLink="/admin/products/stock-movements">庫存異動紀錄</a>
          <button type="button" class="refresh-btn secondary" (click)="load()" [disabled]="loading()" aria-label="重新整理" title="重新整理">↻</button>
        </div>
      </header>
      @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
      @if (message()) { <p class="notice success" role="status">{{ message() }}</p> }
      @if (data(); as d) {
        @if (!d.available) { <p class="notice error" role="alert">資料庫尚未套用 072，門檻暫時使用預設值 {{ d.threshold }}，無法在此變更。</p> }
        <form class="threshold" (ngSubmit)="save()">
          <label for="stock-threshold">低庫存門檻</label>
          <input id="stock-threshold" name="threshold" type="number" min="0" max="9999" step="1" [(ngModel)]="threshold" [disabled]="!d.available || saving()" required />
          <span>件以下列入提醒（0 = 只提醒已售完）</span>
          <button type="submit" class="action-info" [disabled]="!d.available || saving() || threshold === d.threshold">{{ saving() ? '儲存中…' : '儲存' }}</button>
        </form>
        <section class="admin-list-card">
          <header class="admin-list-header"><h2>已售完 {{ d.soldOut }} 項・低庫存 {{ d.low }} 項</h2><span>販售中的實體商品規格</span></header>
          @if (!d.items.length) { <p class="muted empty">目前沒有庫存在門檻以下的規格。</p> }
          @else {
            <div class="admin-table-scroll" tabindex="0">
              <table class="stock-table">
                <thead><tr><th scope="col">商品</th><th scope="col">規格</th><th scope="col">商品編號</th><th scope="col">庫存</th><th scope="col">到貨通知</th><th scope="col"></th></tr></thead>
                <tbody>
                  @for (i of d.items; track i.skuId) {
                    <tr [class.out]="i.stock <= 0">
                      <td>{{ i.name }}</td>
                      <td>{{ i.label || '—' }}</td>
                      <td>{{ i.code || '—' }}</td>
                      <td><strong>{{ i.stock <= 0 ? '已售完' : (i.stock | number) }}</strong></td>
                      <td>{{ i.waiting ? i.waiting + ' 人登記' : '—' }}</td>
                      <td><a [routerLink]="['/admin/products/families', i.familyId]">調整庫存</a></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            @if (d.more) { <p class="muted">只列出前 500 項，請先補貨或調高門檻後重新整理。</p> }
          }
        </section>
      } @else if (loading()) { <p class="muted">讀取中…</p> }
    </section>
  `,
  styles: `
    .stock-alerts { display: grid; gap: 16px; }
    .threshold { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .threshold input { width: 96px; }
    .threshold span { color: #6b766e; font-size: 13px; }
    .stock-table { width: 100%; }
    .stock-table th, .stock-table td { text-align: center; vertical-align: middle; }
    .stock-table td strong { font-weight: 600; }
    .stock-table tr.out td strong { color: #a2402f; }
    .muted { margin: 0; color: #6b766e; font-size: 13px; }
    .empty { padding: 16px; text-align: center; }
  `,
})
export class StockAlertsPage implements OnInit {
  private http = inject(HttpClient);
  private todos = inject(AdminTodos);
  data = signal<StockAlerts | null>(null);
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = signal('');
  threshold = 5;

  ngOnInit() { void this.load(); }
  async load() {
    this.loading.set(true); this.error.set('');
    try {
      const d = await firstValueFrom(this.http.get<StockAlerts>(STOCK_ALERTS_API, { withCredentials: true }));
      this.data.set(d); this.threshold = d.threshold;
    } catch (e) { this.error.set((e as HttpErrorResponse).error?.message || '讀取失敗，請稍後再試。'); }
    finally { this.loading.set(false); }
  }
  async save() {
    const v = Number(this.threshold);
    if (!Number.isInteger(v) || v < 0 || v > 9999) { this.error.set('門檻請輸入 0 到 9999 的整數'); return; }
    this.saving.set(true); this.error.set(''); this.message.set('');
    try {
      await firstValueFrom(this.http.put(STOCK_ALERTS_API, { threshold: v }, { withCredentials: true }));
      this.message.set('已儲存低庫存門檻。');
      await this.load();
      void this.todos.refresh(true);
    } catch (e) { this.error.set((e as HttpErrorResponse).error?.message || '儲存失敗，請稍後再試。'); }
    finally { this.saving.set(false); }
  }
}
