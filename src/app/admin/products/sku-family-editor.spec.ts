import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { SkuFamilyEditor } from './sku-family-editor';
import { COMMERCE_RELEASE_UI } from '../../commerce/commerce-features';
import { AdminFamily } from '../../services/sku-admin';
import { dialogs } from '../../shared/dialog';

const taxonomy = {
  divisions: [{ id: '1', code: 'beauty', name: '美妝', sort_order: 0, is_active: true, show_in_nav: true, version: '1' }],
  groups: [{ id: '11', division_id: '1', name: '保養', slug: 'beauty-care', sort_order: 0, is_active: true, show_in_nav: true, version: '1' }],
  categories: [{ id: '21', division_id: '1', group_id: '11', name: '精華液', slug: 'beauty-serum', sort_order: 0, is_active: true, show_in_nav: true, version: '1' }],
};
const sku = (over: object = {}) => ({ skuId: '501', familyId: '9', code: 'P1-1', label: '30ml', options: { schemaVersion: 1, variant: '30ml' },
  regularPrice: '880.00', memberPrice: null, stock: 0, status: 'inactive', imageAssetId: null, sortOrder: 0, skuVersion: '1', stockVersion: '1', ...over });
const family = (over: Partial<AdminFamily> = {}): AdminFamily => ({ familyId: '9', divisionId: '1', categoryId: '21', name: '玫瑰精華', description: '',
  mainAssetId: '77', productKind: 'fixed_physical', deliveryApproved: false, status: 'draft', version: '1', mediaAssetIds: [], skus: [sku()], ...over } as AdminFamily);

describe('product editor', () => {
  let h: HttpTestingController;
  function setup(id: string | null) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: '**', children: [] }]),
      { provide: COMMERCE_RELEASE_UI, useValue: true },
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap(id ? { id } : {}) } } }] });
    h = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(SkuFamilyEditor);
    return f;
  }
  const flushAll = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  afterEach(() => h.verify());

  it('creates a product without asking for JSON or product numbers, then adds stock and opens it for sale', async () => {
    const f = setup(null), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(taxonomy);
    await f.whenStable(); f.detectChanges();
    const text = f.nativeElement.textContent as string;
    expect(text).not.toContain('JSON');
    expect(text).not.toContain('Family');
    c.name.set('玫瑰精華'); c.categoryId.set('21');
    c.mainImage.set(new File(['x'], 'a.png', { type: 'image/png' }));
    Object.assign(c.rows()[0], { label: '30ml', regularPrice: '880', initialStock: 5 });

    const saving = c.save();
    await flushAll();
    h.expectOne((r) => r.url.endsWith('/assets')).flush({ assetId: '77', status: 'staged' });
    await flushAll();
    const create = h.expectOne((r) => r.method === 'POST' && r.url.endsWith('/families'));
    const body = create.request.body;
    expect(body.skus[0]).toEqual(expect.objectContaining({ label: '30ml', regularPrice: '880.00', status: 'inactive', options: { schemaVersion: 1, variant: '30ml' } }));
    expect(body.skus[0].code).toMatch(/^P[0-9A-Z]+-1$/);
    create.flush(family({ skus: [sku({ code: body.skus[0].code })] }));
    await flushAll();
    const stock = h.expectOne((r) => r.url.endsWith('/skus/501/stock-adjustments'));
    expect(stock.request.body).toEqual(expect.objectContaining({ delta: 5 }));
    stock.flush({ skuId: '501', before: 0, after: 5, stockVersion: '2' });
    await flushAll();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/families/9')).flush(family({ skus: [sku({ code: body.skus[0].code, stock: 5, stockVersion: '2' })] }));
    await flushAll();
    const open = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9/skus/501'));
    expect(open.request.body.status).toBe('active');
    open.flush(family({ skus: [sku({ code: body.skus[0].code, stock: 5, status: 'active' })] }));
    await flushAll();
    // The division's template (beauty) is saved as the product page content.
    const layout = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9'));
    expect(layout.request.body.contentLayout.sections[0]).toEqual({ title: '產品特色', kind: 'gallery' });
    layout.flush(family({ skus: [sku({ code: body.skus[0].code, stock: 5, status: 'active' })] }));
    expect(await saving).toBe(true);
    expect(c.error()).toBe('');
  });

  it('publishes by applying the delivery approval automatically, then activating the product', async () => {
    const f = setup('9'), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(taxonomy);
    await flushAll();
    h.expectOne((r) => r.url.endsWith('/families/9')).flush(family({ skus: [sku({ status: 'active', stock: 3 })] }));
    await f.whenStable(); f.detectChanges();
    expect(c.checklist().find((x) => x.label.startsWith('配送'))!.done).toBe(false);

    const publishing = c.publish();
    await flushAll();
    h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9')).flush(family({ version: '2', skus: [sku({ status: 'active', stock: 3 })] }));
    await flushAll();
    h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/skus/501')).flush(family({ version: '3', skus: [sku({ status: 'active', stock: 3 })] }));
    await flushAll();
    const delivery = h.expectOne((r) => r.url.endsWith('/commerce/admin/families/9/delivery'));
    expect(delivery.request.body).toEqual({ expectedVersion: '3' });
    delivery.flush({ familyId: '9', version: '4' });
    await flushAll();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/families/9')).flush(family({ version: '4', deliveryApproved: true, skus: [sku({ status: 'active', stock: 3 })] }));
    await flushAll();
    const status = h.expectOne((r) => r.url.endsWith('/families/9/status'));
    expect(status.request.body).toEqual({ expectedVersion: '4', status: 'active' });
    status.flush(family({ version: '5', status: 'active', deliveryApproved: true, skus: [sku({ status: 'active', stock: 3 })] }));
    await publishing;
    expect(c.statusLabel()).toBe('販售中');
    expect(c.notice()).toContain('已上架');
  });

  it('rejects duplicate option names before sending anything', async () => {
    const f = setup(null), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(taxonomy);
    await f.whenStable();
    c.name.set('玫瑰精華'); c.categoryId.set('21');
    c.mainImage.set(new File(['x'], 'a.png', { type: 'image/png' }));
    c.addSku();
    Object.assign(c.rows()[0], { label: '30ml', regularPrice: '880' });
    Object.assign(c.rows()[1], { label: '30ml', regularPrice: '980' });
    expect(await c.save()).toBe(false);
    expect(c.error()).toContain('規格名稱不可重複');
  });
  it('keeps the saved division when editing, and saves 首頁熱門商品 and 適合膚質 with the page content', async () => {
    const f = setup('9'), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush({ ...taxonomy, divisions: [
      { id: '2', code: 'food', name: '承檍食品', sort_order: 1, is_active: true, show_in_nav: true, version: '1' },
      { id: '3', code: 'treatment', name: '療程', sort_order: 3, is_active: true, show_in_nav: true, version: '1' },
      ...taxonomy.divisions] });
    await flushAll();
    h.expectOne((r) => r.url.endsWith('/families/9')).flush(family({ status: 'active', contentLayout: { version: 2, attributes: [], sections: [], skinTypes: ['oily'] }, skus: [sku({ status: 'active', stock: 3 })] }));
    await f.whenStable(); f.detectChanges();
    expect(c.divisionId()).toBe('1');
    expect(c.divisions().map((d) => d.code)).not.toContain('treatment');
    expect(c.isBeauty()).toBe(true);
    expect(c.skinTypes()).toEqual(['oily']);
    expect(f.nativeElement.querySelectorAll('.skin-types input[type=checkbox]').length).toBe(5);
    c.featured.set(true);
    c.toggleSkin('oily', false); c.toggleSkin('sensitive', true); c.toggleSkin('dry', true);
    const saving = c.save();
    await flushAll();
    const patch = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9'));
    expect(patch.request.body.contentLayout).toEqual(expect.objectContaining({ featured: true, skinTypes: ['dry', 'sensitive'] }));
    patch.flush(family({ version: '2', status: 'active', skus: [sku({ status: 'active', stock: 3 })] }));
    await flushAll();
    h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/skus/501')).flush(family({ version: '3', status: 'active', skus: [sku({ status: 'active', stock: 3 })] }));
    expect(await saving).toBe(true);
  });
  it('treatment: edits the price and saves it through the treatment price endpoint', async () => {
    const f = setup('9'), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(taxonomy);
    await flushAll();
    const svc = family({ productKind: 'service', status: 'active', skus: [sku({ status: 'active', regularPrice: '1800.00', memberPrice: '1500.00', skuVersion: '4' })] });
    h.expectOne((r) => r.url.endsWith('/families/9')).flush(svc);
    await flushAll();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/services')).flush({ items: [
      { id: '501', packages: [{ id: '7', sessions: 5, price: '8000.00', member_price: null, status: 'active' }, { id: '8', sessions: 10, price: '15000.00', member_price: null, status: 'inactive' }] }] });
    await f.whenStable(); f.detectChanges();
    expect(c.plans()).toEqual([{ sessions: '5', price: '8000', memberPrice: '', bonus: '', gift: '' }]);
    expect(c.planAverage(c.plans()[0])).toBe('1,600');
    expect(c.servicePrice()).toBe('1800');
    expect(c.serviceMemberPrice()).toBe('1500');
    c.serviceMemberPrice.set('1900');
    expect(await c.save()).toBe(false);
    expect(c.error()).toContain('會員價');
    c.servicePrice.set('2000'); c.serviceMemberPrice.set('');
    c.addPlan(); c.setPlan(1, 'sessions', 5); c.setPlan(1, 'price', 4000);
    expect(await c.save()).toBe(false);
    expect(c.error()).toContain('不可重複');
    c.setPlan(1, 'sessions', 3); c.setPlan(1, 'memberPrice', 4500);
    expect(await c.save()).toBe(false);
    expect(c.error()).toContain('包堂會員價');
    c.setPlan(1, 'memberPrice', '');
    const saving = c.save();
    await flushAll();
    h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9')).flush({ ...svc, version: '2' });
    await flushAll();
    const price = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/admin/services/501/price'));
    expect(price.request.body).toEqual({ expectedVersion: '4', price: '2000', memberPrice: null });
    price.flush({ productId: '501', version: '5' });
    await flushAll();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/families/9')).flush(family({ productKind: 'service', status: 'active', version: '2', skus: [sku({ status: 'active', regularPrice: '2000.00', skuVersion: '5' })] }));
    await flushAll();
    const plans = h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/admin/services/501/packages'));
    expect(plans.request.body).toEqual({ expectedVersion: '5', packages: [{ sessions: 5, price: '8000', memberPrice: null, bonusSessions: 0, giftNote: null }, { sessions: 3, price: '4000', memberPrice: null, bonusSessions: 0, giftNote: null }] });
    plans.flush({ version: '6', changed: true, packages: [] });
    await flushAll();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/families/9')).flush(family({ productKind: 'service', status: 'active', version: '2', skus: [sku({ status: 'active', regularPrice: '2000.00', skuVersion: '6' })] }));
    expect(await saving).toBe(true);
    await flushAll();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/services')).flush({ items: [] });
    expect(c.servicePrice()).toBe('2000');
  });
  describe('moving a product to another category', () => {
    const moveTaxonomy = {
      divisions: [...taxonomy.divisions,
        { id: '2', code: 'food', name: '食品', sort_order: 1, is_active: true, show_in_nav: true, version: '1' },
        { id: '3', code: 'treatment', name: '療程', sort_order: 3, is_active: true, show_in_nav: true, version: '1' }],
      groups: [...taxonomy.groups,
        { id: '12', division_id: '2', name: '沖泡', slug: 'food-drink', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
        { id: '13', division_id: '3', name: '臉部', slug: 'treatment-face', sort_order: 0, is_active: true, show_in_nav: true, version: '1' }],
      categories: [...taxonomy.categories,
        { id: '31', division_id: '2', group_id: '12', name: '花草茶', slug: 'food-tea', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
        { id: '41', division_id: '3', group_id: '13', name: '6堂', slug: 'treatment-6', sort_order: 0, is_active: true, show_in_nav: true, version: '1' },
        { id: '42', division_id: '3', group_id: '13', name: '單堂', slug: 'treatment-1', sort_order: 1, is_active: true, show_in_nav: true, version: '1' }],
    };
    async function open(saved: AdminFamily) {
      const f = setup('9'), c = f.componentInstance;
      f.detectChanges();
      h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(moveTaxonomy);
      await flushAll();
      h.expectOne((r) => r.url.endsWith('/families/9')).flush(saved);
      await flushAll();
      h.match((r) => r.url.endsWith('/admin/services')).forEach((r) => r.flush({ items: [] }));
      await f.whenStable(); f.detectChanges();
      return { f, c };
    }
    afterEach(() => vi.restoreAllMocks());

    it('asks first, then moves the product before saving the other changes', async () => {
      const { f, c } = await open(family());
      expect(c.divisions().map((d) => d.code)).toEqual(['beauty', 'food']);
      expect(f.nativeElement.querySelector('select[name=division]').disabled).toBe(false);
      c.divisionId.set('2'); c.categoryId.set('31'); f.detectChanges();
      expect(f.nativeElement.textContent).toContain('儲存時會從「美妝 / 精華液」移到「食品 / 花草茶」');

      const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      expect(await c.save()).toBe(false);
      expect(confirm.mock.calls[0][0]).toContain('原分類：美妝 / 精華液\n新分類：食品 / 花草茶');

      const saving = c.save();
      await flushAll();
      const move = h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/families/9/category'));
      expect(move.request.body).toEqual({ expectedVersion: '1', divisionId: '2', categoryId: '31' });
      move.flush(family({ version: '2', divisionId: '2', categoryId: '31' }));
      await flushAll();
      const patch = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9'));
      expect(patch.request.body.expectedVersion).toBe('2');
      patch.flush(family({ version: '3', divisionId: '2', categoryId: '31' }));
      await flushAll();
      h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/skus/501')).flush(family({ version: '4', divisionId: '2', categoryId: '31' }));
      expect(await saving).toBe(true);
      expect(c.categoryMoved()).toBe(false);
    });

    it('lists only active categories, plus the product\'s own category if it was turned off later', async () => {
      const off = { ...moveTaxonomy, categories: [...moveTaxonomy.categories,
        { id: '32', division_id: '2', group_id: '12', name: '已停用茶', slug: 'food-off', sort_order: 1, is_active: false, show_in_nav: false, version: '1' }] };
      const f = setup('9'), c = f.componentInstance;
      f.detectChanges();
      h.expectOne((r) => r.url.endsWith('/taxonomy')).flush(off);
      await flushAll();
      h.expectOne((r) => r.url.endsWith('/families/9')).flush(family({ divisionId: '2', categoryId: '32' }));
      await f.whenStable(); f.detectChanges();
      expect(c.availableCategories().map((x) => x.name)).toEqual(['花草茶', '已停用茶']);
      expect(f.nativeElement.querySelector('select[name=category]').textContent).toContain('已停用茶（未啟用）');
      c.divisionId.set('1');
      expect(c.availableCategories().map((x) => x.name)).toEqual(['精華液']);
      c.divisionId.set('2');
      c.family.set(family({ divisionId: '1', categoryId: '21' }));
      expect(c.availableCategories().map((x) => x.name)).toEqual(['花草茶']);
    });

    it('treatments only offer treatment categories, and an unchanged category saves without asking', async () => {
      const svc = family({ productKind: 'service', divisionId: '3', categoryId: '41', status: 'active', skus: [sku({ status: 'active', regularPrice: '1800.00' })] });
      const { c } = await open(svc);
      expect(c.divisions().map((d) => d.code)).toEqual(['treatment']);
      expect(c.availableCategories().map((x) => x.name)).toEqual(['6堂', '單堂']);
      const confirm = vi.spyOn(dialogs, 'confirm');
      const saving = c.save();
      await flushAll();
      h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/families/9')).flush({ ...svc, version: '2' });
      expect(await saving).toBe(true);
      await flushAll();
      h.match((r) => r.url.endsWith('/admin/services')).forEach((r) => r.flush({ items: [] }));
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});
