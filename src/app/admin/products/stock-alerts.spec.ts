import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { StockAlertsPage, STOCK_ALERTS_API, StockAlerts } from './stock-alerts';
import { AdminTodos } from '../admin-todos';

const data = (over: Partial<StockAlerts> = {}): StockAlerts => ({
  threshold: 5, saved: true, available: true, low: 1, soldOut: 1, more: false,
  items: [
    { skuId: '1', familyId: '3', name: '玫瑰保濕精華液', label: '30ml', code: 'ROSE-30', stock: 0, waiting: 2 },
    { skuId: '2', familyId: '3', name: '玫瑰保濕精華液', label: '50ml', code: 'ROSE-50', stock: 4, waiting: 0 },
  ],
  ...over,
});

describe('庫存提醒', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
      { provide: AdminTodos, useValue: { refresh: () => Promise.resolve() } }] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('lists sold-out and low options with members waiting, and saves a new threshold', async () => {
    const f = TestBed.createComponent(StockAlertsPage);
    f.detectChanges();
    http.expectOne(STOCK_ALERTS_API).flush(data());
    await f.whenStable(); f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('h2')!.textContent).toContain('已售完 1 項・低庫存 1 項');
    const rows = [...el.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(0, 5).map((td) => td.textContent!.trim()));
    expect(rows).toEqual([['玫瑰保濕精華液', '30ml', 'ROSE-30', '已售完', '2 人登記'], ['玫瑰保濕精華液', '50ml', 'ROSE-50', '4', '—']]);
    f.componentInstance.threshold = 10;
    const saving = f.componentInstance.save();
    const put = http.expectOne(STOCK_ALERTS_API);
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({ threshold: 10 });
    put.flush({ threshold: 10, saved: true, available: true });
    await Promise.resolve(); await Promise.resolve();
    http.expectOne(STOCK_ALERTS_API).flush(data({ threshold: 10 }));
    await saving;
    expect(f.componentInstance.message()).toBe('已儲存低庫存門檻。');
  });

  it('before 072 the threshold cannot be changed', async () => {
    const f = TestBed.createComponent(StockAlertsPage);
    f.detectChanges();
    http.expectOne(STOCK_ALERTS_API).flush(data({ available: false, saved: false, items: [], low: 0, soldOut: 0 }));
    await f.whenStable(); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('資料庫尚未套用 072');
    expect(f.nativeElement.textContent).toContain('目前沒有庫存在門檻以下的規格。');
  });
});
