import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../services/auth';
import { PointsShippingCheckout } from './shipping-checkout';
import { POINTS_MALL_SHIPPING_UI,POINTS_MALL_WRITE_UI, ShippingCapabilities, ShippingQuote, ShippingRequest, validateShippingCapabilities, validateShippingQuote } from '../services/points-mall-shipping';

const cap: ShippingCapabilities = { policyVersion: 'points-mall-shipping-bank-v1', readEnabled: true,
  lookupEnabled: false, submissionEnabled: false, goodsCash: '0.00', earnPoints: 0,
  delivery: [ ['pelican','宅配通','125.00','address'], ['post','郵局','80.00','address'],
    ['seven_eleven','7-11','60.00','store'], ['family_mart','全家','60.00','store'] ].map(([code,label,fee,destination]) =>
      ({ code, label, fee, destination, paymentMethod: 'bank_transfer', paymentRequired: true })) as ShippingCapabilities['delivery'] };
const recipient = { recipientName: '合成會員', phone: '0912345678', storeId: '001234', storeName: '合成門市', storeAddress: '合成路一號' };
const input: ShippingRequest = { skuId: '12', quantity: 1, deliveryCode: 'seven_eleven', destination: recipient };
const quote: ShippingQuote = { policyVersion: cap.policyVersion, pointsEach: 100, quantity: 1, requiredPoints: 100,
  remainingPoints: 200, sufficientPoints: true, cashTopUpAllowed: false, goodsCash: '0.00', cashTotal: '60.00', earnPoints: 0,
  shipping: cap.delivery[2], destination: { kind: 'store', carrier: 'seven_eleven', ...recipient },
  confirmationToken: 'a'.repeat(60), submissionEnabled: false };

describe('shipping DTO fail-closed validation', () => {
  it('keeps the new UI off by default and verifies all approved fees', () => {
    expect(TestBed.inject(POINTS_MALL_SHIPPING_UI)).toBe(false);
    expect(validateShippingCapabilities(cap)).toBe(cap);
    for (const patch of [{ submissionEnabled: true }, { policyVersion: 'old' },
      { delivery: [...cap.delivery, cap.delivery[0]] }, { delivery: cap.delivery.map(d => ({ ...d, fee: '0.00' })) }])
      expect(() => validateShippingCapabilities({ ...cap, ...patch } as ShippingCapabilities)).toThrow();
  });
  it('rejects mismatched prices, counts, carriers, recipients and implied authorization', () => {
    expect(validateShippingQuote(quote, input)).toBe(quote);
    for (const patch of [{ cashTotal: '0.00' }, { goodsCash: '1.00' }, { requiredPoints: 101 },
      { submissionEnabled: true }, { confirmationToken: null }, { quantity: 2 },
      { destination: { ...quote.destination, storeId: '999999' } },
      { shipping: cap.delivery[3] }, { remainingPoints: -1 }])
      expect(() => validateShippingQuote({ ...quote, ...patch } as ShippingQuote, input)).toThrow();
    expect(validateShippingQuote({ ...quote, sufficientPoints: false, confirmationToken: null, remainingPoints: null }, input).sufficientPoints).toBe(false);
    expect(validateShippingQuote(quote, { ...input, destination: { ...recipient, phone: '0912-345-678' } })).toBe(quote);
  });
});
describe('shipping confirmation page (HTTP mocked, no submit adapter)', () => {
  let http: HttpTestingController, login: BehaviorSubject<boolean>,allowWrites=false;
  beforeEach(() => {
    login = new BehaviorSubject(false);allowWrites=false;
    TestBed.configureTestingModule({ imports: [PointsShippingCheckout], providers: [provideHttpClient(), provideHttpClientTesting(),
      provideRouter([]),{provide:POINTS_MALL_WRITE_UI,useFactory:()=>allowWrites}, { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ productId: '12' }) } } },
      { provide: AuthService, useValue: { loginStatus$: login.asObservable(), getUser: () => ({ id: 9 }) } }] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify({ ignoreCancelled: true }));
  function page(enabled = true,writes=false) {
    allowWrites=writes;
    const f = TestBed.createComponent(PointsShippingCheckout); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/shipping-capabilities')).flush({ ...cap, readEnabled: enabled,...(writes?{submissionEnabled:true,lookupEnabled:true}:{}) });
    if (enabled) http.expectOne(r => r.url.endsWith('/member/addresses')).flush([]);
    f.detectChanges(); return f;
  }
  function fill(f: ReturnType<typeof page>) {
    const c = f.componentInstance; c.changeDelivery('seven_eleven');
    for (const key of Object.keys(recipient) as Array<keyof typeof recipient>) c.changeStore(key, recipient[key]);
    f.detectChanges(); return c;
  }
  it('closed capabilities do not fetch addresses or permit review', () => {
    const f = page(false);
    expect(f.nativeElement.textContent).toContain('配送報價尚未開放');
    expect(f.componentInstance.canReview()).toBe(false);
    http.expectNone(r => r.url.endsWith('/member/addresses'));
  });
  it('reviews store details, preserves leading zero and invalidates after every change', () => {
    const f = page(), c = fill(f); expect(c.canReview()).toBe(true); c.review();
    const req = http.expectOne(r => r.url.endsWith('/mall/quote'));
    expect(req.request.withCredentials).toBe(true); expect(req.request.body.destination.storeId).toBe('001234');
    expect(req.request.body.addressId).toBeUndefined(); req.flush(quote); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('運費 60.00 元');
    expect(f.nativeElement.querySelector('section[aria-label="配送確認內容"] button').disabled).toBe(true);
    c.changeStore('storeName', '另一門市'); expect(c.quote()).toBeNull();
    c.review(); http.expectOne(r => r.url.endsWith('/mall/quote')).flush({ ...quote, destination: { ...quote.destination, storeName: '另一門市' } });
    c.changeDelivery('family_mart'); expect(c.quote()).toBeNull();
    http.expectNone(r => r.url.endsWith('/redemptions'));
  });
  it('ignores stale quote responses and clears recipients on identity change', () => {
    const f = page(), c = fill(f); c.review(); const pending = http.expectOne(r => r.url.endsWith('/mall/quote'));
    c.changeQuantity(2); pending.flush(quote); expect(c.quote()).toBeNull(); expect(c.busy()).toBe(false);
    login.next(true); expect(c.store().phone).toBe(''); expect(c.canReview()).toBe(false);
    expect(c.error()).toContain('登入身分已變更');
  });
  it('requires an address with a verified version for address delivery', () => {
    const f = page(), c = f.componentInstance;
    c.changeDelivery('post'); c.changeAddress('5');
    c.addresses.set([{ id: 5, recipientName: '合成會員', phone: '0912345678', county: '臺北市', district: '中正區',
      postalCode: '100', detail: '合成路一號', dataVersion: 'test' }]);
    expect(c.canReview()).toBe(false);
    c.addresses.update(rows => rows.map(a => ({ ...a, version: 1 })));
    expect(c.canReview()).toBe(true); c.review();
    const request = http.expectOne(r => r.url.endsWith('/mall/quote'));
    expect(request.request.body).toEqual({ skuId: '12', quantity: 1, deliveryCode: 'post', addressId: '5', addressVersion: '1' });
    request.flush({}, { status: 503, statusText: 'unavailable' });
    expect(c.error()).toContain('尚未建立訂單'); expect(c.quote()).toBeNull();
  });
  const receipt={orderId:'6',version:'1',pointsSpent:100,shippingFee:'60.00',shippingPaymentStatus:'unpaid',fulfillmentStatus:'pending'};
  it('explicitly approved submission uses the reviewed request and sends once',()=>{
    const f=page(true,true),c=fill(f);c.review();http.expectOne(r=>r.url.endsWith('/mall/quote')).flush(quote);
    c.submit();c.submit();const request=http.expectOne(r=>r.url.endsWith('/mall/redemptions'));
    expect(request.request.headers.get('Idempotency-Key')).toBe(c.pendingKey);expect(request.request.body.request.destination.storeId).toBe('001234');expect(request.request.body.confirmationToken).toBe(quote.confirmationToken);
    request.flush(receipt);expect(c.receipt()?.orderId).toBe('6');expect(c.pendingKey).toBeNull();c.submit();http.expectNone(r=>r.url.endsWith('/mall/redemptions'));
  });
  it('unknown submission cannot resend; not_found does not unlock; committed lookup resolves without POST',()=>{
    const f=page(true,true),c=fill(f);c.review();http.expectOne(r=>r.url.endsWith('/mall/quote')).flush(quote);
    c.submit();const key=c.pendingKey;http.expectOne(r=>r.url.endsWith('/mall/redemptions')).flush({}, {status:503,statusText:'Unknown'});
    expect(c.unknown()).toBe(true);c.submit();http.expectNone(r=>r.url.endsWith('/mall/redemptions'));
    c.lookup();http.expectOne(r=>r.url.endsWith('/redeem/by-request/'+key)).flush({status:'not_found',retryAllowed:false});expect(c.unknown()).toBe(true);expect(c.pendingKey).toBe(key);
    c.lookup();http.expectOne(r=>r.url.endsWith('/redeem/by-request/'+key)).flush({status:'committed',retryAllowed:false,result:receipt});expect(c.unknown()).toBe(false);expect(c.receipt()?.orderId).toBe('6');
  });
  it('a malformed successful response remains UNKNOWN and retains original key',()=>{
    const f=page(true,true),c=fill(f);c.review();http.expectOne(r=>r.url.endsWith('/mall/quote')).flush(quote);c.submit();const key=c.pendingKey;
    http.expectOne(r=>r.url.endsWith('/mall/redemptions')).flush({...receipt,shippingFee:'0.00'});expect(c.unknown()).toBe(true);expect(c.pendingKey).toBe(key);expect(c.receipt()).toBeNull();
  });
});
