import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SkuOrderPreview } from './sku-order-preview';
import { SkuCartStore } from './sku-cart';
import { AuthService } from '../services/auth';
import { BUSINESS_DEMO } from '../shared/business-divisions';
describe('D2-D checkout preview boundary', () => {
  let http: HttpTestingController, cart: any, fixture: any, c: SkuOrderPreview;
  const recipient = {
    name: '合成會員',
    phone: '0900000000',
    city: '臺北市',
    district: '中正區',
    postalCode: '100',
    address: '合成路1號',
  };
  const result = {
    orderId: '8101',
    total: '1080.00',
    orderStatus: '待付款',
    paymentStatus: '未付款',
  };
  beforeEach(() => {
    cart = {
      identityEpoch: signal(0),
      orderPending: signal(false),
      coupon: signal<unknown>(null),
      orderMemory: null,
      quote: signal({
        quoteToken: 'opaque',
        requiresConfirmation: false,
        lines: [{ skuId: '901', quantity: 1 }],
      }),
    };
    TestBed.configureTestingModule({
      imports: [SkuOrderPreview],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SkuCartStore, useValue: cart },
        { provide: BUSINESS_DEMO, useValue: true },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    open();
  });
  function open(enabled = true) {
    fixture = TestBed.createComponent(SkuOrderPreview);
    c = fixture.componentInstance;
    fixture.componentRef.setInput('recipient', recipient);
    fixture.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/orders/capabilities'))
      .flush({ checkoutEnabled: enabled, serviceCheckoutEnabled: false });
    c.email = 'demo@example.invalid';
  }
  afterEach(() => http.verify());
  it('starts 聯絡 Email from the signed-in member, but not for guest buyers', () => {
    const auth = TestBed.inject(AuthService);
    auth.setUser({ id: 5, name: '會員', email: 'member@example.test', role: 'member' } as never);
    fixture = TestBed.createComponent(SkuOrderPreview);
    expect(fixture.componentInstance.email).toBe('member@example.test');
    auth.setUser({ id: 6, name: '訪客', email: 'guest@example.test', role: 'guest' } as never);
    expect(TestBed.createComponent(SkuOrderPreview).componentInstance.email).toBe('');
    http.match((r) => r.url.endsWith('/orders/capabilities')).forEach((r) => r.flush({ checkoutEnabled: true, serviceCheckoutEnabled: false }));
  });
  it('rejects malformed email and unapproved payment methods before sending', () => {
    c.email = 'invalid'; c.submit(); http.expectNone(r => r.method === 'POST');
    c.email = 'member@example.test'; c.paymentMethod = 'card'; c.submit();
    http.expectNone(r => r.method === 'POST');
  });
  function submit() {
    c.submit();
    return http.expectOne((r) => r.url.endsWith('/v2/orders'));
  }
  function detail(status = '待付款') {
    http
      .expectOne((r) => r.url.endsWith('/orders/8101'))
      .flush({
        order_status: status,
        items: [
          {
            orderItemId: '1',
            skuId: '901',
            quantity: 1,
            unitPrice: '1080.00',
            snapshot: { name: '合成精華', label: '30ml' },
          },
        ],
      });
  }
  it('closed production capability cannot be enabled by browser storage', () => {
    c.enabled.set(false);
    localStorage.setItem('SKU_CASH_CHECKOUT_ENABLED', 'true');
    c.submit();
    http.expectNone((r) => r.method === 'POST');
    localStorage.clear();
  });
  it('sends exact SKU quote payload, one in-flight POST and preserves key', () => {
    // The final submit confirms the displayed quote; the server revalidates it atomically.
    cart.quote.set({ ...cart.quote(), requiresConfirmation: true });
    const req = submit(),
      key = c.key;
    c.submit();
    expect(req.request.body.items).toEqual([{ skuId: '901', quantity: 1 }]);
    expect(req.request.headers.get('Idempotency-Key')).toBe(key);
    req.flush(result);
    detail();
    expect(c.result().paymentStatus).toBe('未付款');
    c.replay();
    http.expectOne((r) => r.method === 'POST').flush({ ...result, replayed: true });
    detail();
    expect(c.key).toBe(key);
  });
  it('does not submit a quote with unavailable goods or delivery blockers', () => {
    cart.quote.set({ ...cart.quote(), blockers: ['out_of_stock'] });
    c.submit();
    http.expectNone(r => r.method === 'POST');
  });
  it('unknown outcome does not clear quote/cart or retry and remains queryable after remount', () => {
    submit().flush({ outcome: 'unknown' }, { status: 503, statusText: 'Unknown' });
    const key = c.key;
    expect(c.pending()).toBe('create');
    expect(cart.orderPending()).toBe(true);
    expect(cart.quote().quoteToken).toBe('opaque');
    fixture.destroy();
    open();
    expect(c.key).toBe(key);
    expect(c.pending()).toBe('create');
    c.submit();
    http.expectNone((r) => r.method === 'POST');
    c.lookup();
    http
      .expectOne((r) => r.url.endsWith('/by-request/' + key))
      .flush({ status: 'committed', result });
    detail();
    expect(c.result().orderId).toBe('8101');
    expect(cart.orderPending()).toBe(false);
  });
  it('lookup not_found or failure stays unknown with same key', () => {
    submit().flush({ outcome: 'unknown' }, { status: 503, statusText: 'Unknown' });
    const key = c.key;
    c.lookup();
    http
      .expectOne((r) => r.url.includes('/by-request/'))
      .flush({ status: 'not_found', retryAllowed: false });
    expect(c.pending()).toBe('create');
    c.lookup();
    http
      .expectOne((r) => r.url.includes('/by-request/'))
      .flush({}, { status: 503, statusText: 'Unavailable' });
    expect(c.pending()).toBe('create');
    expect(c.key).toBe(key);
  });
  it('a gateway failure without an outcome keeps the original key and never resubmits', () => {
    const key = c.key;
    submit().flush({}, { status: 502, statusText: 'Bad Gateway' });
    expect(c.pending()).toBe('create');
    expect(c.key).toBe(key);
    c.submit();
    http.expectNone(r => r.method === 'POST');
  });
  it('account switch clears private result/body and ignores old in-flight response', () => {
    const req = submit();
    cart.orderMemory = null;
    cart.identityEpoch.set(1);
    fixture.detectChanges();
    req.flush(result);
    expect(c.result()).toBe(null);
    expect(c.email).toBe('');
    expect(c.pending()).toBe(null);
    fixture.destroy();
    expect(cart.orderMemory?.result).toBe(null);
  });
  it('price changed rejects without successful order and requires fresh quote', () => {
    submit().flush(
      { message: '請重新報價', outcome: 'rolled_back' },
      { status: 409, statusText: 'Changed' },
    );
    expect(c.result()).toBe(null);
    expect(c.pending()).toBe(null);
    expect(cart.orderPending()).toBe(false);
    expect(c.error()).toContain('重新報價');
    cart.quote.set({ ...cart.quote(), requiresConfirmation: true });
    c.submit();
    http.expectNone((r) => r.method === 'POST');
  });
  it('cancel uses original order with its own key and never reports a refund', () => {
    submit().flush(result);
    detail();
    c.reason = '合成取消';
    c.cancel();
    const req = http.expectOne((r) => r.url.endsWith('/8101/cancel'));
    expect(req.request.headers.get('Idempotency-Key')).toBe(c.cancelKey);
    req.flush({ orderId: '8101', cancelled: true, refunded: false });
    detail('已取消');
    expect(c.cancelled()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('如已付款，請聯絡客服確認退款');
  });
  it('legacy snapshot is explicitly unknown rather than inferred from current product', () => {
    submit().flush(result);
    http
      .expectOne((r) => r.url.endsWith('/orders/8101'))
      .flush({
        order_status: '待付款',
        items: [
          { orderItemId: '1', skuId: '901', quantity: 1, unitPrice: '1080.00', snapshot: null },
        ],
      });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('規格未記錄');
  });
});
