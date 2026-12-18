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
});
