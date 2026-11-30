import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../../services/auth';
import { POINTS_MALL_WRITE_UI,ShippingCapabilities, ShippingOrder, validateShippingOrder, validateShippingLookup } from '../../services/points-mall-shipping';
import { PointsMallShippingOrders, taipeiBankInstant } from './shipping-orders';
const cap: ShippingCapabilities = { policyVersion: 'points-mall-shipping-bank-v1', readEnabled: true, lookupEnabled: true,
  submissionEnabled: false, goodsCash: '0.00', earnPoints: 0,
  delivery: [['pelican','宅配通','125.00','address'],['post','郵局','80.00','address'],['seven_eleven','7-11','60.00','store'],['family_mart','全家','60.00','store']]
    .map(([code,label,fee,destination]) => ({code,label,fee,destination,paymentMethod:'bank_transfer',paymentRequired:true})) as ShippingCapabilities['delivery'] };
const order: ShippingOrder = { orderId: '1', version: '1', skuId: '12', quantity: 2, pointsEach: 100, pointsSpent: 200,
  policyVersion: cap.policyVersion, deliveryCode: 'seven_eleven', shippingFee: '60.00', shippingPaymentStatus: 'unpaid', fulfillmentStatus: 'pending',
  destination: { kind: 'store', carrier: 'seven_eleven', recipientName: '合成會員', phone: '0912345678', storeId: '001234', storeName: '合成門市', storeAddress: '合成路一號' },
  receipt: null, cancellation: null, refundReviewRequired: false, submissionEnabled: false };
const paid: ShippingOrder = { ...order, version: '2', shippingPaymentStatus: 'paid', receipt: { amount: '60.00', bankReceivedAt: '2020-01-01T00:00:00.000Z',
  confirmedAt: '2020-01-01T01:00:00.000Z', reference: '合成人工核款', confirmedBy: '1' } };
describe('points mall administrator review (all HTTP mocked; no writes)', () => {
  let http: HttpTestingController, login: BehaviorSubject<boolean>,allowWrites=false;
  beforeEach(() => {
    login = new BehaviorSubject(false);allowWrites=false;
    TestBed.configureTestingModule({ imports: [PointsMallShippingOrders], providers: [provideHttpClient(),provideHttpClientTesting(),provideRouter([]),
      {provide:POINTS_MALL_WRITE_UI,useFactory:()=>allowWrites},{provide: AuthService,useValue: {loginStatus$: login.asObservable(),getUser: () => ({id:1})}}] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify({ignoreCancelled:true}));
  function page(capabilities = cap) {
    const f = TestBed.createComponent(PointsMallShippingOrders); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/shipping-capabilities')).flush(capabilities); f.detectChanges(); return f;
  }
  function load(f: ReturnType<typeof page>, value = order) {
    const c = f.componentInstance; c.changeOrderId('1'); c.load();
    const request = http.expectOne(r => r.url.endsWith('/admin/points/mall/orders/1'));
    expect(request.request.method).toBe('GET'); expect(request.request.withCredentials).toBe(true);
    request.flush(value); f.detectChanges(); return c;
  }
  it('converts Taipei bank time precisely and rejects invalid or future local dates', () => {
    const now = Date.parse('2026-11-13T00:00:00.000Z');
    expect(taipeiBankInstant('2026-11-13T08:00',now)).toBe('2026-11-13T00:00:00.000Z');
    for (const invalid of ['2026-11-13T08:01','2026-02-30T12:00','2026-11-13','bad']) expect(() => taipeiBankInstant(invalid,now)).toThrow();
  });
  it('rejects inconsistent order or lookup data instead of displaying a fabricated state', () => {
    expect(validateShippingOrder(order,'1')).toBe(order); expect(validateShippingOrder(paid,'1')).toBe(paid);
    for (const patch of [{orderId:'2'},{shippingFee:'0.00'},{version:'0'},{pointsSpent:1},{submissionEnabled:true},
      {shippingPaymentStatus:'paid'},{fulfillmentStatus:'shipped'},{refundReviewRequired:true},
      {receipt:{...paid.receipt!,amount:'80.00'}},{fulfillmentStatus:'cancelled'}])
      expect(() => validateShippingOrder({...order,...patch} as ShippingOrder,'1')).toThrow();
    expect(() => validateShippingLookup({status:'not_found',retryAllowed:true} as any,'ship')).toThrow();
    expect(() => validateShippingLookup({status:'committed',retryAllowed:false,result:{orderId:'1',version:'2',shippingPaymentStatus:'unpaid',fulfillmentStatus:'pending'}},'ship')).toThrow();
  });
  it('reviews only an exact unpaid fee draft and clears it on edit without submitting', () => {
    const f = page(), c = load(f);
    c.changeBank('2020-01-01T08:00'); c.changeReference(' 合成核款 '); c.reviewPayment(); f.detectChanges();
    expect(c.review()?.amount).toBe('60.00'); expect(c.review()?.expectedVersion).toBe('1');
    expect(c.review()?.bankReceivedAt).toBe('2020-01-01T00:00:00.000Z');
    expect(f.nativeElement.querySelector('section[aria-label="操作草稿確認"] button').disabled).toBe(true);
    c.changeReference('另一參考碼'); expect(c.review()).toBeNull();
    c.reviewShipment(); expect(c.review()).toBeNull();
    http.expectNone(r => r.method === 'POST');
  });
  it('binds a shipment draft to the paid order carrier and saved version', () => {
    const f = page(), c = load(f,paid);
    c.changeTracking(' SYNTHETIC-001 '); c.reviewShipment();
    expect(c.review()?.carrierCode).toBe('seven_eleven'); expect(c.review()?.expectedVersion).toBe('2');
    expect(c.review()?.trackingNumber).toBe('SYNTHETIC-001');
    c.changeTracking('<invalid>'); c.reviewShipment(); expect(c.review()).toBeNull();
    c.reviewPayment(); expect(c.review()).toBeNull(); http.expectNone(r => r.method === 'POST');
  });
  it('shows expired return and paid shipping review without claiming a refund or offering a terminal action', () => {
    const f = page(); load(f,{...paid,version:'3',fulfillmentStatus:'cancelled',refundReviewRequired:true,
      cancellation:{reason:'合成取消',restoredPoints:50,expiredPoints:150,cancelledAt:'2026-11-14T00:00:00.000Z'}});
    const text = f.nativeElement.textContent;
    expect(text).toContain('恢復可用 50 點'); expect(text).toContain('原批次已到期 150 點');
    expect(text).toContain('此畫面不代表已退款'); expect(text).not.toContain('核款資料草稿'); expect(text).not.toContain('配送資料草稿');
  });
  it('drops stale order responses and clears sensitive drafts on identity change', () => {
    const f = page(), c = f.componentInstance; c.changeOrderId('1'); c.load();
    const pending = http.expectOne(r => r.url.endsWith('/orders/1')); c.changeOrderId('2'); pending.flush(order);
    expect(c.order()).toBeNull(); c.changeOrderId('1'); c.load(); http.expectOne(r => r.url.endsWith('/orders/1')).flush(order);
    c.changeReference('合成私人參考碼'); c.changeBank('2020-01-01T08:00'); c.reviewPayment();
    login.next(true); expect(c.order()).toBeNull(); expect(c.reference()).toBe(''); expect(c.review()).toBeNull();
    c.load(); http.expectNone(r => r.url.endsWith('/orders/1')); expect(c.error()).toContain('登入身分已變更');
  });
  it('queries the original action/key once; not_found never triggers retry or mutation', () => {
    const f = page(), c = f.componentInstance; c.changeKey('synthetic-key-0001'); c.lookup();
    const first = http.expectOne(r => r.url.endsWith('/confirm_payment/by-request/synthetic-key-0001'));
    c.changeLookupAction('ship'); first.flush({status:'not_found',retryAllowed:false}); expect(c.lookupResult()).toBeNull();
    c.lookup(); http.expectOne(r => r.url.endsWith('/ship/by-request/synthetic-key-0001')).flush({status:'not_found',retryAllowed:false});
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('不代表操作已回滾');
    http.expectNone(r => r.method !== 'GET');
  });
  it('closed capabilities prevent order and original-key requests', () => {
    const f = page({...cap,readEnabled:false,lookupEnabled:false}), c = f.componentInstance;
    c.changeOrderId('1'); c.load(); c.changeKey('synthetic-key-0001'); c.lookup();
    expect(c.order()).toBeNull(); expect(c.lookupResult()).toBeNull(); http.expectNone(r => r.url.includes('/admin/points/mall/'));
  });
  function writable(value=order){allowWrites=true;const f=page({...cap,submissionEnabled:true}),c=load(f,value);return c;}
  it('approved payment submits the reviewed amount/version once and requires a fresh read',()=>{
    const c=writable();c.changeBank('2020-01-01T08:00');c.changeReference('合成參考');c.reviewPayment();c.submit();c.submit();
    const r=http.expectOne(r=>r.url.endsWith('/orders/1/confirm-payment'));expect(r.request.body).toEqual({expectedVersion:'1',amount:'60.00',bankReceivedAt:'2020-01-01T00:00:00.000Z',reference:'合成參考'});expect(r.request.headers.get('Idempotency-Key')).toBe(c.requestKey());
    r.flush({orderId:'1',version:'2',shippingPaymentStatus:'paid',fulfillmentStatus:'pending'});expect(c.order()).toBeNull();expect(c.notice()).toContain('操作已提交');c.submit();http.expectNone(r=>r.method==='POST');
  });
  it('unknown shipment freezes drafts and key; not_found never unlocks or resends',()=>{
    const c=writable(paid);c.changeTracking('SYNTHETIC-001');c.reviewShipment();c.submit();const key=c.requestKey();
    http.expectOne(r=>r.url.endsWith('/orders/1/ship')).flush({}, {status:503,statusText:'Unknown'});expect(c.unknown()).toBe(true);
    c.changeKey('different-key-0001');c.changeLookupAction('confirm_payment');c.changeOrderId('2');c.submit();expect(c.requestKey()).toBe(key);expect(c.lookupAction()).toBe('ship');expect(c.orderId()).toBe('1');http.expectNone(r=>r.method==='POST');
    c.lookup();http.expectOne(r=>r.url.endsWith('/ship/by-request/'+key)).flush({status:'not_found',retryAllowed:false});expect(c.unknown()).toBe(true);
    c.lookup();http.expectOne(r=>r.url.endsWith('/ship/by-request/'+key)).flush({status:'committed',retryAllowed:false,result:{orderId:'1',version:'3',shippingPaymentStatus:'paid',fulfillmentStatus:'shipped'}});expect(c.unknown()).toBe(false);expect(c.order()).toBeNull();
  });
  it('malformed acknowledgement is unknown and a different-order lookup cannot unlock it',()=>{
    const c=writable(paid);c.changeTracking('SYNTHETIC-002');c.reviewShipment();c.submit();const key=c.requestKey();http.expectOne(r=>r.url.endsWith('/orders/1/ship')).flush({orderId:'2',version:'3',shippingPaymentStatus:'paid',fulfillmentStatus:'shipped'});expect(c.unknown()).toBe(true);
    c.lookup();http.expectOne(r=>r.url.endsWith('/ship/by-request/'+key)).flush({status:'committed',retryAllowed:false,result:{orderId:'2',version:'3',shippingPaymentStatus:'paid',fulfillmentStatus:'shipped'}});expect(c.unknown()).toBe(true);expect(c.error()).toContain('回覆不符');
  });
});
