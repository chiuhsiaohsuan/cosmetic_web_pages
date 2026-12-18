import { Component, OnInit, inject, output, signal } from '@angular/core';
import { DecimalPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AdminOrderService, CodCheck, CodCheckItem, CodCollection } from '../../services/admin-order';
import { csvCell, downloadText } from '../products/inventory-export';

import { OrderNoPipe, orderRef } from '../../shared/order-no';
/** YYYY-MM-DD in Taipei. */
export function taipeiDate(at = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** CSV (UTF-8 with BOM, CRLF) of the collected 超商取貨付款 orders, with the total on the last line. */
export function codCsv(r: CodCollection): string {
  const time = (s: string) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(s)).map((x) => [x.type, x.value]));
    return `${p['year']}/${p['month']}/${p['day']} ${p['hour']}:${p['minute']}`;
  };
  const lines = [['取件時間', '訂單編號', '收件人', '物流', '門市', '託運單號', '綠界物流編號', '代收金額'].map(csvCell).join(',')];
  for (const i of r.items) lines.push([time(i.collectedAt), orderRef(i), i.receiverName, i.carrier, i.storeName, i.trackingNumber, i.logisticsId, i.amount].map(csvCell).join(','));
  lines.push(['合計', `${r.count} 筆`, '', '', '', '', '', r.total].map(csvCell).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/**
 * 代收對帳: 超商取貨付款 orders the buyer picked up (so 綠界 collected the money) within a date range, to check
 * against 綠界物流's 代收貨款 statement. Dates are Taipei days, at most 92 days.
 */
@Component({
  selector: 'app-admin-cod-report',
  imports: [OrderNoPipe, FormsModule, DecimalPipe, DatePipe],
  template: `
    <section class="cod-report" aria-label="代收對帳">
      <header class="report-head">
        <h2>代收對帳（超商取貨付款）</h2>
        <button type="button" class="icon-btn" aria-label="收合" title="收合" (click)="closed.emit()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>
        </button>
      </header>
      <form class="report-range" (ngSubmit)="load()">
        <label>取件日期（起）<input name="codFrom" type="date" [(ngModel)]="from" required /></label>
        <label>取件日期（迄）<input name="codTo" type="date" [(ngModel)]="to" required /></label>
        <button type="submit" class="action-info" [disabled]="loading()">{{ loading() ? '查詢中…' : '查詢' }}</button>
        @if (report()?.items?.length) {
          <button type="button" class="secondary" (click)="download()">下載 CSV</button>
          <button type="button" class="secondary" (click)="reconcile()" [disabled]="checking()">{{ checking() ? '向綠界核對中…' : '向綠界核對' }}</button>
        }
      </form>
      @if (report(); as r) {
        @if (!r.items.length) { <p class="muted">這段期間沒有已取件的超商取貨付款訂單。</p> }
        @else {
          <div class="table-wrap">
            <table class="admin-table">
              <thead><tr><th scope="col">取件時間</th><th scope="col">訂單</th><th scope="col">收件人</th><th scope="col">物流 / 門市</th><th scope="col">託運單號</th><th scope="col">代收金額</th>@if (check()) {<th scope="col">綠界核對</th>}</tr></thead>
              <tbody>
                @for (i of r.items; track i.orderId) {
                  <tr>
                    <td>{{ i.collectedAt | date: 'yyyy/MM/dd HH:mm' : '+0800' }}</td>
                    <td>{{ i | orderNo }}</td>
                    <td>{{ i.receiverName }}</td>
                    <td>{{ i.carrier }}@if (i.storeName) {<small>{{ i.storeName }}</small>}</td>
                    <td>{{ i.trackingNumber || '—' }}@if (i.logisticsId) {<small>綠界 {{ i.logisticsId }}</small>}</td>
                    <td>NT$ {{ i.amount | number: '1.0-0' }}</td>
                    @if (check()) { @let k = checkOf(i.orderId); <td [class.bad]="k?.state === 'mismatch' || k?.state === 'missing' || k?.state === 'error'">{{ k ? checkText(k) : '未核對' }}</td> }
                  </tr>
                }
              </tbody>
              <tfoot><tr><th scope="row" colspan="5">合計 {{ r.count }} 筆</th><th>NT$ {{ r.total | number: '1.0-0' }}</th>@if (check()) {<th></th>}</tr></tfoot>
            </table>
          </div>
        }
      }
      @if (check(); as k) {
        <p role="status" class="check-summary">已向綠界核對 {{ k.checked }} 筆：已撥款 {{ k.counts.allocated }} 筆 NT$ {{ k.allocated | number: '1.0-0' }}（手續費 NT$ {{ k.fees | number: '1.0-0' }}）、尚未撥款 {{ k.counts.pending }} 筆@if (k.counts.mismatch) {、<strong class="err">金額不符 {{ k.counts.mismatch }} 筆</strong>}@if (k.counts.missing) {、<strong class="err">綠界查無 {{ k.counts.missing }} 筆</strong>}@if (k.counts.error) {、<strong class="err">查詢失敗 {{ k.counts.error }} 筆</strong>}。@if (k.skipped) { 另有 {{ k.skipped }} 筆未核對，請縮小日期範圍。 }</p>
      }
      <p class="muted">依買家取件（改為已付款）的時間統計，可與綠界物流後台的代收貨款撥款明細核對；一次最多查詢 92 天。</p>
      @if (message()) { <p role="status" class="err">{{ message() }}</p> }
    </section>
  `,
  styles: `
    .cod-report { border: 1px solid #d7e2d3; border-radius: 10px; padding: 14px 16px; margin: 0 0 16px; background: #f8fbf6; display: grid; gap: 10px; }
    .report-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .report-head h2 { margin: 0; font-size: 17px; }
    .icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; min-height: 36px; margin: 0; padding: 0;
      border: 1px solid transparent !important; border-radius: 50% !important; background: transparent !important; color: #5a6b5c !important; cursor: pointer; transition: background .18s, color .18s, border-color .18s; }
    .icon-btn svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    /* button.… outranks the admin theme's button hover, which would turn it dark green. */
    button.icon-btn:hover:not(:disabled) { border-color: #d5ddd3 !important; background: #f1f5ef !important; color: #2f4a37 !important; }
    .icon-btn:focus-visible { outline: 2px solid #31533c; outline-offset: 2px; }
    .report-range { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; }
    .report-range label { display: grid; gap: 4px; font-size: 13px; }
    .table-wrap { overflow-x: auto; }
    .admin-table { width: 100%; border-collapse: collapse; }
    .admin-table th, .admin-table td { text-align: center; padding: 6px 8px; border-bottom: 1px solid #e3e9e0; }
    .admin-table small { display: block; color: #6b7568; }
    .admin-table tfoot th, .admin-table tfoot td { border-bottom: 0; border-top: 2px solid #d7e2d3; }
    .muted { margin: 0; color: #6b7568; font-size: 13px; }
    .err { color: #a2402f; }
    .admin-table td.bad { color: #a2402f; font-weight: 600; }
    .check-summary { margin: 0; font-size: 14px; }
  `,
})
export class AdminCodReport implements OnInit {
  closed = output<void>();
  private api = inject(AdminOrderService);
  from = taipeiDate().slice(0, 8) + '01';
  to = taipeiDate();
  report = signal<CodCollection | null>(null);
  loading = signal(false);
  message = signal('');
  check = signal<CodCheck | null>(null);
  checking = signal(false);

  ngOnInit() { void this.load(); }
  async load() {
    if (this.loading()) return;
    this.loading.set(true); this.message.set('');
    this.check.set(null);
    try { this.report.set(await firstValueFrom(this.api.codCollections(this.from, this.to))); }
    catch (e) { this.report.set(null); this.message.set((e as HttpErrorResponse).error?.message || '讀取失敗，請稍後再試。'); }
    finally { this.loading.set(false); }
  }
  /** Ask 綠界 about each collected parcel of the report's dates (read only). */
  async reconcile() {
    const r = this.report();
    if (!r || this.checking()) return;
    this.checking.set(true); this.message.set('');
    try { this.check.set(await firstValueFrom(this.api.codReconcile(r.from, r.to))); }
    catch (e) { this.message.set((e as HttpErrorResponse).error?.message || '向綠界核對失敗，請稍後再試。'); }
    finally { this.checking.set(false); }
  }
  checkOf(orderId: string) { return this.check()?.items.find((i) => i.orderId === orderId) ?? null; }
  checkText(k: CodCheckItem): string {
    const money = (n: number | null) => 'NT$ ' + (n ?? 0).toLocaleString('en-US');
    switch (k.state) {
      case 'allocated': return `已撥款 ${(k.allocateDate ?? '').slice(5).replace('-', '/')}・${money(k.allocateAmount)}（手續費 ${money(k.chargeFee)}）`;
      case 'pending': return '綠界尚未撥款';
      case 'mismatch': return `金額不符：綠界代收 ${money(k.collectionAmount)}`;
      case 'missing': return '綠界查無此筆';
      default: return '查詢失敗' + (k.message ? '：' + k.message : '');
    }
  }
  download() {
    const r = this.report();
    if (r) downloadText(codCsv(r), `代收對帳_${r.from.replace(/-/g, '')}-${r.to.replace(/-/g, '')}.csv`);
  }
}
