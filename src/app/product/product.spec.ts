import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Product } from './product';
import { Router } from '@angular/router';
import { vi } from 'vitest';

describe('Product', () => {
  let component: Product;
  let fixture: ComponentFixture<Product>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [Product],
    }).compileComponents();

    fixture = TestBed.createComponent(Product);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  it('parent filtering never leaks items from another parent and unavailable parents show no items',()=>{
    component.categories.set([
      {id:1,name:'Care',slug:'care',group_slug:'products',sort_order:0,is_active:true,show_in_nav:true},
      {id:2,name:'Gift sets',slug:'sets',group_slug:'gifts',sort_order:1,is_active:true,show_in_nav:true},
    ]);
    component.products.set([{id:1,category_id:1},{id:2,category_id:2},{id:3,category_id:null}]);
    component.selectedGroup.set('gifts');
    expect(component.filterProducts().map(p=>p.id)).toEqual([2]);
    expect(component.visibleCategories().map(c=>c.id)).toEqual([2]);
    component.groupStatus.set('inactive');expect(component.filterProducts()).toEqual([]);
    component.groupStatus.set('missing');expect(component.filterProducts()).toEqual([]);
    component.groupStatus.set('error');expect(component.filterProducts()).toEqual([]);
  });
  it('filters category and search before sorting and pagination; never falls back to other categories', () => {
    component.categories.set([
      { id: 2, name: 'Test', slug: 'test', sort_order: 0, is_active: true, show_in_nav: true },
    ]);
    component.products.set([
      ...Array.from({ length: 10 }, (_, i) => ({
        id: i,
        category_id: 2,
        name: 'Match ' + i,
        price: 10 - i,
      })),
      { id: 99, category_id: 3, name: 'Match other', price: 0 },
    ]);
    component.selectedCategory.set('test');
    component.search.set('Match');
    component.selectedSort.set('price-asc');
    component.currentPage.set(2);
    expect(component.sortedProducts().length).toBe(10);
    expect(component.pages()).toEqual([1, 2]);
    expect(component.pagedProducts().map((p) => p.price)).toEqual([9, 10]);
    component.selectedCategory.set('unknown');
    expect(component.pagedProducts()).toEqual([]);
  });
  it('separates parent navigation from child navigation and resets incompatible child URLs',()=>{
    component.groups.set([{id:1,name:'商品',slug:'products',sort_order:0,is_active:true,show_in_nav:true}]);
    expect(component.showCategories()).toBe(false);
    component.categories.set([{id:1,name:'保養',slug:'care',group_slug:'products',sort_order:0,is_active:true,show_in_nav:true}]);
    component.selectedCategory.set('care');expect(component.activeGroup()).toBe('products');expect(component.showCategories()).toBe(true);
    const navigate=vi.spyOn(TestBed.inject(Router),'navigate').mockResolvedValue(true);component.changeGroup('gifts');
    expect(navigate).toHaveBeenCalledWith(['/product/group','gifts'],expect.objectContaining({queryParams:expect.objectContaining({category:null,page:null})}));
  });
  it('retry cancels the previous catalog request rather than accepting stale data',()=>{
    const http=TestBed.inject(HttpTestingController),old=http.match(r=>r.url.endsWith('/products'))[0];
    component.reload();expect(old.cancelled).toBe(true);
  });
  it('missing product images use a local branded fallback without an error loop',()=>{
    const img=document.createElement('img');img.alt='產品';component.imageFailed({target:img} as unknown as Event);
    expect(img.src).toContain('/catalog-placeholder.svg');expect(img.alt).toContain('圖片暫缺');
    component.imageFailed({target:img} as unknown as Event);expect(img.alt.match(/圖片暫缺/g)?.length).toBe(1);
  });
});
