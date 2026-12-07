import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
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
  afterEach(() => vi.restoreAllMocks());
  function open() {
    const f = TestBed.createComponent(StorefrontAdmin);
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/storefront/tags')).flush({ items: [tag(), tag({ id: '2', name: '聖誕送禮', tone: 'green' })] });
    http.expectOne((r) => r.url.endsWith('/storefront/product-tags')).flush({ total: 1, items: [{ familyId: '7', name: 'PDRN 精華', status: 'active', tagIds: ['1'], displayTagId: '1' }] });
    http.expectOne((r) => r.url.endsWith('/storefront/blocks')).flush({ items: [] });
    f.detectChanges();
    return f;
  }

  it('a product\'s shown tag stays one of its tags, and saving sends both', () => {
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
    void c.saveRow(c.rows()[0]);
    const req = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/product-tags/7'));
    expect(req.request.body).toEqual({ tagIds: ['1', '2'], displayTagId: '2' });
  });

  it('the first tag a product gets is shown on its card', () => {
    const c = open().componentInstance;
    c.rows.update((rows) => [...rows, { familyId: '8', name: 'E 精華', status: 'active', tagIds: [], displayTagId: null, dirty: false, saving: false }]);
    c.toggleRowTag(c.rows()[1], '2');
    expect(c.rows()[1]).toEqual(expect.objectContaining({ tagIds: ['2'], displayTagId: '2', dirty: true }));
    c.toggleRowTag(c.rows()[1], '1');
    expect(c.rows()[1].displayTagId).toBe('2');
  });

  it('批次套用 sends the selected products with the chosen tag, after asking', async () => {
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const c = open().componentInstance;
    expect(c.bulkTagId).toBe('1');
    c.rows.update((rows) => [...rows, { familyId: '8', name: 'E 精華', status: 'active', tagIds: [], displayTagId: null, dirty: false, saving: false }]);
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
    await c.removeBlock({ id: '3', placement: 'side_card', kicker: '', title: 'LINE 客服', body: '', linkUrl: '', linkLabel: '', sortOrder: 1, active: true, startsAt: null, endsAt: null, version: '1' });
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

  it('lists tags, categories and links, with the active tag marked', async () => {
    TestBed.configureTestingModule({ imports: [QuickCatalog], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(QuickCatalog);
    f.componentRef.setInput('activeTag', '1');
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/storefront/content')).flush({
      tags: [{ id: '1', name: '開幕首選', tone: 'gold' }], banners: [], sideCards: [],
      links: [{ id: '9', placement: 'quick_link', kicker: '', title: 'Blog', body: '', linkUrl: '/blog', linkLabel: '', sortOrder: 1, endsAt: null },
        { id: '10', placement: 'quick_link', kicker: '', title: '壞連結', body: '', linkUrl: 'javascript:alert(1)', linkLabel: '', sortOrder: 2, endsAt: null }],
    });
    http.expectOne((r) => r.url.endsWith('/business-divisions')).flush({ items: [{ divisionId: '2', code: 'beauty', name: '美妝', version: '1', groups: [{ groupId: '1', name: '保養系列', categories: [{ categoryId: '3', name: '精華液' }] }] }] });
    await f.whenStable(); f.detectChanges();
    const guide = [...f.nativeElement.querySelectorAll('.guide a')].map((a: any) => [a.textContent.replace(/[↗]/g, '').trim(), a.getAttribute('href')]);
    expect(guide).toEqual([['開幕首選', '/products?tag=1'], ['精華液', '/products/beauty?categoryId=3'], ['Blog', '/blog']]);
    expect(f.nativeElement.querySelector('.guide a.on').textContent).toContain('開幕首選');
    expect([...f.nativeElement.querySelectorAll('.guide h3')].map((h: any) => h.textContent)).toEqual(['精選', '美妝', '更多']);
  });
});
