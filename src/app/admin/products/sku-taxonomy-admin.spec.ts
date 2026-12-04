import { TestBed } from '@angular/core/testing';
import { dialogs } from '../../shared/dialog';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SkuTaxonomyAdmin } from './sku-taxonomy-admin';

const division = { id: '1', code: 'beauty', name: '美妝・保養・美容', sort_order: 0, is_active: true, show_in_nav: true, version: '1' };
const group = { id: '11', division_id: '1', name: '保養系列', slug: 'beauty-care', sort_order: 0, is_active: true, show_in_nav: true, version: '1' };

describe('product categories (division → parent → category)', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    h = TestBed.inject(HttpTestingController);
    // jsdom has no <dialog> modal support.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  });
  afterEach(() => h.verify());
  async function page(data: object) {
    const f = TestBed.createComponent(SkuTaxonomyAdmin);
    f.detectChanges();
    h.expectOne((r) => r.method === 'GET').flush(data);
    await f.whenStable();
    f.detectChanges();
    return f;
  }

  it('offers the divisions that do not exist yet and shows the tree with add buttons', async () => {
    const f = await page({ divisions: [division], groups: [group], categories: [] });
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('建立「承檍食品」'); expect(text).toContain('建立「農業生技」');
    expect(text).not.toContain('建立「美妝美容」');
    expect(text).toContain('新增母分類'); expect(text).toContain('新增分類'); expect(text).toContain('保養系列');
  });

  it('creates a parent category with a generated URL name, active and shown by default', async () => {
    const f = await page({ divisions: [division], groups: [], categories: [] }), c = f.componentInstance;
    c.createGroup(division);
    expect(c.draft!.slug).toMatch(/^beauty-[a-z0-9]+$/);
    c.draft!.name = '彩妝系列';
    const saving = c.save();
    const post = h.expectOne((r) => r.method === 'POST' && r.url.endsWith('/groups'));
    expect(post.request.body).toEqual(expect.objectContaining({ divisionId: '1', name: '彩妝系列', isActive: true, showInNav: true }));
    post.flush({ id: '12', version: '1' });
    await Promise.resolve();
    h.expectOne((r) => r.method === 'GET').flush({ divisions: [division], groups: [], categories: [] });
    await saving;
    expect(c.notice()).toContain('彩妝系列');
  });

  it('edits a division page eyebrow and intro, sending only the copy that changed', async () => {
    const row = { ...division, eyebrow: 'BEAUTY & CARE', intro: '舊副標' };
    const f = await page({ divisions: [row], groups: [], categories: [] }), c = f.componentInstance;
    c.edit('division', row);
    expect(c.draft!.eyebrow).toBe('BEAUTY & CARE');
    expect(c.draft!.intro).toBe('舊副標');
    c.draft!.intro = '  新的副標  ';
    const saving = c.save();
    const patch = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/divisions/1'));
    expect(patch.request.body).toEqual(expect.objectContaining({ name: '美妝・保養・美容', intro: '新的副標' }));
    expect('eyebrow' in patch.request.body).toBe(false);
    patch.flush({ id: '1', version: '2' });
    await Promise.resolve();
    h.expectOne((r) => r.method === 'GET').flush({ divisions: [{ ...row, intro: '新的副標', version: '2' }], groups: [], categories: [] });
    await saving;
  });

  it('a parent category sends no page copy', async () => {
    const f = await page({ divisions: [division], groups: [group], categories: [] }), c = f.componentInstance;
    c.edit('group', group);
    c.draft!.name = '保養系列（新）';
    const saving = c.save();
    const patch = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/groups/11'));
    expect('eyebrow' in patch.request.body || 'intro' in patch.request.body).toBe(false);
    patch.flush({ id: '11', version: '2' });
    await Promise.resolve();
    h.expectOne((r) => r.method === 'GET').flush({ divisions: [division], groups: [group], categories: [] });
    await saving;
  });

  it('deletes an empty parent category after confirmation', async () => {
    const f = await page({ divisions: [division], groups: [group], categories: [] }), c = f.componentInstance;
    const confirmSpy = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    c.edit('group', group);
    expect(c.hasChildren()).toBe(false);
    const removing = c.remove();
    await new Promise((r) => setTimeout(r, 0)); // the confirmation dialog answers first
    const del = h.expectOne((r) => r.method === 'DELETE' && r.url.endsWith('/groups/11'));
    expect(del.request.body).toEqual({ expectedVersion: '1' });
    del.flush({ id: '11', deleted: true });
    await Promise.resolve();
    h.expectOne((r) => r.method === 'GET').flush({ divisions: [division], groups: [], categories: [] });
    await removing;
    expect(c.notice()).toContain('已刪除母分類');
    confirmSpy.mockRestore();
  });

  it('does not offer deleting a parent category that still has categories', async () => {
    const category = { id: '21', division_id: '1', group_id: '11', name: '精華液', slug: 'beauty-serum', sort_order: 0, is_active: true, show_in_nav: true, version: '1' };
    const f = await page({ divisions: [division], groups: [group], categories: [category] }), c = f.componentInstance;
    c.edit('group', group);
    expect(c.hasChildren()).toBe(true);
    await c.remove();
    h.expectNone((r) => r.method === 'DELETE');
  });

  it('rejects an invalid URL name before sending', async () => {
    const f = await page({ divisions: [division], groups: [group], categories: [] }), c = f.componentInstance;
    c.createCategory(group);
    c.draft!.name = '精華液';
    c.draft!.slug = '精華';
    await c.save();
    expect(c.dialogError()).toContain('網址代稱');
    h.expectNone((r) => r.method === 'POST');
  });
});
