import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ChatFilter, ChatInboxItem, ChatMemberContext, ChatFaq, ChatMessage, ChatTemplate, CustomerChatApi } from '../../services/customer-chat';
import { AdminTodos } from '../admin-todos';
import { dialogs } from '../../shared/dialog';

/** The list and the open conversation are read again this often while the page is shown. */
export const ADMIN_CHAT_POLL_MS = 10_000;
const LABEL: Record<ChatFilter, string> = { waiting: '待回覆', open: '處理中', closed: '已處理', all: '全部' };

/**
 * 後台 › 線上客服 (schema 076): conversations from the storefront 客服 button. 待回覆 lists those whose last message is
 * the customer's; answering keeps the conversation 處理中 until 標示已處理. The customer sees the answer in the chat
 * window (a dot on the button when it is closed). 客服設定: show or hide the button, and the 客服時間 and note it shows.
 */
@Component({
  selector: 'app-admin-chat',
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink],
  template: `
    <section class="reviews-admin chat-admin">
      <header class="page-header"><div>
        <h1>線上客服</h1>
        <p class="lead">前台右下角「客服」按鈕的留言。會員直接留言，訪客先留下稱呼與 Email。回覆後顧客會在客服視窗看到；問題處理完請按「標示已處理」。</p>
      </div>
      <button type="button" class="refresh-btn secondary" (click)="reload()" aria-label="重新整理" title="重新整理">↻</button></header>
      @if (unavailable()) {
        <p class="notice error" role="alert">線上客服尚未開放（資料庫尚未套用 076）。</p>
      } @else {
        @if (error()) { <p class="notice error" role="alert">{{ error() }}</p> }
        @if (message()) { <p class="notice success" role="status">{{ message() }}</p> }

        <details class="settings" [open]="!settingsEnabled">
          <summary>客服設定：{{ settingsEnabled ? '前台顯示客服按鈕' : '前台不顯示客服按鈕' }}・客服時間 {{ savedHours }}</summary>
          <form (ngSubmit)="saveSettings()">
            <label class="check"><input type="checkbox" name="enabled" [(ngModel)]="enabled" /> 前台顯示客服按鈕</label>
            <label>客服時間<input name="hours" [(ngModel)]="hours" maxlength="60" required /></label>
            <label>說明（顯示在對話視窗上方）<input name="note" [(ngModel)]="note" maxlength="120" required /></label>
            <p class="hint">顧客看到的文字：「客服時間 {{ hours || '…' }}」與「{{ note || '…' }}」。非客服時間也能照常留言。</p>
            <div><button type="submit" [disabled]="saving()">儲存設定</button></div>
          </form>
        </details>

        @if (templatesAvailable()) {
          <details class="settings templates" [open]="templatesOpen()" (toggle)="templatesOpen.set($any($event.target).open)">
            <summary>快速回覆範本（{{ templates().length }} / {{ templateMax }}）</summary>
            <p class="hint">回覆時從「插入範本」選一則，內容會帶入回覆框，可再修改後送出。排序數字小的排前面。</p>
            @if (templates().length) {
              <ul class="tpl-list">
                @for (t of templates(); track t.id) {
                  <li>
                    <div><strong>{{ t.title }}</strong><span>{{ t.body }}</span></div>
                    <span class="tpl-ops">
                      <button type="button" class="secondary" (click)="editTemplate(t)">修改</button>
                      <button type="button" class="secondary" (click)="removeTemplate(t)" [disabled]="saving()">刪除</button>
                    </span>
                  </li>
                }
              </ul>
            }
            <form (ngSubmit)="saveTemplate()">
              <h3>{{ draft.id ? '修改範本' : '新增範本' }}</h3>
              <label>範本名稱（只有後台看得到）<input name="tplTitle" [(ngModel)]="draft.title" maxlength="30" required /></label>
              <label>內容<textarea name="tplBody" [(ngModel)]="draft.body" rows="3" maxlength="1000" required></textarea></label>
              <label class="short">排序<input name="tplSort" type="number" min="0" max="9999" [(ngModel)]="draft.sort" /></label>
              <div>
                <button type="submit" [disabled]="saving()">{{ draft.id ? '儲存修改' : '新增範本' }}</button>
                @if (draft.id) { <button type="button" class="secondary" (click)="resetDraft()">取消修改</button> }
              </div>
            </form>
          </details>
        }

        @if (faqsAvailable()) {
          <details class="settings templates faqs" [open]="faqsOpen()" (toggle)="faqsOpen.set($any($event.target).open)">
            <summary>常見問題（{{ faqs().length }} / {{ faqMax }}）</summary>
            <p class="hint">顯示在前台客服視窗的按鈕，顧客點了會立即看到答案，不用等客服回覆；訪客不用先填稱呼與 Email 也能看。排序數字小的排前面。</p>
            @if (faqs().length) {
              <ul class="tpl-list">
                @for (q of faqs(); track q.id) {
                  <li>
                    <div><strong>{{ q.question }}</strong><span>{{ q.answer }}</span></div>
                    <span class="tpl-ops">
                      <button type="button" class="secondary" (click)="editFaq(q)">修改</button>
                      <button type="button" class="secondary" (click)="removeFaq(q)" [disabled]="saving()">刪除</button>
                    </span>
                  </li>
                }
              </ul>
            }
            <form (ngSubmit)="saveFaq()">
              <h3>{{ faqDraft.id ? '修改問題' : '新增問題' }}</h3>
              <label>問題（顯示在按鈕上，最多 30 字）<input name="faqQuestion" [(ngModel)]="faqDraft.question" maxlength="30" required /></label>
              <label>答案<textarea name="faqAnswer" [(ngModel)]="faqDraft.answer" rows="3" maxlength="1000" required></textarea></label>
              <label class="short">排序<input name="faqSort" type="number" min="0" max="9999" [(ngModel)]="faqDraft.sort" /></label>
              <div>
                <button type="submit" [disabled]="saving()">{{ faqDraft.id ? '儲存修改' : '新增問題' }}</button>
                @if (faqDraft.id) { <button type="button" class="secondary" (click)="resetFaqDraft()">取消修改</button> }
              </div>
            </form>
          </details>
        }

        <div class="chat-grid">
          <aside class="inbox" aria-label="對話列表">
            <nav class="filters" aria-label="對話狀態">
              @for (f of filters; track f) {
                <button type="button" [class.secondary]="status() !== f" [attr.aria-pressed]="status() === f" (click)="show(f)">{{ label[f] }} <span>{{ counts()[f] ?? 0 }}</span></button>
              }
            </nav>
            <form class="search" (ngSubmit)="search()" role="search">
              <input name="q" [(ngModel)]="q" placeholder="搜尋稱呼、Email 或訊息" aria-label="搜尋對話" maxlength="60" />
              <button type="submit" class="secondary">搜尋</button>
            </form>
            @if (loading() && !items().length) { <p role="status">正在載入…</p> }
            @else if (!items().length) { <p class="empty-line">沒有「{{ label[status()] }}」的對話。</p> }
            <ul>
              @for (c of items(); track c.id) {
                <li>
                  <button type="button" class="row" [class.active]="current()?.id === c.id" (click)="select(c)">
                    <span class="who"><strong>{{ c.name }}</strong>
                      <em class="tag" [class.member]="c.member">{{ c.member ? '會員' : '訪客' }}</em>
                      @if (c.unread) { <span class="badge" aria-label="{{ c.unread }} 則未讀">{{ c.unread }}</span> }</span>
                    <span class="preview">{{ c.lastFrom === 'admin' ? '你：' : '' }}{{ c.preview }}</span>
                    <time>{{ c.lastAt | date: 'MM/dd HH:mm' : 'Asia/Taipei' }}</time>
                  </button>
                </li>
              }
            </ul>
            @if (pages() > 1) {
              <nav class="filters pager" aria-label="分頁">
                <button type="button" class="secondary" [disabled]="page() <= 1" (click)="go(page() - 1)">上一頁</button>
                <span>{{ page() }} / {{ pages() }}</span>
                <button type="button" class="secondary" [disabled]="page() >= pages()" (click)="go(page() + 1)">下一頁</button>
              </nav>
            }
          </aside>

          <section class="thread" aria-label="對話內容">
            @if (!current()) {
              <p class="empty-line">從左側選一個對話。</p>
            } @else {
              <header class="thread-head">
                <div>
                  <h2>{{ current()!.name }} <em class="tag" [class.member]="current()!.member">{{ current()!.member ? '會員' : '訪客' }}</em></h2>
                  <p>{{ current()!.email }}@if (current()!.member) { ・會員編號 {{ current()!.memberNo || '#' + current()!.userId }} }</p>
                </div>
                @if (current()!.status === 'open') {
                  <button type="button" class="secondary" (click)="setStatus('closed')" [disabled]="busy()">標示已處理</button>
                } @else {
                  <button type="button" class="secondary" (click)="setStatus('open')" [disabled]="busy()">重新開啟</button>
                }
              </header>
              @if (member(); as mc) {
                <details class="member-box" open>
                  <summary>會員資料：訂單 {{ mc.orderCount }} 筆@if (mc.appointments.length) {・即將到來的療程 {{ mc.appointments.length }} 筆}</summary>
                  @if (mc.appointments.length) {
                    <h3>即將到來的療程</h3>
                    <ul>
                      @for (a of mc.appointments; track a.id) {
                        <li><a [routerLink]="['/admin/service-schedule']">{{ a.startsAt | date: 'yyyy/MM/dd HH:mm' : 'Asia/Taipei' }}</a>　{{ a.service }}<span class="muted">　{{ a.orderNo || '#' + a.orderId }}</span></li>
                      }
                    </ul>
                  }
                  <h3>最近訂單</h3>
                  @if (!mc.orders.length) { <p class="muted">還沒有訂單。</p> }
                  <ul>
                    @for (o of mc.orders; track o.id) {
                      <li><a [routerLink]="['/admin/orders']" [queryParams]="{ orderId: o.id }">{{ o.orderNo || '#' + o.id }}</a>
                        <span class="muted">{{ o.createdAt | date: 'yyyy/MM/dd' : 'Asia/Taipei' }}</span>
                        {{ o.item }}@if (o.itemCount > 1) { 等 {{ o.itemCount }} 項 }
                        <span class="amount">NT$ {{ o.total | number: '1.0-0' }}</span>
                        <em class="state">{{ o.orderStatus }} / {{ o.paymentStatus }}</em></li>
                    }
                  </ul>
                </details>
              }
              <div class="log" #log>
                @for (m of messages(); track m.id) {
                  <div class="msg" [class.mine]="m.from === 'admin'">
                    <p>{{ m.body }}</p>
                    <time>{{ m.from === 'admin' ? '客服' : current()!.name }}・{{ m.at | date: 'yyyy/MM/dd HH:mm' : 'Asia/Taipei' }}</time>
                  </div>
                }
              </div>
              <form class="compose" (ngSubmit)="reply()">
                @if (templates().length) {
                  <select class="tpl-pick" aria-label="插入範本" (change)="insertTemplate($any($event.target))">
                    <option value="">插入範本…</option>
                    @for (t of templates(); track t.id) { <option [value]="t.id">{{ t.title }}</option> }
                  </select>
                }
                <textarea name="body" [(ngModel)]="body" rows="3" maxlength="1000" placeholder="輸入回覆（Ctrl + Enter 送出）" aria-label="回覆"
                  (keydown.control.enter)="reply()" (keydown.meta.enter)="reply()"></textarea>
                <button type="submit" [disabled]="busy() || !body.trim()">送出回覆</button>
              </form>
            }
          </section>
        </div>
      }
    </section>
  `,
  styleUrl: '../reviews/admin-reviews.css',
  styles: `
    .chat-admin .page-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .settings { margin: 0 0 16px; padding: 12px 16px; border: 1px solid #dce2d8; border-radius: 12px; background: #fff; }
    .settings summary { cursor: pointer; font-weight: 600; color: #2f4b3c; }
    .settings form { display: grid; gap: 12px; max-width: 560px; margin: 14px auto 4px; text-align: left; }
    .settings label { display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
    .settings label.check { flex-direction: row; align-items: center; gap: 8px; }
    .settings input:not([type=checkbox]) { padding: 9px 12px; border: 1px solid #c9d1cc; border-radius: 8px; font: inherit; }
    .settings .hint { margin: 0; font-size: 13px; color: #66736a; }
    .settings form > div { text-align: center; }
    .chat-grid { display: grid; grid-template-columns: minmax(280px, 360px) 1fr; gap: 16px; align-items: stretch; min-height: 560px; }
    .inbox, .thread { display: flex; flex-direction: column; min-height: 0; border: 1px solid #dce2d8; border-radius: 12px; background: #fff; overflow: hidden; }
    .inbox .filters { display: flex; flex-wrap: wrap; gap: 6px; padding: 12px 12px 0; margin: 0; }
    .inbox .filters button { padding: 6px 10px; font-size: 13px; }
    .search { display: flex; gap: 6px; padding: 10px 12px; border-bottom: 1px solid #eef1ec; }
    .search input { flex: 1; min-width: 0; padding: 7px 10px; border: 1px solid #c9d1cc; border-radius: 8px; font: inherit; font-size: 13px; }
    .search button { padding: 6px 12px; font-size: 13px; }
    .inbox ul { flex: 1; margin: 0; padding: 0; list-style: none; overflow-y: auto; max-height: 640px; }
    .row { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; width: 100%; margin: 0 !important; padding: 12px 14px !important; border: 0 !important;
      border-bottom: 1px solid #eef1ec !important; border-radius: 0 !important; background: #fff !important; color: #2b332d !important; text-align: left; cursor: pointer; }
    .row:hover { background: #f6f8f4 !important; }
    .row.active { background: #e9eee5 !important; }
    .who { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .who strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row time { font-size: 12px; color: #8a958c; }
    .preview { grid-column: 1 / -1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: #66736a; }
    .tag { flex: none; padding: 1px 7px; border-radius: 999px; background: #f1efe8; color: #7a6a4f; font-size: 11px; font-style: normal; font-weight: 600; }
    .tag.member { background: #e3ece3; color: #2f4b3c; }
    .badge { flex: none; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; background: #c0392b; color: #fff;
      font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }
    .pager { justify-content: center; align-items: center; padding: 10px !important; }
    .empty-line { margin: 24px 16px; color: #66736a; text-align: center; }
    .thread-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; border-bottom: 1px solid #eef1ec; text-align: left; }
    .thread-head h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 17px; }
    .thread-head p { margin: 4px 0 0; font-size: 13px; color: #66736a; overflow-wrap: anywhere; }
    .log { flex: 1; display: flex; flex-direction: column; gap: 12px; padding: 16px 18px; overflow-y: auto; max-height: 560px; background: #f6f7f2; }
    .msg { display: flex; flex-direction: column; align-items: flex-start; align-self: flex-start; max-width: 75%; }
    .msg p { margin: 0; padding: 9px 13px; border: 1px solid #e3e8df; border-radius: 12px 12px 12px 4px; background: #fff; font-size: 14px; line-height: 1.6;
      white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; }
    .msg.mine { align-self: flex-end; align-items: flex-end; }
    .msg.mine p { border-color: #405e48; border-radius: 12px 12px 4px 12px; background: #405e48; color: #fff; }
    .msg time { margin-top: 3px; font-size: 11px; color: #8a958c; }
    .compose { display: flex; align-items: flex-end; gap: 10px; padding: 12px 14px; border-top: 1px solid #eef1ec; }
    .compose textarea { flex: 1; resize: vertical; min-height: 60px; padding: 9px 11px; border: 1px solid #c9d1cc; border-radius: 10px; font: inherit; font-size: 14px; }
    .templates .hint { margin: 10px 0 0; }
    .tpl-list { margin: 12px 0 0; padding: 0; list-style: none; border-top: 1px solid #eef1ec; }
    .tpl-list li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 4px; border-bottom: 1px solid #eef1ec; text-align: left; }
    .tpl-list li > div { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .tpl-list li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: #66736a; }
    .tpl-ops { display: flex; gap: 6px; flex: none; }
    .tpl-ops button { padding: 5px 12px; font-size: 13px; }
    .templates h3 { margin: 4px 0 0; font-size: 15px; }
    .templates textarea { padding: 9px 12px; border: 1px solid #c9d1cc; border-radius: 8px; font: inherit; resize: vertical; }
    .templates label.short input { width: 120px; }
    .templates form > div { display: flex; justify-content: center; gap: 8px; }
    .member-box { margin: 0; padding: 10px 18px; border-bottom: 1px solid #eef1ec; background: #fbfcf9; text-align: left; font-size: 13px; }
    .member-box summary { cursor: pointer; font-weight: 600; color: #2f4b3c; }
    .member-box h3 { margin: 10px 0 4px; font-size: 13px; color: #66736a; }
    .member-box ul { margin: 0; padding: 0; list-style: none; max-height: 150px; overflow-y: auto; }
    .member-box li { padding: 4px 0; line-height: 1.6; }
    .member-box a { color: #2f4b3c; font-weight: 600; }
    .member-box .muted { margin: 0 6px; color: #8a958c; }
    .member-box .amount { margin-left: 6px; }
    .member-box .state { margin-left: 6px; font-style: normal; color: #66736a; }
    .compose { flex-wrap: wrap; }
    .tpl-pick { flex-basis: 100%; max-width: 260px; padding: 6px 10px; border: 1px solid #c9d1cc; border-radius: 8px; font: inherit; font-size: 13px; background: #fff; }
    @media (max-width: 900px) { .chat-grid { grid-template-columns: 1fr; } .inbox ul { max-height: 320px; } }
  `,
})
export class AdminChat {
  private api = inject(CustomerChatApi);
  private todos = inject(AdminTodos);
  private logEl = viewChild<ElementRef<HTMLElement>>('log');
  readonly filters: ChatFilter[] = ['waiting', 'open', 'closed', 'all'];
  readonly label = LABEL;
  status = signal<ChatFilter>('waiting');
  items = signal<ChatInboxItem[]>([]);
  counts = signal<Partial<Record<ChatFilter, number>>>({});
  page = signal(1);
  pages = signal(1);
  current = signal<ChatInboxItem | null>(null);
  messages = signal<ChatMessage[]>([]);
  loading = signal(false);
  busy = signal(false);
  saving = signal(false);
  unavailable = signal(false);
  error = signal('');
  message = signal('');
  q = '';
  body = '';
  enabled = true;
  hours = '';
  note = '';
  settingsEnabled = true;
  savedHours = '';
  private timer: ReturnType<typeof setInterval>;
  member = signal<ChatMemberContext | null>(null);
  templates = signal<ChatTemplate[]>([]);
  templatesAvailable = signal(false);
  templatesOpen = signal(false);
  templateMax = 50;
  draft: { id?: string; title: string; body: string; sort: number } = { title: '', body: '', sort: 0 };
  faqs = signal<ChatFaq[]>([]);
  faqsAvailable = signal(false);
  faqsOpen = signal(false);
  faqMax = 12;
  faqDraft: { id?: string; question: string; answer: string; sort: number } = { question: '', answer: '', sort: 0 };

  constructor() {
    this.loadSettings();
    this.loadTemplates();
    this.loadFaqs();
    this.load();
    this.timer = setInterval(() => { if (!document.hidden && !this.unavailable()) { this.load(true); this.pull(); } }, ADMIN_CHAT_POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(this.timer));
  }

  reload() { this.message.set(''); this.loadSettings(); this.load(); this.pull(); }
  show(f: ChatFilter) { this.status.set(f); this.page.set(1); this.load(); }
  go(p: number) { this.page.set(p); this.load(); }
  search() { this.page.set(1); this.load(); }

  load(quiet = false) {
    if (!quiet) { this.loading.set(true); this.error.set(''); }
    this.api.inbox(this.status(), this.page(), this.q.trim()).subscribe({
      next: (r) => { this.items.set(r.items); this.counts.set(r.counts); this.pages.set(r.pages); this.loading.set(false); this.unavailable.set(false); },
      error: (e) => {
        this.loading.set(false);
        if (e?.status === 503 && e?.error?.code === 'CHAT_SCHEMA_MISSING') return this.unavailable.set(true);
        if (!quiet) { this.items.set([]); this.error.set(e?.error?.message || '對話列表暫時無法載入'); }
      },
    });
  }

  select(c: ChatInboxItem) {
    this.current.set(c); this.messages.set([]); this.member.set(null); this.body = ''; this.error.set(''); this.message.set('');
    this.pull(true);
  }

  /** New messages of the open conversation (all of them the first time). Opening it clears its unread number. */
  private pull(first = false) {
    const c = this.current();
    if (!c) return;
    const last = first ? '0' : (this.messages().at(-1)?.id ?? '0');
    this.api.conversation(c.id, last).subscribe({
      next: (r) => {
        if (this.current()?.id !== c.id) return;
        this.current.set(r.conversation);
        if (first) this.member.set(r.member ?? null);
        const seen = new Set(this.messages().map((m) => m.id));
        const fresh = r.messages.filter((m) => !seen.has(m.id));
        if (fresh.length) { this.messages.update((m) => [...m, ...fresh]); setTimeout(() => this.scrollDown(), 0); }
        if (c.unread) { this.items.update((list) => list.map((i) => (i.id === c.id ? { ...i, unread: 0 } : i))); this.todos.refresh(true); }
      },
      error: (e) => { if (first) this.error.set(e?.error?.message || '對話暫時無法載入'); },
    });
  }

  reply() {
    const c = this.current(), text = this.body.trim();
    if (!c || !text || this.busy()) return;
    this.busy.set(true); this.error.set('');
    this.api.reply(c.id, text).subscribe({
      next: (r) => {
        this.busy.set(false); this.body = '';
        this.messages.update((m) => [...m, r.message]); setTimeout(() => this.scrollDown(), 0);
        this.load(true); this.todos.refresh(true);
      },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '回覆沒有送出，請稍後再試'); },
    });
  }

  setStatus(status: 'open' | 'closed') {
    const c = this.current();
    if (!c || this.busy()) return;
    this.busy.set(true); this.error.set('');
    this.api.setStatus(c.id, status).subscribe({
      next: () => {
        this.busy.set(false);
        this.current.set({ ...c, status, unread: 0 });
        this.message.set(status === 'closed' ? '已標示為已處理。顧客再留言時會回到「待回覆」。' : '已重新開啟。');
        this.load(true); this.todos.refresh(true);
      },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '操作未完成，請稍後再試'); },
    });
  }

  loadSettings() {
    this.api.adminSettings().subscribe({
      next: (s) => {
        if (s.available === false) { this.unavailable.set(true); return; }
        this.enabled = this.settingsEnabled = s.enabled; this.hours = this.savedHours = s.hours; this.note = s.note;
      },
      error: () => undefined,
    });
  }

  saveSettings() {
    if (this.saving()) return;
    if (!this.hours.trim() || !this.note.trim()) return this.error.set('請填寫客服時間與說明。');
    this.saving.set(true); this.error.set(''); this.message.set('');
    this.api.saveSettings({ enabled: this.enabled, hours: this.hours, note: this.note }).subscribe({
      next: (s) => {
        this.saving.set(false);
        this.enabled = this.settingsEnabled = s.enabled; this.hours = this.savedHours = s.hours; this.note = s.note;
        this.message.set(s.enabled ? '已儲存客服設定。' : '已儲存，前台不再顯示客服按鈕。');
      },
      error: (e) => { this.saving.set(false); this.error.set(e?.error?.message || '設定沒有儲存，請稍後再試'); },
    });
  }

  loadTemplates() {
    this.api.templates().subscribe({
      next: (r) => { this.templatesAvailable.set(r.available); this.templates.set(r.items); this.templateMax = r.max; },
      error: () => this.templatesAvailable.set(false),
    });
  }
  /** Puts the chosen template into the reply box (after what is already typed), then resets the picker. */
  insertTemplate(select: HTMLSelectElement) {
    const t = this.templates().find((x) => x.id === select.value);
    select.value = '';
    if (!t) return;
    this.body = this.body.trim() ? this.body.replace(/\s+$/, '') + '\n' + t.body : t.body;
  }
  editTemplate(t: ChatTemplate) { this.draft = { id: t.id, title: t.title, body: t.body, sort: t.sort }; this.templatesOpen.set(true); }
  resetDraft() { this.draft = { title: '', body: '', sort: 0 }; }
  saveTemplate() {
    if (this.saving()) return;
    if (!this.draft.title.trim() || !this.draft.body.trim()) return this.error.set('請填寫範本名稱與內容。');
    this.saving.set(true); this.error.set(''); this.message.set('');
    const editing = !!this.draft.id;
    this.api.saveTemplate({ ...this.draft, sort: Number(this.draft.sort) || 0 }).subscribe({
      next: () => { this.saving.set(false); this.resetDraft(); this.message.set(editing ? '已儲存範本。' : '已新增範本。'); this.loadTemplates(); },
      error: (e) => { this.saving.set(false); this.error.set(e?.error?.message || '範本沒有儲存，請稍後再試'); },
    });
  }
  async removeTemplate(t: ChatTemplate) {
    if (this.saving() || !(await dialogs.confirm(`確定刪除範本「${t.title}」？`, { okText: "刪除範本", danger: true }))) return;
    this.saving.set(true); this.error.set(''); this.message.set('');
    this.api.deleteTemplate(t.id).subscribe({
      next: () => { this.saving.set(false); if (this.draft.id === t.id) this.resetDraft(); this.message.set('已刪除範本。'); this.loadTemplates(); },
      error: (e) => { this.saving.set(false); this.error.set(e?.error?.message || '範本沒有刪除，請稍後再試'); },
    });
  }

  loadFaqs() {
    this.api.faqs().subscribe({
      next: (r) => { this.faqsAvailable.set(r.available); this.faqs.set(r.items); this.faqMax = r.max; },
      error: () => this.faqsAvailable.set(false),
    });
  }
  editFaq(q: ChatFaq) { this.faqDraft = { id: q.id, question: q.question, answer: q.answer, sort: q.sort ?? 0 }; this.faqsOpen.set(true); }
  resetFaqDraft() { this.faqDraft = { question: '', answer: '', sort: 0 }; }
  saveFaq() {
    if (this.saving()) return;
    if (!this.faqDraft.question.trim() || !this.faqDraft.answer.trim()) return this.error.set('請填寫問題與答案。');
    this.saving.set(true); this.error.set(''); this.message.set('');
    const editing = !!this.faqDraft.id;
    this.api.saveFaq({ ...this.faqDraft, sort: Number(this.faqDraft.sort) || 0 }).subscribe({
      next: () => { this.saving.set(false); this.resetFaqDraft(); this.message.set(editing ? '已儲存問題。' : '已新增問題。'); this.loadFaqs(); },
      error: (e) => { this.saving.set(false); this.error.set(e?.error?.message || '問題沒有儲存，請稍後再試'); },
    });
  }
  async removeFaq(q: ChatFaq) {
    if (this.saving() || !(await dialogs.confirm(`確定刪除常見問題「${q.question}」？`, { okText: "刪除問題", danger: true }))) return;
    this.saving.set(true); this.error.set(''); this.message.set('');
    this.api.deleteFaq(q.id).subscribe({
      next: () => { this.saving.set(false); if (this.faqDraft.id === q.id) this.resetFaqDraft(); this.message.set('已刪除問題。'); this.loadFaqs(); },
      error: (e) => { this.saving.set(false); this.error.set(e?.error?.message || '問題沒有刪除，請稍後再試'); },
    });
  }

  private scrollDown() { const el = this.logEl()?.nativeElement; if (el) el.scrollTop = el.scrollHeight; }
}
