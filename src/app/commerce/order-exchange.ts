import { Component, ElementRef, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

export type ExchangeStatus = 'requested' | 'approved' | 'rejected' | 'completed' | 'withdrawn';
export interface ExchangeItem { orderItemId: string; name: string; label: string | null; quantity: number; }
export interface ExchangeRequest {
  id: string; orderId: string; items: ExchangeItem[]; reason: string; wish: string | null; status: ExchangeStatus; note: string | null;
  version: string; createdAt: string; decidedAt: string | null; completedAt: string | null;
}
interface ExchangeState { eligible: boolean; deadline: string | null; days?: number; items: { id: string; name: string; label: string | null; quantity: number }[]; requests: ExchangeRequest[]; }
export const EXCHANGE_STATUS: Record<ExchangeStatus, string> = {
  requested: '待客服確認', approved: '已核准，請寄回商品', rejected: '未核准', completed: '換貨商品已寄出', withdrawn: '已撤回',
};
/** 換貨原因 (mirrors backend exchanges REASONS); 其他 asks the member to write the reason. */
export const EXCHANGE_REASONS = ['商品破損或有瑕疵', '寄錯商品或數量不符', '商品與描述不符', '想換其他規格（色號、容量）', '其他'];

/**
 * 訂單明細 › 換貨 (schema 074): within 14 days of shipping a member may ask to exchange pieces of a general-goods
 * order; the requests so far and 客服's notes are listed. The form is its own window, like 申請退款.
 */
@Component({
  selector: 'app-order-exchange',
  imports: [FormsModule, DatePipe],
  template: `
    @if (state(); as s) {
      @if (s.eligible || s.requests.length) {
        @if (s.eligible) {
          <div class="refund-entry">
            <div><h3 class="detail-title">申請換貨</h3>
              <p class="hint">商品破損、寄錯或想換其他規格，可在 {{ s.deadline | date: 'yyyy/MM/dd' : 'Asia/Taipei' }} 前申請；客服確認後會通知您寄回方式。</p></div>
            <button type="button" class="ghost" (click)="openForm()" aria-haspopup="dialog">申請換貨</button>
          </div>
        }
        @for (r of s.requests; track r.id) {
          <div class="exchange-record">
            <p><strong>換貨申請 #{{ r.id }}</strong>・{{ label[r.status] }}<br />
              <small>{{ r.createdAt | date: 'yyyy/MM/dd HH:mm' : 'Asia/Taipei' }}・原因：{{ r.reason }}</small></p>
            <ul>
              @for (i of r.items; track i.orderItemId) { <li>{{ i.name }}{{ i.label ? '（' + i.label + '）' : '' }} × {{ i.quantity }}</li> }
            </ul>
            @if (r.wish) { <p class="hint">希望換成：{{ r.wish }}</p> }
            @if (r.note) { <p class="exchange-note"><strong>客服說明</strong>{{ r.note }}</p> }
            @if (r.status === 'requested') {
              <button type="button" class="link" (click)="withdraw(r)" [disabled]="busy()">撤回申請</button>
            }
          </div>
        }
        @if (notice()) { <p class="ok" role="status">{{ notice() }}</p> }
        @if (error() && !open()) { <p class="error" role="alert">{{ error() }}</p> }
      }
    }
    @if (open()) {
      <dialog #exchangeDialog class="order-dialog refund-dialog" (close)="open.set(false)" (click)="backdrop($event)" aria-labelledby="exchange-title">
        <section class="order-detail" aria-labelledby="exchange-title">
          <header class="detail-head"><h2 id="exchange-title">申請換貨</h2>
            <button type="button" class="detail-close" (click)="closeForm()" aria-label="關閉換貨申請">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>關閉</button>
          </header>
          <form class="refund-request-form" (ngSubmit)="submit()">
            <ol class="refund-steps">
              <li>選擇要換貨的商品與數量</li>
              <li>填寫換貨原因與希望換成的商品</li>
              <li>客服確認後會通知您寄回方式，收到商品後寄出新品</li>
            </ol>
            <fieldset class="refund-items">
              <legend class="field-label">1. 要換貨的商品</legend>
              @for (i of state()?.items || []; track i.id) {
                <div class="refund-item">
                  <div class="refund-item-info"><strong>{{ i.name }}</strong>
                    <small class="field-hint">{{ i.label ? i.label + '・' : '' }}購買 {{ i.quantity }} 件</small></div>
                  <label class="refund-qty">換貨數量
                    <select [name]="'exchangeQty-' + i.id" [(ngModel)]="quantities[i.id]" [disabled]="busy()">
                      @for (n of options(i.quantity); track n) { <option [ngValue]="n">{{ n ? n + ' 件' : '不換' }}</option> }
                    </select>
                  </label>
                </div>
              }
            </fieldset>
            <label><span class="field-label">2. 換貨原因<span class="req" aria-hidden="true">*</span></span>
              <select name="exchangeReason" [(ngModel)]="reason" required [disabled]="busy()">
                <option value="" disabled>請選擇換貨原因</option>
                @for (o of reasons; track o) { <option [value]="o">{{ o }}</option> }
              </select>
            </label>
            @if (reason === '其他') {
              <label><span class="field-label">請說明原因<span class="req" aria-hidden="true">*</span></span>
                <textarea name="exchangeReasonOther" [(ngModel)]="reasonOther" maxlength="90" rows="2" required></textarea></label>
            }
            <label><span class="field-label">希望換成（選填）</span>
              <textarea name="exchangeWish" [(ngModel)]="wish" maxlength="200" rows="2" placeholder="例如：同款新品、改為 50ml、色號 02"></textarea>
              <small class="field-hint">換成不同價格的商品時，差額由客服與您聯繫處理。</small>
            </label>
            @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
            <div class="refund-actions">
              <button type="button" class="ghost" (click)="closeForm()" [disabled]="busy()">取消</button>
              <button type="submit" [disabled]="busy()">{{ busy() ? '送出中…' : '送出換貨申請' }}</button>
            </div>
          </form>
        </section>
      </dialog>
    }
  `,
  styleUrls: ['../orders/orders.css', './commerce-page.css', './service-storefront.css', './refund-request.css'],
  styles: `
    .refund-entry { flex-wrap: nowrap; } .refund-entry > div { min-width: 0; } .refund-entry > button { flex: none; }
    @media (max-width: 600px) { .refund-entry { flex-wrap: wrap; } }
    .exchange-record { margin-top: 14px; padding: 12px 14px; border: 1px solid #e4e8df; border-radius: 10px; background: #fff; text-align: left; }
    .exchange-record p { margin: 0 0 6px; }
    .exchange-record ul { margin: 0 0 6px; padding-left: 20px; }
    .exchange-note { padding: 8px 10px; border-radius: 8px; background: #f6f8f2; }
    .exchange-note strong { display: block; font-size: 13px; color: #4a5a4d; }
  `,
})
export class OrderExchange {
  orderId = input.required<string>();
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/member/exchanges`;
  readonly label = EXCHANGE_STATUS;
  readonly reasons = EXCHANGE_REASONS;
  state = signal<ExchangeState | null>(null);
  open = signal(false);
  busy = signal(false);
  error = signal('');
  notice = signal('');
  quantities: Record<string, number> = {};
  reason = '';
  reasonOther = '';
  wish = '';
  private dialog = viewChild<ElementRef<HTMLDialogElement>>('exchangeDialog');

  constructor() {
    effect(() => { const id = this.orderId(); untracked(() => this.load(id)); });
    effect(() => {
      const el = this.dialog()?.nativeElement;
      if (el && !el.open) { if (typeof el.showModal === 'function') el.showModal(); else el.setAttribute('open', ''); }
    });
  }
  load(id = this.orderId()) {
    this.http.get<ExchangeState>(`${this.base}/order/${id}`).subscribe({
      next: (s) => { if (id === this.orderId()) this.state.set(s); },
      error: () => this.state.set(null),
    });
  }
  options(max: number) { return Array.from({ length: max + 1 }, (_, n) => n); }
  openForm() {
    this.quantities = Object.fromEntries((this.state()?.items || []).map((i) => [i.id, 0]));
    this.reason = ''; this.reasonOther = ''; this.wish = '';
    this.error.set(''); this.notice.set('');
    this.open.set(true);
  }
  closeForm() { this.dialog()?.nativeElement.close?.(); this.open.set(false); this.error.set(''); }
  backdrop(e: MouseEvent) { e.stopPropagation(); if (e.target === e.currentTarget) this.closeForm(); }
  submit() {
    if (this.busy()) return;
    const items = Object.entries(this.quantities).map(([orderItemId, q]) => ({ orderItemId, quantity: Number(q) })).filter((x) => x.quantity > 0);
    if (!items.length) return this.error.set('請選擇要換貨的商品與數量。');
    if (!this.reason) return this.error.set('請選擇換貨原因。');
    const other = this.reasonOther.trim();
    if (this.reason === '其他' && !other) return this.error.set('請說明換貨原因。');
    const reason = this.reason === '其他' ? '其他：' + other : this.reason;
    this.busy.set(true); this.error.set('');
    this.http.post<{ request: ExchangeRequest }>(this.base, { orderId: this.orderId(), items, reason, wish: this.wish }).subscribe({
      next: () => { this.busy.set(false); this.closeForm(); this.notice.set('已送出換貨申請，客服確認後會通知您。'); this.load(); },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '換貨申請暫時無法送出，請稍後再試'); },
    });
  }
  withdraw(r: ExchangeRequest) {
    if (this.busy()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('');
    this.http.post<{ request: ExchangeRequest }>(`${this.base}/${r.id}/withdraw`, { version: r.version }).subscribe({
      next: () => { this.busy.set(false); this.notice.set('已撤回換貨申請。'); this.load(); },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '暫時無法撤回，請稍後再試'); },
    });
  }
}
