import { fadingNotice } from '../admin-notice';
import { Component, ElementRef, ViewChild, computed, inject, signal } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { firstValueFrom, Observable } from 'rxjs';
import { SkuAdminApi, TaxonomyCategory, TaxonomyData, TaxonomyDivision, TaxonomyGroup } from '../../services/sku-admin';
import { BUSINESS_DIVISIONS } from '../../shared/business-divisions';
import { DragOrder, moved } from '../drag-order';
/** Storefront divisions plus 療程 (treatment categories; not a storefront product area). */
const ADMIN_DIVISIONS: { slug: string; name: string; adminName: string; eyebrow?: string; intro?: string }[] = [...BUSINESS_DIVISIONS, { slug: 'treatment', name: '療程', adminName: '療程' }];

type Level = 'division' | 'group' | 'category';
interface Draft {
  level: Level;
  id: string | null;          // null = create
  version: string | null;
  code: string;               // division only
  divisionId: string;
  groupId: string;
  name: string;
  slug: string;               // group/category, create only (URL name, fixed afterwards)
  eyebrow: string;            // division only: small English line above the name on its page
  intro: string;              // division only: one line under the name ('' = not shown)
  saved: { eyebrow: string; intro: string }; // as loaded; only changed copy is sent
  sortOrder: number;
  isActive: boolean;
  showInNav: boolean;
}
type QuickRow = TaxonomyDivision | TaxonomyGroup | TaxonomyCategory;
interface QuickLine { level: Level; key: string; name: string; row: QuickRow; }
const NAME_LIMIT:Record<Level, number> = { division: 100, group: 50, category: 100 };
const NO_COPY = { eyebrow: '', intro: '', saved: { eyebrow: '', intro: '' } };
const LEVEL_LABEL: Record<Level, string> = { division: '事業部', group: '母分類', category: '分類' };
// URL names must be lowercase ASCII; Chinese names get a short generated one (editable before saving).
function generatedSlug(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/**
 * Single product-category page: business divisions → parent categories → categories, as a tree.
 * Every level is created and edited here; the product editor reads the same data.
 */
@Component({
  selector: 'app-sku-taxonomy-admin',
  imports: [FormsModule],
  templateUrl: './sku-taxonomy-admin.html',
  styleUrl: './sku-taxonomy-admin.css',
})
export class SkuTaxonomyAdmin {
  private readonly dialog = dialogs;
  private readonly api = inject(SkuAdminApi);
  @ViewChild('editor') editor!: ElementRef<HTMLDialogElement>;
  readonly data = signal<TaxonomyData>({ divisions: [], groups: [], categories: [] });
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly dialogError = signal('');
  draft: Draft | null = null;
  readonly levelLabel = LEVEL_LABEL;
  readonly nameLimit = NAME_LIMIT;

  // Divisions the site supports; ones not created yet are offered with their standard name.
  readonly missingDivisions = computed(() =>
    ADMIN_DIVISIONS.filter((d) => !this.data().divisions.some((row) => row.code === d.slug)));
  /** Same order as the product list tabs (sort_order). */
  readonly divisions = computed(() => [...this.data().divisions].sort((a, b) => a.sort_order - b.sort_order));
  readonly groupsFor = (divisionId: string) =>
    this.data().groups.filter((row) => row.division_id === divisionId).sort((a, b) => a.sort_order - b.sort_order);
  readonly categoriesFor = (groupId: string) =>
    this.data().categories.filter((row) => row.group_id === groupId).sort((a, b) => a.sort_order - b.sort_order);
  divisionTitle(row: TaxonomyDivision) {
    return row.name || ADMIN_DIVISIONS.find((d) => d.slug === row.code)?.adminName || row.code;
  }
  /** Only rows that are off or kept out of the menu get a status tag. */
  hidden(row: { is_active: boolean; show_in_nav: boolean }) { return !row.is_active || !row.show_in_nav; }
  status(row: { is_active: boolean; show_in_nav: boolean }) {
    if (!row.is_active) return '未啟用';
    return row.show_in_nav ? '前台顯示中' : '已啟用（不在選單）';
  }

  // ---------- 快速設定: 排序 / 啟用 / 前台選單 save as soon as they change ----------
  readonly view = signal<'tree' | 'quick'>('tree');
  /** Save state per row ('division:1'…); a row without one has nothing pending. */
  readonly rowState = signal<Record<string, 'saving' | 'saved' | 'failed'>>({});
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly chains = new Map<string, Promise<void>>();
  /** Every row in tree order: each division, its parent categories, their categories. */
  readonly quickRows = computed<QuickLine[]>(() => this.divisions().flatMap((d) => [
    { level: 'division' as Level, key: 'division:' + d.id, name: this.divisionTitle(d), row: d as QuickRow },
    ...this.groupsFor(d.id).flatMap((g) => [
      { level: 'group' as Level, key: 'group:' + g.id, name: g.name, row: g as QuickRow },
      ...this.categoriesFor(g.id).map((c) => ({ level: 'category' as Level, key: 'category:' + c.id, name: c.name, row: c as QuickRow })),
    ]),
  ]));
  /** Changes one setting on the page at once and saves it (a typed 排序 waits a moment for more keys). */
  quickSet(level: Level, id: string, field: 'sort_order' | 'is_active' | 'show_in_nav', value: number | boolean) {
    this.patchLocal(level, id, { [field]: value });
    this.queueQuick(level, id, field === 'sort_order' ? 500 : 0);
  }
  retryQuick(level: Level, id: string) { this.queueQuick(level, id, 0); }
  /** Drag (or ↑↓) moves a row among its siblings only: divisions, the parent categories of one division, the categories of one parent. */
  private parentKey(r: QuickLine) { return r.level + ':' + (r.level === 'group' ? (r.row as TaxonomyGroup).division_id : r.level === 'category' ? (r.row as TaxonomyCategory).group_id : ''); }
  private siblings(r: QuickLine) { return this.quickRows().filter((x) => this.parentKey(x) === this.parentKey(r)); }
  readonly quickDrag = new DragOrder(
    (from, to) => { const rows = this.quickRows(), sibs = this.siblings(rows[from]); this.reorderSiblings(moved(sibs, sibs.indexOf(rows[from]), sibs.indexOf(rows[to]))); },
    () => false,
    (from, to) => { const rows = this.quickRows(); return !!rows[from] && !!rows[to] && this.parentKey(rows[from]) === this.parentKey(rows[to]); },
  );
  canMove(r: QuickLine, step: -1 | 1) { const s = this.siblings(r), i = s.indexOf(r) + step; return i >= 0 && i < s.length; }
  moveQuick(r: QuickLine, step: -1 | 1) {
    if (!this.canMove(r, step)) return;
    const s = this.siblings(r), i = s.indexOf(r);
    this.reorderSiblings(moved(s, i, i + step));
  }
  /** New 排序 values 0, 10, 20… in the new order; only rows whose value changes are saved. */
  private reorderSiblings(list: QuickLine[]) {
    list.forEach((x, i) => { if (x.row.sort_order !== i * 10) this.quickSet(x.level, x.row.id, 'sort_order', i * 10); });
  }
  pendingQuick() { return Object.values(this.rowState()).some((s) => s === 'saving'); }
  private queueQuick(level: Level, id: string, delay: number) {
    const key = level + ':' + id;
    clearTimeout(this.timers.get(key));
    this.setState(key, 'saving');
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      // One save at a time per row, so each one carries the version the last one returned.
      const next = (this.chains.get(key) ?? Promise.resolve()).then(() => this.sendQuick(level, id));
      this.chains.set(key, next);
    }, delay));
  }
  private async sendQuick(level: Level, id: string) {
    const key = level + ':' + id, row = this.findRow(level, id);
    if (!row) return;
    if (!Number.isInteger(row.sort_order) || row.sort_order < 0) { this.setState(key, 'failed'); this.error.set('排序須為 0 以上的整數。'); return; }
    const name = level === 'division' ? this.divisionTitle(row as TaxonomyDivision) : row.name;
    const patch = { expectedVersion: row.version, name, sortOrder: row.sort_order, isActive: !!row.is_active, showInNav: !!(row.is_active && row.show_in_nav) };
    try {
      const r = await firstValueFrom(level === 'division' ? this.api.patchDivision(id, patch) : level === 'group' ? this.api.patchGroup(id, patch) : this.api.patchCategory(id, patch));
      this.patchLocal(level, id, { version: r.version });
      if (!this.timers.has(key)) this.setState(key, 'saved');
    } catch (error) {
      // Someone else changed the row: show what is saved now, and say so.
      if ((error as { status?: number }).status === 409) await this.reload();
      this.setState(key, 'failed');
      this.error.set(`「${name}」${this.messageFor(error)}`);
    }
  }
  private findRow(level: Level, id: string): QuickRow | undefined {
    const d = this.data();
    return (level === 'division' ? d.divisions : level === 'group' ? d.groups : d.categories).find((r) => r.id === id);
  }
  private patchLocal(level: Level, id: string, change: Partial<QuickRow>) {
    const list = level === 'division' ? 'divisions' : level === 'group' ? 'groups' : 'categories';
    this.data.update((d) => ({ ...d, [list]: (d[list] as QuickRow[]).map((r) => (r.id === id ? { ...r, ...change } : r)) }));
  }
  private setState(key: string, state: 'saving' | 'saved' | 'failed') { this.rowState.update((s) => ({ ...s, [key]: state })); }

  async ngOnInit() { await this.reload(); }
  async reload() {
    this.loading.set(true); this.error.set('');
    try { this.data.set(await firstValueFrom(this.api.taxonomy())); }
    catch (error) { this.error.set(this.messageFor(error)); }
    finally { this.loading.set(false); }
  }

  // ---------- dialog ----------
  createDivision(code: string) {
    const known = ADMIN_DIVISIONS.find((d) => d.slug === code)!;
    this.open({ level: 'division', id: null, version: null, code, divisionId: '', groupId: '', name: known.name,
      slug: '', eyebrow: known.eyebrow ?? '', intro: known.intro ?? '', saved: { eyebrow: '', intro: '' },
      sortOrder: this.data().divisions.length, isActive: true, showInNav: true });
  }
  createGroup(division: TaxonomyDivision) {
    this.open({ level: 'group', id: null, version: null, code: '', divisionId: division.id, groupId: '', name: '', ...NO_COPY,
      slug: generatedSlug(division.code), sortOrder: this.groupsFor(division.id).length, isActive: true, showInNav: true });
  }
  createCategory(group: TaxonomyGroup) {
    this.open({ level: 'category', id: null, version: null, code: '', divisionId: group.division_id ?? '', groupId: group.id,
      name: '', ...NO_COPY, slug: generatedSlug(group.slug.split('-')[0] || 'category'), sortOrder: this.categoriesFor(group.id).length,
      isActive: true, showInNav: true });
  }
  edit(level: Level, row: TaxonomyDivision | TaxonomyGroup | TaxonomyCategory) {
    this.open({ level, id: row.id, version: row.version, code: (row as TaxonomyDivision).code ?? '',
      divisionId: (row as TaxonomyGroup).division_id ?? '', groupId: (row as TaxonomyCategory).group_id ?? '',
      name: row.name, slug: (row as TaxonomyGroup).slug ?? '', sortOrder: row.sort_order,
      ...this.copyOf(level, row), isActive: !!row.is_active, showInNav: !!row.show_in_nav });
  }
  private copyOf(level: Level, row: TaxonomyDivision | TaxonomyGroup | TaxonomyCategory) {
    if (level !== 'division') return NO_COPY;
    const eyebrow = (row as TaxonomyDivision).eyebrow ?? '', intro = (row as TaxonomyDivision).intro ?? '';
    return { eyebrow, intro, saved: { eyebrow, intro } };
  }
  private open(draft: Draft) {
    if (this.saving()) return;
    this.draft = draft;
    this.dialogError.set('');
    this.notice.set('');
    this.editor.nativeElement.showModal();
  }
  close() {
    if (this.saving()) return;
    this.editor.nativeElement.close();
    this.draft = null;
  }
  parentName() {
    const d = this.draft;
    if (!d) return '';
    if (d.level === 'group') {
      const division = this.data().divisions.find((x) => x.id === d.divisionId);
      return division ? this.divisionTitle(division) : '';
    }
    if (d.level === 'category') return this.data().groups.find((x) => x.id === d.groupId)?.name ?? '';
    return '';
  }

  async save() {
    const d = this.draft;
    if (!d) return;
    const name = d.name.trim();
    if (!name || name.length > NAME_LIMIT[d.level]) { this.dialogError.set(`請輸入 1～${NAME_LIMIT[d.level]} 字的名稱。`); return; }
    if (!Number.isInteger(d.sortOrder) || d.sortOrder < 0) { this.dialogError.set('排序須為 0 以上的整數。'); return; }
    if (!d.id && d.level !== 'division' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(d.slug)) {
      this.dialogError.set('網址代稱只能使用英文小寫、數字與連字號（-）。'); return;
    }
    const eyebrow = d.eyebrow.trim(), intro = d.intro.trim();
    if (eyebrow.length > 60) { this.dialogError.set('英文小標最多 60 字。'); return; }
    if (intro.length > 200) { this.dialogError.set('副標最多 200 字。'); return; }
    // Page copy is sent only when it changed, so other edits still save before the 053 migration.
    const copy = d.level !== 'division' ? {} : {
      ...(eyebrow !== d.saved.eyebrow.trim() ? { eyebrow } : {}),
      ...(intro !== d.saved.intro.trim() ? { intro } : {}),
    };
    const state = { name, sortOrder: d.sortOrder, isActive: !!d.isActive, showInNav: !!(d.isActive && d.showInNav) };
    let action: () => Observable<{ id: string; version: string }>;
    if (d.id) {
      const patch = { expectedVersion: d.version!, ...state, ...copy };
      action = d.level === 'division' ? () => this.api.patchDivision(d.id!, patch)
        : d.level === 'group' ? () => this.api.patchGroup(d.id!, patch) : () => this.api.patchCategory(d.id!, patch);
    } else {
      action = d.level === 'division' ? () => this.api.createDivision({ code: d.code, ...state, ...copy })
        : d.level === 'group' ? () => this.api.createGroup({ divisionId: d.divisionId, slug: d.slug, ...state })
        : () => this.api.createCategory({ divisionId: d.divisionId, groupId: d.groupId, slug: d.slug, ...state });
    }
    this.saving.set(true); this.dialogError.set('');
    try {
      await firstValueFrom(action());
      this.saving.set(false);
      this.close();
      this.notice.set(`已儲存${LEVEL_LABEL[d.level]}「${name}」。`);
      await this.reload();
    } catch (error) {
      this.dialogError.set(this.messageFor(error));
      if ((error as { status?: number }).status === 409) await this.reload();
    } finally { this.saving.set(false); }
  }

  /** Parent categories with categories under them cannot be deleted; the button explains why instead. */
  hasChildren() {
    const d = this.draft;
    return !!d && d.level === 'group' && this.categoriesFor(d.id!).length > 0;
  }
  async remove() {
    const d = this.draft;
    if (!d || !d.id || d.level === 'division' || this.hasChildren()) return;
    const label = LEVEL_LABEL[d.level];
    if (!(await this.dialog.confirm(`確定要刪除${label}「${d.name}」嗎？刪除後無法復原。`, { title: '刪除' + label, okText: '刪除', danger: true }))) return;
    this.saving.set(true); this.dialogError.set('');
    try {
      await firstValueFrom(d.level === 'group' ? this.api.deleteGroup(d.id, d.version!) : this.api.deleteCategory(d.id, d.version!));
      this.saving.set(false);
      this.close();
      this.notice.set(`已刪除${label}「${d.name}」。`);
      await this.reload();
    } catch (error) {
      this.dialogError.set(this.messageFor(error));
      if ((error as { status?: number }).status === 409) await this.reload();
    } finally { this.saving.set(false); }
  }

  private messageFor(error: unknown) {
    const detail = error as { error?: { message?: string }; status?: number };
    return detail.error?.message || (detail.status === 503 ? '分類管理目前未開放，請聯繫系統管理員。' : '分類資料讀寫失敗，請重新載入後再試。');
  }
}
