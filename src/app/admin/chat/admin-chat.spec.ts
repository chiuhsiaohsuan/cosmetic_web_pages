import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AdminChat } from './admin-chat';
import { AdminTodos } from '../admin-todos';

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const ITEM = { id: '5', member: false, userId: null, name: '王小姐', email: 'wang@example.test', status: 'open', unread: 1, lastFrom: 'customer',
  preview: '請問有門市嗎？', lastAt: '2026-12-20T03:00:00.000Z', createdAt: '2026-12-20T02:59:00.000Z' };
const SETTINGS = { available: true, enabled: true, hours: '週一至週五 10:00–18:00', note: '非客服時間的訊息會在下個工作日回覆' };

describe('後台 › 線上客服', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: AdminTodos, useValue: { refresh: vi.fn().mockResolvedValue(undefined) } }] });
    const f = TestBed.createComponent(AdminChat);
    return { f, h: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement, todos: TestBed.inject(AdminTodos) };
  }

  it('says 尚未開放 before 076', async () => {
    const { f, h, el } = setup();
    h.expectOne((r) => r.url.endsWith('/admin/chat/settings')).flush({ ...SETTINGS, available: false });
    h.expectOne((r) => r.url.endsWith('/admin/chat')).flush({ code: 'CHAT_SCHEMA_MISSING', message: '線上客服尚未開放' }, { status: 503, statusText: 'x' });
    await flush(); f.detectChanges();
    expect(el.textContent).toContain('線上客服尚未開放');
    f.destroy();
  });

  it('lists 待回覆, opens a thread, replies and marks it 已處理', async () => {
    const { f, h, el, todos } = setup();
    h.expectOne((r) => r.url.endsWith('/admin/chat/settings')).flush(SETTINGS);
    const list = h.expectOne((r) => r.url.endsWith('/admin/chat'));
    expect(list.request.params.get('status')).toBe('waiting');
    list.flush({ counts: { waiting: 1, open: 1, closed: 0, all: 1 }, page: 1, pages: 1, items: [ITEM] });
    await flush(); f.detectChanges();
    expect(el.querySelector('.settings summary')?.textContent).toContain('客服時間 週一至週五 10:00–18:00');
    const row = el.querySelector('.row') as HTMLButtonElement;
    expect(row.textContent).toContain('王小姐');
    expect(row.querySelector('.tag')?.textContent).toBe('訪客');
    expect(row.querySelector('.badge')?.textContent).toBe('1');
    row.click();
    h.expectOne((r) => r.url.endsWith('/admin/chat/5') && r.params.get('after') === '0').flush({
      conversation: { ...ITEM, unread: 0 }, messages: [{ id: '3', from: 'customer', body: '請問有門市嗎？', at: '2026-12-20T03:00:00.000Z' }] });
    await flush(); f.detectChanges();
    expect(el.querySelector('.thread-head p')?.textContent).toContain('wang@example.test');
    expect(el.querySelector('.msg p')?.textContent).toBe('請問有門市嗎？');
    expect(todos.refresh).toHaveBeenCalledWith(true);
    const c = f.componentInstance;
    c.body = '您好，目前沒有門市，歡迎線上購買。'; c.reply();
    const sent = h.expectOne((r) => r.url.endsWith('/admin/chat/5/messages'));
    expect(sent.request.body).toEqual({ body: '您好，目前沒有門市，歡迎線上購買。' });
    sent.flush({ message: { id: '4', from: 'admin', body: '您好，目前沒有門市，歡迎線上購買。', at: '2026-12-20T03:01:00.000Z' } });
    h.expectOne((r) => r.url.endsWith('/admin/chat')).flush({ counts: { waiting: 0, open: 1, closed: 0, all: 1 }, page: 1, pages: 1, items: [] });
    await flush(); f.detectChanges();
    expect(el.querySelectorAll('.msg.mine').length).toBe(1);
    (Array.from(el.querySelectorAll('.thread-head button')).find((b) => b.textContent!.includes('標示已處理')) as HTMLButtonElement).click();
    h.expectOne((r) => r.url.endsWith('/admin/chat/5/status')).flush({ status: 'closed' });
    h.expectOne((r) => r.url.endsWith('/admin/chat')).flush({ counts: { waiting: 0, open: 0, closed: 1, all: 1 }, page: 1, pages: 1, items: [] });
    await flush(); f.detectChanges();
    expect(c.message()).toContain('已標示為已處理');
    expect(el.querySelector('.thread-head button')?.textContent).toContain('重新開啟');
    f.destroy();
  });

  it('saves 客服設定 and needs both texts', async () => {
    const { f, h } = setup();
    h.expectOne((r) => r.url.endsWith('/admin/chat/settings')).flush(SETTINGS);
    h.expectOne((r) => r.url.endsWith('/admin/chat')).flush({ counts: { waiting: 0, open: 0, closed: 0, all: 0 }, page: 1, pages: 1, items: [] });
    await flush();
    const c = f.componentInstance;
    c.hours = ''; c.saveSettings(); expect(c.error()).toBe('請填寫客服時間與說明。');
    c.hours = '週一至週六 11:00–19:00'; c.enabled = false; c.saveSettings();
    const put = h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/admin/chat/settings'));
    expect(put.request.body).toEqual({ enabled: false, hours: '週一至週六 11:00–19:00', note: SETTINGS.note });
    put.flush({ available: true, enabled: false, hours: '週一至週六 11:00–19:00', note: SETTINGS.note });
    await flush();
    expect(c.message()).toBe('已儲存，前台不再顯示客服按鈕。');
    expect(c.savedHours).toBe('週一至週六 11:00–19:00');
    f.destroy();
  });
});
