import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { AdminOverview } from './admin-overview';
import { CommerceAdminApi } from './commerce/commerce-admin-api';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('admin overview to-do counts', () => {
  function setup(mallFails = false) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: CommerceAdminApi, useValue: {
        orders: async () => [
          { kind: 'physical', order_status: '待付款', payment_status: '未付款', reported_at: '2026-11-27T01:00:00Z' },
          { kind: 'physical', order_status: '待付款', payment_status: '未付款', reported_at: null },
          { kind: 'physical', order_status: '已成立', payment_status: '已付款' },
          { kind: 'service', order_status: '已成立', payment_status: '已付款' },
        ],
        refunds: async () => [{ status: 'requested' }, { status: 'approved' }],
      } },
      { provide: PointsMallCheckoutApi, useValue: { list: () => (mallFails ? throwError(() => new Error('x')) : of({ data: [{}, {}, {}] })) } },
    ] });
    return { f: TestBed.createComponent(AdminOverview), h: TestBed.inject(HttpTestingController) };
  }

  it('counts reported payments, paid physical orders, redemptions to ship, refund requests and booking requests', async () => {
    const { f, h } = setup();
    f.detectChanges();
    await flush();
    h.expectOne((r) => r.url.endsWith('/booking/capabilities')).flush({ enabled: true, requestsEnabled: true });
    await flush();
    h.expectOne((r) => r.url.endsWith('/booking/requests')).flush({ items: [{ status: 'pending' }, { status: 'confirmed' }] });
    await flush(); f.detectChanges();
    const counts = Object.fromEntries(f.componentInstance.todos().map((t) => [t.key, t.count]));
    expect(counts).toEqual({ payments: 1, shipping: 1, mall: 3, refunds: 1, bookings: 1 });
    expect(f.nativeElement.querySelectorAll('.todo-card.has-work').length).toBe(5);
  });

  it('shows a dash for a count it cannot read and hides bookings when booking requests are off', async () => {
    const { f, h } = setup(true);
    f.detectChanges();
    await flush();
    h.expectOne((r) => r.url.endsWith('/booking/capabilities')).flush({ enabled: true, requestsEnabled: false });
    await flush(); f.detectChanges();
    const counts = Object.fromEntries(f.componentInstance.todos().map((t) => [t.key, t.count]));
    expect(counts['mall']).toBe('—');
    expect('bookings' in counts).toBe(false);
  });
});
