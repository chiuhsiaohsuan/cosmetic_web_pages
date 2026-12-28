import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Navbar } from './navbar';
import { AuthService } from '../services/auth';
import { SkuCartStore } from '../catalog/sku-cart';
import { ServiceCartStore } from '../commerce/service-cart';
import { MallCartStore } from '../points-mall/mall-cart';

describe('Navbar', () => {
  let component: Navbar;
  let fixture: ComponentFixture<Navbar>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      imports: [Navbar],
    }).compileComponents();

    fixture = TestBed.createComponent(Navbar);
    component = fixture.componentInstance;
    fixture.detectChanges();
    divisionsRequest = TestBed.inject(HttpTestingController).match((r) => r.url.endsWith('/business-divisions'));
    divisionsRequest.forEach((r) => r.flush({ items: ['beauty', 'food', 'agriculture'].map((code, i) => ({ divisionId: String(i + 1), code, name: code, version: '1', groups: [] })) }));
    await fixture.whenStable();
  });
  let divisionsRequest: ReturnType<HttpTestingController['match']>;

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  it('shows only admin access and logout for admins, and restores member links after role changes',()=>{
    fixture.detectChanges();const auth=TestBed.inject(AuthService);auth.setUser({id:9,name:'Admin',role:'admin'});component.showMemberMenu=true;fixture.detectChanges();
    const menu=fixture.nativeElement.querySelector('#member-navigation');expect(menu.querySelector('a[href="/admin"]')).toBeTruthy();expect(menu.querySelector('a[href="/orders"]')).toBeNull();expect(fixture.nativeElement.querySelector('app-notification-bell')).toBeNull();expect(fixture.nativeElement.querySelector('.cart-link')).toBeNull();
    auth.setUser({id:1,name:'Member',role:'member'});fixture.detectChanges();expect(menu.querySelector('a[href="/orders"]')).toBeTruthy();expect(menu.querySelector('a[href="/admin"]')).toBeNull();expect(menu.querySelector('a[href="/points-mall"]')).toBeNull();expect(fixture.nativeElement.querySelector('.menu > a[href="/points-mall"]')).toBeTruthy();
  });
  it('uses exactly three business links independently of old taxonomy and separates the overview link',()=>{
    component.productOpen.set(true);fixture.detectChanges();
    expect([...fixture.nativeElement.querySelectorAll('.product-links a')].map((a:any)=>a.getAttribute('href'))).toEqual(['/products/beauty','/products/food','/products/agriculture']);
    expect(fixture.nativeElement.querySelector('.product-disclosure>a').getAttribute('href')).toBe('/products');
    expect(fixture.nativeElement.querySelector('.product-links').textContent).not.toContain('保養系列');
  });
  it('lists only the divisions the back office has switched on', async () => {
    const f = TestBed.createComponent(Navbar);
    f.detectChanges();
    TestBed.inject(HttpTestingController).match((r) => r.url.endsWith('/business-divisions'))
      .forEach((r) => r.flush({ items: [{ divisionId: '1', code: 'beauty', name: '美妝', version: '1', groups: [] }] }));
    f.componentInstance.productOpen.set(true); f.detectChanges();
    expect([...f.nativeElement.querySelectorAll('.product-links a')].map((a: any) => a.getAttribute('href'))).toEqual(['/products/beauty']);
  });
  it('shows division names and order as set in 後台 › 商品分類', async () => {
    const f = TestBed.createComponent(Navbar);
    f.detectChanges();
    TestBed.inject(HttpTestingController).match((r) => r.url.endsWith('/business-divisions'))
      .forEach((r) => r.flush({ items: [
        { divisionId: '3', code: 'food', name: '承檍好食', version: '1', groups: [] },
        { divisionId: '1', code: 'beauty', name: '美妝保養', version: '1', groups: [] },
      ] }));
    f.componentInstance.productOpen.set(true); f.detectChanges();
    const links = [...f.nativeElement.querySelectorAll('.product-links a strong')].map((s: any) => s.textContent);
    expect(links).toEqual(['承檍好食', '美妝保養']);
  });
  it('counts the items in the new product cart on the cart icon', () => {
    const http = TestBed.inject(HttpTestingController);
    http.match((r) => r.url.endsWith('/cart/capabilities')).forEach((r) => r.flush({ cartEnabled: true, checkoutAllowed: false }));
    const store = TestBed.inject(SkuCartStore);
    store.lines.set([{ quantity: 2 }, { quantity: 1 }] as never);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.cart-link .badge').textContent.trim()).toBe('3');
    store.lines.set([]); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.cart-link .badge')).toBeNull();
  });
  it('adds treatments and points items to the cart icon number', () => {
    const http = TestBed.inject(HttpTestingController);
    http.match((r) => r.url.endsWith('/cart/capabilities')).forEach((r) => r.flush({ cartEnabled: true, checkoutAllowed: false }));
    TestBed.inject(SkuCartStore).lines.set([{ quantity: 2 }] as never);
    TestBed.inject(ServiceCartStore).items.set([{ serviceId: '5' }] as never);
    TestBed.inject(MallCartStore).items.set([{ skuId: '9', quantity: 1 }] as never);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.cart-link .badge').textContent.trim()).toBe('4');
  });
  it('product disclosure opens by button, closes on Escape and outside click, and retains all-products link', () => {
    fixture.detectChanges();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('.product-trigger');
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(fixture.nativeElement.querySelector('.product-links a').getAttribute('href')).toBe(
      '/products/beauty',
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
  it('closes the mobile drawer and restores page scrolling when the viewport changes', () => {
    fixture.detectChanges();
    component.toggleMenu();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.menu').classList.contains('open')).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');

    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.menu').classList.contains('open')).toBe(false);
    expect(document.body.style.overflow).toBe('');
  });
});
