import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ProductList } from './product-list';
import { ProductService } from '../../../services/product';
import { of } from 'rxjs';

describe('ProductList', () => {
  let component: ProductList;
  let fixture: ComponentFixture<ProductList>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [ProductList],
    }).compileComponents();

    fixture = TestBed.createComponent(ProductList);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  it('renders real SKU or explicit missing code, and keeps internal IDs out of text', async () => {
    component.loading.set(false);
    component.products.set([{id: 987654, name: 'Legacy', price: 50, stock: 0}, {id: 123456, product_code: 'REAL-SKU', name: 'Coded', price: 90, stock: 2}]);
    await fixture.whenStable();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('尚未設定 SKU 代碼');
    expect(text).toContain('REAL-SKU');
    expect(text).not.toMatch(/987654|123456|系統 #/);
  });
  it('searches SKU without passing the visible value to internal ID lookup', () => {
    const request = vi.spyOn(TestBed.inject(ProductService), 'getAdminProducts').mockReturnValue(of({data: [], total: 0, totalPages: 1}));
    component.searchSku('#123');
    expect(request).toHaveBeenCalledWith(1, 10, '', '', '', '', '', '', '#123');
  });
  it('routes Family/SKU products to their editor and exposes legacy actions only for legacy products', async () => {
    component.loading.set(false);
    component.products.set([
      {id: 10, family_id: '7', sku_version: '1', name: 'Family SKU', price: 29.99, stock: 10, status: 'active'},
      {id: 11, family_id: null, sku_version: '0', name: 'Legacy', price: 50, stock: 2, status: 'active'},
      {id: 12, family_id: null, sku_version: '1', name: 'Incomplete SKU', price: 50, stock: 2, status: 'active'},
    ]);
    await fixture.whenStable();
    const rows = fixture.nativeElement.querySelectorAll('.product-admin-table tr');
    expect(rows[1].querySelector('a').getAttribute('href')).toContain('/admin/products/families/7');
    expect(rows[1].querySelectorAll('button').length).toBe(0);
    expect(rows[1].textContent).toContain('目前不提供刪除');
    expect(rows[2].querySelectorAll('button').length).toBe(2);
    expect(rows[2].textContent).not.toContain('刪除');
    expect(rows[3].querySelectorAll('button').length).toBe(0);
    expect(rows[3].textContent).toContain('SKU 主檔資訊不完整');
  });
  it('never sends a legacy mutation for a mapped SKU even if a handler is invoked directly', () => {
    const service = TestBed.inject(ProductService);
    const toggle = vi.spyOn(service, 'disableProduct');
    component.products.set([{id: 10, family_id: '7', sku_version: '1'}]);
    component.toggleProductStatus(10);
    expect((service as any).deleteProduct).toBeUndefined();
    expect(toggle).not.toHaveBeenCalled();
    expect(component.productError()).toContain('Family / SKU');
  });
});
