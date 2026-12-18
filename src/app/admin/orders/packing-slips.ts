import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { environment } from '../../../enviroments/enviroment';

export interface PackingSlip {
  id: string; orderNo: string; createdAt: string; receiverName: string; receiverPhone: string; address: string; delivery: string;
  payment: string; collect: number; lines: { name: string; label: string; code: string; quantity: number }[]; gifts: { name: string; quantity: number }[];
}
export interface PickRow { name: string; label: string; code: string; quantity: number; gift: boolean; }

/**
 * 出貨單 / 揀貨單 (print page, outside the admin frame so only the sheets print). ?ids=1,2 prints those orders;
 * without ids, every order ready to ship (at most 100). 揀貨單 sums every option and gift over the slips.
 */
@Component({
  selector: 'app-packing-slips',
  template: `
    <div class="toolbar">
      <strong>出貨單 / 揀貨單</strong>
      <label><input type="checkbox" [checked]="showPick()" (change)="showPick.set(!showPick())" /> 揀貨單</label>
      <label><input type="checkbox" [checked]="showSlips()" (change)="showSlips.set(!showSlips())" /> 出貨單</label>
      <button type="button" (click)="print()" [disabled]="!slips().length">列印</button>
      <span class="count">{{ slips().length }} 筆訂單</span>
    </div>
    @if (error()) { <p class="msg" role="alert">{{ error() }}</p> }
    @if (loading()) { <p class="msg" role="status">讀取中…</p> }
    @if (!loading() && !error() && !slips().length) { <p class="msg">目前沒有待出貨的訂單。</p> }
    @if (showPick() && picking().length) {
      <section class="sheet">
        <h1>揀貨單 <small>{{ today }}・{{ slips().length }} 筆訂單・共 {{ totalPieces() }} 件</small></h1>
        <table>
          <thead><tr><th>商品</th><th>規格</th><th>商品編號</th><th class="num">數量</th><th class="tick">✓</th></tr></thead>
          <tbody>
            @for (p of picking(); track $index) {
              <tr><td>{{ p.gift ? '【贈品】' : '' }}{{ p.name }}</td><td>{{ p.label }}</td><td>{{ p.code }}</td><td class="num">{{ p.quantity }}</td><td class="tick"></td></tr>
            }
          </tbody>
        </table>
      </section>
    }
    @if (showSlips()) {
      @for (s of slips(); track s.id) {
        <section class="sheet">
          <h1>出貨單 <small>訂單 {{ s.orderNo }}</small></h1>
          <dl>
            <div><dt>下單時間</dt><dd>{{ s.createdAt }}</dd></div>
            <div><dt>收件人</dt><dd>{{ s.receiverName }}・{{ s.receiverPhone }}</dd></div>
            <div><dt>寄送方式</dt><dd>{{ s.delivery || '—' }}</dd></div>
            <div><dt>地址 / 門市</dt><dd>{{ s.address }}</dd></div>
            <div><dt>付款</dt><dd>{{ s.payment }}{{ s.collect ? '・代收 NT$ ' + s.collect.toLocaleString('en-US') : '' }}</dd></div>
          </dl>
          <table>
            <thead><tr><th>商品</th><th>規格</th><th>商品編號</th><th class="num">數量</th><th class="tick">✓</th></tr></thead>
            <tbody>
              @for (l of s.lines; track $index) {
                <tr><td>{{ l.name }}</td><td>{{ l.label }}</td><td>{{ l.code }}</td><td class="num">{{ l.quantity }}</td><td class="tick"></td></tr>
              }
              @for (g of s.gifts; track $index) {
                <tr class="gift"><td>【贈品】{{ g.name }}</td><td></td><td></td><td class="num">{{ g.quantity }}</td><td class="tick"></td></tr>
              }
            </tbody>
          </table>
          <p class="thanks">感謝您的訂購！</p>
        </section>
      }
    }
  `,
  styles: `
    :host { display: block; max-width: 210mm; margin: 0 auto; padding: 16px; color: #111; font-size: 13px; background: #fff; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 10px 14px; margin-bottom: 16px; border: 1px solid #ccd; border-radius: 8px; background: #f6f7f4; }
    .toolbar button { padding: 6px 18px; }
    .count, .msg { color: #555; }
    .sheet { padding: 8mm 0; page-break-after: always; break-after: page; }
    .sheet:last-of-type { page-break-after: auto; break-after: auto; }
    h1 { margin: 0 0 10px; font-size: 20px; }
    h1 small { margin-left: 8px; font-size: 13px; font-weight: 400; color: #444; }
    dl { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 16px; margin: 0 0 12px; }
    dl div { display: flex; gap: 8px; }
    dl div:nth-child(4) { grid-column: 1 / -1; }
    dt { flex: none; width: 5.5em; color: #555; }
    dd { margin: 0; overflow-wrap: anywhere; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px 8px; border: 1px solid #999; text-align: left; vertical-align: top; }
    th { background: #eee; }
    .num { text-align: right; width: 4em; }
    .tick { width: 2.5em; text-align: center; }
    tr.gift td { font-style: italic; }
    .thanks { margin: 14px 0 0; color: #555; }
    @media print { .toolbar, .msg { display: none; } :host { padding: 0; max-width: none; } }
  `,
})
export class PackingSlips {
  private http = inject(HttpClient);
  slips = signal<PackingSlip[]>([]);
  picking = signal<PickRow[]>([]);
  loading = signal(true);
  error = signal('');
  showPick = signal(true);
  showSlips = signal(true);
  totalPieces = computed(() => this.picking().filter((p) => !p.gift).reduce((n, p) => n + p.quantity, 0));
  readonly today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '/');
  constructor() {
    const ids = inject(ActivatedRoute).snapshot.queryParamMap.get('ids');
    const q = ids && /^[\d,]+$/.test(ids) ? `?ids=${ids}` : '';
    this.http.get<{ items: PackingSlip[]; picking: PickRow[] }>(`${environment.apiUrl}/admin/orders/packing-slips${q}`, { withCredentials: true }).subscribe({
      next: (r) => { this.slips.set(r.items ?? []); this.picking.set(r.picking ?? []); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '出貨單載入失敗'); },
    });
  }
  print() { window.print(); }
}
