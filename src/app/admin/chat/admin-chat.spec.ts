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

  it('快速回覆範本: inserted into the reply; added and edited; member data beside a member thread', async () => {
    const { f, h, el } = setup();
    h.expectOne((r) => r.url.endsWith('/admin/chat/settings')).flush(SETTINGS);
    h.expectOne((r) => r.url.endsWith('/admin/chat/templates')).flush({ available: true, max: 50, items: [
      { id: '1', title: '運費', body: '單筆滿 NT$ 1,500 免運。', sort: 0 }, { id: '2', title: '出貨時間', body: '付款後 1–3 個工作天出貨。', sort: 1 }] });
    h.expectOne((r) => r.url.endsWith('/admin/chat')).flush({ counts: { waiting: 1, open: 1, closed: 0, all: 1 }, page: 1, pages: 1,
      items: [{ ...ITEM, member: true, userId: '6', name: '王小姐' }] });
    await flush(); f.detectChanges();
    expect(el.querySelector('.templates summary')?.textContent).toContain('快速回覆範本（2 / 50）');
    (el.querySelector('.row') as HTMLButtonElement).click();
    h.expectOne((r) => r.url.endsWith('/admin/chat/5')).flush({ conversation: { ...ITEM, member: true, userId: '6', unread: 0 }, messages: [],
      member: { orderCount: 7, orders: [{ id: '61', orderNo: '261218NHPTZM', total: '1280.00', orderStatus: '已出貨', paymentStatus: '已付款',
        createdAt: '2026-12-18T02:00:00.000Z', item: '玫瑰保濕精華液', itemCount: 2 }],
        appointments: [{ id: '3', orderId: '58', orderNo: '261215ABCDEF', startsAt: '2026-12-24T08:00:00.000Z', service: '鑽石亮白護理' }] } });
    await flush(); f.detectChanges();
    const box = el.querySelector('.member-box') as HTMLElement;
    expect(box.querySelector('summary')?.textContent).toContain('訂單 7 筆');
    expect(box.textContent).toContain('2026/12/24 16:00');
    expect(box.textContent).toContain('玫瑰保濕精華液 等 2 項');
    expect(box.textContent).toContain('NT$ 1,280');
    expect(box.querySelector('a[href*="orderId=61"]')?.textContent).toBe('261218NHPTZM');
    const c = f.componentInstance;
    const pick = el.querySelector('.tpl-pick') as HTMLSelectElement;
    pick.value = '1'; pick.dispatchEvent(new Event('change'));
    expect(c.body).toBe('單筆滿 NT$ 1,500 免運。');
    expect(pick.value).toBe('');
    c.body = '您好 '; pick.value = '2'; pick.dispatchEvent(new Event('change'));
    expect(c.body).toBe('您好\n付款後 1–3 個工作天出貨。');
    c.draft = { title: '退換貨', body: '收到商品 14 天內可申請換貨。', sort: 2 }; c.saveTemplate();
    const post = h.expectOne((r) => r.method === 'POST' && r.url.endsWith('/admin/chat/templates'));
    expect(post.request.body).toEqual({ title: '退換貨', body: '收到商品 14 天內可申請換貨。', sort: 2 });
    post.flush({ item: { id: '3', title: '退換貨', body: '收到商品 14 天內可申請換貨。', sort: 2 } });
    h.expectOne((r) => r.url.endsWith('/admin/chat/templates')).flush({ available: true, max: 50, items: [] });
    await flush();
    expect(c.message()).toBe('已新增範本。');
    c.editTemplate({ id: '1', title: '運費', body: 'x', sort: 0 }); c.draft.body = '單筆滿 NT$ 2,000 免運。'; c.saveTemplate();
    expect(h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/admin/chat/templates/1')).request.body.body).toBe('單筆滿 NT$ 2,000 免運。');
    f.destroy();
  });
});
