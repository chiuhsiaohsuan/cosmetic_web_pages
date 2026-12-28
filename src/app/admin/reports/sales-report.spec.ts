import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SalesReport, niceScale } from './sales-report';

const data = {
  from: '2026-12-01', to: '2026-12-03', unit: 'day',
  totals: { revenue: 2500, orders: 3, average: 833, refunds: 300, refundCount: 1, net: 2200 },
  series: [{ period: '2026-12-01', revenue: 0, orders: 0 }, { period: '2026-12-02', revenue: 2000, orders: 2 }, { period: '2026-12-03', revenue: 500, orders: 1 }],
  methods: [{ method: '信用卡', revenue: 2000, orders: 2 }, { method: '銀行轉帳', revenue: 500, orders: 1 }],
  top: [{ familyId: '7', name: 'PDRN 精華', quantity: 3, revenue: 2400 }],
};

describe('SalesReport', () => {
  it('rounds the axis top up to a nice step', () => {
    expect(niceScale(2000)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(niceScale(2300)).toEqual([0, 1000, 2000, 3000, 4000]);
    expect(niceScale(0)).toEqual([0, 250, 500, 750, 1000]);
  });
  it('loads the last 30 days and shows totals, one column per day, the readout and a table view', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(SalesReport);
    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne((r) => r.url.endsWith('/admin/orders/sales-report'));
    expect(req.request.params.get('from')).toBeTruthy();
    req.flush(data);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('.tile strong')!.textContent).toContain('2,500');
    expect(el.querySelectorAll('path.col').length).toBe(2); // a day without sales draws no column
    expect(el.querySelectorAll('rect.hit').length).toBe(3);
    f.componentInstance.hover.set(1);
    f.detectChanges();
    expect(el.querySelector('.tip')!.textContent).toContain('2026/12/02');
    expect(el.querySelectorAll('.table-view tbody tr').length).toBe(3);
    expect(el.querySelector('.bars .value')!.textContent).toContain('80%');
    f.componentInstance.pick('7');
    const again = http.expectOne((r) => r.url.endsWith('/admin/orders/sales-report'));
    const days = (Date.parse(again.request.params.get('to')!) - Date.parse(again.request.params.get('from')!)) / 86400000;
    expect(days).toBe(6);
  });
  it('會員等級 / 得知管道 tables and 療程分析 when the server sends them', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(SalesReport);
    const g = (key: string, label: string, revenue: number) => ({ key, label, members: 1, orders: 2, revenue, average: revenue / 2 });
    TestBed.inject(HttpTestingController).expectOne((r) => r.url.endsWith('/admin/orders/sales-report')).flush({ ...data,
      customers: { members: 1, guestOrders: 0, guestRevenue: 0, newCustomers: { members: 1, orders: 2, revenue: 2000 }, returning: { members: 0, orders: 0, revenue: 0 },
        repeatRate: 100, bands: [], coupons: { orders: 0, revenue: 0, discount: 0 }, byTier: [g('blue', '藍鑽', 2000)], bySource: [g('social', '社群媒體', 2000)] },
      treatments: { singles: 2, packages: 1, revenue: 15500, sessionsDone: 5, outstanding: { orders: 1, paidSessions: 3, bonusSessions: 1, value: 7500 },
        trial: { members: 4, converted: 1, rate: 25 }, byTreatment: [{ id: '3', name: '水光', singles: 2, packages: 1, revenue: 15500, sessionsDone: 4, openSessions: 4, openValue: 7500 }] },
    });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('#tier-sales-title')).toBeTruthy();
    expect(el.textContent).toContain('社群媒體');
    expect(el.querySelector('#treat-title')!.closest('section')!.textContent).toContain('NT$ 7,500');
    expect(el.textContent).toContain('之後購買包堂的有 1 位（25%）');
  });
});
