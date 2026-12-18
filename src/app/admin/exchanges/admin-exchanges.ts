import { Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../enviroments/enviroment';
import { ExchangeRequest, ExchangeStatus } from '../../commerce/order-exchange';

type Row = ExchangeRequest & { orderNo: string; memberName: string };
type Action = 'approve' | 'reject' | 'complete';
const LABEL: Record<ExchangeStatus, string> = { requested: '待處理', approved: '待寄出新品', completed: '已完成', rejected: '未核准', withdrawn: '會員撤回' };

/**
 * 後台 › 換貨申請 (schema 074): 核准 (the note tells the member how to send the goods back), 不核准 (a note is
 * required) and, after the returned goods arrive and the replacement is sent, 標示已寄出新品. Each step tells the member.
 * Stock and a price difference are handled by 客服 (商品與庫存 / 退款審核); nothing here moves money or stock.
 */
@Component({
  selector: 'app-admin-exchanges',
  imports: [DatePipe, FormsModule],
  template: `
    <section class="reviews-admin">
      <header class="page-header"><div>
        <h1>換貨申請</h1>
        <p class="lead">會員在出貨後 14 天內可申請換貨。核准時可在說明寫下寄回方式；收到退回商品並寄出新品後，按「標示已寄出新品」。</p>
      </div></header>
      <p class="phase-note" role="note">這裡不會調整庫存或金額：寄出的新品請在「商品與庫存」扣庫存；換成不同價格的商品，差額請與會員聯繫，退款走「退款審核」。</p>
      @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
      @if (message()) { <p class="notice success" role="status">{{ message() }}</p> }
      <nav class="filters" aria-label="換貨申請狀態">
        @for (f of filters; track f) {
          <button type="button" [class.secondary]="status() !== f" [attr.aria-pressed]="status() === f" (click)="show(f)">{{ label[f] }} <span>{{ counts()[f] ?? 0 }}</span></button>
        }
      </nav>
      @if (loading()) { <p role="status">正在載入…</p> }
      @else if (!rows().length) { <div class="empty"><p>沒有「{{ label[status()] }}」的換貨申請。</p></div> }
      @else {
        <section class="admin-list-card"><div class="admin-table-scroll" tabindex="0">
          <table class="review-table">
            <thead><tr><th>申請時間（台北）</th><th>訂單</th><th>會員</th><th>商品</th><th>原因</th><th>操作</th></tr></thead>
            <tbody>
              @for (r of rows(); track r.id) {
                <tr>
                  <td>{{ r.createdAt | date: 'yyyy/MM/dd HH:mm' : 'Asia/Taipei' }}</td>
                  <td class="no">{{ r.orderNo }}</td>
                  <td>{{ r.memberName }}</td>
                  <td class="body">@for (i of r.items; track i.orderItemId) { <p>{{ i.name }}{{ i.label ? '（' + i.label + '）' : '' }} × {{ i.quantity }}</p> }</td>
                  <td class="body"><p>{{ r.reason }}</p>
                    @if (r.wish) { <p>希望換成：{{ r.wish }}</p> }
                    @if (r.note) { <p class="reply"><strong>說明</strong>{{ r.note }}</p> }</td>
                  <td class="ops">
                    @if (open()?.id === r.id) {
                      <div class="inline-box">
                        <label>{{ open()!.action === 'reject' ? '未核准說明（會員看得到）' : '給會員的說明（選填）' }}
                          <textarea rows="3" maxlength="255" [(ngModel)]="note" name="note"></textarea></label>
                        <div>
                          <button type="button" (click)="send(r)" [disabled]="busy()">{{ actionLabel[open()!.action] }}</button>
                          <button type="button" class="secondary" (click)="open.set(null)" [disabled]="busy()">取消</button>
                        </div>
                      </div>
                    } @else {
                      @if (r.status === 'requested') {
                        <button type="button" (click)="start(r, 'approve')">核准</button>
                        <button type="button" class="secondary" (click)="start(r, 'reject')">不核准</button>
                      }
                      @if (r.status === 'approved') {
                        <button type="button" (click)="start(r, 'complete')">標示已寄出新品</button>
                        <button type="button" class="secondary" (click)="start(r, 'reject')">不核准</button>
                      }
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div></section>
        @if (pages() > 1) {
          <nav class="filters" aria-label="分頁">
            <button type="button" class="secondary" [disabled]="page() <= 1" (click)="go(page() - 1)">上一頁</button>
            <span>{{ page() }} / {{ pages() }}</span>
            <button type="button" class="secondary" [disabled]="page() >= pages()" (click)="go(page() + 1)">下一頁</button>
          </nav>
        }
      }
    </section>
  `,
  styleUrl: '../reviews/admin-reviews.css',
  styles: `
    .review-table td.no { white-space: nowrap; }
    .review-table td.ops { white-space: normal; min-width: 150px; }
    .review-table td.ops > button { display: block; width: 100%; margin: 0 0 6px !important; }
  `,
})
export class AdminExchanges {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/admin/exchanges`;
  readonly filters: ExchangeStatus[] = ['requested', 'approved', 'completed', 'rejected', 'withdrawn'];
  readonly label = LABEL;
  readonly actionLabel: Record<Action, string> = { approve: '確認核准', reject: '確認不核准', complete: '確認已寄出新品' };
  status = signal<ExchangeStatus>('requested');
  rows = signal<Row[]>([]);
  counts = signal<Partial<Record<ExchangeStatus, number>>>({});
  page = signal(1);
  pages = signal(1);
  loading = signal(false);
  busy = signal(false);
  error = signal('');
  message = signal('');
  open = signal<{ id: string; action: Action } | null>(null);
  note = '';
  constructor() { this.load(); }
  show(s: ExchangeStatus) { this.status.set(s); this.page.set(1); this.message.set(''); this.load(); }
  go(p: number) { this.page.set(p); this.load(); }
  load() {
    this.loading.set(true); this.error.set(''); this.open.set(null);
    this.http.get<{ counts: Record<ExchangeStatus, number>; page: number; pages: number; items: Row[] }>(this.base, { params: { status: this.status(), page: this.page() } })
      .subscribe({
        next: (r) => { this.rows.set(r.items); this.counts.set(r.counts); this.pages.set(r.pages); this.loading.set(false); },
        error: (e) => { this.loading.set(false); this.rows.set([]); this.error.set(e?.error?.message || '換貨申請暫時無法載入'); },
      });
  }
  start(r: Row, action: Action) { this.note = ''; this.error.set(''); this.message.set(''); this.open.set({ id: r.id, action }); }
  send(r: Row) {
    const o = this.open();
    if (!o || this.busy()) return;
    if (o.action === 'reject' && !this.note.trim()) return this.error.set('請填寫未核准的說明。');
    this.busy.set(true); this.error.set('');
    this.http.post(`${this.base}/${r.id}/decision`, { action: o.action, version: r.version, note: this.note }).subscribe({
      next: () => {
        this.busy.set(false);
        this.message.set({ approve: '已核准，並通知會員。', reject: '已設為未核准，並通知會員。', complete: '已標示寄出新品，並通知會員。' }[o.action]);
        this.load();
      },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '操作未完成，請重新整理後再試'); },
    });
  }
}
