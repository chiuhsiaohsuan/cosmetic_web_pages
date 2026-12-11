import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { EventsPage } from './events-page';
import { ComboOffer, PromotionCombosApi } from '../shared/promotion-combos';
import { PromotionEvent, PromotionEventsApi, eventHeadline, validEvent, zhe } from '../shared/promotion-events';
import { EMPTY_STOREFRONT, StorefrontContent, StorefrontContentApi } from '../shared/storefront-content';

const ends = '2026-12-31T15:59:00.000Z';
const bundle: ComboOffer = { id: '7', name: '玫瑰雙入組', kind: 'bundle', membersOnly: false, badgeText: '', endsAt: ends, setPrice: '1900.00', regularTotal: '2160.00', items: [] };
const mix: ComboOffer = { id: '8', name: '精華任選 2 件', kind: 'mix_match', membersOnly: false, badgeText: '', endsAt: ends, minQuantity: 2, scope: 'all', familyIds: null,
  reward: { type: 'percent', percentOffBps: 1000 } };
const threshold: PromotionEvent = { id: '9', name: '滿額回饋', kind: 'threshold', membersOnly: false, sideTitle: '', sideText: '年終限定', endsAt: ends, threshold: { minAmount: 3000, discountAmount: 300, freeShipping: true } };
const bonus: PromotionEvent = { id: '10', name: '雙倍點數', kind: 'bonus_points', membersOnly: true, sideTitle: '', sideText: '', endsAt: ends, bonus: { minAmount: 0, bonusPoints: null, pointsMultiplier: 2 } };

const members9: PromotionEvent = { id: '11', name: '會員 9 折', kind: 'percent_off', membersOnly: true, sideTitle: '', sideText: '', endsAt: ends, percent: { percentOffBps: 1000, scope: 'all', targets: [] } };
const tagged: PromotionEvent = { id: '12', name: '聖誕 85 折', kind: 'percent_off', membersOnly: false, sideTitle: '', sideText: '', endsAt: ends,
  percent: { percentOffBps: 1500, scope: 'targets', targets: [{ type: 'tag', id: '4', name: '聖誕送禮' }] } };
const sale: PromotionEvent = { id: '13', name: '年終特價', kind: 'sale_price', membersOnly: false, sideTitle: '', sideText: '', endsAt: ends,
  sale: { count: 10, families: [{ id: '7', name: '玫瑰精華' }, { id: '9', name: '化妝水' }] } };

function open(combos: ComboOffer[], events: PromotionEvent[], content: StorefrontContent = EMPTY_STOREFRONT) {
  TestBed.configureTestingModule({
    imports: [EventsPage],
    providers: [
      provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
      { provide: PromotionCombosApi, useValue: { all$: of(combos) } },
      { provide: PromotionEventsApi, useValue: { items$: of(events) } },
      { provide: StorefrontContentApi, useValue: { content$: of(content) } },
    ],
  });
  const f = TestBed.createComponent(EventsPage);
  f.detectChanges();
  return f.nativeElement as HTMLElement;
}

describe('活動專區', () => {
  it('one line per kind: 滿額 discount and free shipping, points multiplier or extra points', () => {
    expect(eventHeadline(threshold)).toBe('滿 NT$ 3,000 折 NT$ 300・免運');
    expect(eventHeadline({ ...threshold, threshold: { minAmount: 1000, discountAmount: 0, freeShipping: true } })).toBe('滿 NT$ 1,000 免運');
    expect(eventHeadline(bonus)).toBe('點數 2 倍');
    expect(eventHeadline({ ...bonus, bonus: { minAmount: 2000, bonusPoints: 200, pointsMultiplier: null } })).toBe('滿 NT$ 2,000 加贈 200 點');
  });
  it('打折 and 特價 in one line: 折數 as said in Taiwan', () => {
    expect([zhe(1000), zhe(1500), zhe(5000), zhe(1250)]).toEqual(['9 折', '85 折', '5 折', '87.5 折']);
    expect(eventHeadline(members9)).toBe('全館 9 折');
    expect(eventHeadline(tagged)).toBe('指定商品 85 折');
    expect(eventHeadline(sale)).toBe('10 項商品特價');
    expect(validEvent(sale)).toBe(true);
    expect(validEvent({ ...members9, percent: { ...members9.percent!, percentOffBps: 10000 } })).toBe(false);
  });
  it('打折與特價 first, with the range, the products and 「去逛逛」 to where they are', () => {
    const el = open([mix], [threshold, members9, tagged, sale]);
    expect([...el.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['打折與特價', '搭配優惠', '滿額優惠']);
    expect(el.textContent).toContain('打折・會員限定');
    expect(el.textContent).toContain('適用：聖誕送禮');
    expect(el.textContent).toContain('等 10 項');
    const go = [...el.querySelectorAll<HTMLAnchorElement>('a.go')].map((a) => a.getAttribute('href'));
    expect(go).toEqual(['/products', '/products?tag=4', '/products', '/products']);
    expect(el.querySelector('.links a')!.getAttribute('href')).toBe('/products/family/7');
  });
  it('drops malformed entries', () => {
    expect(validEvent(threshold)).toBe(true);
    expect(validEvent({ ...threshold, id: 'x' })).toBe(false);
    expect(validEvent({ ...threshold, kind: 'percent_off' })).toBe(false);
    expect(validEvent({ ...bonus, bonus: { minAmount: 0, bonusPoints: null, pointsMultiplier: null } })).toBe(false);
  });
  it('lists 搭配優惠, 滿額優惠 and 點數活動 in their own sections; 組合價 stay on 優惠組合, linked', () => {
    const el = open([bundle, mix], [threshold, bonus]);
    expect([...el.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['搭配優惠', '滿額優惠', '點數活動']);
    expect(el.querySelector('h1')!.textContent).toBe('活動專區');
    expect(el.textContent).toContain('精華任選 2 件');
    expect(el.textContent).not.toContain('玫瑰雙入組');
    expect(el.textContent).toContain('滿 NT$ 3,000 折 NT$ 300・免運');
    expect(el.textContent).toContain('年終限定');
    expect(el.textContent).toContain('點數活動・會員限定');
    expect(el.querySelector('a.more, .more a')!.getAttribute('href')).toBe('/offers');
  });
  it('takes its name from the 選購指南 section of 搭配優惠, and says when nothing runs', () => {
    const content = { ...EMPTY_STOREFRONT, catalog: [{ id: '6', title: '本月活動', source: 'mixes' as const, divisionId: null, startOpen: true }] };
    const el = open([], [], content);
    expect(el.querySelector('h1')!.textContent).toBe('本月活動');
    expect(el.textContent).toContain('目前沒有進行中的活動。');
    expect(el.querySelector('h2')).toBeNull();
  });
});
