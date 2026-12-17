import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ProductLd, productData } from './product-ld';
import { PublicFamily, PublicSku } from './catalog-api';
import { RestockNotify } from './restock-notify';
import { CartService } from '../services/cart';
import { environment } from '../../enviroments/enviroment';

const sku = (over: Partial<PublicSku> = {}): PublicSku => ({
  skuId: '11', code: 'ROSE-30', label: '30ml', options: null, regularPrice: '1200.00', memberPrice: '1080.00', imageUrl: null,
  status: 'active', availability: 'available', maxQuantity: 5, skuVersion: '1', stockVersion: '1', checkoutAllowed: false, ...over,
});
const family = (skus: PublicSku[]): PublicFamily => ({
  familyId: '3', name: '玫瑰保濕精華液', description: '  保濕\n精華  ', slug: 'rose', division: 'beauty', group: { id: '1', name: '保養' },
  category: { id: '2', name: '精華液' }, productKind: 'fixed_physical', version: '1', imageUrl: '/api/v2/catalog/assets/5',
  mediaUrls: ['/api/v2/catalog/assets/5', '/api/v2/catalog/assets/6'], variantCount: skus.length, labels: [],
  priceSummary: { kind: 'single', basisSkuId: null, paired: false, regular: null, member: null }, availability: 'available', checkoutAllowed: false, skus,
});
const image = (u: string | null) => 'https://api.example.test' + u;

describe('商品結構化資料', () => {
  afterEach(() => document.getElementById('product-ld')?.remove());

  it('one option: an Offer with the guest price in TWD and its stock', () => {
    const d = productData(family([sku()]), image);
    expect(d['url']).toBe('https://chengyi-group.com.tw/products/family/3');
    expect(d['image']).toEqual(['https://api.example.test/api/v2/catalog/assets/5', 'https://api.example.test/api/v2/catalog/assets/6']);
    expect(d['description']).toBe('保濕 精華');
    expect(d['sku']).toBe('ROSE-30');
    expect(d['offers']).toEqual({ '@type': 'Offer', sku: 'ROSE-30', name: '30ml', price: 1200, priceCurrency: 'TWD',
      availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition', url: 'https://chengyi-group.com.tw/products/family/3' });
  });

  it('several options: an AggregateOffer; a promotion for everyone lowers the price, a members-only one does not', () => {
    const promo = (price: string, membersOnly: boolean) => ({ promotionId: '1', name: 'x', badgeText: 'x', endsAt: '', membersOnly, price, percentOff: 10 });
    const d = productData(family([
      sku({ promotion: { all: promo('990.00', false), members: promo('990.00', false) } }),
      sku({ skuId: '12', code: 'ROSE-50', label: '50ml', regularPrice: '1800.00', availability: 'sold_out', promotion: { all: null, members: promo('1500.00', true) } }),
    ]), image);
    const o = d['offers'] as { lowPrice: number; highPrice: number; offerCount: number; offers: { price: number; availability: string; url: string }[] };
    expect([o.lowPrice, o.highPrice, o.offerCount]).toEqual([990, 1800, 2]);
    expect(o.offers[1].availability).toBe('https://schema.org/OutOfStock');
    expect(o.offers[1].url).toBe('https://chengyi-group.com.tw/products/family/3?sku=12');
    expect(d['sku']).toBeUndefined();
  });

  it('the product and its rating share one script element, removed when both are cleared', () => {
    const ld = TestBed.inject(ProductLd);
    ld.setProduct(productData(family([sku()]), image));
    ld.setRating('玫瑰保濕精華液', { average: 4.5, count: 2 });
    expect(document.querySelectorAll('#product-ld').length).toBe(1);
    const data = JSON.parse(document.getElementById('product-ld')!.textContent!);
    expect(data['@type']).toBe('Product');
    expect(data.offers.price).toBe(1200);
    expect(data.aggregateRating.reviewCount).toBe(2);
    ld.setProduct(null);
    expect(JSON.parse(document.getElementById('product-ld')!.textContent!).offers).toBeUndefined();
    ld.setRating('', null);
    expect(document.getElementById('product-ld')).toBeNull();
  });
});

describe('到貨通知', () => {
  const base = environment.apiUrl + '/v2/restock';
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('a guest sees a login link and nothing is asked of the server', () => {
    const f = TestBed.createComponent(RestockNotify);
    f.componentRef.setInput('skuId', '11'); f.detectChanges();
    expect(f.nativeElement.querySelector('a.restock-login')?.textContent).toContain('登入後可登記到貨通知');
  });

  it('a member asks, sees it registered, and can cancel', () => {
    TestBed.inject(CartService).isMember.set(true);
    const f = TestBed.createComponent(RestockNotify);
    f.componentRef.setInput('skuId', '11'); f.detectChanges();
    http.expectOne(base).flush({ skuIds: [] });
    f.detectChanges();
    const btn = f.nativeElement.querySelector('.restock-btn') as HTMLButtonElement;
    expect(btn.textContent).toContain('到貨通知我');
    btn.click();
    const put = http.expectOne(`${base}/11`);
    expect(put.request.method).toBe('PUT');
    put.flush({ skuId: '11', subscribed: true });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.restock-done')?.textContent).toContain('已登記到貨通知');
    (f.nativeElement.querySelector('.restock-cancel') as HTMLButtonElement).click();
    const del = http.expectOne(`${base}/11`);
    expect(del.request.method).toBe('DELETE');
    del.flush({ skuId: '11', subscribed: false });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.restock-btn')).not.toBeNull();
  });

  it('shows the server\'s reason when asking fails', () => {
    TestBed.inject(CartService).isMember.set(true);
    const f = TestBed.createComponent(RestockNotify);
    f.componentRef.setInput('skuId', '11'); f.detectChanges();
    http.expectOne(base).flush({ skuIds: [] });
    f.detectChanges();
    (f.nativeElement.querySelector('.restock-btn') as HTMLButtonElement).click();
    http.expectOne(`${base}/11`).flush({ code: 'RESTOCK_IN_STOCK', message: '這個規格目前有現貨，可以直接購買' }, { status: 409, statusText: 'Conflict' });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.restock-error')?.textContent).toContain('目前有現貨');
  });
});
