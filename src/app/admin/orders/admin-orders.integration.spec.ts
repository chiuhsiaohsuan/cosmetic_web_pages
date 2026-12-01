import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AdminOrders } from './admin-orders';
import { Order } from '../../services/order';
import { environment } from '../../../enviroments/enviroment';

// Real component + AdminOrderService, all HTTP intercepted in memory. No live API.
describe('dispatch modal / HTTP contract (synthetic orders)', () => {
  const base = `${environment.adminApiUrl}/orders`;
  let fixture: ComponentFixture<AdminOrders>, component: AdminOrders, http: HttpTestingController, order: Order;
  const prototype = Object.getPrototypeOf(document.createElement('dialog'));
  const show = Object.getOwnPropertyDescriptor(prototype, 'showModal');
  const close = Object.getOwnPropertyDescriptor(prototype, 'close');
  beforeAll(() => {
    Object.defineProperty(prototype, 'showModal', { configurable: true, value() { this.open = true; } });
    Object.defineProperty(prototype, 'close', { configurable: true, value() { this.open = false; } });
  });
  afterAll(() => {
    if (show) Object.defineProperty(prototype, 'showModal', show); else delete prototype.showModal;
    if (close) Object.defineProperty(prototype, 'close', close); else delete prototype.close;
  });
  beforeEach(async () => {
    order = {
      id: 2001, user_id: 1000, receiver_name: 'Synthetic', receiver_phone: '0000000000',
      receiver_email: 'synthetic@example.test', receiver_address: 'Synthetic', total_amount: 100,
      order_status: '已成立', payment_status: '已付款', payment_method: 'bank_transfer',
      dispatch_version: 'a'.repeat(64), created_at: '2026-10-21T08:00:00', paid_at: null,
      shipped_at: null, completed_at: null, cancelled_at: null, cancel_reason: null, items: [],
      shipments: [{ id: 3001, order_id: 2001, carrier_name: '合成物流', carrier_code: 'SYNTHETIC',
        tracking_number: 'SYNTHETIC-1', tracking_url: '', logistics_status: '待交寄',
        shipped_at: null, delivered_at: null, status_updated_at: null, source: 'manual',
        created_at: '2026-10-21T08:00:00', updated_at: '2026-10-21T08:00:00' }],
    };
    await TestBed.configureTestingModule({ imports: [AdminOrders], providers: [provideRouter([]),provideHttpClient(), provideHttpClientTesting()] }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminOrders); component = fixture.componentInstance;
    fixture.detectChanges(); flushList();
    component.selectedOrder.set(structuredClone(order)); component.setShipmentForm(order); component.showDetailModal.set(true);
    fixture.detectChanges();
  });
  afterEach(() => { fixture.destroy(); http.verify(); vi.useRealTimers(); });
  function flushList() {
    http.expectOne(`${base}?page=1&limit=10&scope=ongoing`).flush({ data: [order], total: 1, page: 1, limit: 10, totalPages: 1 });
  }
  function read(detail = order) {
    const request = http.expectOne(`${base}/2001`);
    expect(request.request.method).toBe('GET'); request.flush(structuredClone(detail));
  }
  function review() { component.openDispatchConfirmation(); read(); component.dispatchAcknowledged.set(true); }
  function submit() {
    component.confirmDispatch(); read();
    const request = http.expectOne(`${base}/2001/dispatch`);
    expect(request.request.method).toBe('POST');
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.body).toEqual({ expected_dispatch_version: order.dispatch_version });
    return request;
  }
  function markShipped() {
    order.order_status = '已出貨'; order.shipped_at = '2026-10-21T09:00:00';
    order.shipments![0].shipped_at = order.shipped_at;
  }
  it('sends only the last GET version; repeated clicks produce one POST and success is read back', () => {
    review(); const post = submit(); component.confirmDispatch();
    http.expectNone(`${base}/2001/dispatch`);
    expect(component.saving()).toBe(true);
    post.flush({ message: '已確認出貨' }); markShipped(); read(); flushList();
    expect(component.selectedOrder()!.order_status).toBe('已出貨'); expect(component.dispatchCompleted()).toBe(true);
    expect(component.dispatchMessage()).toContain('不代表顧客已收到');
    component.confirmDispatch(); http.expectNone(`${base}/2001/dispatch`);
  });
  it('handles a change between the final GET and POST as 409, refreshes and requires a new review', () => {
    review(); const post = submit();
    order.shipments![0].tracking_number = 'SYNTHETIC-B'; order.dispatch_version = 'b'.repeat(64);
    post.flush({ message: '配送資料已變更，請重新核對後再確認出貨' }, { status: 409, statusText: 'Conflict' });
    read();
    expect(component.dispatchMessage()).toContain('重新核對'); expect(component.dispatchBlocked()).toBe(true);
    expect(component.dispatchAcknowledged()).toBe(false); expect(component.dispatchOutcomeUnknown()).toBe(false);
    expect(component.selectedOrder()!.shipments![0].tracking_number).toBe('SYNTHETIC-B');
    component.confirmDispatch(); http.expectNone(`${base}/2001/dispatch`);
  });
  it('detects B changing tracking during A review before submitting any POST', () => {
    review(); order.shipments![0].tracking_number = 'SYNTHETIC-B'; order.dispatch_version = 'b'.repeat(64);
    component.confirmDispatch(); read();
    expect(component.dispatchBlocked()).toBe(true); expect(component.dispatchAcknowledged()).toBe(false);
    http.expectNone(`${base}/2001/dispatch`);
  });
  for (const committed of [false, true]) it(`POST timeout only reads status (committed=${committed}), never retries`, () => {
    vi.useFakeTimers(); review(); const post = submit(); vi.advanceTimersByTime(10001);
    expect(post.cancelled).toBe(true);
    if (committed) markShipped();
    read(); if (committed) flushList();
    expect(component.dispatchCompleted()).toBe(committed);
    expect(component.dispatchOutcomeUnknown()).toBe(!committed);
    component.confirmDispatch(); http.expectNone(`${base}/2001/dispatch`);
    if (!committed) {
      component.closeDispatchConfirmation(); review(); component.confirmDispatch();
      http.expectNone(`${base}/2001/dispatch`);
    }
  });
  it('does not treat unrelated timestamps or receiver edits as a shipping version conflict', () => {
    review(); order.receiver_name = 'Other synthetic receiver'; order.paid_at = '2026-10-21T09:00:00';
    order.shipments![0].updated_at = '2026-10-21T09:00:00';
    const post = submit(); post.flush({}); markShipped(); read(); flushList();
    expect(component.dispatchCompleted()).toBe(true);
  });
  it('fails closed for an old API detail missing dispatch_version', () => {
    delete order.dispatch_version; component.selectedOrder.set(order); component.setShipmentForm(order);
    component.openDispatchConfirmation();
    expect(component.showDispatchModal()).toBe(false); http.expectNone(() => true);
  });
});
