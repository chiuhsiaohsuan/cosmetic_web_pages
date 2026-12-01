import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { RedemptionCheckout, RedemptionHistoryPage, RedemptionResultPage } from './redemption';
import { POINTS_MALL_SHIPPING_UI } from '../services/points-mall-shipping';
const address = { id: '1', recipientName: '合成會員', phone: '0912345678', county: '臺北市', district: '中正區', postalCode: '100', detail: '測試路123號', dataVersion: 'test' };
const item = { productId: '7', name: '合成兌換禮盒', pointsCost: 60, perOrderLimit: 3, inStock: true, shipping: { mode: 'free' }, eligibility: { canRedeem: false, reason: 'REDEMPTION_NOT_OPEN' } };
const quote = { productId: '7', productName: item.name, quantity: 1, pointsEach: 60, pointsRequired: 60, available: 120, estimatedRemaining: 60, address, shipping: { mode: 'free', fee: 0, paymentStatus: 'not_required' }, blockers: [], submissionEnabled: false };
describe('P3 redemption UI (all HTTP mocked; no submission adapter)', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [RedemptionCheckout, RedemptionHistoryPage, RedemptionResultPage], providers: [{provide:POINTS_MALL_SHIPPING_UI,useValue:true},provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ productId: '7' }), queryParamMap: convertToParamMap({}) } } }] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('routes only explicitly marked new shipping orders to the new detail flow', () => {

    const f=TestBed.createComponent(RedemptionHistoryPage);f.detectChanges();
    http.expectOne(r=>r.url.endsWith('/redemptions')).flush({items:[
      {orderId:10,fulfillmentFlow:'shipping_bank_v1',productName:'新配送',quantity:1,pointsSpent:100,shippingFee:60,shippingPaymentStatus:'unpaid',orderStatus:'已成立'},
      {orderId:11,fulfillmentFlow:'legacy',productName:'舊紀錄',quantity:1,pointsSpent:100,shippingFee:0,shippingPaymentStatus:'not_required',orderStatus:'已成立'},
    ],nextCursor:null});f.detectChanges();
    const sections=f.nativeElement.querySelectorAll('section');
    expect(sections[0].querySelector('a').getAttribute('href')).toBe('/member/points/mall/orders/10');
    expect(sections[1].querySelector('a').getAttribute('href')).toContain('/member/points/redemptions/result?orderId=11');
  });
  const checkout = () => {
    const f = TestBed.createComponent(RedemptionCheckout); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/items/7')).flush({ item, member: { status: 'ok', available: 120, debt: 0 } });
    http.expectOne(r => r.url.endsWith('/member/addresses')).flush([address]); f.detectChanges(); return f;
  };
  it('shows points/remaining and owned address, quote is readonly and final submission always disabled', () => {
    const f = checkout(), c = f.componentInstance; c.changeQuantity(2); c.changeAddress('1'); f.detectChanges();
    expect(c.required()).toBe(120); expect(c.remaining()).toBe(0);
    c.review(); const req = http.expectOne(r => r.url.endsWith('/redemptions/quote'));
    expect(req.request.body).toEqual({ productId: '7', quantity: 2, addressId: '1' }); expect(req.request.withCredentials).toBe(true);
    req.flush({ ...quote, quantity: 2, pointsRequired: 120, estimatedRemaining: 0, submissionEnabled: true }); f.detectChanges();
    const button = Array.from(f.nativeElement.querySelectorAll('button')).find((b: any) => b.textContent.includes('確認兌換')) as HTMLButtonElement;
    expect(button.disabled).toBe(true); button.click(); http.expectNone(r => r.url.endsWith('/redemptions'));
    expect(f.nativeElement.textContent).toContain('此確認內容不是訂單'); expect(f.nativeElement.textContent).toContain('無須現金付款');
  });
  it('prevents invalid quantities and warns on insufficient points without fake success', () => {
    const f = checkout(), c = f.componentInstance; c.changeAddress('1');
    for (const n of [0, -1, 1.5, 4]) { c.changeQuantity(n); c.review(); expect(c.canReview()).toBe(false); }
    http.expectNone(r => r.url.includes('/quote'));
    c.changeQuantity(3); f.detectChanges(); expect(c.insufficient()).toBe(true); expect(f.nativeElement.textContent).toContain('可使用點數不足');
  });
  it('discards stale quote when address or quantity changes during the request', () => {
    const f = checkout(), c = f.componentInstance; c.changeAddress('1'); c.review(); const req = http.expectOne(r => r.url.includes('/quote'));
    c.changeQuantity(2); req.flush(quote); expect(c.quote()).toBeNull(); expect(c.busy()).toBe(false);
  });
  it('shows policy and ownership errors and never treats rejected requests as orders', () => {
    const f = checkout(), c = f.componentInstance; c.changeAddress('1'); c.review();
    http.expectOne(r => r.url.includes('/quote')).flush({ code: 'REDEMPTION_ADDRESS_NOT_FOUND' }, { status: 404, statusText: 'not found' });
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('不屬於您'); expect(c.quote()).toBeNull();
    c.review(); http.expectOne(r => r.url.includes('/quote')).flush({ ...quote, blockers: ['SHIPPING_POLICY_UNDECIDED'], shipping: { mode: 'fixed', fee: 60, paymentStatus: null } });
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('運費付款規則尚未確定');
  });
  it('blocked address service cannot silently become an empty/default address', () => {
    const f = TestBed.createComponent(RedemptionCheckout); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/items/7')).flush({ item, member: { status: 'ok', available: 120 } });
    http.expectOne(r => r.url.endsWith('/member/addresses')).flush({}, { status: 503, statusText: 'disabled' });
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('不能以空白地址建立訂單'); expect(f.componentInstance.canReview()).toBe(false);
  });
  it('unknown commit lookup never creates an order or automatically retries after not_found', () => {
    const f = TestBed.createComponent(RedemptionResultPage); f.detectChanges(); f.componentInstance.key.set('test-redemption-key-001'); f.componentInstance.resolve();
    expect(f.componentInstance.busy()).toBe(true); f.componentInstance.changeKey('different-key-0000001'); expect(f.componentInstance.key()).toBe('test-redemption-key-001');
    const req = http.expectOne(r => r.url.includes('/by-request/')); expect(req.request.method).toBe('GET'); req.flush({ status: 'not_found', retryAllowed: false });
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('仍不可判定原操作一定失敗'); expect(f.componentInstance.order()).toBeNull();
    http.expectNone(r => r.method !== 'GET');
  });
  it('committed lookup renders only the actual owner-scoped order detail, not a fabricated receipt', () => {
    const f = TestBed.createComponent(RedemptionResultPage); f.detectChanges(); f.componentInstance.key.set('test-redemption-key-001'); f.componentInstance.resolve();
    http.expectOne(r => r.url.includes('/by-request/')).flush({ status: 'committed', result: { orderId: 101 } });
    http.expectOne(r => r.url.endsWith('/orders/101')).flush({ id: 101, payment_method: 'points', redemption: { product_name_snapshot: '原始快照', points_each: 60, quantity: 1, points_spent: 60, debit_txn_id: '999', shipping_fee: 0, shipping_payment_status: 'not_required' }, items: [], shipments: [] });
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('已查得兌換訂單 #101'); expect(f.nativeElement.textContent).toContain('原始快照');
  });
  it('history errors remain distinct from a genuine empty history', () => {
    const f = TestBed.createComponent(RedemptionHistoryPage); f.detectChanges();
    http.expectOne(r => r.url.endsWith('/redemptions')).flush({}, { status: 503, statusText: 'disabled' });
    f.detectChanges(); expect(f.nativeElement.textContent).toContain('不代表沒有訂單'); expect(f.nativeElement.textContent).not.toContain('目前沒有已提交的兌換訂單');
  });
});
