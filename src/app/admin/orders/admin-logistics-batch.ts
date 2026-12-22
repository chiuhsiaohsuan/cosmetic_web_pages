import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AdminOrderService } from '../../services/admin-order';
import { PendingLogistics } from '../../services/order';
import { dialogs } from '../../shared/dialog';

import { OrderNoPipe } from '../../shared/order-no';
const MAX = 20;
const STAGE: Record<PendingLogistics['stage'], string> = { to_book: '待建立物流單', booked: '已建立，待寄件', unpaid: '待付款' };

/**
 * 綠界物流 for several orders at once: the orders still to ship, booking the selected ones one after another, and one
 * label page per carrier (ECPay prints one carrier per page). Each order can still be handled on its own detail.
 */
@Component({
  selector: 'app-admin-logistics-batch',
  imports: [OrderNoPipe, FormsModule],
  template: `
    <section class="logistics-batch" aria-label="綠界批次出貨">
      <header class="batch-head">
        <h2>{{ mode() === 'print' ? '批次列印託運單' : '綠界批次出貨' }}</h2>
        <span class="head-actions">
          <button type="button" class="icon-btn" aria-label="重新整理" title="重新整理" (click)="load()" [disabled]="busy() || loading()">
            <span class="refresh-glyph" aria-hidden="true">↻</span>
          </button>
          @if (!embedded()) {
          <button type="button" class="icon-btn" aria-label="收合" title="收合" (click)="closed.emit()" [disabled]="!!busy()">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>
          </button>
          }
        </span>
      </header>
      @if (loading()) { <p class="muted">讀取中…</p> }
      @else if (!shown().length) { <p class="muted">{{ mode() === 'print' ? '目前沒有已建立物流單、待寄件的訂單。' : embedded() ? '目前沒有待建立物流單的訂單。' : '目前沒有待寄出的綠界物流訂單。' }}</p> }
      @else {
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th scope="col"><span class="sr-only">選取</span></th><th scope="col">訂單</th><th scope="col">物流</th><th scope="col">收件人</th><th scope="col">門市 / 地址</th><th scope="col">進度</th></tr></thead>
            <tbody>
              @for (i of shown(); track i.orderId) {
                <tr [class.muted-row]="i.stage === 'unpaid'">
                  <td>@if (i.stage !== 'unpaid') {<input type="checkbox" [checked]="!!picked()[i.orderId]" (change)="toggle(i.orderId)" [attr.aria-label]="'選取訂單 ' + (i | orderNo)" />}</td>
                  <td>{{ i | orderNo }}@if (i.redemption) {<small>點數兌換</small>}</td>
                  <td>{{ i.carrier }}</td>
                  <td>{{ i.receiverName }}</td>
                  <td>{{ i.store ? i.store.name : i.address }}</td>
                  <td>{{ i.needsNewStore ? '門市關轉，待更換' : stageLabel(i) }}@if (i.booked) {<small>{{ i.trackingNumber }}</small>}@if (i.lastError && !i.booked) {<small class="err">{{ i.lastError }}</small>}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <div class="batch-actions">
          @if (mode() === 'book' && toBook().length) {
            @if (toBook().some(isPost)) {
              <label><span>郵局包裹重量（公斤）<span class="req" aria-hidden="true">*</span></span><input name="batchWeight" type="number" min="0.001" max="20" step="0.001" [(ngModel)]="weightKg" /></label>
            }
            @if (toBook().some(isTcat)) {
              <label>黑貓包裹尺寸
                <select name="batchSpec" [(ngModel)]="specification">
                  <option value="0001">60 公分</option><option value="0002">90 公分</option><option value="0003">120 公分</option><option value="0004">150 公分</option>
                </select>
              </label>
            }
            <button type="button" class="action-info" (click)="book()" [disabled]="busy()">{{ busy() === 'book' ? '建立中…' : '建立物流單（' + toBook().length + ' 筆）' }}</button>
          }
          @for (g of printGroups(); track g.carrier) {
            <button type="button" class="secondary" (click)="print(g.ids)" [disabled]="busy()">列印{{ g.carrier }}託運單（{{ g.ids.length }} 筆）</button>
          }
        </div>
        @if (mode() === 'print') { <p class="muted">勾選要列印的訂單；託運單依物流業者分開列印。</p> }
        @else { <p class="muted">一次最多 {{ max }} 筆；託運單依物流業者分開列印。郵局包裹會用同一個重量、黑貓用同一個尺寸，不同時請分批建立。</p> }
      }
      @if (results().length) {
        <ul class="batch-results">
          @for (r of results(); track r.orderId) { <li [class.err]="!r.ok">{{ r | orderNo }}：{{ r.ok ? '已建立，託運單號 ' + r.trackingNumber : r.message }}</li> }
        </ul>
      }
      @if (message()) { <p role="status">{{ message() }}</p> }
    </section>
  `,
  styles: `
    .logistics-batch { border: 1px solid #d7e2d3; border-radius: 10px; padding: 14px 16px; margin: 0 0 16px; background: #f8fbf6; display: grid; gap: 10px; }
    .batch-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .batch-head h2 { margin: 0; font-size: 17px; }
    .head-actions { display: inline-flex; gap: 4px; }
    /* Same as the points mall's 逾期待匯款 panel; !important beats the admin's filled button theme. */
    .icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; min-height: 36px; margin: 0; padding: 0;
      border: 1px solid transparent !important; border-radius: 50% !important; background: transparent !important; color: #5a6b5c !important; cursor: pointer; transition: background .18s, color .18s, border-color .18s; }
    .icon-btn svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .icon-btn:hover:not(:disabled) { border-color: #d5ddd3 !important; background: #f1f5ef !important; color: #2f4a37 !important; }
    .icon-btn:focus-visible { outline: 2px solid #31533c; outline-offset: 2px; }
    .icon-btn:disabled { opacity: .4; cursor: default; }
    .table-wrap { overflow-x: auto; }
    .admin-table { width: 100%; border-collapse: collapse; }
    .admin-table th, .admin-table td { text-align: center; padding: 6px 8px; border-bottom: 1px solid #e3e9e0; }
    .admin-table small { display: block; color: #6b7568; }
    .admin-table small.err, .batch-results .err { color: #a2402f; }
    .muted-row { color: #8a928a; }
    .batch-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; }
    /* Label, field and button on one line. */
    .batch-actions label { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; white-space: nowrap; }
    .batch-actions label input { width: 110px; }
    .batch-results { margin: 0; padding-left: 1.2em; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  `,
})
export class AdminLogisticsBatch implements OnInit {
  /** Orders were booked: the page reloads its list. */
  changed = output<void>();
  /** 收合: the page hides the panel. */
  closed = output<void>();
  /** Shown as the 待建單 tab of 訂單管理, which has no collapse button. */
  embedded = input(false);
  /** print: the 待出貨 tab's 批次列印託運單, listing only orders already booked. */
  mode = input<'book' | 'print'>('book');
  private api = inject(AdminOrderService);
  readonly max = MAX;
  items = signal<PendingLogistics[]>([]);
  picked = signal<Record<string, boolean>>({});
  loading = signal(false);
  busy = signal<'' | 'book' | 'print'>('');
  message = signal('');
  results = signal<{ orderId: string; ok: boolean; trackingNumber?: string; message?: string }[]>([]);
  weightKg: number | null = null;
  specification = '0001';
  /** Booked this visit: kept in the 待建單 tab so their labels can be printed right away. */
  private justBooked = signal<ReadonlySet<string>>(new Set());
  /** The 待建單 tab leaves out orders already booked earlier (已建立，待寄件). */
  shown = computed(() => this.mode() === 'print' ? this.items().filter((i) => i.stage === 'booked') : this.embedded() ? this.items().filter((i) => i.stage !== 'booked' || this.justBooked().has(i.orderId)) : this.items());
  private chosen = computed(() => this.shown().filter((i) => this.picked()[i.orderId]));
  toBook = computed(() => this.chosen().filter((i) => i.stage === 'to_book'));
  printGroups = computed(() => {
    const groups = new Map<string, string[]>();
    for (const i of this.chosen()) if (i.stage === 'booked' && !i.needsNewStore) groups.set(i.carrier, [...(groups.get(i.carrier) ?? []), i.orderId]);
    return [...groups].map(([carrier, ids]) => ({ carrier, ids }));
  });
  isPost = (i: PendingLogistics) => i.service === 'POST';
  isTcat = (i: PendingLogistics) => i.service === 'TCAT';
  stageLabel(i: PendingLogistics) { return STAGE[i.stage]; }

  ngOnInit() { void this.load(); }
  async load(keepMessage = false) {
    this.loading.set(true); if (!keepMessage) this.message.set('');
    try {
      const r = await firstValueFrom(this.api.pendingLogistics());
      this.items.set(r.items);
      const kept = r.items.filter((i) => i.stage === 'booked' && !i.needsNewStore && (this.mode() === 'print' || this.justBooked().has(i.orderId))).map((i) => i.orderId);
      this.picked.set(Object.fromEntries([...r.items.filter((i) => i.stage === 'to_book').slice(0, MAX).map((i) => i.orderId), ...kept].map((id) => [id, true])));
    } catch (e) {
      this.message.set((e as HttpErrorResponse).error?.message || '讀取失敗，請稍後再試。');
    } finally { this.loading.set(false); }
  }
  toggle(id: string) { this.picked.update((p) => ({ ...p, [id]: !p[id] })); }

  async book() {
    const ids = this.toBook().map((i) => i.orderId);
    if (!ids.length || this.busy()) return;
    if (ids.length > MAX) { this.message.set(`一次最多建立 ${MAX} 筆。`); return; }
    if (this.toBook().some(this.isPost) && !(Number(this.weightKg) > 0 && Number(this.weightKg) <= 20)) { this.message.set('中華郵政須填寫包裹重量（0～20 公斤）。'); return; }
    if (!(await dialogs.confirm(`將向綠界建立 ${ids.length} 筆物流單。`, { title: '批次建立物流單', okText: '建立' }))) return;
    this.busy.set('book'); this.message.set(''); this.results.set([]);
    try {
      const r = await firstValueFrom(this.api.bookLogisticsBatch({ orderIds: ids,
        ...(this.toBook().some(this.isPost) ? { weightKg: Number(this.weightKg) } : {}),
        ...(this.toBook().some(this.isTcat) ? { specification: this.specification } : {}) }));
      this.results.set(r.results);
      this.justBooked.update((s) => new Set([...s, ...r.results.filter((x) => x.ok).map((x) => x.orderId)]));
      this.message.set(`已建立 ${r.booked} 筆，${r.results.length - r.booked} 筆未建立。`);
    } catch (e) {
      this.message.set((e as HttpErrorResponse).error?.message || '建立失敗，請稍後再試。');
    } finally { this.busy.set(''); this.changed.emit(); await this.load(true); }
  }

  /** Opens the label page: a window first (so the browser allows it), then the signed form is posted into it. */
  async print(ids: string[]) {
    if (this.busy()) return;
    const name = `ecpay-labels-${Date.now()}`;
    const win = window.open('', name);
    this.busy.set('print'); this.message.set('');
    try {
      const f = await firstValueFrom(this.api.logisticsLabels(ids));
      const form = document.createElement('form');
      form.method = 'POST'; form.action = f.action; form.target = name; form.style.display = 'none';
      for (const [k, v] of Object.entries(f.fields)) { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; form.appendChild(i); }
      document.body.appendChild(form); form.submit(); form.remove();
      if (!win) this.message.set('瀏覽器擋住了新視窗，請允許此網站開啟彈出視窗後再試。');
    } catch (e) {
      win?.close();
      this.message.set((e as HttpErrorResponse).error?.message || '無法開啟託運單，請稍後再試。');
    } finally { this.busy.set(''); }
  }
}
