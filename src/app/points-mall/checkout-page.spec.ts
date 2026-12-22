import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, RouterOutlet, convertToParamMap, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BehaviorSubject, Observable } from 'rxjs';
import { AuthService } from '../services/auth';
import { CheckoutOrder, checkoutMatch, PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { PointsCheckoutPage } from './checkout-page';
import { routes } from '../app.routes';

const cap = { protocol: 'checkout-v2', enabled: true, delivery: [
  { code: 'post', label: '郵局', fee: '80.00', destination: 'address' }, { code: 'seven_eleven', label: '7-11', fee: '60.00', destination: 'store' }] };
const products = [{ skuId: '30', name: '合成精華', label: '30ml', pointsEach: 100, stock: 5, perOrderLimit: 3 },
  { skuId: '31', name: '合成乳霜', label: '', pointsEach: 150, stock: 0, perOrderLimit: 3 }];
const order = (patch: Partial<CheckoutOrder> = {}): CheckoutOrder => ({
  orderId: '41', orderStatus: '已成立', paymentState: 'awaiting_payment', paymentId: null, totalPoints: 200, shippingFee: '80.00',
  createdAt: '2026-11-19T00:00:00.000Z', paymentDueAt: '2026-11-20T00:00:00.000Z', reviewDueAt: null, serverNow: '2026-11-19T01:00:00.000Z',
  actions: ['submit', 'cancel'], items: [{ skuId: '30', name: '合成精華', quantity: 2, pointsEach: 100 }],
  shippingRefundRequired: false, cashRefundConfirmed: false, payments: [], shipment: null, ...patch });

describe('PointsCheckoutPage (checkout-v2)', () => {
  let http: HttpTestingController;
  function setup(data: Record<string, unknown>, params: Record<string, string> = {}, capabilities: Record<string, unknown> = cap) {
    sessionStorage.clear();
    TestBed.configureTestingModule({ imports: [PointsCheckoutPage], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { data, paramMap: convertToParamMap(params) } } },
      { provide: AuthService, useValue: { loginStatus$: new BehaviorSubject(true).asObservable(), getUser: () => ({ id: 8 }) } }] });
    http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(PointsCheckoutPage); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/points-mall/checkout-capabilities')).flush(capabilities);
    return f;
  }
  // 合併匯款 lookup on the member detail page: not part of these scenarios; answer "no group" before verifying.
  afterEach(() => {
    http.match((r) => r.url.includes('/commerce/payment-groups/of/')).forEach((r) => r.flush({ group: null }));
    // 綠界金流 on a redemption that owes its shipping fee: closed unless a scenario opens it.
    http.match((r) => r.url.includes('/commerce/ecpay/')).forEach((r) => r.flush(r.request.url.endsWith('/methods') ? { enabled: false, methods: [] } : { items: [] }));
    http.verify({ ignoreCancelled: true });
  });
  const text = (f: any) => f.nativeElement.textContent as string;

  it('catalog: quote sends only SKU/quantity, shows server totals, redeem replays server request once and opens the order', () => {
    const f = setup({ checkoutMode: 'catalog' }, { productId: '30' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/member/points/mall/catalog')).flush({ data: products, nextBefore: null }); f.detectChanges();
    expect(c.quantities()['30']).toBe(1);
    c.setQuantity(products[0], 9); expect(c.quantities()['30']).toBe(3);
    c.setQuantity(products[1], 2); expect(c.quantities()['31']).toBe(0);
    c.review(); c.review();
    const q = http.expectOne(r => r.url.endsWith('/member/points/mall/quote'));
    expect(q.request.body.items).toEqual([{ skuId: '30', quantity: 3 }]); expect(q.request.body.deliveryCode).toBe('post');
    const request = { items: [{ skuId: '30', quantity: 3, pointsEach: 100, offerVersion: '1', skuVersion: '1', familyVersion: '1' }], deliveryCode: 'post', expectedShippingFee: '0.00', destination: {} };
    q.flush({ request, totalPoints: 300, shippingFee: '0.00', paymentRequired: false, reservation: false, serverNow: '' }); f.detectChanges();
    expect(text(f)).toContain('300 點'); expect(text(f)).toContain('免運');
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    c.redeem(); c.redeem();
    const r = http.expectOne(r => r.url.endsWith('/member/points/mall/redemptions'));
    expect(r.request.body).toEqual(request); const key = r.request.headers.get('Idempotency-Key');
    expect(key).toMatch(/^[0-9a-f-]{36}$/); expect(JSON.parse(sessionStorage.getItem('p4-checkout-pending:member:8')!).key).toBe(key);
    r.flush({ orderId: '41', paymentState: 'no_payment_required', replayed: false });
    expect(nav).toHaveBeenCalledWith(['/member/points/mall/orders', '41']); expect(sessionStorage.getItem('p4-checkout-pending:member:8')).toBeNull();
  });

  it('DOM double click on the rendered confirm button sends exactly one redemption, then the button is disabled', () => {
    const f = setup({ checkoutMode: 'catalog' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/catalog')).flush({ data: products, nextBefore: null });
    c.quote.set({ request: { a: 1 }, totalPoints: 100, shippingFee: '80.00', paymentRequired: true, reservation: false, serverNow: '' }); f.detectChanges();
    const button = [...f.nativeElement.querySelectorAll('.pm-summary button')].find((b: any) => b.textContent.trim() === '確認兌換') as HTMLButtonElement;
    button.click(); button.click(); f.detectChanges();
    expect(http.match(r => r.url.endsWith('/redemptions')).length).toBe(1);
    expect(button.disabled).toBe(true); expect(button.textContent!.trim()).toBe('處理中…');
  });

  it('a definite 409 clears the request key; an unknown outcome locks writes until lookup with the same key', () => {
    const f = setup({ checkoutMode: 'catalog' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/catalog')).flush({ data: products, nextBefore: null });
    c.quote.set({ request: { a: 1 }, totalPoints: 100, shippingFee: '80.00', paymentRequired: true, reservation: false, serverNow: '' });
    c.redeem(); http.expectOne(r => r.url.endsWith('/redemptions')).flush({ code: 'OUT_OF_STOCK', retryAllowed: false, outcome: 'rolled_back' }, { status: 409, statusText: 'Conflict' });
    expect(c.pending()).toBeNull(); expect(c.error()).toContain('庫存不足'); expect(c.quote()).toBeNull();
    c.quote.set({ request: { a: 2 }, totalPoints: 100, shippingFee: '80.00', paymentRequired: true, reservation: false, serverNow: '' });
    c.redeem(); const first = http.expectOne(r => r.url.endsWith('/redemptions')); const key = first.request.headers.get('Idempotency-Key');
    first.flush({ code: 'POINTS_CHECKOUT_UNAVAILABLE' }, { status: 503, statusText: 'Unavailable' });
    expect(c.pending()?.key).toBe(key); c.redeem(); http.expectNone(r => r.url.endsWith('/redemptions'));
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    c.recover(); http.expectOne(r => r.url.endsWith('/member/points/mall/redeem/by-request/' + key)).flush({ status: 'committed', retryAllowed: false, result: { orderId: '42' } });
    expect(c.pending()).toBeNull();
  });

  it('member detail renders API actions only; submit converts Taipei time and omits a missing payment id', () => {
    const f = setup({}, { orderId: '41' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/member/points/mall/orders/41')).flush(order()); f.detectChanges();
    const buttons = () => [...f.nativeElement.querySelectorAll('.pm-actions button')].map((b: any) => b.textContent.trim());
    expect(buttons()).toEqual(['提交匯款資訊', '取消訂單']); expect(text(f)).toContain('剩餘');
    const o = c.orders()[0]; c.select(o, 'submit'); c.bankTime = '2026-11-19T09:30'; c.last5 = '12345'; c.command(o);
    const r = http.expectOne(r => r.url.endsWith('/member/points/mall/orders/41/submit'));
    expect(r.request.body).toEqual({ expectedState: 'awaiting_payment', amount: '80.00', transferredAt: '2026-11-19T01:30:00.000Z', accountLast5: '12345' });
    r.flush({ orderId: '41', paymentState: 'awaiting_review' });
    http.expectOne(r => r.url.endsWith('/member/points/mall/orders/41')).flush(order({ paymentState: 'awaiting_review', actions: [], paymentId: '7', reviewDueAt: '2026-11-20T09:00:00.000Z' }));
    f.detectChanges(); expect(buttons()).toEqual([]); expect(text(f)).toContain('待人工核帳');
    c.select(c.orders()[0], 'cancel'); expect(c.selected()).toBeNull();
  });

  it('綠界金流: the shipping fee online; an ATM number replaces the choices and the transfer deadline; a group pays in 我的訂單', async () => {
    const f = setup({}, { orderId: '41' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/member/points/mall/orders/41')).flush(order());
    http.expectOne(r => r.url.endsWith('/commerce/ecpay/methods')).flush({ enabled: true, stage: true, methods: [{ code: 'Credit', name: '信用卡' }, { code: 'ATM', name: 'ATM 轉帳' }, { code: 'CVS', name: '超商代碼' }] });
    await new Promise((r) => setTimeout(r));
    http.expectOne(r => r.url.endsWith('/commerce/ecpay/orders/41')).flush({ items: [] });
    await f.whenStable(); f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect([...el.querySelectorAll('.pm-pay-actions button')].map((b) => b.textContent!.trim())).toEqual(['信用卡付款', 'ATM 轉帳（取得專屬帳號）', '超商代碼繳費']);
    expect(text(f)).toContain('或以銀行轉帳付款運費'); expect(text(f)).toContain('匯款期限');
    c.orders.set([order({ onlinePayment: 'open', actions: [] })]);
    c.online.set([{ id: '3', method: 'ATM', methodName: 'ATM 轉帳', amount: 80, status: 'awaiting_payment', bankCode: '812', vAccount: '9103522175887271', paymentNo: null,
      expireAt: new Date(Date.now() + 86400e3).toISOString(), paidAt: null, cardLast4: null, createdAt: null }]);
    f.detectChanges();
    expect(el.querySelector('.pm-pay-online')).toBeNull();
    expect(el.querySelector('.pm-pay-info')!.textContent).toContain('9103522175887271');
    expect(text(f)).not.toContain('匯款期限'); expect(text(f)).not.toContain('或以銀行轉帳');
    c.orders.set([order({ onlinePayment: 'paid', actions: [] })]); c.online.set([]); f.detectChanges();
    expect(text(f)).toContain('已收到運費付款');
    c.orders.set([order({ groupId: '40' })]); c.paymentGroup.set({ groupId: '40', orderIds: ['40', '41'], total: '1680', parts: [{ orderId: '40', kind: 'cash' }] }); f.detectChanges();
    expect(el.querySelector('.pm-pay-online')).toBeNull();
    expect(text(f)).toContain('合併付款 #40'); expect(text(f)).toContain('前往我的訂單付款');
  });

  it('綠界金流 (admin list): online payment records on demand, and 向綠界查詢 reloads the list once paid', async () => {
    const f = setup({ checkoutAdmin: true }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')).flush({ data: [order({ actions: [] }), order({ orderId: '42', shippingFee: '0.00', paymentState: 'no_payment_required', actions: [] })], nextBefore: null });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect([...el.querySelectorAll('.pm-actions button')].filter((x) => x.textContent!.trim() === '線上付款紀錄').length).toBe(1);
    const opening = c.toggleOnline(c.orders()[0]);
    const card = { id: '9', method: 'Credit', methodName: '信用卡', amount: 80, status: 'started', bankCode: null, vAccount: null, paymentNo: null,
      expireAt: null, paidAt: null, cardLast4: null, createdAt: null, merchantTradeNo: 'CV41T9Z', tradeNo: null, simulated: false };
    http.expectOne(r => r.url.endsWith('/commerce/ecpay/orders/41')).flush({ items: [card] });
    await opening; f.detectChanges();
    expect(el.querySelector('.pm-online-admin')!.textContent).toContain('CV41T9Z');
    expect(el.querySelector('.pm-online-admin')!.textContent).toContain('未完成付款');
    const querying = c.queryOnline(c.orders()[0], c.adminOnline()['41'][0]);
    http.expectOne(r => r.url.endsWith('/commerce/ecpay/admin/payments/9/query')).flush({ item: { ...card, status: 'paid', cardLast4: '2222' }, applied: true, reason: null });
    await new Promise((r) => setTimeout(r));
    http.expectOne(r => r.url.endsWith('/commerce/ecpay/orders/41')).flush({ items: [{ ...card, status: 'paid' }] });
    await querying;
    expect(c.notice()).toBe('綠界回覆已付款，系統會自動扣點並改為待出貨。');
    http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')).flush({ data: [], nextBefore: null });
  });

  it('合併付款: cancelling a grouped redemption cancels the whole group (its cash order first, then this redemption)', async () => {
    const f = setup({}, { orderId: '41' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/member/points/mall/orders/41')).flush(order({ groupId: '40' }));
    http.expectOne(r => r.url.includes('/commerce/payment-groups/of/41')).flush({ group: { groupId: '40', orderIds: ['40', '41'], total: '950',
      parts: [{ orderId: '40', kind: 'cash', amount: '870' }, { orderId: '41', kind: 'points_shipping', amount: '80' }] } });
    await new Promise((r) => setTimeout(r));
    c.select(c.orders()[0], 'cancel'); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('此兌換單與其他訂單合併付款，取消會一起取消這 2 張訂單（#40、#41）。');
    c.reason = '買錯了'; c.command(c.orders()[0]);
    const cancel = http.expectOne(r => r.url.endsWith('/commerce/orders/40/cancel'));
    expect(cancel.request.body).toEqual({ reason: '買錯了' }); expect(cancel.request.headers.has('Idempotency-Key')).toBe(true);
    cancel.flush({ orderId: '40', cancelled: true, groupId: '40', cancelledOrderIds: ['40'], mallCancels: ['41'] });
    await new Promise((r) => setTimeout(r));
    http.expectOne(r => r.method === 'GET' && r.url.endsWith('/member/points/mall/orders/41')).flush(order());
    await new Promise((r) => setTimeout(r));
    const mall = http.expectOne(r => r.method === 'POST' && r.url.includes('/member/points/mall/orders/41/cancel'));
    expect(mall.request.body).toEqual({ expectedState: 'awaiting_payment', reason: '買錯了' });
    mall.flush({ orderId: '41', paymentState: 'cancelled' });
    await new Promise((r) => setTimeout(r));
    expect(c.notice()).toBe('合併付款 #40 的訂單 #40、#41 已取消。');
    http.match(r => r.url.endsWith('/member/points/mall/orders/41')).forEach(r => r.flush(order({ paymentState: 'cancelled', actions: [] })));
  });

  it('transfer time default has second precision and never precedes order creation in the same minute', () => {
    const f = setup({}, { orderId: '41' }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/orders/41')).flush(order({ createdAt: '2026-11-19T00:59:30.400Z', serverNow: '2026-11-19T00:59:45.000Z' }));
    const o = c.orders()[0]; c.select(o, 'submit');
    expect(c.minTime).toBe('2026-11-19T08:59:31');
    expect(c.bankTime).toMatch(/^2026-11-19T08:59:\d\d$/); expect(c.bankTime >= c.minTime).toBe(true);
    c.last5 = '12345'; c.bankTime = '2026-11-19T08:59'; c.command(o);
    http.expectNone(r => r.method === 'POST'); expect(c.error()).toContain('不可早於訂單成立時間');
    c.bankTime = '2026-11-19T08:59:40'; c.command(o);
    expect(http.expectOne(r => r.url.endsWith('/orders/41/submit')).request.body.transferredAt).toBe('2026-11-19T00:59:40.000Z');
  });

  it('sub-second after creation: default is never in the future; submit stays disabled until the creation second has passed', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2026-11-19T01:00:00.000Z'));
      const f = setup({}, { orderId: '41' }), c = f.componentInstance;
      // Server: created 00:59:59.700, now 00:59:59.900 -> no whole second exists in [created, now] yet.
      http.expectOne(r => r.url.endsWith('/orders/41')).flush(order({ createdAt: '2026-11-19T00:59:59.700Z', serverNow: '2026-11-19T00:59:59.900Z' }));
      const o = c.orders()[0]; c.select(o, 'submit'); c.last5 = '12345'; f.detectChanges();
      const serverNow = () => Date.now() + (Date.parse('2026-11-19T00:59:59.900Z') - Date.parse('2026-11-19T01:00:00.000Z'));
      expect(c.notYet(o)).toBe(true);
      const send = () => [...f.nativeElement.querySelectorAll('form.pm-panel button')].find((b: any) => b.textContent.includes('送出匯款資訊')) as HTMLButtonElement;
      expect(send().disabled).toBe(true); c.command(o); http.expectNone(r => r.method === 'POST');
      vi.advanceTimersByTime(200); f.detectChanges();
      expect(c.notYet(o)).toBe(false); expect(send().disabled).toBe(false);
      const sent = Date.parse(c.bankTime + '+08:00');
      expect(sent).toBeGreaterThanOrEqual(Date.parse(o.createdAt!)); expect(sent).toBeLessThanOrEqual(serverNow());
      send().click();
      const body = http.expectOne(r => r.url.endsWith('/orders/41/submit')).request.body;
      expect(Date.parse(body.transferredAt)).toBeLessThanOrEqual(serverNow()); expect(body.transferredAt >= o.createdAt!).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('cancelled-after-refund shows that shipping cash is NOT marked refunded; shipped order shows tracking and no actions', () => {
    const f = setup({}, { orderId: '41' });
    http.expectOne(r => r.url.endsWith('/orders/41')).flush(order({ orderStatus: '已取消', paymentState: 'paid', actions: [], shippingRefundRequired: true }));
    f.detectChanges(); expect(text(f)).toContain('系統未標示為已退款'); expect(text(f)).not.toContain('已退還運費');
    f.componentInstance.reload();
    http.expectOne(r => r.url.endsWith('/orders/41')).flush(order({ orderStatus: '已出貨', paymentState: 'no_payment_required', actions: [],
      shipment: { carrierName: '合成物流', carrierCode: '', trackingNumber: 'TRK-9', trackingUrl: 'javascript:alert(1)', logisticsStatus: '運送中', shippedAt: '2026-11-19T02:00:00.000Z' } }));
    f.detectChanges(); expect(text(f)).toContain('TRK-9'); expect(f.nativeElement.querySelector('.pm-ship a')).toBeNull();
    expect(f.nativeElement.querySelector('.pm-actions')).toBeNull();
  });

  it('admin: pending-review filter, confirm/reject bodies, delivery uses dispatch version, ship only when offered', () => {
    const f = setup({ checkoutAdmin: true }), c = f.componentInstance;
    const initial = http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')); expect(initial.request.params.get('state')).toBe('awaiting_dispatch');
    initial.flush({ data: [], nextBefore: null });
    c.setFilter('awaiting_review');
    const list = http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')); expect(list.request.params.get('state')).toBe('awaiting_review');
    const review = order({ paymentState: 'awaiting_review', paymentId: '7', actions: ['confirm', 'reject'],
      payments: [{ paymentId: '7', status: '待確認', amount: '80.00', accountLast5: '12345', transferredAt: '2026-11-19T01:30:00.000Z', reviewDueAt: null }] });
    list.flush({ data: [review], nextBefore: null, serverNow: review.serverNow }); f.detectChanges();
    c.select(review, 'confirm'); expect(c.amount).toBe('80.00'); c.bankTime = '2026-11-19T10:00'; c.command(review);
    expect(http.match(r => r.method === 'POST').length).toBe(0); expect(c.error()).toContain('參考碼');
    c.reference = 'BANK-1'; c.command(review);
    const conf = http.expectOne(r => r.url.endsWith('/admin/points/mall/orders/41/confirm'));
    expect(conf.request.body).toEqual({ expectedState: 'awaiting_review', paymentId: '7', amount: '80.00', bankReceivedAt: '2026-11-19T02:00:00.000Z', reference: 'BANK-1' });
    conf.flush({ code: 'POINTS_CHECKOUT_CONFLICT' }, { status: 409, statusText: 'Conflict' });
    expect(c.pending()).toBeNull(); expect(c.error()).toContain('已重新讀取');
    const paid = order({ paymentState: 'no_payment_required', actions: ['delivery', 'refund'], shippingFee: '0.00', paymentDueAt: null });
    http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')).flush({ data: [paid], nextBefore: null, serverNow: paid.serverNow }); f.detectChanges();
    expect([...f.nativeElement.querySelectorAll('.pm-actions button')].map((b: any) => b.textContent.trim())).toEqual(['儲存配送資料', '未出貨整單退款']);
    c.select(paid, 'ship'); expect(c.selected()).toBeNull();
    c.select(paid, 'delivery'); c.carrierName = '合成物流'; c.trackingNumber = 'TRK-1'; c.command(paid);
    const d = http.expectOne(r => r.url.endsWith('/orders/41/delivery'));
    expect(d.request.body).toEqual({ expectedState: 'no_payment_required', carrierName: '合成物流', trackingNumber: 'TRK-1', expectedDispatchVersion: null });
    d.flush({ orderId: '41', dispatchVersion: 'b'.repeat(64) });
    const ready = { ...paid, actions: ['delivery', 'ship', 'refund'], shipment: { carrierName: '合成物流', carrierCode: '', trackingNumber: 'TRK-1', trackingUrl: '', logisticsStatus: '待交寄', shippedAt: null, dispatchVersion: 'b'.repeat(64) } };
    http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')).flush({ data: [ready], nextBefore: null, serverNow: paid.serverNow });
    c.select(ready, 'ship'); c.command(ready);
    const s = http.expectOne(r => r.url.endsWith('/orders/41/ship'));
    expect(s.request.body).toEqual({ expectedState: 'no_payment_required', expectedDispatchVersion: 'b'.repeat(64) });
    expect(s.request.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('bank transfer text comes only from capabilities (pre-line), with a safe fallback', () => {
    const f = setup({}, { orderId: '41' }, { ...cap, bankTransferInstructions: '合作金庫 006\n戶名 合成' });
    http.expectOne(r => r.url.endsWith('/orders/41')).flush(order()); f.detectChanges();
    expect(f.nativeElement.querySelector('.pm-bank').textContent).toContain('合作金庫 006');
    TestBed.resetTestingModule();
    const g = setup({}, { orderId: '41' });
    http.expectOne(r => r.url.endsWith('/orders/41')).flush(order()); g.detectChanges();
    expect(g.nativeElement.querySelector('.pm-bank').textContent).toContain('請聯絡客服');
  });

  it('checkoutMatch opens only when the server reports checkout-v2 enabled', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const run = (flush: (r: any) => void) => { let v: unknown; (TestBed.runInInjectionContext(() => checkoutMatch({} as any, [] as any, {} as any)) as any).subscribe((x: unknown) => v = x);
      flush(http.expectOne(r => r.url.endsWith('/points-mall/checkout-capabilities'))); return v; };
    expect(run(r => r.flush({ ...cap, enabled: false }))).toBe(false);
    expect(run(r => r.flush(cap))).toBe(true);
    expect(run(r => r.flush({}, { status: 503, statusText: 'x' }))).toBe(false);
  });

  it('admin batch expiry: server candidates, partial success is never shown as full success, unknown outcome resends the same key', () => {
    const f = setup({ checkoutAdmin: true }), c = f.componentInstance;
    http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')).flush({ data: [], nextBefore: null, serverNow: '2026-11-19T01:00:00.000Z' });
    c.loadExpiry();
    http.expectOne(r => r.url.endsWith('/admin/points/mall/expirable')).flush({ serverNow: '', nextBefore: null,
      due: [{ orderId: '41', ownerId: '8', totalPoints: 200, shippingFee: '80.00', paymentDueAt: '2026-11-19T00:00:00.000Z' },
        { orderId: '42', ownerId: '8', totalPoints: 200, shippingFee: '80.00', paymentDueAt: '2026-11-19T00:00:00.000Z' },
        { orderId: '43', ownerId: '9', totalPoints: 100, shippingFee: '80.00', paymentDueAt: '2026-11-19T00:00:00.000Z' }],
      reviewOverdue: [{ orderId: '50', paymentId: '7', reviewDueAt: '2026-11-18T09:00:00.000Z' }] });
    f.detectChanges();
    expect(c.pickedIds()).toEqual(['41', '42', '43']); expect(f.nativeElement.textContent).toContain('系統不會自動取消');
    c.pick('43', false); c.runBatch(); c.runBatch();
    const first = http.expectOne(r => r.url.endsWith('/admin/points/mall/expire-batch')); const key = first.request.headers.get('Idempotency-Key');
    expect(first.request.body).toEqual({ orderIds: ['41', '42'] });
    first.flush({}, { status: 503, statusText: 'Unavailable' });
    expect(c.batchPending()?.key).toBe(key); c.runBatch(); http.expectNone(r => r.url.endsWith('/expire-batch'));
    c.runBatch(true);
    const again = http.expectOne(r => r.url.endsWith('/admin/points/mall/expire-batch'));
    expect(again.request.headers.get('Idempotency-Key')).toBe(key); expect(again.request.body).toEqual({ orderIds: ['41', '42'] });
    again.flush({ complete: false, counts: { requested: 2, expired: 1, skipped: 1, failed: 0, notAttempted: 0 },
      results: [{ orderId: '41', status: 'expired', replayed: true, requestKey: 'a' }, { orderId: '42', status: 'skipped', code: 'POINTS_CHECKOUT_CONFLICT', requestKey: 'b' }] });
    http.expectOne(r => r.url.endsWith('/admin/points/mall/orders')).flush({ data: [], nextBefore: null, serverNow: '' }); f.detectChanges();
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('部分完成：成功 1、跳過 1、失敗 0、未處理 0（共 2 筆）'); expect(text).not.toContain('已逾期關閉 1 筆');
    expect(text).toContain('訂單 #42：跳過'); expect(c.batchPending()).toBeNull();
  });
});


// Use small component fixtures so the router test exercises the actual canMatch
// order without initializing the page's separate catalog/member HTTP requests.
@Component({ standalone: true, imports: [RouterOutlet], template: '<router-outlet />' })
class CheckoutRouteOutletFixture {}
@Component({ standalone: true, template: '<p>checkout-v2 fixture</p>' })
class CheckoutV2RouteFixture {}
@Component({ standalone: true, template: '<p>legacy points mall fixture</p>' })
class LegacyPointsMallRouteFixture {}

describe('checkout-v2 capability timeout and router fallback', () => {
  let http: HttpTestingController;

  afterEach(() => {
    http?.verify({ ignoreCancelled: true });
    vi.useRealTimers();
  });

  it('times out the real HTTP capabilities client after five seconds and fails the real canMatch closed', () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const api = TestBed.inject(PointsMallCheckoutApi);

    let apiError: unknown;
    api.capabilities().subscribe({ error: err => { apiError = err; } });
    const directRequest = http.expectOne(r => r.url.endsWith('/points-mall/checkout-capabilities'));
    expect(directRequest.request.method).toBe('GET');
    vi.advanceTimersByTime(4999);
    expect(apiError).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect((apiError as { name?: string } | undefined)?.name).toBe('TimeoutError');

    let matched: boolean | undefined;
    (TestBed.runInInjectionContext(() => checkoutMatch({} as any, [] as any, {} as any)) as Observable<boolean>).subscribe(value => {
      matched = value === true;
    });
    const guardRequest = http.expectOne(r => r.url.endsWith('/points-mall/checkout-capabilities'));
    expect(guardRequest.request.method).toBe('GET');
    vi.advanceTimersByTime(5000);
    expect(matched).toBe(false);
  });

  for (const response of ['disabled', 'http-error'] as const) {
    it(`navigates through the real canMatch to the legacy points-mall route on ${response}`, async () => {
      const main = routes.find(route => route.path === '' && route.children);
      // The checkout-v2 mall is a public route (guests may browse), ahead of the legacy one.
      const checkout = main?.children?.find(route => route.path === 'points-mall' && route.canMatch?.includes(checkoutMatch));
      const legacy = main?.children?.find(route => route.path === 'points-mall' && !route.canMatch);
      expect(checkout).toBeTruthy();
      expect(legacy).toBeTruthy();

      let checkoutLoads = 0;
      let legacyLoads = 0;
      TestBed.configureTestingModule({ providers: [
        provideHttpClient(), provideHttpClientTesting(),
        provideRouter([{ path: '', component: CheckoutRouteOutletFixture, children: [
          { path: '', component: CheckoutRouteOutletFixture, children: [
            { ...checkout!, canActivate: [], loadComponent: async () => {
              checkoutLoads++; return CheckoutV2RouteFixture;
            } },
          ] },
          { ...legacy!, loadComponent: async () => {
            legacyLoads++; return LegacyPointsMallRouteFixture;
          } },
        ] }]),
      ] });
      http = TestBed.inject(HttpTestingController);
      const harness = await RouterTestingHarness.create();
      const navigation = harness.navigateByUrl('/points-mall');
      // Router recognition may pass through promise microtasks before invoking canMatch.
      for (let step = 0; step < 12; step++) await Promise.resolve();
      const pending = http.expectOne(r => r.url.endsWith('/points-mall/checkout-capabilities'));
      if (response === 'disabled') pending.flush({ ...cap, enabled: false });
      else pending.flush({ code: 'UNAVAILABLE' }, { status: 503, statusText: 'Unavailable' });
      await navigation;
      harness.detectChanges();
      expect(TestBed.inject(Router).url).toBe('/points-mall');
      expect(harness.routeNativeElement?.textContent).toContain('legacy points mall fixture');
      expect(harness.routeNativeElement?.textContent).not.toContain('checkout-v2 fixture');
      expect(legacyLoads).toBe(1);
      expect(checkoutLoads).toBe(0);
    });
  }
});
