import { Component, DestroyRef, ElementRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter } from 'rxjs';
import { AuthService } from '../services/auth';
import { ChatFaq, ChatMessage, ChatSettings, CustomerChatApi } from '../services/customer-chat';

/** While the window is open it asks for new messages this often; while closed, only for the unread dot. */
export const CHAT_POLL_OPEN_MS = 5_000;
export const CHAT_POLL_CLOSED_MS = 60_000;
/** Pages with their own bar fixed at the bottom: the button moves up so it does not cover it. */
const RAISED = [/^\/offers\//, /^\/points-mall\/[^/]+\/confirm/];
/** The cart's 結帳列 is taller (two buttons, and a note on phones). */
const RAISED_HIGH = [/^\/cart(?:[?#]|$)/];

/**
 * 線上客服: the round button fixed at the storefront's bottom right, and its chat window.
 * A member chats at once; a guest gives a 稱呼 and an Email first. Messages are always accepted; the window shows the
 * 客服時間 and the note set in 後台 › 線上客服. Hidden until schema 076 is applied or when 後台 turns it off.
 */
@Component({
  selector: 'app-customer-chat',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    @if (showTop() && !open()) {
      <button type="button" class="to-top" [class.with-chat]="!!settings()?.enabled" [class.raised]="raised()" [class.high]="high()" (click)="toTop()"
        aria-label="回到最上面" title="回到最上面">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
      </button>
    }
    @if (settings()?.enabled) {
      <button type="button" class="chat-fab" [class.raised]="raised()" [class.high]="high()" [class.hidden]="open()" (click)="toggle()"
        [attr.aria-expanded]="open()" aria-controls="customer-chat-panel" aria-label="線上客服">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.07 15.5A8 8 0 1 1 8 18.43L3.5 20.5z" /><path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01" /></svg>
        @if (unread() > 0) { <span class="dot" aria-label="{{ unread() }} 則新回覆">{{ unread() > 9 ? '9+' : unread() }}</span> }
      </button>
      @if (open()) {
        <section id="customer-chat-panel" class="chat-panel" [class.raised]="raised()" role="dialog" aria-modal="false" aria-labelledby="customer-chat-title">
          <header>
            <div>
              <h2 id="customer-chat-title">線上客服</h2>
              <p class="hours">客服時間 {{ settings()!.hours }}</p>
            </div>
            <button type="button" class="close" (click)="toggle()" aria-label="關閉線上客服">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>

          @if (needsStart()) {
            <form class="start" (ngSubmit)="start()" #f="ngForm">
              @if (faqs().length) {
                <div class="faq-start">
                  <p class="faq-title">常見問題</p>
                  <div class="faq-chips wrap" role="group" aria-label="常見問題">
                    @for (q of faqs(); track q.id) {
                      <button type="button" class="chip" [class.on]="picked()?.id === q.id" [attr.aria-pressed]="picked()?.id === q.id" (click)="pick(q)">{{ q.question }}</button>
                    }
                  </div>
                  @if (picked(); as q) {
                    <div class="faq-answer" role="status"><p class="auto">自動回覆</p><p>{{ q.answer }}</p></div>
                  }
                </div>
              }
              <p class="intro">您好，商品、訂單或療程的問題都可以留言給我們。請先留下稱呼與 Email，方便我們回覆。</p>
              <label>稱呼<input name="name" [(ngModel)]="name" maxlength="30" autocomplete="name" required /></label>
              <label>Email<input name="email" type="email" [(ngModel)]="email" maxlength="254" autocomplete="email" required /></label>
              <label class="trap" aria-hidden="true">網站<input name="website" [(ngModel)]="website" tabindex="-1" autocomplete="off" /></label>
              <p class="fine">送出即表示同意我們依<a routerLink="/privacy-policy" target="_blank">隱私權政策</a>處理您的稱呼、Email 與對話內容。已有會員帳號？<a routerLink="/login">登入</a>後即可直接留言。</p>
              @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
              <button type="submit" class="primary" [disabled]="busy()">開始對話</button>
            </form>
          } @else {
            <div class="log" #log aria-live="polite">
              <p class="note">{{ settings()!.note }}</p>
              @if (!messages().length) {
                <p class="intro">您好{{ guestName() ? '，' + guestName() : '' }}，商品、訂單或療程的問題都可以留言給我們。</p>
              }
              @for (m of timeline(); track m.key) {
                <div class="msg" [class.mine]="m.from === 'customer'" [class.auto-msg]="m.auto">
                  @if (m.auto && m.from === 'admin') { <span class="auto">自動回覆</span> }
                  <p>{{ m.body }}</p>
                  <time [attr.datetime]="m.at">{{ m.at | date: 'MM/dd HH:mm' : 'Asia/Taipei' }}</time>
                </div>
              }
            </div>
            @if (faqs().length) {
              <div class="faq-chips" role="group" aria-label="常見問題">
                @for (q of faqs(); track q.id) {
                  <button type="button" class="chip" (click)="ask(q)">{{ q.question }}</button>
                }
              </div>
            }
            <form class="compose" (ngSubmit)="send()">
              @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
              <div>
                <textarea name="body" [(ngModel)]="body" rows="2" maxlength="1000" placeholder="輸入訊息…" aria-label="訊息"
                  (keydown.enter)="enter($any($event))"></textarea>
                <button type="submit" class="primary" [disabled]="busy() || !body.trim()" aria-label="送出">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2-7z" /></svg>
                </button>
              </div>
            </form>
          }
        </section>
      }
    }
  `,
  styles: `
    :host { --chat-brand: var(--color-brand, #405e48); }
    .chat-fab { position: fixed; right: 24px; bottom: 24px; z-index: 44; display: grid; place-items: center; width: 56px; height: 56px; padding: 0;
      border: 0; border-radius: 50%; background: var(--chat-brand); color: #fff; box-shadow: 0 8px 24px rgba(31, 49, 37, .28); cursor: pointer;
      transition: transform .15s ease, box-shadow .15s ease; }
    .chat-fab:hover { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(31, 49, 37, .32); }
    .chat-fab:focus-visible, .close:focus-visible, .compose button:focus-visible { outline: 3px solid #b9cbb9; outline-offset: 2px; }
    .chat-fab.hidden { display: none; }
    /* 回到最上面: sits above the 客服 button (or in its place when 客服 is off), and moves up with it. */
    .to-top { position: fixed; right: 30px; bottom: 24px; z-index: 44; display: grid; place-items: center; width: 44px; height: 44px; min-height: 0; padding: 0;
      border: 1px solid var(--color-line, #d5ddd3); border-radius: 50%; background: #fff; color: var(--chat-brand); box-shadow: 0 6px 16px rgba(31, 49, 37, .16); cursor: pointer;
      transition: transform .15s ease, box-shadow .15s ease; animation: chat-in .18s ease-out; }
    .to-top:hover { transform: translateY(-2px); box-shadow: 0 10px 22px rgba(31, 49, 37, .22); }
    .to-top:focus-visible { outline: 3px solid #b9cbb9; outline-offset: 2px; }
    .to-top svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .to-top.with-chat { bottom: 92px; }
    .to-top.with-chat.raised { bottom: 156px !important; }
    .to-top.with-chat.high { bottom: 172px !important; }
    .chat-fab svg { width: 32px; height: 32px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .dot { position: absolute; top: -2px; right: -2px; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border: 2px solid #fff;
      border-radius: 10px; background: #c0392b; color: #fff; font-size: 11px; font-weight: 700; line-height: 16px; text-align: center; }
    .chat-panel { position: fixed; right: 24px; bottom: 24px; z-index: 47; display: flex; flex-direction: column; width: 360px; height: min(540px, calc(100vh - 120px));
      overflow: hidden; border: 1px solid var(--color-line, #dce2d8); border-radius: 16px; background: var(--color-card, #fffefa);
      box-shadow: 0 18px 48px rgba(31, 49, 37, .22); animation: chat-in .18s ease-out; }
    .raised { bottom: 88px !important; }
    .chat-fab.high { bottom: 104px !important; }
    @keyframes chat-in { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
    header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 18px 14px; background: var(--chat-brand); color: #fff; }
    h2 { margin: 0; font-size: 17px; letter-spacing: .08em; color: #fff; }
    .hours { margin: 4px 0 0; font-size: 12.5px; opacity: .9; }
    .close { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid rgba(255, 255, 255, .5); border-radius: 50%;
      background: transparent; color: #fff; cursor: pointer; }
    .close svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
    .start { display: flex; flex-direction: column; gap: 12px; padding: 18px; overflow: auto; }
    .start label { display: flex; flex-direction: column; gap: 6px; font-size: 14px; color: var(--color-text, #2b332d); }
    .start input { padding: 10px 12px; border: 1px solid #c9d1cc; border-radius: 8px; font: inherit; }
    .trap { position: absolute !important; left: -9999px; width: 1px; height: 1px; overflow: hidden; }
    .intro { margin: 0; font-size: 14px; line-height: 1.7; color: var(--color-text, #2b332d); }
    .fine { margin: 0; font-size: 12px; line-height: 1.7; color: var(--color-muted, #66736a); }
    .fine a { color: var(--chat-brand); }
    .primary { border: 0; border-radius: 8px; background: var(--chat-brand); color: #fff; font: inherit; cursor: pointer; }
    .primary:disabled { opacity: .5; cursor: default; }
    .start .primary { align-self: center; margin-top: 10px; padding: 10px 28px; }
    .log { flex: 1; display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; overflow-y: auto; background: #f6f7f2; }
    .note { margin: 0 auto 4px; padding: 6px 12px; border-radius: 999px; background: #e9eee5; color: #4b5d50; font-size: 12px; text-align: center; line-height: 1.6; }
    .log .intro { padding: 10px 12px; border-radius: 12px 12px 12px 4px; background: #fff; border: 1px solid #e3e8df; align-self: flex-start; max-width: 85%; }
    .msg { display: flex; flex-direction: column; align-items: flex-start; max-width: 85%; align-self: flex-start; }
    .msg p { margin: 0; padding: 9px 12px; border: 1px solid #e3e8df; border-radius: 12px 12px 12px 4px; background: #fff; color: var(--color-text, #2b332d);
      font-size: 14px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
    .msg.mine { align-self: flex-end; align-items: flex-end; }
    .msg.mine p { border-color: var(--chat-brand); border-radius: 12px 12px 4px 12px; background: var(--chat-brand); color: #fff; }
    time { margin-top: 3px; font-size: 11px; color: #8a958c; }
    .compose { padding: 10px 12px 12px; border-top: 1px solid var(--color-line, #dce2d8); background: #fff; }
    .compose > div { display: flex; align-items: flex-end; gap: 8px; }
    textarea { flex: 1; resize: none; max-height: 120px; padding: 9px 11px; border: 1px solid #c9d1cc; border-radius: 10px; font: inherit; font-size: 14px; line-height: 1.5; }
    .compose .primary { display: grid; place-items: center; width: 42px; height: 42px; flex: none; padding: 0; border-radius: 50%; }
    .compose svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; }
    .err { margin: 0 0 8px; color: #b42318; font-size: 13px; }
    .faq-start { display: flex; flex-direction: column; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--color-line, #dce2d8); }
    .faq-title { margin: 0; font-size: 13px; font-weight: 700; color: var(--color-text, #2b332d); }
    .faq-chips { display: flex; gap: 8px; overflow-x: auto; padding: 8px 12px; border-top: 1px solid var(--color-line, #dce2d8); background: #fff; scrollbar-width: thin; }
    .faq-chips.wrap { flex-wrap: wrap; overflow: visible; padding: 0; border: 0; background: none; }
    .chip { flex: none; padding: 6px 12px; border: 1px solid #c9d1cc; border-radius: 999px; background: #fff; color: var(--color-text, #2b332d);
      font: inherit; font-size: 13px; line-height: 1.4; white-space: nowrap; cursor: pointer; }
    .chip:hover, .chip.on { border-color: var(--chat-brand); color: var(--chat-brand); background: #eef3ec; }
    .chip:focus-visible { outline: 3px solid #b9cbb9; outline-offset: 1px; }
    .faq-answer { padding: 10px 12px; border: 1px solid #e3e8df; border-radius: 12px; background: #f6f7f2; }
    .faq-answer p { margin: 0; font-size: 14px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--color-text, #2b332d); }
    .auto { margin: 0 0 3px; font-size: 11px; font-weight: 700; letter-spacing: .04em; color: var(--chat-brand); }
    .faq-answer .auto { font-size: 11px; color: var(--chat-brand); }
    @media (max-width: 600px) {
      .chat-fab { right: 16px; bottom: 16px; width: 52px; height: 52px; }
      .chat-panel { right: 0; left: 0; bottom: 0; width: auto; height: min(78vh, 560px); border-radius: 16px 16px 0 0; border-bottom: 0; }
      .chat-panel.raised { bottom: 0 !important; }
      .raised.chat-fab { bottom: 84px !important; }
      .high.chat-fab { bottom: 168px !important; }
      .to-top { right: 20px; bottom: 16px; }
      .to-top.with-chat { bottom: 78px; }
      .to-top.with-chat.raised { bottom: 146px !important; }
      .to-top.with-chat.high { bottom: 230px !important; }
    }
    @media (prefers-reduced-motion: reduce) { .chat-panel { animation: none; } .chat-fab { transition: none; } }
  `,
})
export class CustomerChatWidget implements OnInit {
  private api = inject(CustomerChatApi);
  private auth = inject(AuthService);
  private router = inject(Router);
  private destroyRef = inject(DestroyRef);
  private logEl = viewChild<ElementRef<HTMLElement>>('log');

  readonly settings = signal<ChatSettings | null>(null);
  readonly open = signal(false);
  readonly messages = signal<ChatMessage[]>([]);
  readonly unread = signal(0);
  readonly started = signal(false);
  readonly member = signal(false);
  readonly guestName = signal<string | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly raised = signal(false);
  readonly high = signal(false);
  /** 回到最上面 shows once the page has been scrolled down a screen or so. */
  readonly showTop = signal(false);
  /** A guest who has not given a 稱呼 and Email yet. */
  readonly needsStart = computed(() => !this.member() && !this.started());
  /** 常見問題 set in 後台; a click shows the answer at once, kept only in this window (no thread, no wait for 客服). */
  readonly faqs = computed<ChatFaq[]>(() => this.settings()?.faqs ?? []);
  readonly picked = signal<ChatFaq | null>(null);
  private readonly asked = signal<{ key: string; from: 'customer' | 'admin'; body: string; at: string; auto: true }[]>([]);
  readonly timeline = computed(() => [
    ...this.messages().map((m) => ({ key: 'm' + m.id, from: m.from, body: m.body, at: m.at, auto: false })),
    ...this.asked(),
  ].sort((a, b) => a.at.localeCompare(b.at)));
  name = '';
  email = '';
  website = '';
  body = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polling = false;

  ngOnInit() {
    this.api.settings().subscribe({
      next: (s) => { this.settings.set(s); if (s.enabled) { if (this.wantOpen) this.toggle(); else this.refresh(false); } },
      error: () => this.settings.set(null),
    });
    this.raised.set(RAISED.some((r) => r.test(this.router.url)));
    this.high.set(RAISED_HIGH.some((r) => r.test(this.router.url)));
    const nav = this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe((e) => {
      const url = (e as NavigationEnd).urlAfterRedirects;
      this.raised.set(RAISED.some((r) => r.test(url)));
      this.high.set(RAISED_HIGH.some((r) => r.test(url)));
      this.openFromLink(url);
    });
    this.openFromLink(this.router.url);
    // Signing in or out changes whose thread this is: start over.
    const login = this.auth.loginStatus$.subscribe(() => { this.messages.set([]); this.asked.set([]); this.started.set(false); this.unread.set(0); if (this.settings()?.enabled) this.refresh(this.open()); });
    const visible = () => { if (!document.hidden && this.settings()?.enabled) this.refresh(this.open()); };
    document.addEventListener('visibilitychange', visible);
    const scrolled = () => this.showTop.set(window.scrollY > 480);
    window.addEventListener('scroll', scrolled, { passive: true });
    scrolled();
    this.destroyRef.onDestroy(() => { nav.unsubscribe(); login.unsubscribe(); document.removeEventListener('visibilitychange', visible); window.removeEventListener('scroll', scrolled); this.stop(); });
  }

  /** ?chat=open (the 客服已回覆 notice) opens the window, then leaves the address as it was. */
  private openFromLink(url: string) {
    const tree = this.router.parseUrl(url);
    if (tree.queryParams['chat'] !== 'open') return;
    const { chat: _chat, ...rest } = tree.queryParams;
    this.router.navigate([], { queryParams: { ...rest, chat: null }, queryParamsHandling: 'merge', replaceUrl: true });
    if (!this.open()) { this.wantOpen = true; if (this.settings()?.enabled) this.toggle(); }
  }
  private wantOpen = false;

  toTop() {
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
  }

  toggle() {
    this.wantOpen = false;
    this.open.update((o) => !o);
    this.error.set('');
    if (this.open()) { this.refresh(true); setTimeout(() => this.scrollDown(), 0); }
    else this.schedule();
  }

  enter(e: KeyboardEvent) {
    if (e.shiftKey || e.isComposing) return; // Shift+Enter for a new line; Enter while choosing 注音 / 拼音 candidates
    e.preventDefault();
    this.send();
  }

  pick(q: ChatFaq) { this.picked.set(this.picked()?.id === q.id ? null : q); }

  ask(q: ChatFaq) {
    const at = new Date().toISOString(), n = this.asked().length;
    this.asked.update((list) => [...list,
      { key: 'q' + n, from: 'customer', body: q.question, at, auto: true },
      { key: 'a' + n, from: 'admin', body: q.answer, at, auto: true }]);
    setTimeout(() => this.scrollDown(), 0);
  }

  start() {
    if (this.busy()) return;
    if (!this.name.trim()) return this.error.set('請輸入稱呼');
    if (!/^\S+@\S+\.\S+$/.test(this.email.trim())) return this.error.set('請輸入正確的 Email');
    this.busy.set(true); this.error.set('');
    this.api.start(this.name.trim(), this.email.trim(), this.website).subscribe({
      next: (r) => { this.busy.set(false); this.api.setToken(r.token); this.guestName.set(r.guestName); this.started.set(true); this.messages.set([]); this.schedule(); },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '暫時無法開始對話，請稍後再試'); },
    });
  }

  send() {
    const text = this.body.trim();
    if (!text || this.busy()) return;
    this.busy.set(true); this.error.set('');
    this.api.send(text).subscribe({
      next: (r) => {
        this.busy.set(false); this.body = ''; this.started.set(true);
        this.add([r.message]);
        this.schedule();
      },
      error: (e) => {
        this.busy.set(false);
        if (e?.error?.code === 'CHAT_NOT_STARTED') { this.api.setToken(null); this.started.set(false); this.messages.set([]); }
        this.error.set(e?.error?.message || '訊息沒有送出，請稍後再試');
      },
    });
  }

  /** Reads new messages (read=true while the window is open, which clears the dot), then plans the next reading. */
  private refresh(read: boolean) {
    if (this.polling) return;
    const member = this.auth.isLogin();
    if (!member && !this.api.token()) { this.member.set(false); this.started.set(false); this.unread.set(0); this.stop(); return; }
    this.polling = true;
    const last = this.messages().at(-1)?.id ?? '0';
    this.api.thread(last, read).subscribe({
      next: (t) => {
        this.polling = false;
        this.settings.update((s) => ({ ...(s ?? t.settings), ...t.settings }));
        this.member.set(t.member); this.started.set(t.started); this.guestName.set(t.guestName);
        if (!t.member && !t.started) this.api.setToken(null); // the thread is gone (deleted after a year without messages)
        this.add(t.messages);
        this.unread.set(this.open() ? 0 : t.unread);
        this.schedule();
      },
      error: () => { this.polling = false; this.schedule(); },
    });
  }

  private add(list: ChatMessage[]) {
    if (!list.length) return;
    const seen = new Set(this.messages().map((m) => m.id));
    const fresh = list.filter((m) => !seen.has(m.id));
    if (!fresh.length) return;
    this.messages.update((m) => [...m, ...fresh].sort((a, b) => Number(a.id) - Number(b.id)));
    setTimeout(() => this.scrollDown(), 0);
  }

  private scrollDown() { const el = this.logEl()?.nativeElement; if (el) el.scrollTop = el.scrollHeight; }

  private schedule() {
    this.stop();
    if (!this.settings()?.enabled) return;
    if (!this.auth.isLogin() && !this.api.token()) return;
    const wait = this.open() ? CHAT_POLL_OPEN_MS : CHAT_POLL_CLOSED_MS;
    this.timer = setTimeout(() => { if (!document.hidden) this.refresh(this.open()); }, wait);
  }
  private stop() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
}
