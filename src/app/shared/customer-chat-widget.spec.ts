import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { CustomerChatWidget } from './customer-chat-widget';
import { AuthService } from '../services/auth';

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const SETTINGS = { available: true, enabled: true, hours: '週一至週五 10:00–18:00', note: '非客服時間的訊息會在下個工作日回覆' };
const thread = (over: object = {}) => ({ settings: SETTINGS, member: false, started: false, guestName: null, unread: 0, messages: [], ...over });

describe('線上客服 button and window', () => {
  let login: BehaviorSubject<boolean>;
  function setup(member = false) {
    login = new BehaviorSubject(member);
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthService, useValue: { loginStatus$: login.asObservable(), isLogin: () => login.value } }] });
    const f = TestBed.createComponent(CustomerChatWidget);
    return { f, h: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement };
  }
  beforeEach(() => localStorage.removeItem('cosmetic.chat.token'));
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); localStorage.removeItem('cosmetic.chat.token'); });

  it('回到最上面 shows after scrolling down, even with 客服 off, and scrolls back to the top', async () => {
    const { f, h, el } = setup();
    const y = Object.getOwnPropertyDescriptor(window, 'scrollY');
    const to = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    try {
      f.detectChanges();
      h.expectOne((r) => r.url.endsWith('/chat/settings')).flush({ ...SETTINGS, available: false, enabled: false });
      await flush(); f.detectChanges();
      expect(el.querySelector('.to-top')).toBeNull();
      Object.defineProperty(window, 'scrollY', { value: 900, configurable: true });
      window.dispatchEvent(new Event('scroll')); f.detectChanges();
      const top = el.querySelector('.to-top') as HTMLButtonElement;
      expect(top.getAttribute('aria-label')).toBe('回到最上面');
      expect(top.classList.contains('with-chat')).toBe(false);
      top.click();
      expect(to).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    } finally {
      if (y) Object.defineProperty(window, 'scrollY', y); else delete (window as { scrollY?: number }).scrollY;
      to.mockRestore();
    }
  });

  it('is hidden before 076 or when 後台 turns it off', async () => {
    const { f, h, el } = setup();
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/chat/settings')).flush({ ...SETTINGS, available: false, enabled: false });
    await flush(); f.detectChanges();
    expect(el.querySelector('.chat-fab')).toBeNull();
  });

  it('a guest gives a 稱呼 and Email first; the token is kept and sent with each message', async () => {
    const { f, h, el } = setup();
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/chat/settings')).flush(SETTINGS);
    await flush(); f.detectChanges();
    const fab = el.querySelector('.chat-fab') as HTMLButtonElement;
    expect(fab.getAttribute('aria-label')).toBe('線上客服');
    fab.click(); f.detectChanges();
    expect(el.querySelector('.hours')?.textContent).toContain('客服時間 週一至週五 10:00–18:00');
    expect(el.querySelector('form.start')).not.toBeNull();
    const c = f.componentInstance;
    c.name = ''; c.start(); expect(c.error()).toBe('請輸入稱呼');
    c.name = '王小姐'; c.email = 'nope'; c.start(); expect(c.error()).toBe('請輸入正確的 Email');
    c.email = 'wang@example.test'; c.start();
    const start = h.expectOne((r) => r.url.endsWith('/chat/start'));
    expect(start.request.body).toEqual({ name: '王小姐', email: 'wang@example.test', website: '' });
    start.flush({ token: 'T'.repeat(43), guestName: '王小姐' });
    await flush(); f.detectChanges();
    expect(localStorage.getItem('cosmetic.chat.token')).toBe('T'.repeat(43));
    expect(el.querySelector('.note')?.textContent).toContain('非客服時間的訊息會在下個工作日回覆');
    expect(el.querySelector('.log .intro')?.textContent).toContain('您好，王小姐');
    c.body = '請問有門市嗎？'; c.send();
    const send = h.expectOne((r) => r.url.endsWith('/chat/messages'));
    expect(send.request.headers.get('X-Chat-Token')).toBe('T'.repeat(43));
    send.flush({ message: { id: '3', from: 'customer', body: '請問有門市嗎？', at: '2026-12-20T03:00:00.000Z' } });
    await flush(); f.detectChanges();
    expect(el.querySelector('.msg.mine p')?.textContent).toBe('請問有門市嗎？');
    expect(c.body).toBe('');
    f.destroy();
  });

  it('常見問題: a guest sees the answer before giving a 稱呼; in the thread a click adds the question and an 自動回覆 answer', async () => {
    const FAQS = [{ id: '1', question: '運費怎麼算？', answer: '滿 NT$ 1,500 免運。' }, { id: '2', question: '出貨時間', answer: '付款後 2 個工作天內出貨。' }];
    const { f, h, el } = setup();
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/chat/settings')).flush({ ...SETTINGS, faqs: FAQS });
    await flush(); f.detectChanges();
    (el.querySelector('.chat-fab') as HTMLButtonElement).click(); f.detectChanges();
    const chips = Array.from(el.querySelectorAll('form.start .chip')) as HTMLButtonElement[];
    expect(chips.map((c) => c.textContent?.trim())).toEqual(['運費怎麼算？', '出貨時間']);
    chips[0].click(); f.detectChanges();
    expect(el.querySelector('.faq-answer')?.textContent).toContain('滿 NT$ 1,500 免運。');
    expect(chips[0].getAttribute('aria-pressed')).toBe('true');
    chips[0].click(); f.detectChanges();
    expect(el.querySelector('.faq-answer')).toBeNull();
    const c = f.componentInstance;
    c.name = '王小姐'; c.email = 'wang@example.test'; c.start();
    h.expectOne((r) => r.url.endsWith('/chat/start')).flush({ token: 'T'.repeat(43), guestName: '王小姐' });
    await flush(); f.detectChanges();
    (el.querySelectorAll('.faq-chips .chip')[1] as HTMLButtonElement).click(); f.detectChanges();
    const msgs = Array.from(el.querySelectorAll('.msg'));
    expect(msgs.map((m) => m.querySelector('p')?.textContent)).toEqual(['出貨時間', '付款後 2 個工作天內出貨。']);
    expect(msgs[0].classList.contains('mine')).toBe(true);
    expect(msgs[1].querySelector('.auto')?.textContent).toBe('自動回覆');
    h.expectNone((r) => r.url.endsWith('/chat/messages'));
    f.destroy();
  });

  it('a member chats at once; a reply while closed shows a dot; opening the window clears it', async () => {
    const { f, h, el } = setup(true);
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/chat/settings')).flush(SETTINGS);
    await flush();
    const first = h.expectOne((r) => r.url.endsWith('/chat/thread'));
    expect(first.request.params.get('read')).toBeNull();
    first.flush(thread({ member: true, started: true, unread: 2, messages: [{ id: '1', from: 'admin', body: '您好', at: '2026-12-20T03:00:00.000Z' }] }));
    await flush(); f.detectChanges();
    expect(el.querySelector('.dot')?.textContent?.trim()).toBe('2');
    (el.querySelector('.chat-fab') as HTMLButtonElement).click(); f.detectChanges();
    expect(el.querySelector('form.start')).toBeNull();
    const open = h.expectOne((r) => r.url.endsWith('/chat/thread'));
    expect(open.request.params.get('read')).toBe('1');
    expect(open.request.params.get('after')).toBe('1');
    open.flush(thread({ member: true, started: true, unread: 0 }));
    await flush(); f.detectChanges();
    expect(el.querySelector('.dot')).toBeNull();
    expect(el.querySelectorAll('.msg').length).toBe(1);
    f.destroy();
  });

  it('the 客服已回覆 notice (?chat=open) opens the window and tidies the address', async () => {
    const { f, h, el } = setup(true);
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/?chat=open');
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/chat/settings')).flush(SETTINGS);
    await flush();
    const read = h.expectOne((r) => r.url.endsWith('/chat/thread'));
    expect(read.request.params.get('read')).toBe('1');
    read.flush(thread({ member: true, started: true }));
    await flush(); await router.navigateByUrl(router.url); f.detectChanges();
    expect(el.querySelector('#customer-chat-panel')).not.toBeNull();
    expect(router.url).not.toContain('chat=open');
    f.destroy();
  });

  it('Enter sends, Shift+Enter and 注音 composition do not', () => {
    const { f, h } = setup();
    const c = f.componentInstance;
    const spy = vi.spyOn(c, 'send').mockImplementation(() => undefined);
    c.enter(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    c.enter(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    expect(spy).not.toHaveBeenCalled();
    c.enter(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(spy).toHaveBeenCalledTimes(1);
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/chat/settings')).flush({ ...SETTINGS, enabled: false });
  });
});
