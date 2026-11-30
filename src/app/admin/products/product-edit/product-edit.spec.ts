import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { of, throwError, Subject } from 'rxjs';
import { ProductEdit } from './product-edit';
import { ProductService } from '../../../services/product';
import { SKU_DEMO_PORT } from '../../../shared/sku-demo-port';
import { BUSINESS_DEMO } from '../../../shared/business-divisions';
import { newProductLayout } from '../../../shared/product-content';

const product = () => ({
  id: 901,
  name: 'Test',
  product_code: 'SERUM-30',
  variant_group: 'SERUM',
  variant_label: '30ml',
  price: 1200,
  member_price: null,
  stock: 8,
  category_id: 1,
  image: 'demo-serum-30.svg',
  edit_revision: 'a'.repeat(64),
  content_layout: newProductLayout(),
});
async function setup(demo = false) {
  const draft = {
    id: 901,
    name: 'Synthetic',
    description: '',
    image: 'demo-serum-30.svg',
    contentLayout: newProductLayout(),
    division: 'beauty',
    category: 'Care',
    categoryId: 1,
    skus: [
      {
        id: 901,
        code: 'SERUM-30',
        label: '30ml',
        price: 1200,
        memberPrice: 1080,
        stock: 8,
        active: true,
        image: 'demo-serum-30.svg',
      },
      {
        id: 902,
        code: 'SERUM-200',
        label: '200ml',
        price: 4800,
        memberPrice: 4320,
        stock: 3,
        active: false,
        image: 'demo-serum-200.svg',
      },
    ],
  };
  const port = {
    load: vi.fn(() => structuredClone(draft)),
    save: vi.fn((_d: any) => 901),
    categories: (s: string) => [{ id: s === 'beauty' ? 1 : 2, name: 'Synthetic' }],
    scenario: vi.fn(),
  };
  await TestBed.configureTestingModule({
    imports: [ProductEdit],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            paramMap: convertToParamMap({ id: '901' }),
            queryParamMap: convertToParamMap({}),
          },
        },
      },
      { provide: BUSINESS_DEMO, useValue: demo },
      { provide: SKU_DEMO_PORT, useValue: demo ? port : null },
    ],
  }).compileComponents();
  const api = TestBed.inject(ProductService);
  vi.spyOn(api, 'getProduct').mockReturnValue(of(product()));
  vi.spyOn(api, 'getProductSkinTypes').mockReturnValue(of([]));
  vi.spyOn(api, 'getDetailImages').mockReturnValue(of([]));
  const update = vi.spyOn(api, 'updateProduct').mockReturnValue(of({}));
  const images = vi.spyOn(api, 'uploadDetailImages').mockReturnValue(of({}));
  const order = vi.spyOn(api, 'updateExistingDetailImages').mockReturnValue(of({}));
  const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const f = TestBed.createComponent(ProductEdit),
    c = f.componentInstance;
  await f.whenStable();
  return { f, c, api, port, draft, update, images, order, nav };
}
afterEach(() => vi.restoreAllMocks());
describe('Unified product edit', () => {
  it('loads existing values in the shared form and shows read-only stock', async () => {
    const { c, f } = await setup();
    expect(c.productForm.value.stock).toBe(8);
    expect(c.loading()).toBe(false);
    expect(f.nativeElement.querySelectorAll('.sku-card').length).toBe(1);
    expect(f.nativeElement.querySelector('.advanced').hidden).toBe(true);
    expect(c.stockReadOnly(c.productForm)).toBe(true);
  });
  it('metadata saves exclude stock, identity and unauthorized versions; null inherits price', async () => {
    const { c, update } = await setup();
    c.productForm.patchValue({ stock: 999, name: 'Changed' });
    c.updateProduct();
    const data = update.mock.calls[0][1] as FormData;
    expect(data.has('stock')).toBe(false);
    expect(data.has('family_id')).toBe(false);
    expect(data.has('stock_version')).toBe(false);
    expect(data.get('member_price')).toBe('1200');
    expect(data.get('expected_revision')).toBe('a'.repeat(64));
  });
  it('explicit zero member price stays zero', async () => {
    const { c, update } = await setup();
    c.productForm.patchValue({ member_price: 0 });
    c.updateProduct();
    expect((update.mock.calls[0][1] as FormData).get('member_price')).toBe('0');
  });
  it('conflict retains input and prevents retry until review/reload', async () => {
    const { c, update, nav } = await setup();
    update.mockReturnValue(throwError(() => ({ status: 409 })));
    c.productForm.patchValue({ name: 'My input' });
    c.updateProduct();
    c.updateProduct();
    expect(update).toHaveBeenCalledTimes(1);
    expect(c.productForm.value.name).toBe('My input');
    expect(c.blocked()).toBe(true);
    expect(c.contentError()).toContain('版本');
    expect(nav).not.toHaveBeenCalled();
  });
  it('unknown network outcome never retries or claims success', async () => {
    const { c, update, nav } = await setup();
    update.mockReturnValue(throwError(() => ({ status: 0 })));
    c.updateProduct();
    c.updateProduct();
    expect(update).toHaveBeenCalledTimes(1);
    expect(c.contentError()).toContain('不明');
    expect(nav).not.toHaveBeenCalled();
  });
  it('loading failure is an error, not an editable blank product', async () => {
    const { c, api, f } = await setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.getProduct).mockReturnValue(throwError(() => ({ status: 404 })));
    c.reload();
    await f.whenStable();
    expect(c.loadError()).toContain('找不到');
    expect(f.nativeElement.querySelector('form')).toBe(null);
  });
  it('missing server revision safely blocks writes', async () => {
    const { c, api, update } = await setup();
    vi.mocked(api.getProduct).mockReturnValue(of({ ...product(), edit_revision: '' }));
    c.reload();
    c.updateProduct();
    expect(c.blocked()).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });
  it('unknown content version blocks editing', async () => {
    const { c, api } = await setup();
    vi.mocked(api.getProduct).mockReturnValue(of({ ...product(), content_layout: { version: 2 } }));
    c.reload();
    expect(c.loadError()).toContain('版本');
  });
  it('a known image validation failure retries only images and preserves retained references', async () => {
    const { c, update, images } = await setup();
    c.existingDetails.set(['old.png']);
    c.detailImages = [new File(['x'], 'new.png', { type: 'image/png' })];
    images.mockReturnValueOnce(throwError(() => ({ status: 400 }))).mockReturnValue(of({}));
    c.updateProduct();
    c.updateProduct();
    expect(update).toHaveBeenCalledTimes(1);
    expect(images).toHaveBeenCalledTimes(2);
    expect(images.mock.calls[1][2]).toEqual(['old.png']);
  });
  it('image outcome unknown blocks retry and never reapplies metadata', async () => {
    const { c, images, update } = await setup();
    c.detailImages = [new File(['x'], 'new.png', { type: 'image/png' })];
    images.mockReturnValue(throwError(() => ({ status: 503 })));
    c.updateProduct();
    c.updateProduct();
    expect(update).toHaveBeenCalledTimes(1);
    expect(images).toHaveBeenCalledTimes(1);
    expect(c.blocked()).toBe(true);
  });
  it('duplicate clicks cannot submit twice', async () => {
    const { c, update } = await setup(),
      pending = new Subject<object>();
    update.mockReturnValue(pending);
    c.updateProduct();
    c.updateProduct();
    expect(update).toHaveBeenCalledTimes(1);
    expect(c.submitting()).toBe(true);
  });
  it('cancel honours unsaved confirmation', async () => {
    const { c, nav } = await setup();
    c.dirty.set(true);
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    c.cancel();
    expect(nav).not.toHaveBeenCalled();
  });
  it('Demo preserves existing SKU IDs and stock while adding only memory drafts', async () => {
    const { c, port, update } = await setup(true);
    c.rows()[0].patchValue({ stock: 999, member_price: 0 });
    c.addSku();
    c.rows()[2].patchValue({
      product_code: 'SERUM-500',
      variant_label: '500ml',
      price: 6000,
      stock: 4,
    });
    c.saveDemo();
    const d = port.save.mock.calls[0][0];
    expect(d.skus.map((s: any) => s.id)).toEqual([901, 902, null]);
    expect(d.skus[0].stock).toBe(8);
    expect(d.skus[0].memberPrice).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });
  it('Demo cannot remove saved SKU or change its identity by sorting', async () => {
    const { c, port } = await setup(true),
      row = c.rows()[0];
    c.removeSku(row);
    expect(c.rows().length).toBe(2);
    c.rows.set([...c.rows()].reverse());
    c.saveDemo();
    expect(port.save.mock.calls[0][0].skus.map((s: any) => s.id)).toEqual([902, 901]);
  });
  it('Demo switches category options without keeping incompatible category', async () => {
    const { c } = await setup(true);
    c.changeDivision('food');
    expect(c.productForm.value.category_id).toBe('');
    expect(c.categoryMessage()).toContain('尚未開放');
  });
  it('main image can revert without altering price or inventory', async () => {
    const { c } = await setup();
    c.mainImage = new File(['synthetic'], 'new.png', { type: 'image/png' });
    c.mainImagePreview.set('data:image/png;base64,eA==');
    c.revertMainImage();
    expect(c.mainImage).toBe(null);
    expect(c.mainImagePreview()).toContain('demo-serum-30.svg');
    expect(c.productForm.value.stock).toBe(8);
    expect(c.productForm.value.price).toBe(1200);
  });
  it('saved SKU image can revert to shared main picture', async () => {
    const { c } = await setup(true);
    const row = c.rows()[1];
    expect(c.previewImage(row)).toContain('demo-serum-200');
    c.useCommon(row);
    expect(c.previewImage(row)).toContain('demo-serum-30');
  });
});
