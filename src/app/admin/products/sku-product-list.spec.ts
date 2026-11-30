import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SkuProductList } from './sku-product-list';

const taxonomy = {
  divisions: [
    { id: '2', code: 'food', name: '承檍食品', sort_order: 1, is_active: true, show_in_nav: true, version: '1' },
    { id: '1', code: 'beauty', name: '美妝・保養・美容', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
    { id: '3', code: 'treatment', name: '療程', sort_order: 2, is_active: true, show_in_nav: true, version: '1' },
  ],
  groups: [], categories: [],
};
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('product list tabs', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: '**', children: [] }])] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());

  it('opens on the first division with physical products only, and the treatments tab lists services', async () => {
    const f = TestBed.createComponent(SkuProductList), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(taxonomy);
    await flush();
    const first = h.expectOne((r) => r.url.endsWith('/families'));
    expect(first.request.params.get('divisionId')).toBe('1');
    expect(first.request.params.get('productKind')).toBe('fixed_physical');
    first.flush({ items: [], total: '0', page: 1, limit: 20 });
    await flush(); f.detectChanges();
    expect(c.tabs().map((t) => t.label)).toEqual(['美妝・保養・美容', '承檍食品', '療程']);

    const switching = c.choose('service');
    const svc = h.expectOne((r) => r.url.endsWith('/families'));
    expect(svc.request.params.has('divisionId')).toBe(false);
    expect(svc.request.params.get('productKind')).toBe('service');
    svc.flush({ items: [], total: '0', page: 1, limit: 20 });
    await switching; f.detectChanges();
    expect(f.nativeElement.querySelector('a[href="/admin/services/new"]')).toBeTruthy();
  });
});
