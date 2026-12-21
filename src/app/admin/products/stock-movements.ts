import { Component, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';

export interface StockMovement {
  id: string; type: string; typeLabel: string; delta: number; before: number; after: number; reason: string; at: string;
  skuId: string; code: string; label: string; familyId: string; product: string; orderId: string | null; orderNo: string | null; actor: string | null;
}
export interface StockMovementPage { types: Record<string, string>; total: number; page: number; pages: number; items: StockMovement[] }
export const STOCK_MOVEMENTS_API = environment.apiUrl + '/v2/admin/stock-movements';

/**
 * 庫存異動紀錄: every change to a product option's stock (訂單售出, 取消退回, 手動調整 / 盤點, 點數兌換 ...), newest first,
 * with the order it came from or who changed it by hand. Read only; stock is changed in 商品與庫存.
 */
@Component({
  selector: 'app-stock-movements',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    <section class="stock-movements">
      <header class="page-header">
        <div><h1>庫存異動紀錄</h1>
          <p class="lead">每一次庫存增減都會留下紀錄：訂單售出、取消退回、手動調整與盤點匯入、點數兌換。日期以台北時間計。</p></div>
        <div class="header-actions">
          <a class="admin-secondary-link admin-action-link" routerLink="/admin/products">商品管理</a>
          <button type="button" class="refresh-btn secondary" (click)="load()" [disabled]="loading()" aria-label="重新整理" title="重新整理">↻</button>
        </div>
      </header>
      <form class="filters-bar" (ngSubmit)="search()">
        <label>搜尋<input name="q" [(ngModel)]="q" maxlength="60" placeholder="商品名稱、規格、貨號、訂單編號或原因" /></label>
        <label>類型
          <select name="type" [(ngModel)]="type">
            <option value="">全部</option>
            @for (t of typeList(); track t[0]) { <option [value]="t[0]">{{ t[1] }}</option> }
          </select>
        </label>
        <label>開始日期<input name="from" type="date" [(ngModel)]="from" /></label>
        <label>結束日期<input name="to" type="date" [(ngModel)]="to" /></label>
        <div class="buttons">
          <button type="submit" [disabled]="loading()">查詢</button>
          <button type="button" class="secondary" (click)="clear()" [disabled]="loading()">清除條件</button>
        </div>
      </form>
      @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
      @if (loading() && !items().length) { <p role="status">正在載入…</p> }
      @else if (!items().length) { <div class="empty"><p>沒有符合條件的庫存異動。</p></div> }
      @else {
        <p class="count">共 {{ total() }} 筆</p>
        <section class="admin-list-card"><div class="admin-table-scroll" tabindex="0">
          <table class="movement-table">
            <thead><tr><th>時間（台北）</th><th>商品 / 規格</th><th>類型</th><th>增減</th><th>異動前 → 後</th><th>訂單 / 操作人員</th><th>原因</th></tr></thead>
            <tbody>
              @for (m of items(); track m.id) {
                <tr>
                  <td class="nowrap">{{ m.at | date: 'yyyy/MM/dd HH:mm' : 'Asia/Taipei' }}</td>
                  <td class="product"><a [routerLink]="['/admin/products/families', m.familyId]">{{ m.product }}</a>
                    @if (m.label || m.code) { <span>{{ m.label }}@if (m.label && m.code) {・}{{ m.code }}</span> }</td>
                  <td class="nowrap">{{ m.typeLabel }}</td>
                  <td class="delta" [class.up]="m.delta > 0" [class.down]="m.delta < 0">{{ m.delta > 0 ? '+' + m.delta : m.delta }}</td>
                  <td class="nowrap">{{ m.before }} → {{ m.after }}</td>
                  <td>@if (m.orderId) { <a [routerLink]="['/admin/orders']" [queryParams]="{ orderId: m.orderId }">{{ m.orderNo || '#' + m.orderId }}</a> }
                    @else if (m.actor) { {{ m.actor }} } @else { — }</td>
                  <td class="reason">{{ m.reason || '—' }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div></section>
        @if (pages() > 1) {
          <nav class="pager" aria-label="分頁">
            <button type="button" class="secondary" [disabled]="page() <= 1 || loading()" (click)="go(page() - 1)">上一頁</button>
            <span>{{ page() }} / {{ pages() }}</span>
            <button type="button" class="secondary" [disabled]="page() >= pages() || loading()" (click)="go(page() + 1)">下一頁</button>
          </nav>
        }
      }
    </section>
  `,
  styles: `
    .stock-movements { display: grid; gap: 16px; }
    .page-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .header-actions { display: flex; align-items: center; gap: 8px; flex: none; }
    .filters-bar { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: center; gap: 12px; padding: 14px 16px; border: 1px solid #dce2d8; border-radius: 12px; background: #fff; }
    .filters-bar label { display: flex; flex-direction: column; gap: 5px; font-size: 13px; color: #4b5d50; }
    .filters-bar input, .filters-bar select { padding: 8px 10px; border: 1px solid #c9d1cc; border-radius: 8px; font: inherit; font-size: 14px; background: #fff; }
    .filters-bar input[name=q] { width: 300px; }
    .buttons { display: flex; gap: 8px; }
    .count { margin: 0; color: #66736a; font-size: 13px; text-align: center; }
    .movement-table { width: 100%; border-collapse: collapse; }
    .movement-table th, .movement-table td { padding: 10px 12px; border-bottom: 1px solid #eef1ec; text-align: center; font-size: 14px; vertical-align: middle; }
    .movement-table .nowrap { white-space: nowrap; }
    .movement-table .product { min-width: 180px; }
    .movement-table .product a { display: block; color: #2f4b3c; font-weight: 600; }
    .movement-table .product span { display: block; margin-top: 2px; font-size: 12px; color: #8a958c; }
    .movement-table .delta { font-weight: 700; white-space: nowrap; }
    .movement-table .delta.up { color: #2f7a46; }
    .movement-table .delta.down { color: #b42318; }
    .movement-table td a { color: #2f4b3c; font-weight: 600; }
    .movement-table .reason { max-width: 260px; color: #4b5d50; overflow-wrap: anywhere; }
    .pager { display: flex; justify-content: center; align-items: center; gap: 12px; }
  `,
})
export class StockMovementsPage {
  private http = inject(HttpClient);
  items = signal<StockMovement[]>([]);
  typeList = signal<[string, string][]>([]);
  total = signal(0);
  page = signal(1);
  pages = signal(1);
  loading = signal(false);
  error = signal('');
  q = '';
  type = '';
  from = '';
  to = '';
  constructor() { this.load(); }
  search() { this.page.set(1); this.load(); }
  clear() { this.q = ''; this.type = ''; this.from = ''; this.to = ''; this.search(); }
  go(p: number) { this.page.set(p); this.load(); }
  load() {
    this.loading.set(true); this.error.set('');
    const params: Record<string, string> = { page: String(this.page()) };
    if (this.q.trim()) params['q'] = this.q.trim();
    if (this.type) params['type'] = this.type;
    if (this.from) params['from'] = this.from;
    if (this.to) params['to'] = this.to;
    this.http.get<StockMovementPage>(STOCK_MOVEMENTS_API, { params }).subscribe({
      next: (r) => { this.items.set(r.items); this.typeList.set(Object.entries(r.types)); this.total.set(r.total); this.pages.set(r.pages); this.loading.set(false); },
      error: (e) => { this.loading.set(false); this.items.set([]); this.error.set(e?.error?.message || '庫存異動紀錄暫時無法讀取'); },
    });
  }
}
