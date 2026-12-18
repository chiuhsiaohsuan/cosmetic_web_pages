import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { MiniCart } from './mini-cart';
import { SkuCartStore } from '../catalog/sku-cart';
import { MallCartStore } from '../points-mall/mall-cart';
import { ServiceCartStore } from '../commerce/service-cart';

describe('MiniCart (header cart panel)', () => {
  const line = (skuId: string, name: string, q: number) => ({ skuId, name, label: '30ml', quantity: q, unitPrice: '880.00', imageUrl: null });
  let sku: { lines: ReturnType<typeof signal<any[]>>; busy: ReturnType<typeof signal<boolean>>; set: ReturnType<typeof vi.fn> };
  let mall: { items: ReturnType<typeof signal<any[]>>; sync: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> };
  let services: { items: ReturnType<typeof signal<any[]>>; remove: ReturnType<typeof vi.fn> };
  beforeAll(() => {
    // jsdom has no <dialog> modal support.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  });
  beforeEach(() => {
    sku = { lines: signal([line('1', '玫瑰保濕精華液', 2), line('2', 'PDRN 精華', 1)]), busy: signal(false), set: vi.fn() };
    mall = { items: signal([]), sync: vi.fn(), set: vi.fn() };
    services = { items: signal([]), remove: vi.fn() };
    TestBed.configureTestingModule({
      imports: [MiniCart],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: SkuCartStore, useValue: sku }, { provide: MallCartStore, useValue: mall }, { provide: ServiceCartStore, useValue: services }],
    });
  });

  it('lists the newest line first with price × quantity, and leads to checkout', () => {
    const f = TestBed.createComponent(MiniCart);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    const names = [...el.querySelectorAll('li .text a')].map((a) => a.textContent?.trim());
    expect(names).toEqual(['PDRN 精華', '玫瑰保濕精華液']);
    expect(el.querySelector('li:last-child .price')?.textContent).toContain('NT$ 880 × 2');
    expect(el.querySelector('.actions .primary')?.getAttribute('href')).toBe('/checkout');
    expect(el.querySelector('.actions .secondary')?.getAttribute('href')).toBe('/cart');
  });

  it('removes a line only after 移除商品 is confirmed', () => {
    const f = TestBed.createComponent(MiniCart);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    (el.querySelector('li .drop') as HTMLButtonElement).click();
    f.detectChanges();
    expect(el.querySelector('#confirm-remove-text')?.textContent).toContain('PDRN 精華');
    expect(f.componentInstance.isConfirming()).toBe(true);
    (el.querySelector('.confirm-remove .keep') as HTMLButtonElement).click();
    f.detectChanges();
    expect(sku.set).not.toHaveBeenCalled();
    (el.querySelector('li .drop') as HTMLButtonElement).click();
    f.detectChanges();
    (el.querySelector('.confirm-remove .drop') as HTMLButtonElement).click();
    expect(sku.set).toHaveBeenCalledWith('2', 0);
    expect(f.componentInstance.isConfirming()).toBe(false);
  });

  it('says the cart is empty when nothing is in it', () => {
    sku.lines.set([]);
    const f = TestBed.createComponent(MiniCart);
    f.detectChanges();
    expect(f.nativeElement.querySelector('.empty')?.textContent).toContain('購物車尚無商品');
    expect(f.nativeElement.querySelector('.actions')).toBeNull();
  });
});
