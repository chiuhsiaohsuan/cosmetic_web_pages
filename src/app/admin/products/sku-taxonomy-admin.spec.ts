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

  it('快速設定: 排序、啟用、前台選單 save as soon as they change, one save at a time per row', async () => {
    vi.useFakeTimers();
    try {
      const category = { id: '21', division_id: '1', group_id: '11', name: '精華液', slug: 'beauty-serum', sort_order: 0, is_active: true, show_in_nav: true, version: '3' };
      const f = await page({ divisions: [division], groups: [group], categories: [category] }), c = f.componentInstance;
      c.view.set('quick'); f.detectChanges();
      const rows = f.nativeElement.querySelectorAll('table.quick-table tbody tr');
      expect([...rows].map((r: Element) => r.querySelector('td.name')!.textContent!.trim())).toEqual(['美妝・保養・美容', '保養系列', '精華液']);
      const nav = rows[2].querySelectorAll('input[type=checkbox]')[1] as HTMLInputElement;
      nav.checked = false; nav.dispatchEvent(new Event('change')); f.detectChanges();
      expect(f.nativeElement.querySelector('td.save-cell')).toBeTruthy();
      expect(rows[2].textContent).toContain('儲存中');
      await vi.advanceTimersByTimeAsync(0);
      const first = h.expectOne((r) => r.method === 'PATCH' && r.url.endsWith('/categories/21'));
      expect(first.request.body).toEqual({ expectedVersion: '3', name: '精華液', sortOrder: 0, isActive: true, showInNav: false });
      // A typed 排序 waits for more keys, then waits for the save before it with the version that save returned.
      const sort = rows[2].querySelector('input.sort') as HTMLInputElement;
      sort.value = '5'; sort.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(500);
      h.expectNone((r) => r.method === 'PATCH' && (r.body as { sortOrder?: number })?.sortOrder === 5);
      first.flush({ id: '21', version: '4' });
      await vi.advanceTimersByTimeAsync(0);
      const second = h.expectOne((r) => r.method === 'PATCH');
      expect(second.request.body).toEqual(expect.objectContaining({ expectedVersion: '4', sortOrder: 5, showInNav: false }));
      second.flush({ id: '21', version: '5' });
      await vi.advanceTimersByTimeAsync(0); f.detectChanges();
      expect(f.nativeElement.querySelector('table.quick-table')!.textContent).toContain('已儲存');
      // A failed save says so and offers 重試.
      const active = f.nativeElement.querySelectorAll('table.quick-table tbody tr')[1].querySelector('input[type=checkbox]') as HTMLInputElement;
      active.checked = false; active.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(0);
      h.expectOne((r) => r.url.endsWith('/groups/11')).flush({ message: '分類資料讀寫失敗' }, { status: 500, statusText: 'x' });
      await vi.advanceTimersByTimeAsync(0); f.detectChanges();
      expect(c.rowState()['group:11']).toBe('failed');
      expect(f.nativeElement.textContent).toContain('重試');
    } finally { vi.useRealTimers(); }
  });

  it('快速設定: rows move among their siblings only (drag or ↑↓), and only changed 排序 values are saved', async () => {
    vi.useFakeTimers();
    try {
      const cat = (id: string, name: string, sort: number, groupId = '11') => ({ id, division_id: '1', group_id: groupId, name, slug: 's' + id, sort_order: sort, is_active: true, show_in_nav: true, version: '1' });
      const group2 = { ...group, id: '12', name: '彩妝系列', slug: 'beauty-make', sort_order: 1 };
      const f = await page({ divisions: [division], groups: [group, group2], categories: [cat('21', '精華液', 0), cat('22', '乳霜', 10), cat('23', '面膜', 20), cat('31', '唇膏', 0, '12')] });
      const c = f.componentInstance;
      c.view.set('quick'); f.detectChanges();
      const names = () => c.quickRows().map((r) => r.name);
      const at = (name: string) => names().indexOf(name);
      expect(names()).toEqual(['美妝・保養・美容', '保養系列', '精華液', '乳霜', '面膜', '彩妝系列', '唇膏']);
      const ev = () => ({ preventDefault() {}, dataTransfer: null }) as unknown as DragEvent;
      // A category cannot land on another parent's category or on a parent category.
      c.quickDrag.start(at('唇膏'), ev()); c.quickDrag.enter(at('精華液'), ev());
      expect(c.quickDrag.over()).toBeNull();
      c.quickDrag.drop(at('精華液'), ev());
      // 面膜 dragged onto 精華液 goes first: 面膜 0, 精華液 10, 乳霜 20.
      c.quickDrag.start(at('面膜'), ev()); c.quickDrag.enter(at('精華液'), ev()); c.quickDrag.drop(at('精華液'), ev());
      expect(names().slice(2, 5)).toEqual(['面膜', '精華液', '乳霜']);
      await vi.advanceTimersByTimeAsync(500);
      const saves = h.match((r) => r.method === 'PATCH');
      expect(saves.map((r) => [r.request.url.split('/').pop(), r.request.body.sortOrder])).toEqual([['23', 0], ['21', 10], ['22', 20]]);
      saves.forEach((r, n) => r.flush({ id: 'x', version: String(2 + n) }));
      await vi.advanceTimersByTimeAsync(0);
      // ↑ on the first sibling does nothing; ↓ on 彩妝系列 has nowhere to go.
      const first = c.quickRows()[at('面膜')], last = c.quickRows()[at('彩妝系列')];
      expect(c.canMove(first, -1)).toBe(false); expect(c.canMove(last, 1)).toBe(false);
      c.moveQuick(c.quickRows()[at('乳霜')], -1);
      await vi.advanceTimersByTimeAsync(500);
      const moves = h.match((r) => r.method === 'PATCH');
      expect(moves.map((r) => [r.request.url.split('/').pop(), r.request.body.sortOrder])).toEqual([['22', 10], ['21', 20]]);
      moves.forEach((r) => r.flush({ id: 'x', version: '9' }));
      await vi.advanceTimersByTimeAsync(0);
      h.expectNone((r) => r.method === 'PATCH');
    } finally { vi.useRealTimers(); }
  });

  it('the success note fades after a few seconds', async () => {
    vi.useFakeTimers();
    try {
      const f = await page({ divisions: [division], groups: [group], categories: [] }), c = f.componentInstance;
      c.notice.set('已儲存分類「精華液」。'); f.detectChanges();
      expect(f.nativeElement.querySelector('.notice.success')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(4000); f.detectChanges();
      expect(f.nativeElement.querySelector('.notice.success')).toBeNull();
      c.notice.set('正在儲存…'); await vi.advanceTimersByTimeAsync(10000);
      expect(c.notice()).toBe('正在儲存…');
    } finally { vi.useRealTimers(); }
  });
});
