import { Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AdminOrderService, OrderExportRow } from '../../services/admin-order';
import { csvCell, downloadText } from '../products/inventory-export';
import { taipeiDate } from './admin-cod-report';

const COLUMNS: [string, (r: OrderExportRow) => string | number][] = [
  ['訂單編號', (r) => r.orderNo], ['下單時間', (r) => r.createdAt], ['訂單狀態', (r) => r.orderStatus],
  ['付款方式', (r) => r.paymentMethod], ['付款狀態', (r) => r.paymentStatus], ['付款時間', (r) => r.paidAt],
  ['出貨時間', (r) => r.shippedAt], ['完成時間', (r) => r.completedAt], ['購買身分', (r) => r.buyer], ['會員姓名', (r) => r.memberName],
  ['收件人', (r) => r.receiverName], ['電話', (r) => r.receiverPhone], ['Email', (r) => r.receiverEmail], ['寄送方式', (r) => r.delivery],
  ['地址 / 門市', (r) => r.address], ['商品明細', (r) => r.items], ['件數', (r) => r.quantity], ['商品金額', (r) => r.goods],
  ['運費', (r) => r.shippingFee], ['折扣', (r) => r.discount], ['訂單金額', (r) => r.total], ['優惠代碼', (r) => r.coupon], ['取消原因', (r) => r.cancelReason],
];

/** CSV (UTF-8 with BOM, CRLF) for Excel: one row per order, then the totals. */
export function ordersCsv(rows: OrderExportRow[]): string {
  const lines = [COLUMNS.map(([h]) => csvCell(h)).join(',')];
  for (const r of rows) lines.push(COLUMNS.map(([, v]) => csvCell(v(r))).join(','));
  const sum = (f: (r: OrderExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  lines.push(COLUMNS.map(([h], i) => csvCell(i === 0 ? '合計' : i === 1 ? `${rows.length} 筆` : h === '件數' ? sum((r) => r.quantity)
    : h === '商品金額' ? sum((r) => r.goods) : h === '運費' ? sum((r) => r.shippingFee) : h === '折扣' ? sum((r) => r.discount) : h === '訂單金額' ? sum((r) => r.total) : '')).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/**
 * 訂單匯出: the orders placed in a date range (Taipei days, at most 366), optionally by how they were paid and their
 * state, downloaded as a CSV file that Excel opens directly.
 */
@Component({
  selector: 'app-admin-order-export',
  imports: [FormsModule],
  template: `
    <section class="order-export" aria-label="匯出訂單">
      <header class="report-head">
        <h2>匯出訂單</h2>
        <button type="button" class="icon-btn" aria-label="收合" title="收合" (click)="closed.emit()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>
        </button>
      </header>
      <form class="report-range" (ngSubmit)="download()">
        <label>下單日期（起）<input name="exportFrom" type="date" [(ngModel)]="from" required /></label>
        <label>下單日期（迄）<input name="exportTo" type="date" [(ngModel)]="to" required /></label>
        <label>付款方式
          <select name="exportPayment" [(ngModel)]="payment">
            <option value="all">全部</option>
            <option value="bank_transfer">銀行轉帳</option>
            <option value="online">線上付款（信用卡 / ATM / 超商代碼）</option>
            <option value="cash_on_delivery">超商取貨付款</option>
            <option value="points">點數兌換</option>
          </select>
        </label>
        <label>訂單狀態
          <select name="exportStatus" [(ngModel)]="status">
            <option value="all">全部</option>
            <option value="paid">已付款</option>
            <option value="unpaid">未付款（未取消）</option>
            <option value="cancelled">已取消</option>
          </select>
        </label>
        <button type="submit" class="action-info" [disabled]="loading()">{{ loading() ? '匯出中…' : '下載 CSV' }}</button>
      </form>
      <p class="muted">每筆訂單一列，含商品明細、運費、折扣與訂單金額，最後一列為合計；可直接用 Excel 開啟。一次最多 366 天、5000 筆。</p>
      @if (message()) { <p role="status" [class.err]="failed()">{{ message() }}</p> }
    </section>
  `,
  styles: `
    .order-export { border: 1px solid #d7e2d3; border-radius: 10px; padding: 14px 16px; margin: 0 0 16px; background: #f8fbf6; display: grid; gap: 10px; }
    .report-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .report-head h2 { margin: 0; font-size: 17px; }
    .icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; min-height: 36px; margin: 0; padding: 0;
      border: 1px solid transparent !important; border-radius: 50% !important; background: transparent !important; color: #5a6b5c !important; cursor: pointer; }
    .icon-btn svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    button.icon-btn:hover:not(:disabled) { border-color: #d5ddd3 !important; background: #f1f5ef !important; color: #2f4a37 !important; }
    .icon-btn:focus-visible { outline: 2px solid #31533c; outline-offset: 2px; }
    .report-range { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; }
    .report-range label { display: grid; gap: 4px; font-size: 13px; }
    .muted { margin: 0; color: #6b7568; font-size: 13px; }
    p[role=status] { margin: 0; font-size: 14px; }
    .err { color: #a2402f; }
  `,
})
export class AdminOrderExport {
  closed = output<void>();
  private api = inject(AdminOrderService);
  from = taipeiDate().slice(0, 8) + '01';
  to = taipeiDate();
  payment = 'all';
  status = 'all';
  loading = signal(false);
  message = signal('');
  failed = signal(false);

  async download() {
    if (this.loading()) return;
    this.loading.set(true); this.message.set(''); this.failed.set(false);
    try {
      const r = await firstValueFrom(this.api.exportOrders({ from: this.from, to: this.to, payment: this.payment, status: this.status }));
      if (!r.items.length) { this.message.set('這段期間沒有符合條件的訂單。'); return; }
      downloadText(ordersCsv(r.items), `訂單匯出_${this.from.replace(/-/g, '')}-${this.to.replace(/-/g, '')}.csv`);
      this.message.set(`已匯出 ${r.items.length} 筆訂單。`);
    } catch (e) {
      this.failed.set(true);
      this.message.set((e as HttpErrorResponse).error?.message || '匯出失敗，請稍後再試。');
    } finally { this.loading.set(false); }
  }
}
