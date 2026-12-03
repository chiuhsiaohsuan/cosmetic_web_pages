import { TestBed } from '@angular/core/testing';
import { dialogs } from '../shared/dialog';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { Orders } from './orders';
import { categoryFor, ORDER_CATEGORIES } from './order-category';
import { Order, OrderService } from '../services/order';
const make = (extra: Partial<Order> = {}): Order => ({
  id: 7,
  user_id: 1,
  receiver_name: 'Synthetic',
  receiver_phone: '0912345678',
  receiver_email: 'synthetic@example.test',
  receiver_address: '合成地址',
  total_amount: 300,
  order_status: '待付款',
  payment_status: '未付款',
  payment_method: 'bank_transfer',
  created_at: '2026-10-22',
  paid_at: null,
  shipped_at: null,
  completed_at: null,
  cancel_reason: null,
  cancelled_at: null,
  items: [{ product_id: 1, product_name: '合成商品', price: 300, quantity: 1, subtotal: 300 }],
  ...extra,
});
describe('my orders classification and member experience', () => {
  let api: any;
  beforeEach(() => {
    api = {
      getMyOrders: vi.fn(() => of([make()])),
      getOrder: vi.fn(() => of(make())),
      updateStatus: vi.fn(() => of({})),
      cancelOrder: vi.fn(() => of({})),
    };
    TestBed.configureTestingModule({
      imports: [Orders],
      providers: [provideRouter([]), { provide: OrderService, useValue: api }],
    });
  });
  function setup() {
    const fixture = TestBed.createComponent(Orders);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const dialog = el.querySelector('dialog')!;
    dialog.close = vi.fn(() => dialog.removeAttribute('open'));
    dialog.showModal = vi.fn(() => dialog.setAttribute('open', ''));
    return { fixture, c: fixture.componentInstance, el };
  }
  it('routes captured SKU orders to the SKU cancellation service', () => {
    const { c } = setup();
    const order = make(); order.items[0].snapshot_status = 'captured';
    c.openCancelModal(order); c.cancelReason = '買錯商品'; c.confirmCancel();
    expect(api.cancelOrder).toHaveBeenCalledWith(7, '買錯商品', true);
  });
  it('shares seven mutually exclusive categories, with COD eligible before payment and terminal states taking priority', () => {
    expect(ORDER_CATEGORIES.length).toBe(7);
    for (const [extra, expected] of [
      [{}, 'awaiting_payment'],
      [{ payment_status: '待確認' }, 'awaiting_payment'],
      [{ order_status: '已成立', payment_status: '已付款' }, 'awaiting_shipment'],
      [{ order_status: '已成立', payment_method: 'cash_on_delivery' }, 'awaiting_shipment'],
      [{ order_status: '已出貨' }, 'shipped'],
      [{ order_status: '已完成' }, 'completed'],
      [{ order_status: '已取消', payment_status: '已付款' }, 'cancelled'],
      [{ order_status: '未知' }, 'other'],
    ] as [Partial<Order>, string][])
      expect(categoryFor(make(extra))).toBe(expected);
  });
  it('renders seven accessible categories and requests category filtering from API', () => {
    const { fixture, c, el } = setup();
    expect(el.querySelectorAll('.category-nav button').length).toBe(7);
    c.selectCategory('cancelled');
    fixture.detectChanges();
    expect(api.getMyOrders).toHaveBeenLastCalledWith('cancelled');
    expect(el.querySelector('.category-nav [aria-current]')?.textContent).toContain('已取消');
  });
  it('shows after-sales as unavailable without a fabricated application action', () => {
    const { fixture, c, el } = setup();
    api.getMyOrders.mockReturnValue(of([]));
    c.selectCategory('after_sales');
    fixture.detectChanges();
    expect(el.textContent).toContain('尚未提供');
    expect(el.textContent).toContain('取消訂單不代表已退款');
    expect(el.querySelector('.order-card')).toBeNull();
  });
  it('opens latest owned details only on demand and collapses them', () => {
    const { fixture, c, el } = setup();
    expect(api.getOrder).not.toHaveBeenCalled();
    c.toggleDetails(make());
    fixture.detectChanges();
    expect(api.getOrder).toHaveBeenCalledWith(7);
    expect(el.querySelector('.order-detail')?.textContent).toContain('合成地址');
    expect(el.querySelector('[aria-expanded="true"]')).not.toBeNull();
    c.toggleDetails(make());
    fixture.detectChanges();
    expect(el.querySelector('.order-detail')).toBeNull();
  });
  it('cancels stale list responses when changing category', () => {
    const a = new Subject<Order[]>(),
      b = new Subject<Order[]>();
    api.getMyOrders.mockReturnValueOnce(a).mockReturnValueOnce(b);
    const { c } = setup();
    c.selectCategory('completed');
    a.next([make()]);
    b.next([make({ id: 9, order_status: '已完成' })]);
    expect(c.orders().map((o) => o.id)).toEqual([9]);
  });
  it('handles loading, errors, clearing private stale data and successful refresh', () => {
    const pending = new Subject<Order[]>();
    api.getMyOrders.mockReturnValue(pending);
    const { fixture, c, el } = setup();
    expect(el.textContent).toContain('載入');
    pending.error({ status: 401 });
    fixture.detectChanges();
    expect(el.textContent).toContain('重新登入');
    expect(c.orders()).toEqual([]);
    api.getMyOrders.mockReturnValue(of([make()]));
    c.loadOrders();
    fixture.detectChanges();
    expect(c.errorMessage()).toBe('');
    expect(el.querySelector('.order-card')).not.toBeNull();
  });
  it('handles detail errors without exposing cached receiver data', () => {
    const { fixture, c, el } = setup();
    api.getOrder.mockReturnValue(throwError(() => ({ status: 404 })));
    c.toggleDetails(make());
    fixture.detectChanges();
    expect(el.querySelector('.order-detail [role="alert"]')).not.toBeNull();
    expect(el.querySelector('.order-detail')?.textContent).not.toContain('合成地址');
  });
  it('paginates and searches locally within the API-owned category results', () => {
    api.getMyOrders.mockReturnValue(of(Array.from({ length: 12 }, (_, i) => make({ id: i + 1 }))));
    const { fixture, c, el } = setup();
    expect(el.querySelectorAll('.order-card').length).toBe(8);
    c.page.set(2);
    fixture.detectChanges();
    expect(el.querySelectorAll('.order-card').length).toBe(4);
    c.setSearch('12');
    fixture.detectChanges();
    expect(c.page()).toBe(1);
    expect(el.querySelectorAll('.order-card').length).toBe(1);
  });
  it('does not offer bank transfer declaration for COD, pending review, or cancelled orders', () => {
    const { c } = setup();
    expect(c.canPay(make())).toBe(true);
    for (const patch of [
      { payment_method: 'cash_on_delivery' },
      { payment_status: '待確認' },
      { order_status: '已取消' },
    ] as Partial<Order>[])
      expect(c.canPay(make(patch))).toBe(false);
  });
  it('uses real cancellation API once and queries after an uncertain result without retrying', () => {
    const { c } = setup();
    const pending = new Subject();
    api.cancelOrder.mockReturnValue(pending);
    c.selectedCancelOrder.set(make());
    c.cancelReason = '買錯商品';
    c.confirmCancel();
    c.confirmCancel();
    expect(api.cancelOrder).toHaveBeenCalledTimes(1);
    pending.error({ status: 0 });
    expect(c.actionMessage()).toContain('不會自動重送');
    expect(api.getMyOrders).toHaveBeenCalledTimes(2);
  });
  it('rejects blank cancellation reasons and cannot cancel a shipped order', () => {
    const { c } = setup();
    c.selectedCancelOrder.set(make());
    c.cancelReason = '其他';
    c.otherReason = ' ';
    c.confirmCancel();
    expect(api.cancelOrder).not.toHaveBeenCalled();
    expect(c.canCancel(make({ order_status: '已出貨' }))).toBe(false);
  });
  it('requires actual receipt confirmation and refreshes after a 409 without repeating the operation', async () => {
    const { c } = setup();
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    api.updateStatus.mockReturnValue(throwError(() => ({ status: 409 })));
    await c.completeOrder(make({ order_status: '已出貨' }));
    expect(api.updateStatus).toHaveBeenCalledTimes(1);
    expect(c.actionMessage()).toContain('狀態已變更');
    vi.restoreAllMocks();
  });
  it('rejects dangerous tracking URLs at the UI boundary', () => {
    const { c } = setup();
    for (const url of [
      'javascript:alert(1)',
      'http://example.test',
      'https://user:password@example.test',
      'https://example.test:8080',
    ])
      expect(c.trackingLink(url)).toBe('');
    expect(c.trackingLink('')).toBe('');
  });
});
