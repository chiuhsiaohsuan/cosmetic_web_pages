import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import { AdminOrders } from './admin-orders';
import { AdminOrderService } from '../../services/admin-order';
import { COMMERCE_RELEASE_UI } from '../../commerce/commerce-features';
const cash: any = {
  id: 900,
  user_id: 1,
  user_name: '合成會員',
  receiver_name: '合成收件人',
  total_amount: 1200,
  payment_method: 'bank_transfer',
  payment_status: '未付款',
  order_status: '待付款',
  created_at: '2026-10-24T00:00:00Z',
  items: [],
  shipments: [],
};
const points: any = {
  ...cash,
  id: 801,
  payment_method: 'points',
  order_status: '已成立',
  total_amount: 0,
  redemption: {
    points_spent: 60,
    shipping_fee: 0,
    shipping_mode: 'free',
    shipping_payment_status: 'not_required',
  },
};
describe('order management layout and filter presentation', () => {
  function setup(rows: any[] = [], releaseUI = false) {
    const api = {
      getOrders: vi.fn().mockReturnValue(of({ data: rows, total: rows.length, totalPages: 1 })),
      getOrder: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [AdminOrders],
      providers: [provideRouter([]), { provide: AdminOrderService, useValue: api },
        { provide: COMMERCE_RELEASE_UI, useValue: releaseUI }],
    });
    const f = TestBed.createComponent(AdminOrders);
    f.detectChanges();
    return { f, c: f.componentInstance, api };
  }
  it('keeps the manual create route in the page header, and all controls in one filter card', () => {
    const { f } = setup();
    expect(f.nativeElement.querySelector('.orders-page-header a:not(.batch-toggle)').getAttribute('href')).toBe(
      '/admin/orders/add',
    );
    expect(f.nativeElement.querySelector('.order-filter-card input[name=orderId]')).toBeTruthy();
    expect(f.nativeElement.querySelector('.order-filter-card select[name=orderType]')).toBeTruthy();
    expect(f.nativeElement.querySelectorAll('.order-guidance details').length).toBe(3);
    expect(f.nativeElement.querySelectorAll('.order-guidance details[open]').length).toBe(0);
  });
  it('preserves ID/type/scope in requests and resets paging without changing the active scope on clear', () => {
    const { c, api } = setup();
    c.currentPage.set(3);
    c.orderIdSearch.set('#801');
    c.searchById();
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'ongoing', 'all', '#801', '');
    c.changeType('points_redemption');
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'ongoing', 'points_redemption', '#801', '');
    c.changeScope('to_ship');
    c.changeDelivery('post');
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'to_ship', 'points_redemption', '#801', 'post');
    c.changeScope('history');
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'history', 'points_redemption', '#801', 'post');
    const count = api.getOrders.mock.calls.length;
    c.clearSearch();
    expect(c.scope()).toBe('history');
    expect(c.orderIdSearch()).toBe('');
    expect(c.orderType()).toBe('all');
    expect(c.deliveryFilter()).toBe('');
    expect(api.getOrders).toHaveBeenCalledTimes(count + 1);
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'history', 'all', '', '');
  });
  it('searches order numbers as they are typed, sending one request after a short pause', () => {
    vi.useFakeTimers();
    try {
      const { c, api } = setup();
      const before = api.getOrders.mock.calls.length;
      c.queueOrderSearch('8');
      c.queueOrderSearch('80');
      c.queueOrderSearch('801');
      expect(api.getOrders).toHaveBeenCalledTimes(before);
      vi.advanceTimersByTime(400);
      expect(api.getOrders).toHaveBeenCalledTimes(before + 1);
      expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'ongoing', 'all', '801', '');
    } finally { vi.useRealTimers(); }
  });
  it('keeps release-mode empty guidance consistent with its available workflow', () => {
    const { f, c } = setup([], true);
    expect(f.nativeElement.querySelector('.orders-page-header a:not(.batch-toggle)').getAttribute('href')).toBe('/admin/payments');
    expect(f.nativeElement.querySelector('.order-empty a').getAttribute('href')).toBe('/admin/payments');
    expect(f.nativeElement.querySelector('a[href="/admin/orders/add"]')).toBeNull();
    expect(f.nativeElement.querySelector('.order-empty').textContent).not.toContain('人工');
    c.orderIdSearch.set('999');
    c.searchById();
    f.detectChanges();
    expect(f.nativeElement.querySelector('.order-empty a')).toBeNull();
    expect(f.nativeElement.querySelector('.order-empty button').textContent).toContain('清除');
  });
  it('distinguishes a scoped empty result from an applied search without inventing global statistics', () => {
    const { f, c } = setup();
    expect(f.nativeElement.textContent).toContain('目前沒有進行中訂單');
    c.orderIdSearch.set('999');
    f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('沒有符合條件的訂單');
    c.searchById();
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('沒有符合條件的訂單');
    c.clearSearch();
    c.changeScope('cancelled');
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('目前沒有已取消訂單');
  });
  it('shows loading and error without exposing stale rows as results or empty success', () => {
    const { f, c, api } = setup([cash]);
    const pending = new Subject<any>();
    api.getOrders.mockReturnValue(pending);
    c.loadOrders();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[aria-busy=true]')).toBeTruthy();
    expect(f.nativeElement.querySelector('.order-admin-table')).toBeNull();
    expect(f.nativeElement.querySelector('.order-empty')).toBeNull();
    pending.error(new Error('offline'));
    f.detectChanges();
    expect(f.nativeElement.querySelector('.order-error')).toBeTruthy();
    expect(f.nativeElement.querySelector('.order-empty')).toBeNull();
    expect(f.nativeElement.querySelector('.order-admin-table')).toBeNull();
  });
  it('retains cash controls while points rows never expose cash payment or cancellation actions', () => {
    const { f, c } = setup([cash, points]);
    const rows = f.nativeElement.querySelectorAll('tbody tr');
    expect(rows[0].textContent).toContain('取消訂單');
    expect(rows[0].textContent).toContain('標記為已付款');
    expect(rows[1].textContent).toContain('點數兌換');
    expect(rows[1].textContent).not.toContain('取消訂單');
    expect(rows[1].textContent).not.toContain('標記為已付款');
    expect(c.canConfirmPayment(points)).toBe(false);
    expect(c.paymentReady(points)).toBe(true);
  });
});
