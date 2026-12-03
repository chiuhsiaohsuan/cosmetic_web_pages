import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { MallCartStore } from './mall-cart';
import { MallCatalog, MallItem } from './mall-public';
import { AuthService } from '../services/auth';
import { of } from 'rxjs';

const item = { skuId: '42', familyId: '7', name: '玫瑰護手霜', label: '標準', description: '滋潤不黏膩', imageId: '9',
  pointsEach: 300, stock: 5, perOrderLimit: 2, startsAt: null, endsAt: null };

describe('public points mall', () => {
  let h: HttpTestingController;
  function setup(user: object | null, id = '42') {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
      { provide: AuthService, useValue: { getUser: () => user, loginStatus$: of(!!user) } },
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ skuId: id }) } } }] });
    h = TestBed.inject(HttpTestingController);
  }
  afterEach(() => h.verify());

  it('lets guests browse the catalog without any member request', () => {
    setup(null);
    const f = TestBed.createComponent(MallCatalog);
    h.expectOne((r) => r.url.endsWith('/points-mall/public/catalog')).flush({ data: [item], nextBefore: null });
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(el.textContent).toContain('玫瑰護手霜');
    expect(el.querySelector('a.card')?.getAttribute('href')).toBe('/points-mall/item/42');
    expect(el.querySelector('img')?.getAttribute('src')).toContain('/points-mall/public/assets/9');
    expect(el.textContent).toContain('登入會員');
    h.expectNone((r) => r.url.includes('/member/'));
  });

  it('detail page asks guests to sign in and offers members the redemption flow', () => {
    setup(null);
    let f = TestBed.createComponent(MallItem);
    h.expectOne((r) => r.url.endsWith('/points-mall/public/items/42')).flush(item);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('登入會員後兌換');
    expect(f.nativeElement.textContent).toContain('滋潤不黏膩');

    TestBed.resetTestingModule();
    setup({ id: 5, role: 'member' });
    f = TestBed.createComponent(MallItem);
    h.expectOne((r) => r.url.endsWith('/member/points/summary')).flush({ pending: 0, available: 100, debt: 0, expiredAwaitingWriteOff: 0,
      expiring: { within30: 0, within7: 0, nextExpiryDate: null }, lifetime: { redeemed: 0, expired: 0, revoked: 0 }, timeZone: 'Asia/Taipei', asOf: '2026-11-27' });
    h.expectOne((r) => r.url.endsWith('/points-mall/public/items/42')).flush(item);
    f.detectChanges();
    // 立即兌換 puts the item in the cart and opens the cart checkout (no separate member-centre page).
    const router = TestBed.inject(Router);
    const go = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const redeem = Array.from(f.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find((b) => b.textContent!.includes('立即兌換'))!;
    redeem.click();
    expect(go).toHaveBeenCalledWith(['/checkout']);
    expect(TestBed.inject(MallCartStore).items().map((i) => i.skuId)).toEqual(['42']);
    expect(f.nativeElement.textContent).toContain('加入購物車');
    expect(f.nativeElement.textContent).toContain('點數不足');
  });
});
