import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { AdminOverview } from './admin-overview';
import { AdminTodos } from './admin-todos';
import { CommerceAdminApi } from './commerce/commerce-admin-api';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('admin overview to-do counts', () => {
  function setup(mallFails = false, health?: unknown) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: CommerceAdminApi, useValue: {
        orders: async () => [
          { kind: 'physical', order_status: '待付款', payment_status: '未付款', reported_at: '2026-11-27T01:00:00Z' },
          { kind: 'physical', order_status: '待付款', payment_status: '未付款', reported_at: null },
          { kind: 'physical', order_status: '已成立', payment_status: '已付款' },
          { kind: 'service', order_status: '已成立', payment_status: '已付款' },
        ],
        refunds: async () => [{ status: 'requested' }, { status: 'approved' }, { status: 'requested', card_refund: { status: 'sending' } }],
        ...(health ? { health: async () => health } : {}),
      } },
      { provide: PointsMallCheckoutApi, useValue: { list: () => (mallFails ? throwError(() => new Error('x')) : of({ data: [{}, {}, {}] })) } },
    ] });
    return { f: TestBed.createComponent(AdminOverview), h: TestBed.inject(HttpTestingController) };
  }

  it('counts reported payments, paid physical orders, redemptions to ship, refund requests, booking requests and reviews to check', async () => {
    const { f, h } = setup();
    f.detectChanges();
    await flush();
    h.expectOne((r) => r.url.endsWith('/admin/reviews') && r.params.get('status') === 'pending').flush({ counts: { pending: 2, approved: 9, rejected: 0, hidden: 0 }, page: 1, pages: 1, items: [] });
    h.expectOne((r) => r.url.endsWith('/booking/capabilities')).flush({ enabled: true, requestsEnabled: true });
    h.expectOne((r) => r.url.endsWith('/ecpay/admin/unapplied')).flush({ items: [{}, {}] });
    // 問卷低分 (089): shown only while some are waiting.
    h.expectOne((r) => r.url.endsWith('/surveys/low-scores')).flush({ available: true, count: 2, items: [] });
    h.expectOne((r) => r.url.endsWith('/admin/chat') && r.params.get('status') === 'waiting').flush({ counts: { waiting: 3, open: 4, closed: 1, all: 5 }, page: 1, pages: 1, items: [] });
    await flush();
    h.expectOne((r) => r.url.endsWith('/booking/requests')).flush({ items: [{ status: 'pending' }, { status: 'confirmed' }] });
    await flush(); f.detectChanges();
    const counts = Object.fromEntries(f.componentInstance.todos().map((t) => [t.key, t.count]));
    expect(counts).toEqual({ payments: 1, shipping: 1, mall: 3, refunds: 2, chat: 3, bookings: 1, reviews: 2, online: 2, cardRefunds: 1, surveyLow: 2 });
    expect(f.nativeElement.querySelectorAll('.todo-card.has-work').length).toBe(10);
    expect(TestBed.inject(AdminTodos).byPath().get('/admin/surveys')).toBe(2);
    // 付款核對 carries both the reported transfer and the unapplied online payments; 退款 both of its own.
    expect(TestBed.inject(AdminTodos).byPath().get('/admin/payments')).toBe(3);
  });

  it('shows a dash for a count it cannot read and hides bookings when booking requests are off', async () => {
    const { f, h } = setup(true);
    f.detectChanges();
    await flush();
    h.expectOne((r) => r.url.endsWith('/booking/capabilities')).flush({ enabled: true, requestsEnabled: false });
    await flush(); f.detectChanges();
    const counts = Object.fromEntries(f.componentInstance.todos().map((t) => [t.key, t.count]));
    expect(counts['mall']).toBe('—');
    h.expectOne((r) => r.url.endsWith('/admin/reviews')).flush({ message: '資料庫尚未套用 062' }, { status: 503, statusText: 'Unavailable' });
    await flush();
    expect(Object.fromEntries(f.componentInstance.todos().map((t) => [t.key, t.count]))['reviews']).toBe('—');
    expect('bookings' in counts).toBe(false);
    // 線上客服 before 076: no to-do at all.
    h.expectOne((r) => r.url.endsWith('/admin/chat')).flush({ code: 'CHAT_SCHEMA_MISSING', message: '線上客服尚未開放' }, { status: 503, statusText: 'Unavailable' });
    await flush();
    expect(f.componentInstance.todos().map((t) => t.key)).not.toContain('chat');
    // The exceptions are listed only while there is one.
    h.expectOne((r) => r.url.endsWith('/ecpay/admin/unapplied')).flush({ items: [] });
    await flush();
    expect(f.componentInstance.todos().map((t) => t.key)).not.toContain('online');
  });

  it('shows 系統狀態需要處理 when the background worker stopped or the LINE quota is nearly used, and nothing when fine', async () => {
    const bad = setup(false, { worker: { state: 'stale', at: '2026-12-09T01:00:00Z' }, line: { enabled: true, used: 170, limit: 200 } });
    bad.f.detectChanges(); await flush(); bad.f.detectChanges();
    const alert = bad.f.nativeElement.querySelector('.health-alert');
    expect(alert.textContent).toContain('背景排程超過 10 分鐘沒有運作');
    expect(alert.textContent).toContain('LINE 本月已用 170 / 200 則，即將用完。');
    TestBed.resetTestingModule();
    const fine = setup(false, { worker: { state: 'ok' }, line: { enabled: true, used: 20, limit: 200 } });
    fine.f.detectChanges(); await flush(); fine.f.detectChanges();
    expect(fine.f.nativeElement.querySelector('.health-alert')).toBeNull();
  });
});
