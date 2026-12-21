import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { StockMovementsPage } from './stock-movements';

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const TYPES = { sale: '訂單售出', adjustment: '手動調整' };
const ROW = { id: '9', type: 'sale', typeLabel: '訂單售出', delta: -2, before: 10, after: 8, reason: '', at: '2026-12-19T16:30:00.000Z',
  skuId: '3', code: 'RS-30', label: '30ml', familyId: '1', product: '玫瑰保濕精華液', orderId: '61', orderNo: '261220K7Q4M2', actor: null };

describe('庫存異動紀錄', () => {
  it('lists movements with the order or the person, and filters by type and Taipei dates', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(StockMovementsPage);
    const h = TestBed.inject(HttpTestingController);
    h.expectOne((r) => r.url.endsWith('/v2/admin/stock-movements') && r.params.get('page') === '1').flush({ types: TYPES, total: 2, page: 1, pages: 1,
      items: [ROW, { ...ROW, id: '10', type: 'adjustment', typeLabel: '手動調整', delta: 5, before: 8, after: 13, orderId: null, orderNo: null, actor: '王店長', reason: '盤點' }] });
    await flush(); f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const rows = el.querySelectorAll('tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('2026/12/20 00:30'); // Taipei
    expect(rows[0].querySelector('.delta')?.textContent?.trim()).toBe('-2');
    expect(rows[0].textContent).toContain('261220K7Q4M2');
    expect(rows[1].querySelector('.delta')?.textContent?.trim()).toBe('+5');
    expect(rows[1].textContent).toContain('王店長');
    expect(Array.from(el.querySelectorAll('select option')).map((o) => o.textContent)).toEqual(['全部', '訂單售出', '手動調整']);
    const c = f.componentInstance;
    c.type = 'adjustment'; c.from = '2026-12-01'; c.to = '2026-12-20'; c.q = ' 玫瑰 '; c.search();
    const req = h.expectOne((r) => r.url.endsWith('/v2/admin/stock-movements'));
    expect(req.request.params.get('type')).toBe('adjustment');
    expect(req.request.params.get('from')).toBe('2026-12-01');
    expect(req.request.params.get('to')).toBe('2026-12-20');
    expect(req.request.params.get('q')).toBe('玫瑰');
    req.flush({ message: '開始日期不能晚於結束日期' }, { status: 400, statusText: 'x' });
    await flush(); f.detectChanges();
    expect(el.querySelector('.notice.error')?.textContent).toContain('開始日期不能晚於結束日期');
  });
});
