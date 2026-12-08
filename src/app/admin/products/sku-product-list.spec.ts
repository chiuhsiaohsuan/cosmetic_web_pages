import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SkuProductList } from './sku-product-list';
import { dialogs } from '../../shared/dialog';
import { AdminFamily } from '../../services/sku-admin';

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

describe('product list: 批次變更分類', () => {
  let h: HttpTestingController;
  const tax = {
    divisions: taxonomy.divisions,
    groups: [
      { id: '11', division_id: '1', name: '保養', slug: 'g11', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
      { id: '12', division_id: '2', name: '沖泡', slug: 'g12', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
      { id: '13', division_id: '3', name: '臉部', slug: 'g13', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
    ],
    categories: [
      { id: '21', division_id: '1', group_id: '11', name: '精華液', slug: 'c21', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
      { id: '22', division_id: '1', group_id: '11', name: '乳霜', slug: 'c22', sort_order: 1, is_active: true, show_in_nav: true, version: '1' },
      { id: '23', division_id: '1', group_id: '11', name: '停用', slug: 'c23', sort_order: 2, is_active: false, show_in_nav: true, version: '1' },
      { id: '31', division_id: '2', group_id: '12', name: '花草茶', slug: 'c31', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
      { id: '41', division_id: '3', group_id: '13', name: '6堂', slug: 'c41', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
    ],
  };
  const fam = (id: string, name: string, categoryId: string, version = '3') => ({ familyId: id, divisionId: '1', categoryId, name, description: '', mainAssetId: null,
    productKind: 'fixed_physical', deliveryApproved: false, status: 'active', version, mediaAssetIds: [], skus: [] } as unknown as AdminFamily);
  const page = { items: [fam('5', '玫瑰精華', '21'), fam('6', '護手霜', '22'), fam('7', '面膜', '21', '8')], total: '3', page: 1, limit: 20 };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: '**', children: [] }])] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { h.verify(); vi.restoreAllMocks(); });

  it('moves the picked products one by one, skips those already there and reports the ones that failed', async () => {
    const f = TestBed.createComponent(SkuProductList), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(tax);
    await flush();
    h.expectOne((r) => r.url.endsWith('/families')).flush(page);
    await flush(); f.detectChanges();
    // General goods may go to beauty / food categories that are active; treatments are not offered.
    expect(c.moveTargets().map((g) => g.label + ':' + g.options.map((o) => o.name).join(','))).toEqual(['美妝・保養・美容 / 保養:精華液,乳霜', '承檍食品 / 沖泡:花草茶']);
    expect(f.nativeElement.querySelector('.bulk-bar')).toBeNull();
    c.toggleAll(true); f.detectChanges();
    expect(f.nativeElement.querySelector('.bulk-bar').textContent).toContain('已選 3 項');
    c.toggle(page.items[2], false);
    c.toggle(page.items[2], true);
    c.moveTarget.set('22');

    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const moving = c.moveSelected();
    await flush();
    expect(confirm.mock.calls[0][0]).toContain('要把以下 2 項商品移到「美妝・保養・美容 / 乳霜」嗎？\n\n・玫瑰精華\n・面膜');
    const first = h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/families/5/category'));
    expect(first.request.body).toEqual({ expectedVersion: '3', divisionId: '1', categoryId: '22' });
    first.flush(fam('5', '玫瑰精華', '22', '4'));
    await flush();
    h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/families/7/category'))
      .flush({ code: 'SKU_VERSION_CONFLICT', message: '資料已變更' }, { status: 409, statusText: 'Conflict' });
    await flush();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/families')).flush(page);
    await moving;
    expect(c.error()).toBe('已移動 1 項；以下 1 項沒有移動：面膜（資料已被更新，請重新整理後再試）');
    expect(c.selectedFamilies()).toEqual([]);
  });

  it('asks nothing when every picked product is already in the chosen category', async () => {
    const f = TestBed.createComponent(SkuProductList), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(tax);
    await flush();
    h.expectOne((r) => r.url.endsWith('/families')).flush(page);
    await flush();
    const confirm = vi.spyOn(dialogs, 'confirm');
    c.toggle(page.items[0], true); c.moveTarget.set('21');
    await c.moveSelected();
    expect(confirm).not.toHaveBeenCalled();
    expect(c.notice()).toBe('選取的商品已經在「美妝・保養・美容 / 精華液」。');
  });
});
