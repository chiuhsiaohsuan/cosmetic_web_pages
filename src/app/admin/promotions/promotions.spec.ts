import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { Promotions } from './promotions';
import { Promotion, bpsFromZhe, isoToTaipeiInput, summary, taipeiInputToIso, zheFromBps } from '../../services/promotions-admin';
import { dialogs } from '../../shared/dialog';

const promo = (over: Partial<Promotion>): Promotion => ({
  id: '1', name: '開幕慶', kind: 'percent_off', scope: 'all', audience: 'all', percentOffBps: 1500, minAmount: null, discountAmount: null, freeShipping: false,
  bonusPoints: null, pointsMultiplier: null, badgeText: '', bannerText: '', sideTitle: '', sideText: '',
  startsAt: '2026-12-09T16:00:00.000Z', endsAt: '2026-12-31T15:59:00.000Z', enabled: true, status: 'scheduled', version: '3', updatedAt: '2026-12-06T00:00:00.000Z',
  minQuantity: null, setPrice: null, targets: [], prices: [], items: [], ...over,
});

describe('行銷活動 helpers', () => {
  it('turns 折數 into percent off and back (85 折 = 15% off, 9 折 entered as 90)', () => {
    expect(bpsFromZhe(85)).toBe(1500);
    expect(bpsFromZhe(90)).toBe(1000);
    expect(zheFromBps(1500)).toBe(85);
  });
  it('enters and shows times in Taipei', () => {
    expect(taipeiInputToIso('2026-12-10T00:00')).toBe('2026-12-10T00:00:00+08:00');
    expect(isoToTaipeiInput('2026-12-09T16:00:00.000Z')).toBe('2026-12-10T00:00');
  });
  it('summarises each kind in one line', () => {
    expect(summary(promo({}))).toBe('全館 85 折');
    expect(summary(promo({ percentOffBps: 1000, scope: 'targets', targets: [{ type: 'category', id: '3' }] }))).toBe('指定 1 個範圍 9 折');
    expect(summary(promo({ kind: 'sale_price', prices: [{ skuId: '7', price: 3990 }, { skuId: '8', price: 6990 }] }))).toBe('2 個規格特價');
    expect(summary(promo({ kind: 'threshold', minAmount: 3000, discountAmount: 300, freeShipping: true }))).toBe('滿 NT$ 3,000 折 NT$ 300・免運');
    expect(summary(promo({ kind: 'threshold', minAmount: 3000, freeShipping: true }))).toBe('滿 NT$ 3,000 免運');
    expect(summary(promo({ kind: 'bonus_points', minAmount: 0, pointsMultiplier: 2 }))).toBe('點數 2 倍');
    expect(summary(promo({ kind: 'bonus_points', minAmount: 2000, bonusPoints: 200 }))).toBe('滿 NT$ 2,000 加贈 200 點');
    expect(summary(promo({ audience: 'members', percentOffBps: 1000 }))).toBe('會員限定・全館 9 折');
    expect(summary(promo({ kind: 'bonus_points', audience: 'members', minAmount: 0, pointsMultiplier: 2 }))).toBe('點數 2 倍'); // always members: no label
    expect(summary(promo({ kind: 'mix_match', minQuantity: 3, percentOffBps: null, setPrice: 1000 }))).toBe('全館任選 3 件 NT$ 1,000');
    expect(summary(promo({ kind: 'mix_match', minQuantity: 2, percentOffBps: 1000 }))).toBe('全館任選 2 件 9 折');
    expect(summary(promo({ kind: 'mix_match', scope: 'targets', targets: [{ type: 'category', id: '3' }], minQuantity: 2, percentOffBps: null, discountAmount: 200 }))).toBe('指定 1 個範圍任選 2 件折 NT$ 200');
    expect(summary(promo({ kind: 'bundle', percentOffBps: null, setPrice: 1980, items: [
      { skuId: '7', quantity: 1, familyName: '精華', label: '', regularPrice: 1200, memberPrice: null },
      { skuId: '8', quantity: 2, familyName: '乳霜', label: '', regularPrice: 600, memberPrice: null }] }))).toBe('3 件組合價 NT$ 1,980');
  });
});

describe('後台 › 行銷活動', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [Promotions], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { vi.restoreAllMocks(); });
  function open(items: Promotion[] = []) {
    const f = TestBed.createComponent(Promotions);
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/admin/promotions') && r.method === 'GET').flush({ items });
    f.detectChanges();
    return f;
  }

  it('lists promotions with status filters and says which kinds checkout applies so far', () => {
    const f = open([promo({}), promo({ id: '2', name: '停用活動', enabled: false, status: 'disabled' })]);
    const text = f.nativeElement.textContent;
    expect(text).toContain('所有活動都已套用');
    expect(text).toContain('全館 85 折');
    f.componentInstance.filter.set('disabled'); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.promo-table tbody tr').length).toBe(1);
    expect(f.nativeElement.querySelector('.promo-table tbody').textContent).toContain('停用活動');
  });

  it('checks each kind before sending, and sends Taipei times and 折數 as percent off', () => {
    const c = open().componentInstance;
    c.startCreate('percent_off');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.name = '開幕全館'; c.draft.starts = '2026-12-10T00:00'; c.draft.ends = '2026-12-31T23:59'; c.draft.zhe = 85;
    c.draft.scope = 'targets';
    c.save();
    expect(c.formError()).toContain('至少一個');
    http.expectNone((r) => r.method === 'POST');
    c.toggleTarget('category', '3');
    c.save();
    const req = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/admin/promotions'));
    expect(req.request.body).toEqual(expect.objectContaining({
      kind: 'percent_off', audience: 'all', percentOffBps: 1500, scope: 'targets', targets: [{ type: 'category', id: '3' }],
      startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-31T23:59:00+08:00', enabled: true,
    }));
    req.flush({ item: promo({ name: '開幕全館' }) });
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/promotions')).flush({ items: [] });
    expect(c.message()).toContain('開幕全館');
  });

  it('a sale price must be below the regular price; 滿額 needs a discount or free shipping', () => {
    const c = open().componentInstance;
    c.startCreate('sale_price');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.name = '特價';
    c.draft.prices = [{ skuId: '7', familyName: '水嫩精華', label: '30mL', regularPrice: 4850, memberPrice: 3880, price: 4850 }];
    c.save();
    expect(c.formError()).toContain('須低於原價');
    c.changeKind('threshold');
    c.draft.minAmount = 3000;
    c.save();
    expect(c.formError()).toContain('折抵金額或勾選免運');
    http.expectNone((r) => r.method === 'POST');
  });

  it('editing keeps the version for conflict checks and the kind cannot change', () => {
    const c = open([promo({})]).componentInstance;
    c.startEdit(promo({}));
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.changeKind('threshold');
    expect(c.draft.kind).toBe('percent_off');
    c.save();
    const req = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/admin/promotions/1'));
    expect(req.request.body.expectedVersion).toBe('3');
    req.flush({ message: '活動已被修改，請重新整理後再試' }, { status: 409, statusText: 'Conflict' });
    expect(c.formError()).toContain('重新整理');
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/promotions')).flush({ items: [] });
  });

  it('asks before switching a promotion off', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    const c = open([promo({ status: 'active' })]).componentInstance;
    await c.toggleEnabled(promo({ status: 'active' }));
    expect(confirm).toHaveBeenCalled();
    http.expectNone((r) => r.method === 'PATCH');
    confirm.mockResolvedValue(true);
    await c.toggleEnabled(promo({ status: 'active' }));
    expect(http.expectOne((r) => r.method === 'PATCH').request.body).toEqual({ enabled: false, expectedVersion: '3' });
  });

  it('a 會員限定 promotion is sent as members only, and guests are shown paying the regular price', () => {
    const c = open().componentInstance;
    c.startCreate('percent_off');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.audience = 'members';
    expect(c.payload().audience).toBe('members');
    expect(c.guestPays({ regularPrice: '880.00', promotionPrice: '792.00' })).toBe(880);
    c.changeKind('bonus_points');
    c.draft.audience = 'all';
    expect(c.payload().audience).toBe('members');
  });

  it('a copy starts switched off with a new name and no id', () => {
    const c = open([promo({})]).componentInstance;
    c.startEdit(promo({ badgeText: '開幕首選' }), true);
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    expect(c.draft).toEqual(expect.objectContaining({ id: null, version: null, enabled: false, name: '開幕慶（複製）', badgeText: '開幕首選', zhe: 85 }));
  });

  it('搭配優惠: items per set and exactly one reward are sent; the range is required when not the whole site', () => {
    const c = open().componentInstance;
    c.startCreate('mix_match');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.name = '任選 3 件';
    c.draft.minQuantity = 1;
    c.save();
    expect(c.formError()).toContain('2～20');
    c.draft.minQuantity = 3; c.draft.mixReward = 'set'; c.draft.setPrice = null;
    c.save();
    expect(c.formError()).toContain('每組價格');
    c.draft.setPrice = 1000;
    expect(c.mixExample()).toContain('NT$ 1,000');
    c.save();
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual(expect.objectContaining({ kind: 'mix_match', scope: 'all', minQuantity: 3, setPrice: 1000 }));
    expect(req.request.body.percentOffBps).toBeUndefined();
  });

  it('搭配優惠 and 打折 may cover the products of a 商品標籤', () => {
    const f = open();
    const c = f.componentInstance;
    c.startCreate('mix_match');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    http.expectOne((r) => r.url.endsWith('/admin/storefront/tags')).flush({ items: [
      { id: '5', name: '優惠組合', tone: 'gold', shape: 'outline', sortOrder: 1, showInNav: true, active: true, version: '1', productCount: 4 }] });
    c.draft.name = '標籤任選 2 件'; c.draft.minQuantity = 2; c.draft.mixReward = 'set'; c.draft.setPrice = 1500; c.draft.scope = 'targets';
    f.detectChanges();
    expect(f.nativeElement.querySelector('.tag-targets')?.textContent).toContain('優惠組合');
    c.save();
    expect(c.formError()).toContain('標籤');
    c.toggleTarget('tag', '5');
    expect(c.tagName('5')).toBe('優惠組合');
    c.save();
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual(expect.objectContaining({ kind: 'mix_match', scope: 'targets', targets: [{ type: 'tag', id: '5' }] }));
    req.flush({ item: {} });
    // The same range on 打折 is sent as is.
    c.startCreate('percent_off');
    c.draft.name = '標籤 9 折'; c.draft.zhe = 90; c.draft.scope = 'targets'; c.draft.targets = [{ type: 'tag', id: '5' }];
    f.detectChanges();
    expect(f.nativeElement.querySelector('.tag-targets')).toBeTruthy();
    c.save();
    const off = http.expectOne((r) => r.method === 'POST');
    expect(off.request.body).toEqual(expect.objectContaining({ kind: 'percent_off', scope: 'targets', targets: [{ type: 'tag', id: '5' }] }));
  });

  it('組合價: options with quantities and a set price below their regular total', () => {
    const c = open().componentInstance;
    c.startCreate('bundle');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.name = '精華組合';
    c.save();
    expect(c.formError()).toContain('組合內容');
    const fam = { familyId: '3', name: '水嫩精華', skus: [{ skuId: '7', label: '30mL', regularPrice: '1200.00', memberPrice: '1080.00' }, { skuId: '8', label: '50mL', regularPrice: '1800.00', memberPrice: null }] } as any;
    c.addBundleItem(fam, fam.skus[0]);
    c.addBundleItem(fam, fam.skus[0]); // the same option again: quantity 2
    c.addBundleItem(fam, fam.skus[1]);
    expect(c.draft.items.map((x) => [x.skuId, x.quantity])).toEqual([['7', 2], ['8', 1]]);
    c.draft.setPrice = 4200;
    c.save();
    expect(c.formError()).toContain('低於組合內容的原價合計');
    c.draft.setPrice = 3600;
    expect(c.bundleTotals()).toEqual({ regular: 4200, member: 3960, saveRegular: 600, saveMember: 360 });
    c.save();
    expect(http.expectOne((r) => r.method === 'POST').request.body).toEqual(expect.objectContaining({
      kind: 'bundle', setPrice: 3600, items: [{ skuId: '7', quantity: 2 }, { skuId: '8', quantity: 1 }],
    }));
  });
});
