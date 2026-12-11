import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { Promotions } from './promotions';
import { Promotion, bpsFromZhe, isoToTaipeiInput, summary, taipeiInputToIso, zheFromBps } from '../../services/promotions-admin';
import { dialogs } from '../../shared/dialog';

const promo = (over: Partial<Promotion>): Promotion => ({
  id: '1', name: '開幕慶', campaignTag: '', kind: 'percent_off', scope: 'all', audience: 'all', percentOffBps: 1500, minAmount: null, discountAmount: null, freeShipping: false,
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

  it('「全部」 folds away promotions over 30 days past their end; their tabs and 顯示 list them, 50 rows at a time', () => {
    const day = 86_400_000, at = (d: number) => new Date(Date.now() + d * day).toISOString();
    const old = [1, 2, 3].map((n) => promo({ id: 'old' + n, name: '舊活動' + n, status: 'ended', enabled: true, startsAt: at(-90), endsAt: at(-31 - n) }));
    const offOld = promo({ id: 'off', name: '停用舊活動', status: 'disabled', enabled: false, startsAt: at(-90), endsAt: at(-40) });
    const recent = promo({ id: 'recent', name: '剛結束', status: 'ended', startsAt: at(-20), endsAt: at(-5) });
    const running = Array.from({ length: 55 }, (_, n) => promo({ id: 'r' + n, name: '進行' + n, status: 'active', startsAt: at(-1), endsAt: at(10) }));
    const f = open([...running, recent, ...old, offOld]);
    const el: HTMLElement = f.nativeElement;
    const names = () => [...el.querySelectorAll('.promo-table tbody strong')].map((s) => s.textContent);
    const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>('.promo-table button')].find((b) => b.textContent!.includes(text))!;
    expect(names().length).toBe(50);
    expect(el.textContent).toContain('顯示更多（還有 6 個）');
    expect(el.textContent).toContain('另有 4 個結束超過 30 天的活動已收起。');
    button('顯示更多').click(); f.detectChanges();
    expect(names()).toContain('剛結束');
    expect(names()).not.toContain('舊活動1');
    button('顯示').click(); f.detectChanges();
    expect(names().length).toBe(50); // back to the first page
    button('顯示更多').click(); f.detectChanges();
    expect(names()).toEqual(expect.arrayContaining(['舊活動1', '舊活動3', '停用舊活動']));
    button('收起結束超過 30 天的活動').click(); f.detectChanges();
    [...el.querySelectorAll<HTMLButtonElement>('.filters button')].find((b) => b.textContent!.includes('已結束'))!.click(); f.detectChanges();
    expect(names()).toEqual(['剛結束', '舊活動1', '舊活動2', '舊活動3']);
    expect(el.textContent).not.toContain('已收起');
  });

  it('says when the storefront cannot show a live promotion because its products are not on sale', () => {
    const f = open([promo({ id: '1', kind: 'sale_price', status: 'active', notShown: '特價的規格目前都沒有上架，前台不會顯示。' }), promo({ id: '2', status: 'active', notShown: null })]);
    const hints = [...f.nativeElement.querySelectorAll('.not-shown')].map((x: Element) => x.textContent);
    expect(hints).toEqual(['特價的規格目前都沒有上架，前台不會顯示。']);
  });

  it('searches by name, old ones included, and says when nothing matches', async () => {
    const day = 86_400_000, at = (d: number) => new Date(Date.now() + d * day).toISOString();
    const f = open([promo({ id: '1', name: '聖誕 85 折', status: 'active' }), promo({ id: '2', name: '去年聖誕特價', status: 'ended', startsAt: at(-400), endsAt: at(-360) }),
      promo({ id: '3', name: '滿千免運', status: 'active' })]);
    const el: HTMLElement = f.nativeElement;
    const names = () => [...el.querySelectorAll('.promo-table tbody strong')].map((s) => s.textContent);
    const search = el.querySelector<HTMLInputElement>('input.name-search')!;
    expect(names()).toEqual(['聖誕 85 折', '滿千免運']);
    search.value = '聖誕'; search.dispatchEvent(new Event('input')); f.detectChanges(); await f.whenStable(); f.detectChanges();
    expect(names()).toEqual(['聖誕 85 折', '去年聖誕特價']);
    expect(el.textContent).not.toContain('已收起');
    search.value = '母親節'; search.dispatchEvent(new Event('input')); f.detectChanges(); await f.whenStable(); f.detectChanges();
    expect(el.textContent).toContain('找不到名稱含「母親節」的活動。');
  });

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

  it('活動標籤: rows show their tag, the tag filters the list, and the editor sends it', () => {
    const f = open([promo({ campaignTag: '聖誕優惠' }), promo({ id: '2', name: '開幕', campaignTag: '開幕慶' }), promo({ id: '3', name: '無標籤' })]);
    const c = f.componentInstance;
    expect(c.campaignTags()).toEqual(['開幕慶', '聖誕優惠'].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
    // The editor also suggests the tags used on 優惠券.
    http.expectOne((r) => r.url.endsWith('/admin/promotions/campaign-tags')).flush({ items: ['會員禮', '聖誕優惠'] });
    expect(c.suggestedTags()).toEqual(['開幕慶', '聖誕優惠', '會員禮'].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
    (f.nativeElement.querySelector('.campaign-tag') as HTMLButtonElement).click(); f.detectChanges();
    expect(c.tagFilter()).toBe('聖誕優惠');
    expect(f.nativeElement.querySelectorAll('.promo-table tbody tr').length).toBe(1);
    expect(c.count('all')).toBe(1);
    c.startEdit(promo({ campaignTag: '聖誕優惠' }));
    c.draft.campaignTag = '  開幕慶 ';
    expect(c.payload().campaignTag).toBe('開幕慶');
    c.startEdit(promo({ campaignTag: '聖誕優惠' }), true);
    expect(c.draft.campaignTag).toBe('聖誕優惠'); // a copy keeps the tag
  });

  it('only a switched-off promotion can be deleted, after asking', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    const f = open([promo({ status: 'active' }), promo({ id: '2', name: '停用活動', enabled: false, status: 'disabled' })]);
    const rows = f.nativeElement.querySelectorAll('.promo-table tbody tr');
    expect(rows[0].textContent).not.toContain('刪除');
    expect(rows[1].textContent).toContain('刪除');
    const c = f.componentInstance;
    await c.remove(promo({ status: 'active' }));
    expect(confirm).not.toHaveBeenCalled();
    const off = promo({ id: '2', name: '停用活動', enabled: false, status: 'disabled' });
    await c.remove(off);
    http.expectNone((r) => r.method === 'DELETE');
    confirm.mockResolvedValue(true);
    await c.remove(off);
    const req = http.expectOne((r) => r.method === 'DELETE');
    expect(req.request.url).toMatch(/\/admin\/promotions\/2$/);
    expect(req.request.params.get('version')).toBe('3');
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
  it('lists every product when the picker opens, 40 at a time with 顯示更多商品', async () => {
    const f = open(); const c = f.componentInstance;
    const fam = (id: string) => ({ familyId: id, name: '商品' + id, skus: [{ skuId: id, pointsOnly: false }] });
    c.browse();
    const first = http.expectOne((r) => r.url.includes('/families'));
    expect(first.request.params.get('q')).toBeNull();
    expect(first.request.params.get('page')).toBe('1');
    first.flush({ items: Array.from({ length: 40 }, (_, i) => fam(String(i + 1))), total: 45 });
    await Promise.resolve(); await Promise.resolve();
    expect(c.searchResults().length).toBe(40);
    expect(c.searchMore()).toBe(true);
    c.browse(); // already listed: no second request
    http.expectNone((r) => r.url.includes('/families'));
    c.showMore();
    const second = http.expectOne((r) => r.url.includes('/families'));
    expect(second.request.params.get('page')).toBe('2');
    second.flush({ items: Array.from({ length: 5 }, (_, i) => fam(String(i + 41))), total: 45 });
    await Promise.resolve(); await Promise.resolve();
    expect(c.searchResults().length).toBe(45);
    expect(c.searchMore()).toBe(false);
  });

  it('分區搭配: each 區 gets its own range and quantity, and the list names the 區', () => {
    const f = open(); const c = f.componentInstance;
    c.startCreate('mix_match');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.name = '精華配乳霜'; c.draft.zoned = true; c.draft.mixReward = 'set'; c.draft.setPrice = 1500;
    c.save();
    expect(c.formError()).toBe('請選擇 A 區的適用範圍。');
    c.activeZone = 0; c.toggleTarget('category', '3');
    c.activeZone = 1; c.toggleTarget('category', '4');
    expect(c.draft.targets).toEqual([]); // the 區 hold the ranges
    c.addZone(); expect([c.draft.zones.length, c.activeZone]).toEqual([3, 2]);
    c.removeZone(2); expect(c.draft.zones.length).toBe(2);
    c.draft.zones[1].quantity = 2;
    expect(c.zonesText()).toBe('A 區 1 件 + B 區 2 件');
    c.save();
    const req = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/admin/promotions'));
    expect(req.request.body).toEqual(expect.objectContaining({ kind: 'mix_match', scope: 'targets', targets: [], minQuantity: 3, setPrice: 1500,
      zones: [{ quantity: 1, targets: [{ type: 'category', id: '3' }] }, { quantity: 2, targets: [{ type: 'category', id: '4' }] }] }));
    req.flush({ item: promo({}) });
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/promotions')).flush({ items: [] });
    expect(summary(promo({ kind: 'mix_match', percentOffBps: null, setPrice: 1500, minQuantity: 3,
      zones: [{ quantity: 1, targets: [{ type: 'category', id: '3' }] }, { quantity: 2, targets: [{ type: 'category', id: '4' }] }] }))).toBe('A 區 1 件 + B 區 2 件 NT$ 1,500');
  });

  it('搭配優惠 範圍檢查: each 區 with its products, the ones on 打折 that do not count, and empty 區', () => {
    const f = open(); const c = f.componentInstance;
    c.startCreate('mix_match');
    http.match((r) => r.url.includes('/taxonomy')).forEach((r) => r.flush({ divisions: [], groups: [], categories: [] }));
    c.draft.name = '分區'; c.draft.zoned = true; c.draft.mixReward = 'set'; c.draft.setPrice = 2500;
    c.activeZone = 0; c.toggleTarget('category', '3'); c.activeZone = 1; c.toggleTarget('category', '4');
    c.runPreview();
    const req = http.expectOne((r) => r.url.endsWith('/admin/promotions/preview'));
    expect(req.request.body.zones.length).toBe(2);
    req.flush({ rows: [], total: 0, overlaps: [], coverage: { zones: [
      { count: 2, names: ['保濕露', '玫瑰精華'], discounted: 1, membersDiscounted: 2 }, { count: 0, names: [], discounted: 0, membersDiscounted: 0 }], overlap: [] } });
    f.detectChanges();
    const items = [...f.nativeElement.querySelectorAll('.coverage li')].map((x: any) => x.textContent.replace(/\s+/g, ' ').trim());
    expect(items[0]).toContain('上架中 2 項：保濕露、玫瑰精華');
    expect(items[0]).toContain('其中 1 項目前有打折或特價，不會計入。');
    expect(items[0]).toContain('另有 1 項因會員限定的打折而不計入');
    expect(items[1]).toContain('目前沒有上架中的商品');
    c.addZone(); expect(c.preview()).toBeNull();
  });
});
