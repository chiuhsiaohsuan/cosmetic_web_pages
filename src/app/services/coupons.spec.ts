import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { couponTerms, zhe } from './coupons';
import { MemberCoupons } from '../member/coupons';
import { SkuQuote, validateReleasePricing } from '../catalog/sku-cart';
import { environment } from '../../enviroments/enviroment';

const api = environment.apiUrl;
const coupon = (over = {}) => ({
  id: '3', name: '生日禮', source: 'birthday', status: 'available', discountType: 'amount', amountOff: 200, percentOff: null, maxDiscount: null,
  minAmount: 1000, validFrom: '2026-12-01T00:00:00.000Z', validUntil: '2026-12-31T15:59:00.000Z', usedOrderId: null, ...over,
});
/** A release quote of one NT$1,000 line and NT$60 shipping, with the given coupon off it. */
function quote(couponCents: number, named: string | null): SkuQuote {
  const off = couponCents / 100, money = (n: number) => n.toFixed(2);
  return {
    pricing: { version: 'integer-ceiling-v2', discountBps: 0, itemsSubtotal: '1000.00', subtotal: money(1000 - off), shippingFee: '60.00', total: money(1060 - off),
      discountAmount: '0.00', roundingAdjustment: '0.00', exactDiscountedCentsNumerator: String(100000 * 10000), exactDiscountedCentsDenominator: '10000',
      ...(off ? { couponDiscount: money(off) } : {}) },
    ...(named !== null ? { coupon: { couponId: '7', memberCouponId: null, name: '聖誕', code: 'XMAS2026', discountType: 'amount', discount: named, shippingWaived: '0.00' } } : {}),
    lines: [{ skuId: '1', quantity: 1, regularPrice: '1000.00', memberPrice: null, unitPrice: '1000.00', subtotal: '1000.00' } as never],
    regularSubtotal: '1000.00', subtotal: money(1000 - off), shippingFee: '60.00', total: money(1060 - off), quoteToken: null, requiresConfirmation: false,
    priceOrPolicyChanged: false, blockers: [], checkoutAllowed: false, stockReserved: false, expiresInSeconds: 600, purpose: 'quote_only',
  } as SkuQuote;
}

describe('優惠券', () => {
  it('says what a coupon gives the way Taiwanese shops do', () => {
    expect(zhe(15)).toBe('85 折');
    expect(zhe(10)).toBe('9 折');
    expect(couponTerms({ discountType: 'amount', amountOff: 100, percentOff: null, maxDiscount: null, minAmount: 1000 })).toBe('折 NT$100・滿 NT$1,000 可用');
    expect(couponTerms({ discountType: 'percent', amountOff: null, percentOff: 12, maxDiscount: 300, minAmount: null })).toBe('88 折（最多折 NT$300）');
    expect(couponTerms({ discountType: 'free_shipping', amountOff: null, percentOff: null, maxDiscount: null, minAmount: null })).toBe('免運費');
  });

  it('checkout accepts a quote only when the coupon line and the totals agree', () => {
    expect(() => validateReleasePricing(quote(0, null))).not.toThrow();
    expect(() => validateReleasePricing(quote(15000, '150.00'))).not.toThrow();
    expect(() => validateReleasePricing(quote(15000, null))).toThrow('優惠券金額無法驗證');
    expect(() => validateReleasePricing(quote(15000, '100.00'))).toThrow('優惠券金額無法驗證');
    const forged = quote(15000, '150.00');
    forged.pricing!.total = '1060.00';
    forged.total = '1060.00';
    expect(() => validateReleasePricing(forged)).toThrow('報價進位結果無法驗證');
  });

  describe('我的優惠券', () => {
    let http: HttpTestingController;
    beforeEach(() => {
      TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
      http = TestBed.inject(HttpTestingController);
    });
    afterEach(() => http.verify());

    it('lists usable coupons with their value and expiry, then the used and expired ones', () => {
      const f = TestBed.createComponent(MemberCoupons);
      f.detectChanges();
      http.expectOne(`${api}/member/coupons`).flush({
        available: [coupon(), coupon({ id: '4', name: '首購禮', source: 'first_order', discountType: 'percent', amountOff: null, percentOff: 10, minAmount: null })],
        others: [coupon({ id: '1', name: '舊券', status: 'used', usedOrderId: '88' }), coupon({ id: '2', name: '過期券', status: 'expired' })],
      });
      f.detectChanges();
      const el: HTMLElement = f.nativeElement;
      const cards = el.querySelectorAll('.coupon');
      expect(cards.length).toBe(2);
      expect(cards[0].querySelector('.coupon-value')!.textContent!.trim()).toBe('NT$200');
      expect(cards[0].textContent).toContain('生日券');
      expect(cards[0].textContent).toContain('折 NT$200・滿 NT$1,000 可用');
      expect(cards[0].textContent).toContain('使用期限至 2026/12/31 23:59');
      expect(cards[1].querySelector('.coupon-value')!.textContent!.trim()).toBe('9 折');
      expect(cards[1].textContent).toContain('限第一筆訂單');
      const past = el.querySelectorAll('.past-list li');
      expect(past[0].textContent).toContain('已使用');
      expect(past[0].querySelector('a')!.getAttribute('href')).toBe('/orders?orderId=88');
      expect(past[1].textContent).toContain('已過期');
    });

    it('新增優惠碼: a typed code is checked, sent upper-cased, and the list reloads; the server message is shown when refused', () => {
      const f = TestBed.createComponent(MemberCoupons), c = f.componentInstance;
      f.detectChanges();
      http.expectOne(`${api}/member/coupons`).flush({ available: [], others: [] });
      c.code = 'x!'; c.claim();
      expect(c.claimError()).toContain('4～20');
      http.expectNone(`${api}/member/coupons/claim`);
      c.code = ' xmas2026 '; c.claim();
      const req = http.expectOne(`${api}/member/coupons/claim`);
      expect(req.request.body).toEqual({ code: 'XMAS2026' });
      req.flush({ name: '聖誕折 100', discountType: 'amount', amountOff: 100, percentOff: null, maxDiscount: null, minAmount: null, validUntil: '2027-01-01T00:00:00.000Z' });
      expect(c.claimed()).toContain('聖誕折 100');
      expect(c.code).toBe('');
      http.expectOne(`${api}/member/coupons`).flush({ available: [], others: [] });
      c.code = 'XMAS2026'; c.claim();
      http.expectOne(`${api}/member/coupons/claim`).flush({ message: '這個優惠代碼已在您的優惠券中' }, { status: 409, statusText: 'Conflict' });
      expect(c.claimError()).toBe('這個優惠代碼已在您的優惠券中');
    });
    it('says so when there is no coupon, and offers a retry when loading fails', () => {
      const f = TestBed.createComponent(MemberCoupons);
      f.detectChanges();
      http.expectOne(`${api}/member/coupons`).flush({ message: 'x' }, { status: 503, statusText: 'Unavailable' });
      f.detectChanges();
      expect(f.nativeElement.querySelector('[role=alert]').textContent).toContain('優惠券暫時無法載入');
      f.nativeElement.querySelector('button').click();
      http.expectOne(`${api}/member/coupons`).flush({ available: [], others: [] });
      f.detectChanges();
      expect(f.nativeElement.textContent).toContain('目前沒有可使用的優惠券。');
    });
  });
});
