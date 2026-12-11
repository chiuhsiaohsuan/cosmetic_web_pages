import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { StorefrontAdmin } from './storefront-admin';
import { dialogs } from '../../shared/dialog';
import { QuickCatalog } from '../../shared/quick-catalog';
import { safeLink } from '../../shared/storefront-content';

const tag = (over: object = {}) => ({ id: '1', name: '開幕首選', tone: 'gold', shape: 'ribbon', sortOrder: 1, showInNav: true, active: true, version: '1', productCount: 0, ...over });

describe('後台 › 前台展示', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [StorefrontAdmin], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  function open() {
    const f = TestBed.createComponent(StorefrontAdmin);
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/storefront/tags')).flush({ items: [tag(), tag({ id: '2', name: '聖誕送禮', tone: 'green' })] });
    http.expectOne((r) => r.url.endsWith('/storefront/product-tags')).flush({ total: 1, items: [{ familyId: '7', name: 'PDRN 精華', status: 'active', tagIds: ['1'], displayTagId: '1' }] });
    http.expectOne((r) => r.url.endsWith('/storefront/blocks')).flush({ items: [] });
    http.expectOne((r) => r.url.endsWith('/storefront/catalog-sections')).flush({ items: sections });
    http.expectOne((r) => r.url.endsWith('/admin/promotions')).flush({ items: promotions });
    http.expectOne((r) => r.url.endsWith('/taxonomy')).flush({ divisions: [{ id: '2', code: 'beauty', name: '美妝', sort_order: 1, is_active: true, show_in_nav: true, version: '1' }], groups: [], categories: [] });
    f.detectChanges();
    return f;
  }
  let sections: object[] = [];
  let promotions: object[] = [];
  beforeEach(() => { sections = []; promotions = []; });

  it('公告列與小卡片 also lists the texts set in 行銷活動 (running or upcoming), edited there', () => {
    const p = (over: object) => ({ id: '1', name: '開幕慶', campaignTag: '開幕慶', bannerText: '', sideTitle: '', sideText: '', status: 'active', startsAt: '2026-12-09T16:00:00.000Z', endsAt: '2026-12-31T15:59:00.000Z', ...over });
    promotions = [p({ bannerText: '開幕慶全館 9 折' }), p({ id: '2', name: '聖誕', sideTitle: '聖誕滿額禮', sideText: '滿 NT$ 2,000 送小樣', status: 'scheduled' }),
      p({ id: '3', name: '舊活動', bannerText: '已結束的公告', status: 'ended' }), p({ id: '4', name: '停用', sideTitle: '停用的卡', status: 'disabled' })];
    const f = open();
    f.componentInstance.tab.set('notices'); f.detectChanges();
    const boxes = f.nativeElement.querySelectorAll('.promo-notices');
    expect(boxes.length).toBe(2);
    expect(boxes[0].textContent).toContain('開幕慶全館 9 折');
    expect(boxes[0].textContent).toContain('顯示中');
    expect(boxes[1].textContent).toContain('聖誕滿額禮');
    expect(boxes[1].textContent).toContain('未開始');
    expect(f.nativeElement.textContent).not.toContain('已結束的公告');
    expect(f.nativeElement.textContent).not.toContain('停用的卡');
    expect(boxes[0].querySelector('a').getAttribute('href')).toBe('/admin/promotions');
  });

  it('商品排序: pinned products move by drag or ↑↓ and are added or removed; every change saves the whole list, one save at a time', async () => {
    const f = open(), c = f.componentInstance;
    const rose = { familyId: '8', name: '玫瑰精華', status: 'draft' }, pdrn = { familyId: '7', name: 'PDRN 精華', status: 'active' };
    c.openPins();
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/storefront/pins')).flush({ ready: true, items: [pdrn] });
    http.expectOne((r) => r.url.endsWith('/storefront/product-tags')).flush({ total: 2, items: [
      { ...pdrn, tagIds: [], displayTagId: null }, { ...rose, tagIds: [], displayTagId: null }] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('.pin-results')!.textContent).toContain('已置頂');
    c.pin(c.pinResults()[1]);
    const first = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/storefront/pins'));
    expect(first.request.body).toEqual({ familyIds: ['7', '8'] });
    // While that save runs, quick moves go out afterwards as one save of the final order.
    c.movePin(1, -1); c.movePin(0, 1);
    expect(c.pinState()).toBe('saving');
    first.flush({ ready: true, items: [pdrn, rose] });
    await f.whenStable();
    const second = http.expectOne((r) => r.method === 'PUT');
    expect(second.request.body).toEqual({ familyIds: ['7', '8'] });
    second.flush({ ready: true, items: [pdrn, rose] });
    await f.whenStable(); f.detectChanges();
    expect(c.pinState()).toBe('saved');
    expect(el.querySelector('.pin-table')!.textContent).toContain('草稿・前台不顯示');
    // Drag the second row above the first.
    const ev = () => ({ preventDefault() {}, dataTransfer: null }) as unknown as DragEvent;
    c.pinDrag.start(1, ev()); c.pinDrag.enter(0, ev()); c.pinDrag.drop(0, ev());
    const dragged = http.expectOne((r) => r.method === 'PUT');
    expect(dragged.request.body).toEqual({ familyIds: ['8', '7'] });
    dragged.flush({ ready: true, items: [rose, pdrn] });
    await f.whenStable();
    c.unpin(c.pins()[0]);
    const failed = http.expectOne((r) => r.method === 'PUT');
    expect(failed.request.body).toEqual({ familyIds: ['7'] });
    failed.flush({ message: '置頂商品儲存失敗' }, { status: 500, statusText: 'x' });
    await f.whenStable(); f.detectChanges();
    expect(c.pinState()).toBe('failed');
    expect(el.querySelector('.pin-state')!.textContent).toContain('重試');
  });

  it('商品排序 before 060 says the database is not ready', () => {
    const f = open(), c = f.componentInstance;
    c.openPins();
    http.expectOne((r) => r.url.endsWith('/storefront/pins')).flush({ ready: false, items: [] });
    http.expectOne((r) => r.url.endsWith('/storefront/product-tags')).flush({ total: 0, items: [] });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('資料庫尚未套用 060');
  });

  it('a product\'s shown tag stays one of its tags; quick clicks save by themselves, once', async () => {
    vi.useFakeTimers();
    const c = open().componentInstance;
    const row = c.rows()[0];
    c.toggleRowTag(row, '2');
    c.setDisplay(c.rows()[0], '2');
    c.toggleRowTag(c.rows()[0], '2'); // removing the shown tag shows the first remaining one
    expect(c.rows()[0]).toEqual(expect.objectContaining({ tagIds: ['1'], displayTagId: '1', dirty: true }));
    c.toggleRowTag(c.rows()[0], '2');
    c.setDisplay(c.rows()[0], '');
    c.toggleRowTag(c.rows()[0], '2'); // 不顯示 stays 不顯示
    expect(c.rows()[0].displayTagId).toBeNull();
    c.toggleRowTag(c.rows()[0], '2');
    c.setDisplay(c.rows()[0], '2');
    http.expectNone((r) => r.method === 'PUT');
    vi.advanceTimersByTime(500);
    const req = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/product-tags/7'));
    expect(req.request.body).toEqual({ tagIds: ['1', '2'], displayTagId: '2' });
    expect(c.rows()[0].saving).toBe(true);
    req.flush({ item: { familyId: '7', tagIds: ['1', '2'], displayTagId: '2' } });
    await vi.runAllTimersAsync();
    http.expectOne((r) => r.url.endsWith('/storefront/tags')).flush({ items: [tag(), tag({ id: '2', name: '聖誕送禮', tone: 'green' })] });
    expect(c.rows()[0]).toEqual(expect.objectContaining({ dirty: false, saving: false, saved: true }));
    expect(c.message()).toBe(''); // no page-wide note for each click: the row shows ✓ 已儲存
    vi.useRealTimers();
  });

  it('success notes fade after a few seconds', () => {
    vi.useFakeTimers();
    const c = open().componentInstance;
    c.notify('已儲存標籤「開幕首選」。');
    expect(c.message()).toContain('已儲存');
    vi.advanceTimersByTime(4000);
    expect(c.message()).toBe('');
    vi.useRealTimers();
  });

  it('選購指南: 改為自訂目錄 asks first; a links section is offered for new links', async () => {
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const c = open().componentInstance;
    const done = c.customize();
    await Promise.resolve();
    const rows = [
      { id: '1', title: '精選', source: 'tags', divisionId: null, sortOrder: 10, startOpen: true, active: true, version: '1' },
      { id: '2', title: '美妝', source: 'division', divisionId: '2', sortOrder: 20, startOpen: false, active: true, version: '1' },
      { id: '3', title: '更多', source: 'links', divisionId: null, sortOrder: 30, startOpen: true, active: true, version: '1' },
    ];
    http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/storefront/catalog/customize')).flush({ items: rows });
    await done;
    http.expectOne((r) => r.url.endsWith('/storefront/blocks')).flush({ items: [] });
    expect(c.sections().length).toBe(3);
    expect(c.divisionName('2')).toBe('美妝');
    c.newBlock('quick_link');
    expect(c.blockDraft!.sectionId).toBe('3');
    c.usePreset({ label: '優惠組合', url: '/offers' });
    expect([c.blockDraft!.title, c.blockDraft!.linkUrl]).toEqual(['優惠組合', '/offers']);
  });

  it('選購指南: dragging a section saves the whole order in one request; a failure reads the list again', async () => {
    const row = (id: string, title: string) => ({ id, title, source: 'links', divisionId: null, sortOrder: Number(id) * 10, startOpen: true, active: true, version: '1' });
    sections = [row('1', '精選'), row('2', '美妝'), row('3', '更多')];
    const c = open().componentInstance;
    const drag = (type: string) => ({ type, preventDefault: () => {}, dataTransfer: null } as unknown as DragEvent);
    c.dragStart(2, drag('dragstart'));
    c.dragEnter(0, drag('dragover'));
    expect(c.dragOver()).toBe(0);
    c.drop(0, drag('drop'));
    expect(c.sections().map((x) => x.title)).toEqual(['更多', '精選', '美妝']); // moved on screen at once
    await Promise.resolve();
    const req = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/catalog-sections/order'));
    expect(req.request.body).toEqual({ ids: ['3', '1', '2'] });
    req.flush({ items: [row('3', '更多'), row('1', '精選'), row('2', '美妝')] });
    await Promise.resolve(); await Promise.resolve();
    expect(c.message()).toContain('「更多」移到第 1 個');
    c.moveSection(c.sections()[0], -1); // already first: nothing to save
    http.expectNone((r) => r.url.endsWith('/catalog-sections/order'));
    c.moveSection(c.sections()[0], 1);
    await Promise.resolve();
    http.expectOne((r) => r.url.endsWith('/catalog-sections/order')).flush({ message: '目錄區塊已被修改' }, { status: 409, statusText: 'Conflict' });
    await Promise.resolve(); await Promise.resolve();
    expect(c.error()).toContain('已被修改');
    http.expectOne((r) => r.url.endsWith('/storefront/catalog-sections') && r.method === 'GET');
  });

  it('小卡片: an icon or a picture, never both', () => {
    const c = open().componentInstance;
    c.newBlock('side_card');
    expect(c.blockDraft!.icon).toBe('chat');
    c.blockDraft!.image = '/uploads/storefront/0b7d6b3e-7b8a-4d3c-9a1e-2f1c6a0d9e11.png';
    c.pickIcon('gift');
    expect([c.blockDraft!.icon, c.blockDraft!.image]).toEqual(['gift', '']);
    c.clearMedia();
    expect([c.blockDraft!.icon, c.blockDraft!.image]).toEqual(['', '']);
  });

  it('the first tag a product gets is shown on its card', () => {
    const c = open().componentInstance;
    c.rows.update((rows) => [...rows, { familyId: '8', name: 'E 精華', status: 'active', tagIds: [], displayTagId: null, dirty: false, saving: false, failed: false, saved: false }]);
    c.toggleRowTag(c.rows()[1], '2');
    expect(c.rows()[1]).toEqual(expect.objectContaining({ tagIds: ['2'], displayTagId: '2', dirty: true }));
    c.toggleRowTag(c.rows()[1], '1');
    expect(c.rows()[1].displayTagId).toBe('2');
  });

  it('批次套用 sends the selected products with the chosen tag, after asking', async () => {
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const c = open().componentInstance;
    expect(c.bulkTagId).toBe('1');
    c.rows.update((rows) => [...rows, { familyId: '8', name: 'E 精華', status: 'active', tagIds: [], displayTagId: null, dirty: false, saving: false, failed: false, saved: false }]);
    c.selectAll(true);
    expect(c.allSelected()).toBe(true);
    c.toggleSelect(c.rows()[0]);
    c.bulkTagId = '2';
    const done = c.bulkApply('add');
    await Promise.resolve();
    const req = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/storefront/tags/2/products'));
    expect(req.request.body).toEqual({ action: 'add', familyIds: ['8'] });
    req.flush({ changed: 1, shown: 1 });
    await done;
    expect(c.message()).toContain('卡片改為顯示「聖誕送禮」');
  });

  it('a tag is drawn in its chosen style and colour in the preview', () => {
    const f = open();
    const c = f.componentInstance;
    f.nativeElement.querySelector('.admin-action-create').click(); // a click marks the view for checking (zoneless)
    c.tagDraft!.name = '聖誕送禮';
    c.tagDraft!.tone = 'plum';
    c.tagDraft!.shape = 'pill';
    f.detectChanges();
    const preview = f.nativeElement.querySelector('.tag-preview .tag-ribbon');
    expect([preview.dataset.tone, preview.dataset.shape, preview.textContent]).toEqual(['plum', 'pill', '聖誕送禮']);
    expect(f.nativeElement.querySelectorAll('.shape-option').length).toBe(4);
    expect(f.nativeElement.querySelectorAll('.swatch').length).toBe(10);
  });

  it('checks a tag name and a block link before sending', async () => {
    const c = open().componentInstance;
    c.newTag();
    await c.saveTag();
    expect(c.tagError()).toContain('標籤名稱');
    c.newBlock('quick_link');
    c.blockDraft!.title = 'Blog';
    await c.saveBlock();
    expect(c.blockError()).toContain('網址');
    c.blockDraft!.linkUrl = 'javascript:alert(1)';
    await c.saveBlock();
    expect(c.blockError()).toContain('站內路徑');
    http.expectNone((r) => r.method === 'POST');
  });

  it('asks before deleting a card', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    const c = open().componentInstance;
    await c.removeBlock({ id: '3', placement: 'side_card', kicker: '', title: 'LINE 客服', body: '', linkUrl: '', linkLabel: '', icon: 'chat', image: '', sectionId: null, sortOrder: 1, active: true, startsAt: null, endsAt: null, version: '1' });
    expect(confirm).toHaveBeenCalled();
    http.expectNone((r) => r.method === 'DELETE');
  });
});

describe('快速選購 and storefront links', () => {
  it('follows only site paths and https links', () => {
    expect(safeLink('/blog')).toBe('/blog');
    expect(safeLink('https://line.me/R/ti/p/@x')).toBe('https://line.me/R/ti/p/@x');
    for (const bad of ['javascript:alert(1)', '//evil.example', 'http://plain.example', '/a b']) expect(safeLink(bad)).toBeNull();
  });

  const division = { divisionId: '2', code: 'beauty', name: '美妝', version: '1', groups: [{ groupId: '1', name: '保養系列', categories: [{ categoryId: '3', name: '精華液' }] }] };
  function guide(content: object, combos: object[] = []) {
    TestBed.configureTestingModule({ imports: [QuickCatalog], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(QuickCatalog);
    f.componentRef.setInput('activeTag', '1');
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/storefront/content')).flush(content);
    http.expectOne((r) => r.url.endsWith('/business-divisions')).flush({ items: [division] });
    http.expectOne((r) => r.url.includes('/promotions/combos')).flush({ items: combos });
    return f;
  }
  const links = (el: HTMLElement) => [...el.querySelectorAll('.guide a')].map((a: any) => [a.textContent.replace(/[↗]/g, '').trim(), a.getAttribute('href')]);
  const titles = (el: HTMLElement) => [...el.querySelectorAll('.guide .fold span:first-child')].map((h: any) => h.textContent);

  it('lists tags, categories and links, with the active tag marked', async () => {
    const f = guide({
      tags: [{ id: '1', name: '開幕首選', tone: 'gold' }], banners: [], sideCards: [],
      links: [{ id: '9', placement: 'quick_link', kicker: '', title: 'Blog', body: '', linkUrl: '/blog', linkLabel: '', sortOrder: 1, endsAt: null },
        { id: '10', placement: 'quick_link', kicker: '', title: '壞連結', body: '', linkUrl: 'javascript:alert(1)', linkLabel: '', sortOrder: 2, endsAt: null }],
    });
    await f.whenStable(); f.detectChanges();
    expect(links(f.nativeElement)).toEqual([['開幕首選', '/products?tag=1'], ['精華液', '/products/beauty?categoryId=3'], ['Blog', '/blog']]);
    expect(f.nativeElement.querySelector('.guide a.on').textContent).toContain('開幕首選');
    expect(titles(f.nativeElement)).toEqual(['精選', '美妝', '更多']);
  });

  it('自動目錄 lists 優惠組合 first while a 組合價 runs, 搭配優惠 in their own section; a section folds when its title is clicked', async () => {
    const f = guide({ tags: [{ id: '1', name: '開幕首選', tone: 'gold' }], banners: [], sideCards: [], links: [] },
      [{ id: '7', name: '精華任選', kind: 'mix_match', membersOnly: false, badgeText: '', endsAt: '2026-12-31T15:59:00.000Z', minQuantity: 2, scope: 'all', familyIds: null, reward: { type: 'set_price', setPrice: '1500.00' }, targets: [] },
        { id: '8', name: '玫瑰雙入組', kind: 'bundle', membersOnly: false, badgeText: '', endsAt: '2026-12-31T15:59:00.000Z', setPrice: '1900.00', regularTotal: '2160.00',
          items: [{ skuId: '1', familyId: '1', familyName: '玫瑰精華', slug: '', label: '', quantity: 2, regularPrice: '1080.00', memberPrice: null }] }]);
    await f.whenStable(); f.detectChanges();
    expect(links(f.nativeElement).slice(0, 3)).toEqual([['優惠組合', '/offers'], ['開幕首選', '/products?tag=1'], ['精華任選', '/offers/7']]);
    const fold: HTMLButtonElement = f.nativeElement.querySelector('.guide .fold');
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    fold.click(); f.detectChanges();
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(f.nativeElement.querySelector('.guide .items').hidden).toBe(true);
  });

  it('自訂目錄 follows the admin\'s sections, folded where asked; stray links close the guide under 「更多」', async () => {
    const link = (id: string, title: string, linkUrl: string, sectionId: string | null) => ({ id, placement: 'quick_link', kicker: '', title, body: '', linkUrl, linkLabel: '', sortOrder: 1, endsAt: null, sectionId });
    const f = guide({ tags: [{ id: '1', name: '開幕首選', tone: 'gold' }], banners: [], sideCards: [],
      links: [link('9', '送禮指南', '/blog', '5'), link('10', '優惠組合', '/offers', '5'), link('11', '肌膚檢測', '/skin', null)],
      catalog: [{ id: '5', title: '送禮推薦', source: 'links', divisionId: null, startOpen: true }, { id: '6', title: '保養分類', source: 'division', divisionId: '2', startOpen: false },
        { id: '7', title: '主打', source: 'tags', divisionId: null, startOpen: true }] });
    await f.whenStable(); f.detectChanges();
    expect(titles(f.nativeElement)).toEqual(['送禮推薦', '保養分類', '主打', '更多']);
    // No combo runs, so the /offers link is not shown; 保養分類 starts folded.
    expect(links(f.nativeElement).map((x) => x[0])).toEqual(['送禮指南', '精華液', '開幕首選', '肌膚檢測']);
    expect([...f.nativeElement.querySelectorAll('.guide .items')].map((x: any) => x.hidden)).toEqual([false, true, false, false]);
  });

  it('narrow screens: 「目錄」 opens the whole guide in a drawer; a link closes it', async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
    const f = guide({ tags: [{ id: '1', name: '開幕首選', tone: 'gold' }], banners: [], sideCards: [], links: [] });
    await f.whenStable(); f.detectChanges();
    const el: HTMLElement = f.nativeElement, drawer = el.querySelector('dialog.drawer') as HTMLDialogElement;
    expect(drawer.open).toBe(false);
    expect(drawer.querySelector('section')).toBeNull();
    (el.querySelector('.guide-row .open-drawer') as HTMLButtonElement).click(); f.detectChanges();
    expect(drawer.open).toBe(true);
    expect([...drawer.querySelectorAll('.fold span:first-child')].map((x) => x.textContent)).toEqual(['精選', '美妝']);
    // Folding in the drawer folds the wide column too (one state), and ids stay unique.
    (drawer.querySelector('.fold') as HTMLButtonElement).click(); f.detectChanges();
    expect((el.querySelector('.guide .fold') as HTMLElement).getAttribute('aria-expanded')).toBe('false');
    expect(new Set([...el.querySelectorAll('.items')].map((x) => x.id)).size).toBe(4);
    // The test router has no routes: stub the navigation so it cannot fail after the test ends (NG0205).
    const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    (drawer.querySelector('.items:not([hidden]) a') as HTMLAnchorElement).click(); f.detectChanges();
    expect(nav).toHaveBeenCalled();
    expect(drawer.open).toBe(false);
  });
});
