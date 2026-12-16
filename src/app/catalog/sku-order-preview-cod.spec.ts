import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SkuOrderPreview } from './sku-order-preview';
import { SkuCartStore } from './sku-cart';
import { BUSINESS_DEMO } from '../shared/business-divisions';
import { MallCartStore } from '../points-mall/mall-cart';
import { ServiceCartStore } from '../commerce/service-cart';

// 超商取貨付款 (後台 › 付款方式): offered only for a 綠界 C2C pickup store, a goods-only cart and at most NT$ 20,000.
describe('checkout: 超商取貨付款 and the 銀行轉帳 switch', () => {
  let http: HttpTestingController, cart: any, c: SkuOrderPreview, fixture: any;
  const services = { items: signal<unknown[]>([]), total: () => 0 };
  const mall = { items: signal<unknown[]>([]) };
  beforeEach(() => {
    services.items.set([]); mall.items.set([]);
    cart = {
      identityEpoch: signal(0), orderPending: signal(false), coupon: signal<unknown>(null), orderMemory: null,
      quote: signal({ quoteToken: 'opaque', requiresConfirmation: false, total: '1580.00', lines: [{ skuId: '901', quantity: 1 }] }),
      deliveryOptions: signal([
        { code: 'seven', label: '7-11', fee: '60.00', destination: 'store', ecpay: 'UNIMARTC2C' },
        { code: 'post', label: '郵局', fee: '80.00', destination: 'address', ecpay: 'POST' },
        { code: 'hand', label: '全家（人工）', fee: '60.00', destination: 'store' },
      ]),
    };
    TestBed.configureTestingModule({
      imports: [SkuOrderPreview],
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: SkuCartStore, useValue: cart },
        { provide: BUSINESS_DEMO, useValue: false },
        { provide: ServiceCartStore, useValue: services },
        { provide: MallCartStore, useValue: mall },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  function open(cap: Record<string, unknown>, methods: object = { enabled: false, methods: [], bankTransfer: true }, delivery = 'seven', eligibility: object = { blocked: false }) {
    fixture = TestBed.createComponent(SkuOrderPreview);
    c = fixture.componentInstance;
    fixture.componentRef.setInput('deliveryCode', delivery);
    fixture.detectChanges();
    http.match((r) => r.url.endsWith('/ecpay/methods')).forEach((r) => r.flush(methods));
    http.expectOne((r) => r.url.endsWith('/orders/capabilities'))
      .flush({ checkoutEnabled: true, serviceCheckoutEnabled: false, paymentMethods: ['bank_transfer', 'cash_on_delivery'], bankTransfer: true, codMax: 20000, ...cap });
    http.match((r) => r.url.endsWith('/orders/cod-eligibility')).forEach((r) => r.flush(eligibility));
    fixture.detectChanges();
  }

  it('棄單控管: a member with returned parcels is not offered 超商取貨付款 and sees why', () => {
    open({}, undefined, 'seven', { blocked: true, reason: '您有多筆訂單逾期未取件，目前無法使用' });
    expect(values()).toEqual(['bank_transfer']);
    expect(fixture.nativeElement.textContent).toContain('超商取貨付款：您有多筆訂單逾期未取件，目前無法使用');
  });
  const values = () => c.options().map((o) => o.value);

  it('offers 超商取貨付款 after the other methods for a 綠界 pickup store', async () => {
    open({});
    await fixture.whenStable();
    expect(values()).toEqual(['bank_transfer', 'cash_on_delivery']);
    expect(c.options()[1].label).toBe('超商取貨付款');
    c.paymentMethod = 'cash_on_delivery'; c.picked = true; fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('取件時在超商門市付款');
  });

  it('ways to pay are option cards with a short note; choosing one is remembered', async () => {
    open({});
    await fixture.whenStable();
    const cards = () => [...fixture.nativeElement.querySelectorAll('.pay-option')] as HTMLElement[];
    expect(cards().map((x) => x.textContent!.replace(/\s+/g, ''))).toEqual(['銀行轉帳下單後匯款並回報，確認收款後出貨', '超商取貨付款取件時在超商門市付款']);
    expect(fixture.nativeElement.querySelector('fieldset.pay-options legend').textContent).toBe('付款方式');
    expect(cards()[0].classList).toContain('on');
    (cards()[1].querySelector('input') as HTMLInputElement).click();
    fixture.detectChanges();
    expect(c.paymentMethod).toBe('cash_on_delivery');
    expect(c.picked).toBe(true);
    expect(cards()[1].classList).toContain('on');
    expect((cards()[1].querySelector('input') as HTMLInputElement).checked).toBe(true);
  });

  it('not for home delivery, a store shipped by hand, treatments or points items in the cart, or over NT$ 20,000', () => {
    open({}, undefined, 'post');
    expect(values()).toEqual(['bank_transfer']);
    expect(c.codReason()).toContain('只能搭配超商取貨');
    fixture.componentRef.setInput('deliveryCode', 'hand');
    expect(c.codReason()).toContain('只能搭配超商取貨');
    fixture.componentRef.setInput('deliveryCode', 'seven');
    expect(c.codReason()).toBe('');
    services.items.set([{}]);
    expect(c.codReason()).toContain('療程或兌換商品');
    services.items.set([]); mall.items.set([{}]);
    expect(c.codReason()).toContain('療程或兌換商品');
    mall.items.set([]);
    cart.quote.set({ ...cart.quote(), total: '20001.00' });
    expect(c.codReason()).toContain('20,000');
  });

  it('not offered at all while switched off (no hint either)', () => {
    open({ paymentMethods: ['bank_transfer'] });
    expect(values()).toEqual(['bank_transfer']);
    expect(c.codReason()).toBe('');
  });

  it('銀行轉帳 switched off: hidden, and the first online method becomes the choice', async () => {
    open({ bankTransfer: false }, { enabled: true, methods: [{ code: 'Credit', name: '信用卡' }], bankTransfer: false });
    await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['ecpay:Credit', 'cash_on_delivery']);
    expect(c.paymentMethod).toBe('ecpay:Credit');
    expect(c.methodAllowed()).toBe(true);
  });
});
