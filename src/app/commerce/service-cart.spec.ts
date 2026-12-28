import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ServiceCartStore } from './service-cart';
import { AuthService } from '../services/auth';

describe('treatment cart (own checkout in the shopping cart)', () => {
  let store: ServiceCartStore, http: HttpTestingController;
  const item = (id: string) => ({ serviceId: id, name: '療程 ' + id, price: 2000, memberPrice: 1600, imageUrl: null });
  const settle = () => new Promise((r) => setTimeout(r));
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthService, useValue: { getUser: () => ({ id: 7, role: 'member' }) } }] });
    store = TestBed.inject(ServiceCartStore);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('keeps each treatment once and totals member prices', () => {
    expect(store.add(item('3'))).toBe(true);
    expect(store.add(item('3'))).toBe(true);
    store.add(item('4'));
    expect(store.count()).toBe(2);
    expect(store.total()).toBe(3200);
  });

  it('creates one treatment order per treatment with a fresh quote, and removes the ones that succeeded', async () => {
    store.add(item('3')); store.add(item('4'));
    const done = store.checkout({ name: '王小明', phone: '0912345678', email: 'a@example.test' });
    http.expectOne((r) => r.url.endsWith('/commerce/services/3/quote')).flush({ quoteToken: 'q3' });
    await settle();
    const first = http.expectOne((r) => r.url.endsWith('/commerce/service-orders'));
    expect(first.request.body).toEqual({ quoteToken: 'q3', name: '王小明', phone: '0912345678', email: 'a@example.test' });
    expect(first.request.headers.get('Idempotency-Key')).toBeTruthy();
    first.flush({ orderId: '901' });
    await settle();
    http.expectOne((r) => r.url.endsWith('/commerce/services/4/quote')).flush({ message: '此療程目前未開放' }, { status: 409, statusText: 'Conflict' });
    const result = await done;
    expect(result.created).toEqual([{ serviceId: '3', name: '療程 3', orderId: '901' }]);
    expect(result.failed[0]).toEqual(expect.objectContaining({ serviceId: '4', unknown: false, message: '此療程目前未開放' }));
    expect(store.items().map((i) => i.serviceId)).toEqual(['4']);
  });

  it('包堂: choosing another plan of the same treatment replaces it, and the quote asks for that plan', async () => {
    store.add(item('3'));
    const plan = { ...item('3'), name: '療程 3（5 堂）', price: 8000, memberPrice: null, packageId: '7', sessions: 5 };
    expect(store.hasPlan('3', null)).toBe(true);
    store.add(plan);
    expect(store.count()).toBe(1);
    expect(store.hasPlan('3', '7')).toBe(true);
    expect(store.hasPlan('3', null)).toBe(false);
    expect(store.total()).toBe(8000);
    const done = store.checkout({ name: '王小明', phone: '0912345678', email: 'a@example.test' });
    const quote = http.expectOne((r) => r.url.endsWith('/commerce/services/3/quote'));
    expect(quote.request.body).toEqual({ packageId: '7' });
    quote.flush({ quoteToken: 'q3' });
    await settle();
    http.expectOne((r) => r.url.endsWith('/commerce/service-orders')).flush({ orderId: '902' });
    expect((await done).created).toEqual([{ serviceId: '3', name: '療程 3（5 堂）', orderId: '902' }]);
  });

  it('療程首次體驗券 (087): applied to a 單堂 treatment, sent with the checkout quote; a refused coupon stops that order', async () => {
    store.add(item('3'));
    const applying = store.applyCoupon('3', { code: 'TRIAL2026' });
    const check = http.expectOne((r) => r.url.endsWith('/commerce/services/3/quote'));
    expect(check.request.body).toEqual({ coupon: { code: 'TRIAL2026' } });
    check.flush({ quoteToken: 'x', pricing: { total: '1300.00', couponDiscount: '300.00' }, coupon: { name: '體驗折 300' }, couponRejected: null, couponOptions: [] });
    expect(await applying).toBeNull();
    expect(store.total()).toBe(1300);
    expect(store.items()[0]).toEqual(expect.objectContaining({ couponName: '體驗折 300', couponDiscount: 300 }));

    let done = store.checkout({ name: '王小明', phone: '0912345678', email: 'a@example.test' });
    let quote = http.expectOne((r) => r.url.endsWith('/commerce/services/3/quote'));
    expect(quote.request.body).toEqual({ coupon: { code: 'TRIAL2026' } });
    quote.flush({ quoteToken: 'q3', pricing: { total: '1600.00' }, coupon: null, couponRejected: { message: '療程首次體驗券限從未購買過療程的會員使用' }, couponOptions: [] });
    const r = await done;
    expect(r.created).toEqual([]);
    expect(r.failed[0].message).toContain('療程首次體驗券限從未購買過療程的會員使用');
    expect(store.items()[0].coupon).toBeUndefined();
    expect(store.total()).toBe(1600);

    const refused = store.applyCoupon('3', { code: 'NOPE2026' });
    http.expectOne((r) => r.url.endsWith('/commerce/services/3/quote')).flush({ quoteToken: 'x', pricing: { total: '1600.00' }, coupon: null, couponRejected: { message: '查無此優惠代碼，或已過期' }, couponOptions: [] });
    expect(await refused).toBe('查無此優惠代碼，或已過期');
    store.add({ ...item('5'), packageId: '9', sessions: 5 });
    const onPlan = store.applyCoupon('5', { code: 'TRIAL2026' });
    const planQuote = http.expectOne((r) => r.url.endsWith('/commerce/services/5/quote'));
    expect(planQuote.request.body).toEqual({ packageId: '9', coupon: { code: 'TRIAL2026' } });
    planQuote.flush({ quoteToken: 'x', pricing: { total: '2000.00' }, coupon: null, couponRejected: { message: '療程首次體驗券限單堂使用，包堂方案不能使用' }, couponOptions: [] });
    expect(await onPlan).toBe('療程首次體驗券限單堂使用，包堂方案不能使用');
  });
});
