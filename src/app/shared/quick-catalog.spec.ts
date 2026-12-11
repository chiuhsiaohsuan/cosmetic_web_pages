import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { QuickCatalog } from './quick-catalog';
import { EMPTY_STOREFRONT, StorefrontContent, StorefrontContentApi } from './storefront-content';
import { CatalogApi } from '../catalog/catalog-api';
import { ComboOffer, PromotionCombosApi } from './promotion-combos';
import { PromotionEvent, PromotionEventsApi } from './promotion-events';

const ends = '2026-12-31T15:59:00.000Z';
const bundle: ComboOffer = { id: '7', name: '玫瑰雙入組', kind: 'bundle', membersOnly: false, badgeText: '', endsAt: ends, setPrice: '1900.00', regularTotal: '2160.00', items: [] };
const mix: ComboOffer = { id: '8', name: '精華任選 2 件', kind: 'mix_match', membersOnly: false, badgeText: '', endsAt: ends, minQuantity: 2, scope: 'all', familyIds: null,
  reward: { type: 'percent', percentOffBps: 1000 } };

const freeShipping: PromotionEvent = { id: '9', name: '滿千免運', kind: 'threshold', membersOnly: false, sideTitle: '', sideText: '', endsAt: ends, threshold: { minAmount: 1000, discountAmount: 0, freeShipping: true } };

function guide(content: StorefrontContent, combos: ComboOffer[], events: PromotionEvent[] = []) {
  TestBed.configureTestingModule({
    imports: [QuickCatalog],
    providers: [
      provideRouter([]),
      { provide: StorefrontContentApi, useValue: { content$: of(content) } },
      { provide: CatalogApi, useValue: { divisions: () => of({ items: [] }) } },
      { provide: PromotionCombosApi, useValue: { all$: of(combos) } },
      { provide: PromotionEventsApi, useValue: { items$: of(events) } },
    ],
  });
  const f = TestBed.createComponent(QuickCatalog);
  f.detectChanges();
  return f.componentInstance.sections().map((s) => [s.title, s.items.map((i) => i.label)]);
}

describe('選購指南: 優惠組合 lists 組合價, 搭配優惠 get their own section (065)', () => {
  it('automatic guide: 優惠組合 only while a 組合價 runs; each 搭配優惠 under 「搭配優惠」', () => {
    expect(guide(EMPTY_STOREFRONT, [bundle, mix])).toEqual([['精選', ['優惠組合']], ['搭配優惠', ['精華任選 2 件', '全部活動']]]);
  });
  it('a 搭配優惠 alone does not list the 優惠組合 page', () => {
    expect(guide(EMPTY_STOREFRONT, [mix])).toEqual([['搭配優惠', ['精華任選 2 件', '全部活動']]]);
  });
  it('custom guide: the admin names the section (e.g. 活動專區)', () => {
    const content = { ...EMPTY_STOREFRONT, catalog: [{ id: '6', title: '活動專區', source: 'mixes' as const, divisionId: null, startOpen: true }] };
    expect(guide(content, [bundle, mix])).toEqual([['活動專區', ['精華任選 2 件', '全部活動']]]);
  });
  it('「全部活動」 (活動專區) shows while a 滿額優惠 or 點數贈點 runs, even without 搭配優惠', () => {
    expect(guide(EMPTY_STOREFRONT, [], [freeShipping])).toEqual([['搭配優惠', ['全部活動']]]);
  });
  it('no 「全部活動」 while only 組合價 run', () => {
    expect(guide(EMPTY_STOREFRONT, [bundle])).toEqual([['精選', ['優惠組合']]]);
  });
});
