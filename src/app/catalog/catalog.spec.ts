import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { Location } from '@angular/common';
import { CatalogApi, PublicFamily, validateFamily, displayPrice } from './catalog-api';
import { CatalogEntry, CatalogDetailEntry } from './catalog-entry';
import { FamilyDetail } from './family-detail';
import { FamilyCatalog } from './family-catalog';
import { CartService } from '../services/cart';
import { BUSINESS_DEMO } from '../shared/business-divisions';
function family(): PublicFamily {
  return {
    familyId: '9007199254743001',
    name: '合成精華',
    description: 'Test only',
    slug: 'synthetic',
    division: 'beauty',
    group: { id: '1', name: '保養' },
    category: { id: '1', name: '精華' },
    productKind: 'fixed_physical',
    version: '1',
    imageUrl: '/api/v2/catalog/assets/101',
    mediaUrls: [],
    variantCount: 2,
    labels: ['30ml', '200ml'],
    priceSummary: {
      kind: 'from',
      basisSkuId: '901',
      paired: true,
      regular: { min: '1200.00', max: '4800.00', from: true },
      member: { min: '1080.00', max: '4320.00', from: true },
    },
    availability: 'available',
    checkoutAllowed: false,
    skus: [
      {
        skuId: '901',
        code: 'SYN-30',
        label: '30ml',
        options: {},
        regularPrice: '1200.00',
        memberPrice: '1080.00',
        imageUrl: '/api/v2/catalog/assets/101',
        status: 'active',
        availability: 'available',
        maxQuantity: 8,
        skuVersion: '1',
        stockVersion: '0',
        checkoutAllowed: false,
      },
      {
        skuId: '902',
        code: 'SYN-200',
        label: '200ml',
        options: {},
        regularPrice: '4800.00',
        memberPrice: '4320.00',
        imageUrl: '/api/v2/catalog/assets/102',
        status: 'active',
        availability: 'available',
        maxQuantity: 3,
        skuVersion: '1',
        stockVersion: '0',
        checkoutAllowed: false,
      },
    ],
  };
}
describe('D2-B public DTO and API', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }),
  );
  afterEach(() => TestBed.inject(HttpTestingController).verify());
  it('keeps family BIGINT strings and uses server price summaries', () => {
    const f = validateFamily(family());
    expect(f.familyId).toBe('9007199254743001');
    expect(displayPrice(f)?.basisId).toBe('901');
    expect(displayPrice(f)?.regularFrom).toBe(true);
  });
  it('accepts 行銷活動 offers below the regular price and refuses anything else', () => {
    const offer = { promotionId: '3', name: '全館 9 折', badgeText: '', endsAt: '2026-12-31T15:59:00.000Z', membersOnly: false, price: '1080.00', percentOff: 10 };
    const ok = family();
    ok.skus[0].promotion = { all: offer, members: { ...offer, membersOnly: true, price: '900.00', percentOff: 25 } };
    expect(validateFamily(ok).skus[0].promotion?.members?.price).toBe('900.00');
    for (const bad of [
      { all: { ...offer, price: ok.skus[0].regularPrice }, members: null }, // not below the regular price
      { all: { ...offer, membersOnly: true }, members: null }, // 會員限定 offered to everyone
      { all: { ...offer, price: '1080.50' }, members: null }, // not a whole NT$
      { all: { ...offer, promotionId: 'x' }, members: null },
    ]) {
      const f = family();
      f.skus[0].promotion = bad as never;
      expect(() => validateFamily(f)).toThrow();
    }
  });
  it('supports crossed ranges without inventing a price pair', () => {
    const f = family();
    f.skus[1].memberPrice = '900.00';
    f.priceSummary = {
      ...f.priceSummary,
      kind: 'range',
      basisSkuId: null,
      paired: false,
      member: { min: '900.00', max: '1080.00', from: false },
    };
    expect(displayPrice(validateFamily(f))?.range).toBe(true);
    f.priceSummary.paired = true;
    f.priceSummary.basisSkuId = '901';
    expect(() => validateFamily(f)).toThrow();
  });
  it('rejects unsafe IDs, fractional prices, duplicate SKUs and accidental checkout permission', () => {
    for (const edit of [
      (f: PublicFamily) => (f.familyId = 9007199254743001 as any),
      (f: PublicFamily) => (f.skus[0].regularPrice = '1200.50'),
      (f: PublicFamily) => (f.skus[1].skuId = '901'),
      (f: PublicFamily) => (f.checkoutAllowed = true as any),
    ]) {
      const f = family();
      edit(f);
      expect(() => validateFamily(f)).toThrow();
    }
  });
  it('sold-out summaries have no fake zero prices', () => {
    const f = family();
    f.availability = 'sold_out';
    f.skus.forEach((s) => {
      s.availability = 'sold_out';
      s.maxQuantity = 0;
    });
    f.priceSummary = {
      kind: 'unavailable',
      basisSkuId: null,
      paired: false,
      regular: null,
      member: null,
    };
    expect(displayPrice(validateFamily(f))?.available).toBe(false);
  });
  it('cannot convert stored paths, remote URLs or data URLs to public SKU images', () => {
    const api = TestBed.inject(CatalogApi);
    for (const value of [
      'products/private.png',
      '/uploads/demo-701.svg',
      'https://evil.invalid/x.png',
      'data:image/png;base64,x',
    ])
      expect(api.image(value)).toBe('/catalog-placeholder.svg');
    expect(api.image('/api/v2/catalog/assets/101')).toContain('/api/v2/catalog/assets/101');
  });
  it('only the isolated build injection allows fixed synthetic image assets', () => {
    TestBed.overrideProvider(BUSINESS_DEMO, { useValue: true });
    expect(TestBed.inject(CatalogApi).image('/uploads/demo-serum-30.svg')).toBe(
      '/uploads/demo-serum-30.svg',
    );
    expect(TestBed.inject(CatalogApi).image('/uploads/../private.png')).toBe(
      '/catalog-placeholder.svg',
    );
  });
  it('capability is server-controlled and always denies checkout', () => {
    let source = '';
    TestBed.inject(CatalogApi)
      .capabilities()
      .subscribe((c) => (source = c.source));
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/v2/catalog/capabilities'))
      .flush({ source: 'legacy', readEnabled: false, checkoutAllowed: false });
    expect(source).toBe('legacy');
  });
  it('an absent old server capability route can retain legacy behavior', () => {
    let source = '';
    TestBed.inject(CatalogApi)
      .capabilities()
      .subscribe((c) => (source = c.source));
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/capabilities'))
      .flush({}, { status: 404, statusText: 'Not Found' });
    expect(source).toBe('legacy');
  });
  it('a capability server error is not silently downgraded to legacy', () => {
    let error = false;
    TestBed.inject(CatalogApi)
      .capabilities()
      .subscribe({ error: () => (error = true) });
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/capabilities'))
      .flush({}, { status: 500, statusText: 'Error' });
    expect(error).toBe(true);
  });
  it('sends search, division, sort and cursor to the server without frontend grouping', () => {
    let count = '';
    TestBed.inject(CatalogApi)
      .list({ q: '精華', division: 'beauty', sort: 'price-asc', cursor: 'opaque' })
      .subscribe((p) => (count = p.total));
    const req = TestBed.inject(HttpTestingController).expectOne((r) =>
      r.url.endsWith('/catalog/families'),
    );
    expect(req.request.params.get('cursor')).toBe('opaque');
    expect(req.request.params.get('division')).toBe('beauty');
    req.flush({ items: [family()], total: '1', nextCursor: null, checkoutAllowed: false });
    expect(count).toBe('1');
  });
  it('invalid taxonomy responses become a handled API error', () => {
    let error = false;
    TestBed.inject(CatalogApi)
      .divisions()
      .subscribe({ error: () => (error = true) });
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/business-divisions'))
      .flush({
        items: [{ divisionId: 9007199254743001, code: 'beauty', name: 'Bad', groups: [] }],
      });
    expect(error).toBe(true);
  });
});
describe('D2-B route source and SKU selection', () => {
  const params = new BehaviorSubject(convertToParamMap({ familyId: '9007199254743001' })),
    query = new BehaviorSubject(convertToParamMap({}));
  let api: any, router: any, cart: any;
  beforeEach(() => {
    params.next(convertToParamMap({ familyId: '9007199254743001' }));
    query.next(convertToParamMap({}));
    api = {
      capabilities: vi.fn(() => of({ source: 'v2', readEnabled: true, checkoutAllowed: false })),
      family: vi.fn(() => of(family())),
      legacySku: vi.fn(() => of({ source: 'legacy', skuId: '701' })),
      list: vi.fn(() =>
        of({ items: [family()], total: '1', nextCursor: 'opaque', checkoutAllowed: false }),
      ),
      divisions: vi.fn(() => of({ items: [] })),
      image: vi.fn(() => '/catalog-placeholder.svg'),
    };
    router = { navigate: vi.fn(() => Promise.resolve(true)) };
    // A signed-in member: unit prices are member prices.
    cart = { unitPrice: (p: any) => p?.member_price ?? p?.price ?? 0, isMember: () => true, addToCart: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: CatalogApi, useValue: api },
        { provide: Router, useValue: router },
        { provide: CartService, useValue: cart },
        { provide: Location, useValue: { back: vi.fn() } },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: params,
            queryParamMap: query,
            snapshot: {
              data: { division: 'beauty' },
              paramMap: convertToParamMap({ familyId: '9007199254743001' }),
            },
          },
        },
      ],
    });
  });
  it('unapproved capabilities keep the old source; errors show an error state', () => {
    api.capabilities.mockReturnValue(of({ source: 'legacy' }));
    const a = TestBed.runInInjectionContext(() => new CatalogEntry());
    expect(a.source()).toBe('legacy');
    api.capabilities.mockReturnValue(throwError(() => Error('offline')));
    const b = TestBed.runInInjectionContext(() => new CatalogEntry());
    expect(b.source()).toBe('error');
  });
  it('a direct family URL is closed when the server has not approved the source', () => {
    api.capabilities.mockReturnValue(of({ source: 'legacy' }));
    expect(TestBed.runInInjectionContext(() => new CatalogDetailEntry()).source()).toBe('closed');
  });
  it('SKU switch updates price/image and clamps quantity without touching cart', () => {
    const c = TestBed.runInInjectionContext(() => new FamilyDetail());
    expect(c.selected()?.skuId).toBe('901');
    c.quantity.set(8);
    query.next(convertToParamMap({ sku: '902' }));
    expect(c.selected()?.regularPrice).toBe('4800.00');
    expect(c.selected()?.imageUrl).toBe('/api/v2/catalog/assets/102');
    expect(c.quantity()).toBe(3);
    expect(c.subtotal()).toBe(12960);
    expect(cart.addToCart).not.toHaveBeenCalled();
  });
  it('sold-out SKU has zero selectable quantity and remains read-only', () => {
    const f = family();
    f.skus[1].availability = 'sold_out';
    f.skus[1].maxQuantity = 0;
    api.family.mockReturnValue(of(f));
    query.next(convertToParamMap({ sku: '902' }));
    const c = TestBed.runInInjectionContext(() => new FamilyDetail());
    expect(c.quantity()).toBe(0);
    c.adjust(1);
    expect(c.quantity()).toBe(0);
  });
  it('foreign selected SKU is an error instead of changing to an arbitrary capacity', () => {
    query.next(convertToParamMap({ sku: '999' }));
    const c = TestBed.runInInjectionContext(() => new FamilyDetail());
    expect(c.error()).toContain('不屬於');
    expect(c.selected()).toBe(null);
  });
  it('old SKU URL only falls back when server explicitly says legacy', () => {
    params.next(convertToParamMap({ id: '701' }));
    const c = TestBed.runInInjectionContext(() => new FamilyDetail());
    expect(c.legacy()).toBe(true);
    expect(api.legacySku).toHaveBeenCalledWith('701');
  });
  it('the division heading uses the name, eyebrow and intro set in 後台 › 商品分類', () => {
    const c0 = TestBed.runInInjectionContext(() => new FamilyCatalog());
    expect(c0.heading()).toEqual({ eyebrow: 'BEAUTY & CARE', name: '美妝・保養・美容', intro: '' }); // nothing loaded: built-in name, no intro
    api.divisions.mockReturnValue(of({ items: [{ divisionId: '1', code: 'beauty', name: '美妝保養', eyebrow: '', intro: '每天好好照顧自己。', version: '1', groups: [] }] }));
    const c = TestBed.runInInjectionContext(() => new FamilyCatalog());
    expect(c.heading()).toEqual({ eyebrow: '', name: '美妝保養', intro: '每天好好照顧自己。' });
  });
  it('list filtering and numbered pages are server queries and reset the page when filters change', () => {
    api.list.mockReturnValue(
      of({ items: [family()], total: '81', nextCursor: 'opaque', checkoutAllowed: false }),
    );
    const c = TestBed.runInInjectionContext(() => new FamilyCatalog());
    expect(api.list.mock.calls[0][0].division).toBe('beauty');
    expect(api.list.mock.calls[0][0].page).toBeUndefined();
    expect(c.totalPages()).toBe(11);
    expect(c.pageNumbers()).toEqual([1, 2, 3, 4, null, 11]);
    c.goToPage(3);
    expect(router.navigate.mock.lastCall[1].queryParams.page).toBe(3);
    query.next(convertToParamMap({ page: '6' }));
    expect(api.list.mock.lastCall[0].page).toBe('6');
    expect(c.pageNumbers()).toEqual([1, null, 5, 6, 7, null, 11]);
    c.chooseGroup('1');
    expect(router.navigate.mock.lastCall[1].queryParams).toEqual({
      groupId: '1',
      categoryId: null,
      page: null,
    });
    query.next(convertToParamMap({ search: '找不到', sort: 'price-desc' }));
    expect(api.list.mock.lastCall[0].q).toBe('找不到');
    expect(api.list.mock.lastCall[0].sort).toBe('price-desc');
  });
  it('list API failure stays an error rather than showing empty results', () => {
    api.list.mockReturnValue(throwError(() => Error('offline')));
    const c = TestBed.runInInjectionContext(() => new FamilyCatalog());
    expect(c.error()).not.toBe('');
    expect(c.page()).toBe(null);
  });
});
