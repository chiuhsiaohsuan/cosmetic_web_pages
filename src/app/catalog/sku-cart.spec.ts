import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../services/auth';
import { SkuCartStore, validateCart, SkuCartDto } from './sku-cart';
const line = (id = '901', q = 1) => ({
  skuId: id,
  cartItemId: '7001',
  familyId: '9007199254743001',
  name: '合成精華',
  label: id === '901' ? '30ml' : '200ml',
  quantity: q,
  maxQuantity: 8,
  regularPrice: '1200.00',
  memberPrice: '1080.00',
  unitPrice: '1080.00',
  subtotal: (1080 * q).toFixed(2),
  imageUrl: null,
  productKind: 'fixed_physical',
  fulfillmentKind: 'shipping',
  status: 'available',
  blocker: null,
});
const dto = (owner = '1000', items = [line()]): SkuCartDto => ({
  ownerId: owner,
  revision: 'a'.repeat(64),
  items,
  checkoutAllowed: false,
  stockReserved: false,
});
describe('D2-C exact SKU cart and quote isolation', () => {
  let h: HttpTestingController, s: SkuCartStore, user: any, login: BehaviorSubject<boolean>;
  beforeEach(() => {
    localStorage.clear();
    user = null;
    login = new BehaviorSubject(false);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { loginStatus$: login, getUser: () => user } },
      ],
    });
    h = TestBed.inject(HttpTestingController);
    s = TestBed.inject(SkuCartStore);
  });
  afterEach(() => h.verify());
  function enable() {
    s.init();
    h.expectOne((r) => r.url.endsWith('/cart/capabilities')).flush({
      cartEnabled: true,
      checkoutAllowed: false,
    });
  }
  function member(id = 1000) {
    user = { id };
    login.next(true);
  }
  const family: any = {
    familyId: '9007199254743001',
    name: '合成精華',
    productKind: 'fixed_physical',
    imageUrl: null,
    skus: [
      {
        skuId: '901',
        regularPrice: '1200.00',
        memberPrice: '1080.00',
        label: '30ml',
        maxQuantity: 8,
        availability: 'available',
      },
      {
        skuId: '902',
        regularPrice: '4800.00',
        memberPrice: '4320.00',
        label: '200ml',
        maxQuantity: 3,
        availability: 'available',
      },
    ],
  };
  it('does not infer capabilities from browser flags; closed/error stays off', () => {
    localStorage.setItem('SKU_CART_ENABLED', 'true');
    s.init();
    h.expectOne((r) => r.url.endsWith('/cart/capabilities')).flush({
      cartEnabled: false,
      checkoutAllowed: false,
    });
    expect(s.enabled()).toBe(false);
    localStorage.clear();
  });
  it('old server capability 404 preserves legacy but server failures are errors', () => {
    s.init();
    h.expectOne((r) => r.url.endsWith('/cart/capabilities')).flush(
      {},
      { status: 404, statusText: 'Not Found' },
    );
    expect(s.enabled()).toBe(false);
    s.init();
    h.expectOne((r) => r.url.endsWith('/cart/capabilities')).flush(
      {},
      { status: 503, statusText: 'Unavailable' },
    );
    expect(s.error()).not.toBe('');
  });
  it('guest capacities stay separate and use regular prices without HTTP mutations', () => {
    enable();
    s.add(family, family.skus[0], 1);
    s.add(family, family.skus[1], 2);
    expect(s.lines().map((x) => x.skuId)).toEqual(['901', '902']);
    expect(s.lines()[0].unitPrice).toBe('1200.00');
    expect(s.lines()[1].subtotal).toBe('9600.00');
  });
  it('guest quantity is absolute and exceeding stock does not remove row', () => {
    enable();
    s.add(family, family.skus[0], 1);
    s.set('901', 2);
    s.set('901', 99);
    expect(s.lines()[0].quantity).toBe(2);
    s.set('901', 0);
    expect(s.lines()).toEqual([]);
  });
  it('login merges the guest cart automatically, using max absolute quantity not sum', () => {
    enable();
    s.add(family, family.skus[0], 2);
    member();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    const req = h.expectOne((r) => r.url.endsWith('/cart/merge'));
    expect(req.request.method).toBe('PUT');
    expect(req.request.body.items).toEqual([{ skuId: '901', quantity: 2 }]);
    expect(req.request.headers.has('Idempotency-Key')).toBe(true);
    req.flush(dto('1000', [line('901', 2)]));
    expect(s.pendingMerge()).toBe(false);
    expect(localStorage.getItem('cosmetic.sku-guest-cart.v1')).toBeNull();
  });
  it('logout/account switch clears member rows, quotes and guest merge candidates', () => {
    enable();
    member();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    member(1001);
    expect(s.lines()).toEqual([]);
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto('1001', []));
    user = null;
    login.next(false);
    expect(s.lines()).toEqual([]);
    expect(s.quote()).toBe(null);
    expect(s.pendingMerge()).toBe(false);
  });
  it('late old owner HTTP response is ignored', () => {
    enable();
    member();
    const old = h.expectOne((r) => r.url.endsWith('/cart'));
    member(1001);
    const current = h.expectOne((r) => r.url.endsWith('/cart'));
    old.flush(dto());
    expect(s.lines()).toEqual([]);
    current.flush(dto('1001', []));
    expect(s.lines()).toEqual([]);
  });
  it('PUT sends skuId not cart row/family and uses absolute quantity', () => {
    member();
    enable();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    s.set('901', 3);
    const req = h.expectOne((r) => r.url.endsWith('/cart/items/901'));
    expect(req.request.body).toEqual({ quantity: 3, expectedRevision: 'a'.repeat(64) });
    req.flush(dto('1000', [line('901', 3)]));
    expect(s.lines()[0].quantity).toBe(3);
  });
  it('unknown mutation is not retried automatically; manual read reconciles', () => {
    member();
    enable();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    s.set('901', 2);
    h.expectOne((r) => r.url.endsWith('/cart/items/901')).flush(
      { outcome: 'unknown' },
      { status: 503, statusText: 'Unknown' },
    );
    expect(s.error()).toContain('不會自動重送');
    s.lookupUnknown();
    const lookup = h.expectOne((r) => r.url.includes('/cart/requests/'));
    lookup.flush({
      status: 'committed',
      result: dto('1000', [line('901', 2)]),
      retryAllowed: false,
    });
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto('1000', [line('901', 2)]));
    expect(s.lines()[0].quantity).toBe(2);
  });
  it('wrong owner or checkout-enabled DTO is rejected', () => {
    expect(() => validateCart(dto('1001'), '1000')).toThrow();
    expect(() => validateCart({ ...dto(), checkoutAllowed: true } as any, '1000')).toThrow();
    expect(() =>
      validateCart(dto('1000', [{ ...line(), productKind: 'appointment_service' }]), '1000'),
    ).toThrow();
  });
  it('backend quote differences replace preview and require explicit confirmation', () => {
    member();
    enable();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    const recipient = {
      name: '合成',
      phone: '0900000000',
      city: '臺北市',
      district: '中正區',
      postalCode: '100',
      address: '合成地址',
    };
    s.requestQuote(recipient);
    const q = {
      lines: [line()],
      regularSubtotal: '1200.00',
      subtotal: '1080.00',
      shippingFee: '0.00',
      total: '1080.00',
      quoteToken: 'opaque',
      requiresConfirmation: true,
      priceOrPolicyChanged: false,
      blockers: [],
      checkoutAllowed: false,
      stockReserved: false,
      expiresInSeconds: 120,
      purpose: 'quote_only',
    };
    h.expectOne((r) => r.url.endsWith('/checkout/quote')).flush(q);
    s.requestQuote(recipient, true);
    const req = h.expectOne((r) => r.url.endsWith('/checkout/quote'));
    expect(req.request.body.previousQuoteToken).toBe('opaque');
    req.flush({ ...q, priceOrPolicyChanged: true }, { status: 409, statusText: 'Changed' });
    expect(s.quote()?.requiresConfirmation).toBe(true);
    s.invalidateQuote();
    expect(s.quote()).toBe(null);
  });
  it('methods mode loads admin-managed delivery options and sends the chosen code with the quote', () => {
    member();
    s.init();
    h.expectOne((r) => r.url.endsWith('/cart/capabilities')).flush({ cartEnabled: true, checkoutAllowed: false, deliveryMode: 'methods' });
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    const options = h.expectOne((r) => r.url.endsWith('/shipping-methods'));
    expect(options.request.params.get('channel')).toBe('general');
    options.flush({ items: [
      { code: 'seven_eleven', label: '7-11', fee: '60.00', destination: 'store' },
      { code: 'home', label: '宅配', fee: '130.00', destination: 'address' },
      { code: 'bad', label: 'x', fee: '1.5', destination: 'address' },
    ] });
    expect(s.deliveryMode()).toBe('methods');
    expect(s.deliveryOptions().map((o) => o.code)).toEqual(['seven_eleven', 'home']);
    const store = { name: '合成', phone: '0900000000', storeId: '123456', storeName: '合成門市', storeAddress: '合成路 1 號' };
    s.requestQuote(store, false, 'seven_eleven');
    const req = h.expectOne((r) => r.url.endsWith('/checkout/quote'));
    expect(req.request.body).toEqual({ recipient: store, deliveryCode: 'seven_eleven' });
    req.flush({ lines: [line()], regularSubtotal: '1200.00', subtotal: '1080.00', shippingFee: '60.00', total: '1140.00',
      delivery: { code: 'seven_eleven', label: '7-11', destination: 'store' }, quoteToken: 'opaque', requiresConfirmation: true,
      priceOrPolicyChanged: false, blockers: [], checkoutAllowed: false, stockReserved: false, expiresInSeconds: 120, purpose: 'quote_only' });
    expect(s.quote()?.delivery?.label).toBe('7-11');
  });
  it('fixed mode never sends a delivery code; an empty method list is reported', () => {
    member();
    enable();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    h.expectNone((r) => r.url.endsWith('/shipping-methods'));
    s.requestQuote({ name: '合成', phone: '0900000000', city: '臺北市', district: '中正區', postalCode: '100', address: '合成地址' }, false, 'home');
    expect(h.expectOne((r) => r.url.endsWith('/checkout/quote')).request.body.deliveryCode).toBeUndefined();
    s.loadDeliveryOptions();
    h.expectOne((r) => r.url.endsWith('/shipping-methods')).flush({ items: [] });
    expect(s.deliveryError()).toContain('沒有可用的配送方式');
  });
  it('no quote for guests or pending merge; cannot accept fake paid/order response', () => {
    enable();
    s.requestQuote({} as any);
    h.expectNone((r) => r.url.endsWith('/checkout/quote'));
    member();
    h.expectOne((r) => r.url.endsWith('/cart')).flush(dto());
    s.requestQuote({} as any);
    h.expectOne((r) => r.url.endsWith('/checkout/quote')).flush({ orderId: 999, paid: true });
    expect(s.quote()).toBe(null);
    expect(s.error()).toContain('無法驗證');
  });
});

describe('decimal SKU cart contract',()=>{
  it('accepts cents, rejects extra precision, and keeps string DTO money',()=>{
    const row={...line('901',2),regularPrice:'29.99',memberPrice:'19.99',unitPrice:'19.99',subtotal:'39.98'};
    expect(validateCart(dto('1000',[row]),'1000').items[0].subtotal).toBe('39.98');
    expect(()=>validateCart(dto('1000',[{...row,subtotal:'39.980'}]),'1000')).toThrow();
  });
});
