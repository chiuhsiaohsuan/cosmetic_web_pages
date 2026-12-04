import { Component, ElementRef, ViewChild, computed, inject, signal } from '@angular/core';
import { dialogs } from '../../shared/dialog';
import { FormsModule } from '@angular/forms';
import { firstValueFrom, Observable } from 'rxjs';
import { SkuAdminApi, TaxonomyCategory, TaxonomyData, TaxonomyDivision, TaxonomyGroup } from '../../services/sku-admin';
import { BUSINESS_DIVISIONS } from '../../shared/business-divisions';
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
const NAME_LIMIT: Record<Level, number> = { division: 100, group: 50, category: 100 };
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
  readonly notice = signal('');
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
