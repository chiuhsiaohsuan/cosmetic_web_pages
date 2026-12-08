import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { MixMatchPage } from './mix-match-page';
import { SkuCartStore } from './sku-cart';

const sku = (skuId: string, price: string, extra: object = {}) => ({ skuId, code: 'C' + skuId, label: skuId === '11' ? '30mL' : '50mL', options: {}, regularPrice: price, memberPrice: null,
  imageUrl: null, status: 'active', availability: 'available', maxQuantity: 5, skuVersion: '1', stockVersion: '1', checkoutAllowed: false, ...extra });
const family = (familyId: string, skus: object[]) => ({ familyId, name: '商品' + familyId, description: '', slug: '', division: 'beauty', group: { id: '1', name: 'g' },
  category: { id: '1', name: 'c' }, productKind: 'fixed_physical', version: '1', imageUrl: null, mediaUrls: [], variantCount: skus.length, labels: [],
  priceSummary: { kind: 'range', basisSkuId: null, paired: false, regular: { min: '100.00', max: '2000.00', from: false }, member: { min: '100.00', max: '2000.00', from: false } },
  availability: 'available', checkoutAllowed: false, skus });

describe('搭配優惠 選購頁', () => {
  it('lists the covered products, counts picks into sets, leaves 特價 items out and adds everything at once', async () => {
    const addSet = vi.fn().mockReturnValue(true);
    TestBed.configureTestingModule({
      imports: [MixMatchPage],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: '12' })) } },
        { provide: SkuCartStore, useValue: { init: () => {}, addSet, busy: () => false, loading: () => false, error: () => '' } }],
    });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(MixMatchPage);
    f.detectChanges();
    http.expectOne((r) => r.url.includes('/promotions/combos')).flush({ items: [
      { id: '12', name: '精華任選 2 件', kind: 'mix_match', membersOnly: false, badgeText: '', endsAt: '2026-12-31T15:59:00.000Z', minQuantity: 2, scope: 'targets',
        familyIds: ['1', '2'], reward: { type: 'set_price', setPrice: '1500.00' }, targets: [{ type: 'category', id: '1', name: '精華液' }] }] });
    await Promise.resolve();
    const list = http.expectOne((r) => r.url.endsWith('/catalog/families'));
    expect(list.request.params.get('combo')).toBe('12');
    const onSale = { all: { promotionId: '5', name: '9 折', badgeText: '', endsAt: '2026-12-31T15:59:00.000Z', membersOnly: false, price: '540.00', percentOff: 10 }, members: null };
    list.flush({ items: [family('1', [sku('11', '880.00'), sku('12', '1280.00')]), family('2', [sku('21', '600.00', { promotion: onSale })])], total: '2', nextCursor: null, checkoutAllowed: false });
    f.detectChanges();
    const c = f.componentInstance;
    expect(f.nativeElement.querySelector('h1').textContent).toContain('精華任選 2 件');
    expect(f.nativeElement.textContent).toContain('特價中，不計入本組合');
    const [a, b] = c.products();
    c.step(a, a.skus[0], 1);
    c.choose(a, a.skus[1]);
    c.step(a, a.skus[1], 1);
    c.step(b, b.skus[0], 1); // 特價: shown, not counted
    expect(c.estimate()).toEqual({ count: 2, sets: 1, missing: 2, saving: 660 }); // 1280 + 880 − 1500
    expect(c.ineligible()).toBe(1);
    f.detectChanges();
    expect(f.nativeElement.querySelector('.bar').textContent).toContain('NT$ 660');
    c.addAll();
    expect(addSet).toHaveBeenCalledWith([expect.objectContaining({ quantity: 1 }), expect.objectContaining({ quantity: 1 }), expect.objectContaining({ quantity: 1 })]);
    expect(c.pickCount()).toBe(0);
  });
});
