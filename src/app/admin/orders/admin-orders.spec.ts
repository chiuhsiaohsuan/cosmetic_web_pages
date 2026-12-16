import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { AdminOrders } from './admin-orders';
import { AdminOrderService } from '../../services/admin-order';
import { Order } from '../../services/order';

const readyOrder = (): Order => ({
  id: 2001, user_id: 1000, dispatch_version: 'a'.repeat(64), receiver_name: 'Synthetic', receiver_phone: '0000000000',
  receiver_email: 'p3@example.test', receiver_address: 'Synthetic only', total_amount: 100,
  order_status: '已成立', payment_status: '已付款', payment_method: 'bank_transfer',
  created_at: '2026-10-21T08:00:00', paid_at: '2026-10-21T08:00:00',
  shipped_at: null, completed_at: null, cancelled_at: null, cancel_reason: null, items: [],
  shipments: [{ id: 3001, order_id: 2001, carrier_name: '合成物流', carrier_code: 'SYNTHETIC',
    tracking_number: 'SYNTHETIC-12345', tracking_url: '', logistics_status: '待交寄',
    shipped_at: null, delivered_at: null, status_updated_at: '2026-10-21T08:00:00',
    source: 'manual', created_at: '2026-10-21T08:00:00', updated_at: '2026-10-21T08:00:00' }],
});
const shipped = (order: Order): Order => ({ ...structuredClone(order), order_status: '已出貨',
  shipped_at: '2026-10-21T09:00:00', shipments: order.shipments?.map(s => ({ ...s, shipped_at: '2026-10-21T09:00:00', logistics_status: '運送中' })) });

describe('admin dispatch confirmation (synthetic service only; no HTTP provider)', () => {
  let fixture: ComponentFixture<AdminOrders>, component: AdminOrders, server: Order;
  let api: { getOrders: ReturnType<typeof vi.fn>; getOrder: ReturnType<typeof vi.fn>;
    saveShipment: ReturnType<typeof vi.fn>; dispatch: ReturnType<typeof vi.fn> };
  const dialogPrototype = Object.getPrototypeOf(document.createElement('dialog'));
  const originalShow = Object.getOwnPropertyDescriptor(dialogPrototype, 'showModal');
  const originalClose = Object.getOwnPropertyDescriptor(dialogPrototype, 'close');
  beforeAll(() => {
    // jsdom has no native modal top layer; exercise component focus/scroll/close handling explicitly.
    Object.defineProperty(dialogPrototype, 'showModal', { configurable: true, value() { this.open = true; } });
    Object.defineProperty(dialogPrototype, 'close', { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')); } });
  });
  afterAll(() => {
    if (originalShow) Object.defineProperty(dialogPrototype, 'showModal', originalShow); else delete dialogPrototype.showModal;
    if (originalClose) Object.defineProperty(dialogPrototype, 'close', originalClose); else delete dialogPrototype.close;
  });
  beforeEach(async () => {
    server = readyOrder();
    api = {
      getOrders: vi.fn(() => of({ data: [structuredClone(server)], total: 1, page: 1, limit: 10, totalPages: 1 })),
      getOrder: vi.fn(() => of(structuredClone(server))),
      saveShipment: vi.fn(() => of({ message: '配送資料已儲存' })),
      dispatch: vi.fn(() => { server = shipped(server); return of({ message: '已確認出貨' }); }),
    };
    await TestBed.configureTestingModule({ imports: [AdminOrders], providers: [provideRouter([]),{ provide: AdminOrderService, useValue: api }] }).compileComponents();
    fixture = TestBed.createComponent(AdminOrders); component = fixture.componentInstance;
    fixture.detectChanges();
    component.selectedOrder.set(structuredClone(server)); component.setShipmentForm(server); component.showDetailModal.set(true);
    fixture.detectChanges();
  });
  afterEach(() => { fixture.destroy(); vi.useRealTimers(); vi.restoreAllMocks(); });
  const dialog = () => fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
  const open = () => { component.openDispatchConfirmation(); fixture.detectChanges(); };
  const acknowledge = () => { component.dispatchAcknowledged.set(true); fixture.detectChanges(); };

  it('超商取貨付款 types: 已退回 lists on the 已取消訂單 tab', () => {
    component.changeType('cod_awaiting');
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'ongoing', 'cod_awaiting', '', '');
    component.changeType('cod_returned');
    expect(component.scope()).toBe('cancelled');
    expect(api.getOrders).toHaveBeenLastCalledWith(1, 10, 'cancelled', 'cod_returned', '', '');
    const options = [...fixture.nativeElement.querySelectorAll('#order-type-filter option')].map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['all', 'cash', 'points_redemption', 'cod', 'cod_awaiting', 'cod_returned']);
  });

  it('opens from the existing button, shows persisted shipment and requires acknowledgement without POST', () => {
    const trigger = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) => b.textContent.trim() === '確認出貨') as HTMLButtonElement;
    trigger.click(); fixture.detectChanges();
    expect(dialog().open).toBe(true); expect(api.getOrder).toHaveBeenCalledTimes(1); expect(api.dispatch).not.toHaveBeenCalled();
    expect(dialog().getAttribute('aria-modal')).toBe('true'); expect(dialog().getAttribute('aria-labelledby')).toBe('dispatch-confirm-title');
    expect(dialog().textContent).toContain('#2001'); expect(dialog().textContent).toContain('已成立');
    expect(dialog().textContent).toContain('合成物流'); expect(dialog().textContent).toContain('SYNTHETIC-12345');
    expect(dialog().textContent).toContain('確認出貨後，系統將依會員 LINE 綁定及通知設定處理通知。');
    expect(dialog().querySelector<HTMLButtonElement>('.dispatch-submit')!.disabled).toBe(true);
    component.confirmDispatch(); expect(api.dispatch).not.toHaveBeenCalled();
    const checkbox = dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!;
    checkbox.checked = true; checkbox.dispatchEvent(new Event('change')); fixture.detectChanges();
    expect(dialog().querySelector<HTMLButtonElement>('.dispatch-submit')!.disabled).toBe(false);
  });
  it('does not submit while latest data is still being queried', () => {
    const pending = new Subject<Order>(); api.getOrder.mockReturnValueOnce(pending);
    open(); acknowledge(); component.confirmDispatch();
    expect(component.dispatchChecking()).toBe(true); expect(api.dispatch).not.toHaveBeenCalled();
    pending.next(structuredClone(server)); expect(component.dispatchChecking()).toBe(false);
  });
  it('returns unsaved edits to the editor without opening the modal or calling dispatch', () => {
    component.shipmentForm.tracking_number = 'UNSAVED'; open();
    expect(dialog().open).toBe(false); expect(api.getOrder).not.toHaveBeenCalled(); expect(api.dispatch).not.toHaveBeenCalled();
    expect(component.shipmentMessage()).toContain('請先填寫並儲存');
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('input[name=carrier]'));
  });
  for (const invalid of ['missing', 'blank', 'url', 'length']) it(`rejects invalid persisted shipping data: ${invalid}`, () => {
    const order = readyOrder();
    if (invalid === 'missing') order.shipments = [];
    else if (invalid === 'blank') order.shipments![0].tracking_number = '   ';
    else if (invalid === 'url') order.shipments![0].tracking_url = 'javascript:alert(1)';
    else order.shipments![0].carrier_name = 'x'.repeat(201);
    component.selectedOrder.set(order); component.setShipmentForm(order); open();
    expect(component.showDispatchModal()).toBe(false); expect(api.dispatch).not.toHaveBeenCalled();
  });
  it('refreshes changed data on opening but requires returning to review before submission', () => {
    server.shipments![0].tracking_number = 'CORRECTED-ON-SERVER'; open();
    expect(component.dispatchBlocked()).toBe(true); expect(component.selectedOrder()!.shipments![0].tracking_number).toBe('CORRECTED-ON-SERVER');
    expect(component.shipmentForm.tracking_number).toBe('CORRECTED-ON-SERVER'); acknowledge(); component.confirmDispatch();
    expect(api.dispatch).not.toHaveBeenCalled(); expect(component.dispatchMessage()).toContain('已重新整理');
    component.closeDispatchConfirmation(); open(); acknowledge(); component.confirmDispatch(); expect(api.dispatch).toHaveBeenCalledTimes(1);
  });
  it('blocks if another administrator dispatched while the dialog was opening', () => {
    server = shipped(server); open(); acknowledge(); component.confirmDispatch();
    expect(component.dispatchBlocked()).toBe(true); expect(api.dispatch).not.toHaveBeenCalled();
    expect(component.selectedOrder()!.order_status).toBe('已出貨');
  });
  it('付款方式: an order paid online (or waiting at an ATM / 超商) shows its method instead of 銀行匯款', () => {
    const o = (over: object) => ({ payment_method: 'bank_transfer', ...over }) as any;
    expect(component.paymentMethodLabel(o({}))).toBe('銀行匯款');
    expect(component.paymentMethodLabel(o({ online_payment: { method: 'Credit', methodName: '信用卡', status: 'paid', group: false } }))).toBe('信用卡');
    const group = { groupId: '60', orderIds: ['60', '61'], total: '2470.00' };
    expect(component.paymentMethodLabel(o({ online_payment: { method: 'Credit', methodName: '信用卡', status: 'paid', group: true }, payment_group: group }))).toBe('信用卡（合併 #60）');
    expect(component.paymentMethodLabel(o({ payment_group: group }))).toBe('銀行匯款（合併 #60）');
    expect(component.paymentMethodNote(o({ online_payment: { method: 'ATM', methodName: 'ATM 轉帳', status: 'awaiting_payment', group: true }, payment_group: group }))).toBe('待繳費・合併 #60');
    expect(component.paymentMethodLabel(o({ online_payment: { method: 'CVS', methodName: '超商代碼', status: 'awaiting_payment', group: false } }))).toBe('超商代碼（待繳費）');
    expect(component.paymentMethodLabel(o({ payment_method: 'points', online_payment: { method: 'ATM', methodName: 'ATM 轉帳', status: 'paid', group: false } }))).toBe('點數兌換');
  });

  it('rejects an already shipped selection before opening', () => {
    const order = shipped(server); component.selectedOrder.set(order); component.setShipmentForm(order); open();
    expect(dialog().open).toBe(false); expect(api.dispatch).not.toHaveBeenCalled();
  });
  it('does not dispatch after an opening GET failure', () => {
    api.getOrder.mockReturnValueOnce(throwError(() => ({ status: 503 }))); open(); acknowledge(); component.confirmDispatch();
    expect(component.dispatchBlocked()).toBe(true); expect(api.dispatch).not.toHaveBeenCalled(); expect(component.dispatchMessage()).toContain('無法讀取最新');
  });
  it('reads again on confirmation and rejects a change occurring during review', () => {
    open(); acknowledge(); server.shipments![0].carrier_name = 'OTHER SYNTHETIC CARRIER'; component.confirmDispatch();
    expect(api.getOrder).toHaveBeenCalledTimes(2); expect(api.dispatch).not.toHaveBeenCalled();
    expect(component.dispatchAcknowledged()).toBe(false); expect(component.saving()).toBe(false); expect(component.dispatchBlocked()).toBe(true);
  });
  it('rejects a wrong order returned by the read endpoint', () => {
    api.getOrder.mockReturnValueOnce(of({ ...server, id: 9999 })); open(); acknowledge(); component.confirmDispatch();
    expect(component.dispatchBlocked()).toBe(true); expect(api.dispatch).not.toHaveBeenCalled(); expect(component.selectedOrder()!.id).toBe(2001);
  });
  it('does not POST if the last read times out', () => {
    vi.useFakeTimers(); open(); acknowledge(); api.getOrder.mockReturnValueOnce(new Subject<Order>());
    component.confirmDispatch(); vi.advanceTimersByTime(10001);
    expect(api.dispatch).not.toHaveBeenCalled(); expect(component.saving()).toBe(false); expect(component.dispatchMessage()).toContain('未送出');
  });
  it('locks repeated submissions during POST and readback; cannot Escape during processing', () => {
    const pending = new Subject(); api.dispatch.mockReturnValue(pending); open(); acknowledge();
    component.confirmDispatch(); component.confirmDispatch(); component.saveDelivery(true);
    expect(api.dispatch).toHaveBeenCalledTimes(1); expect(api.dispatch).toHaveBeenCalledWith(2001, 'a'.repeat(64)); expect(component.saving()).toBe(true);
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(component.showDispatchModal()).toBe(true);
    const readback = new Subject<Order>(); api.getOrder.mockReturnValueOnce(readback); pending.next({}); component.confirmDispatch();
    expect(component.saving()).toBe(true); expect(api.dispatch).toHaveBeenCalledTimes(1);
    server = shipped(server); readback.next(server); fixture.detectChanges();
    expect(component.saving()).toBe(false); expect(component.dispatchCompleted()).toBe(true);
  });
  for (const method of ['bank_transfer', 'cash_on_delivery'] as const) it(`dispatches an eligible ${method} order without requiring any LINE binding field`, () => {
    server.payment_method = method; server.payment_status = method === 'cash_on_delivery' ? '未付款' : '已付款';
    component.selectedOrder.set(structuredClone(server)); component.setShipmentForm(server); open(); acknowledge(); component.confirmDispatch(); fixture.detectChanges();
    expect(api.dispatch).toHaveBeenCalledTimes(1); expect(component.selectedOrder()!.order_status).toBe('已出貨');
    expect(component.dispatchCompleted()).toBe(true); expect(dialog().textContent).toContain('不代表顧客已收到');
    expect(dialog().querySelector('.dispatch-submit')).toBeNull();
    component.closeDispatchConfirmation(); open(); expect(api.dispatch).toHaveBeenCalledTimes(1);
  });
  it('does not permit an unpaid bank transfer', () => {
    server.payment_status = '待確認'; component.selectedOrder.set(structuredClone(server)); component.setShipmentForm(server); open();
    expect(dialog().open).toBe(false); expect(api.dispatch).not.toHaveBeenCalled();
  });
  it('only saves delivery data when the existing save action is used', () => {
    component.shipmentForm.tracking_number = 'CORRECTED'; component.saveDelivery();
    expect(api.saveShipment).toHaveBeenCalledTimes(1); expect(api.dispatch).not.toHaveBeenCalled(); expect(component.showDispatchModal()).toBe(false);
  });
  it('shows a rejected request and refreshes without automatically dispatching again', () => {
    api.dispatch.mockReturnValue(throwError(() => ({ status: 409, error: { message: '訂單狀態已變更' } })));
    open(); acknowledge(); component.confirmDispatch();
    expect(api.dispatch).toHaveBeenCalledTimes(1); expect(api.getOrder).toHaveBeenCalledTimes(3);
    expect(component.dispatchMessage()).toContain('訂單狀態已變更'); expect(component.dispatchBlocked()).toBe(true);
  });
  for (const status of [0, 500, 504]) it(`reconciles uncertain HTTP ${status} with only GET and keeps another POST blocked`, () => {
    api.dispatch.mockReturnValue(throwError(() => ({ status }))); open(); acknowledge(); component.confirmDispatch();
    expect(api.getOrder).toHaveBeenCalledTimes(3); expect(api.dispatch).toHaveBeenCalledTimes(1); expect(component.dispatchOutcomeUnknown()).toBe(true);
    component.confirmDispatch(); expect(api.dispatch).toHaveBeenCalledTimes(1);
    component.closeDispatchConfirmation(); open(); acknowledge(); component.confirmDispatch(); expect(api.dispatch).toHaveBeenCalledTimes(1);
    server = shipped(server); component.refreshDispatchStatus(); expect(component.dispatchCompleted()).toBe(true); expect(api.dispatch).toHaveBeenCalledTimes(1);
  });
  it('times out a POST, queries read-only and recognizes a committed shipment without resending', () => {
    vi.useFakeTimers(); api.dispatch.mockReturnValue(new Subject()); open(); acknowledge(); component.confirmDispatch();
    server = shipped(server); vi.advanceTimersByTime(10001);
    expect(api.dispatch).toHaveBeenCalledTimes(1); expect(component.dispatchCompleted()).toBe(true); expect(component.selectedOrder()!.order_status).toBe('已出貨');
  });
  it('preserves uncertainty when successful POST readback fails', () => {
    open(); acknowledge();
    api.getOrder.mockReturnValueOnce(of(structuredClone(server))).mockReturnValueOnce(throwError(() => ({ status: 0 })));
    component.confirmDispatch();
    expect(component.dispatchOutcomeUnknown()).toBe(true); expect(component.dispatchMessage()).toContain('回讀失敗');
    component.confirmDispatch(); expect(api.dispatch).toHaveBeenCalledTimes(1);
  });
  it('locks scroll, traps focus, handles Escape and restores focus and the previous scroll style', () => {
    const trigger = fixture.nativeElement.querySelector('input[name=carrier]') as HTMLInputElement;
    trigger.focus(); document.body.style.overflow = 'clip'; open();
    expect(document.body.style.overflow).toBe('hidden'); expect(document.activeElement).toBe(dialog().querySelector('[data-dispatch-close]'));
    const first = dialog().querySelector<HTMLButtonElement>('[data-dispatch-close]')!;
    const last = dialog().querySelector<HTMLButtonElement>('.dispatch-back')!;
    first.focus(); first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(last);
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); expect(document.activeElement).toBe(first);
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(dialog().open).toBe(false); expect(document.body.style.overflow).toBe('clip'); expect(document.activeElement).toBe(trigger);
    document.body.style.overflow = '';
  });
  it('ignores a late read from a dismissed modal and restores scroll on destruction', () => {
    const pending = new Subject<Order>(); api.getOrder.mockReturnValueOnce(pending); open(); component.closeDispatchConfirmation();
    const before = component.selectedOrder(); pending.next({ ...server, order_status: '已取消' });
    expect(component.selectedOrder()).toBe(before); expect(api.dispatch).not.toHaveBeenCalled();
    open(); fixture.destroy(); expect(document.body.style.overflow).not.toBe('hidden');
  });
});
