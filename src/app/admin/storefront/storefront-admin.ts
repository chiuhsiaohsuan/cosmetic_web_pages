import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { dialogs } from '../../shared/dialog';
import {
  AdminBlock, AdminTag, BlockInput, BlockPlacement, PLACEMENT_LABEL, ProductTagRow, SHAPE_LABEL, StorefrontAdminApi, TONE_LABEL, TagInput, TagShape, TagTone,
} from '../../services/storefront-admin';
import { isoToTaipeiInput, taipeiInputToIso, taipeiText } from '../../services/promotions-admin';

type Tab = 'tags' | 'catalog' | 'notices';
interface TagDraft extends TagInput { id: string | null; version: string | null; }
interface BlockDraft { id: string | null; version: string | null; placement: BlockPlacement; kicker: string; title: string; body: string; linkUrl: string;
  linkLabel: string; sortOrder: number; active: boolean; starts: string; ends: string; }
/** A product row being edited: its tags and the one shown on the card. */
interface RowDraft extends ProductTagRow { dirty: boolean; saving: boolean; }

const errorText = (e: unknown, fallback: string) => (e as HttpErrorResponse)?.error?.message || fallback;

/**
 * 後台 › 前台展示: 商品標籤 (and which products carry them), the 快速選購 catalog, 公告列 and 側邊小卡片.
 * Display only — nothing here changes prices, stock or orders.
 */
@Component({
  selector: 'app-admin-storefront',
  imports: [FormsModule, RouterLink, NgTemplateOutlet],
  templateUrl: './storefront-admin.html',
  styleUrl: './storefront-admin.css',
})
export class StorefrontAdmin {
  private readonly api = inject(StorefrontAdminApi);
  readonly toneLabel = TONE_LABEL;
  readonly tones = Object.keys(TONE_LABEL) as TagTone[];
  readonly shapeLabel = SHAPE_LABEL;
  readonly shapes = Object.keys(SHAPE_LABEL) as TagShape[];
  readonly placementLabel = PLACEMENT_LABEL;
  readonly when = taipeiText;

  tab = signal<Tab>('tags');
  error = signal('');
  message = signal('');
  busy = signal(false);

  // 商品標籤
  tags = signal<AdminTag[]>([]);
  activeTags = computed(() => this.tags().filter((t) => t.active));
  tagDraft: TagDraft | null = null;
  tagError = signal('');
  tagName = (id: string | null) => this.tags().find((t) => t.id === id)?.name ?? '';
  tagOf = (id: string) => this.tags().find((t) => t.id === id);

  // 商品貼標籤
  search = '';
  page = signal(1);
  total = signal(0);
  rows = signal<RowDraft[]>([]);
  rowsLoading = signal(false);
  pages = computed(() => Math.max(1, Math.ceil(this.total() / 30)));
  private searchTimer?: ReturnType<typeof setTimeout>;
  // 批次套用
  selected = signal<ReadonlySet<string>>(new Set());
  allSelected = computed(() => this.rows().length > 0 && this.rows().every((r) => this.selected().has(r.familyId)));
  bulkTagId = '';

  // 公告列 / 小卡片 / 快速選購連結
  blocks = signal<AdminBlock[]>([]);
  blocksOf = (p: BlockPlacement) => this.blocks().filter((b) => b.placement === p);
  blockDraft: BlockDraft | null = null;
  blockError = signal('');

  ngOnInit() { this.loadTags(); this.loadRows(); this.loadBlocks(); }
  private fail(e: unknown, fallback: string) { this.error.set(errorText(e, fallback)); }

  // ---------- tags ----------
  loadTags() {
    this.api.tags().subscribe({ next: (r) => {
      this.tags.set(r.items);
      if (!this.activeTags().some((t) => t.id === this.bulkTagId)) this.bulkTagId = this.activeTags()[0]?.id ?? '';
    }, error: (e) => this.fail(e, '商品標籤載入失敗') });
  }
  newTag() {
    this.tagDraft = { id: null, version: null, name: '', tone: 'green', shape: 'ribbon', sortOrder: (this.tags().at(-1)?.sortOrder ?? 0) + 1, showInNav: true, active: true };
    this.tagError.set('');
  }
  editTag(t: AdminTag) { this.tagDraft = { ...t, shape: t.shape ?? 'ribbon' }; this.tagError.set(''); }
  async saveTag() {
    const d = this.tagDraft;
    if (!d) return;
    if (!d.name.trim() || d.name.trim().length > 20) { this.tagError.set('請填寫 1～20 字的標籤名稱。'); return; }
    const body: TagInput = { name: d.name.trim(), tone: d.tone, shape: d.shape, sortOrder: Number(d.sortOrder) || 0, showInNav: d.showInNav, active: d.active };
    this.busy.set(true);
    try {
      const r = await firstValueFrom(d.id ? this.api.updateTag(d.id, { ...body, expectedVersion: d.version! }) : this.api.createTag(body));
      this.tagDraft = null;
      this.message.set(`已儲存標籤「${r.item.name}」。`);
      this.loadTags();
    } catch (e) {
      this.tagError.set(errorText(e, '標籤儲存失敗'));
      if ((e as HttpErrorResponse).status === 409) this.loadTags();
    } finally { this.busy.set(false); }
  }

  // ---------- products ----------
  queueSearch() { clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => { this.page.set(1); this.loadRows(); }, 300); }
  goPage(n: number) { if (n >= 1 && n <= this.pages() && n !== this.page()) { this.page.set(n); this.loadRows(); } }
  loadRows() {
    this.rowsLoading.set(true);
    this.api.productTags(this.search.trim(), this.page()).subscribe({
      next: (r) => { this.total.set(r.total); this.selected.set(new Set()); this.rows.set(r.items.map((x) => ({ ...x, dirty: false, saving: false }))); this.rowsLoading.set(false); },
      error: (e) => { this.rowsLoading.set(false); this.fail(e, '商品載入失敗'); },
    });
  }
  hasTag(row: RowDraft, id: string) { return row.tagIds.includes(id); }
  toggleRowTag(row: RowDraft, id: string) {
    const adding = !this.hasTag(row, id);
    const tagIds = adding ? [...row.tagIds, id] : row.tagIds.filter((x) => x !== id);
    // The shown tag must stay one of the product's tags. The first tag a product gets is shown on its card; taking off
    // the shown tag shows the first remaining one (in the tag list's order), as 批次套用 does.
    const first = this.tags().find((t) => tagIds.includes(t.id))?.id ?? null;
    const displayTagId = row.displayTagId && tagIds.includes(row.displayTagId) ? row.displayTagId
      : adding ? (row.displayTagId ? null : id) : row.displayTagId === id ? first : null;
    this.patchRow(row, { tagIds, displayTagId });
  }
  setDisplay(row: RowDraft, id: string) { this.patchRow(row, { displayTagId: id || null }); }
  private patchRow(row: RowDraft, patch: Partial<RowDraft>) {
    this.rows.update((rows) => rows.map((r) => (r.familyId === row.familyId ? { ...r, ...patch, dirty: true } : r)));
  }
  async saveRow(row: RowDraft) {
    this.rows.update((rows) => rows.map((r) => (r.familyId === row.familyId ? { ...r, saving: true } : r)));
    try {
      const r = await firstValueFrom(this.api.setProductTags(row.familyId, row.tagIds, row.displayTagId));
      this.rows.update((rows) => rows.map((x) => (x.familyId === row.familyId ? { ...x, ...r.item, dirty: false, saving: false } : x)));
      this.message.set(`已更新「${row.name}」的標籤。`);
      this.loadTags();
    } catch (e) {
      this.rows.update((rows) => rows.map((x) => (x.familyId === row.familyId ? { ...x, saving: false } : x)));
      this.fail(e, '標籤更新失敗');
    }
  }

  toggleSelect(row: RowDraft) {
    const next = new Set(this.selected());
    if (next.has(row.familyId)) next.delete(row.familyId); else next.add(row.familyId);
    this.selected.set(next);
  }
  selectAll(on: boolean) { this.selected.set(new Set(on ? this.rows().map((r) => r.familyId) : [])); }
  /** 批次套用 the chosen tag to (or take it off) every selected product on this page. */
  async bulkApply(action: 'add' | 'remove') {
    const ids = [...this.selected()];
    const tag = this.tagOf(this.bulkTagId);
    if (!ids.length || !tag) return;
    const unsaved = this.rows().filter((r) => r.dirty).length;
    const question = (action === 'add' ? `為 ${ids.length} 項商品加上「${tag.name}」？` : `從 ${ids.length} 項商品移除「${tag.name}」？`)
      + (unsaved ? `（有 ${unsaved} 項商品的標籤修改尚未儲存，套用後會重新載入，未儲存的修改將不保留。）` : '');
    if (!(await dialogs.confirm(question, { okText: action === 'add' ? '加上標籤' : '移除標籤', danger: action === 'remove' }))) return;
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.bulkProductTag(tag.id, action, ids));
      this.message.set(action === 'add'
        ? `已為 ${ids.length} 項商品加上「${tag.name}」${r.shown ? `，其中 ${r.shown} 項原本沒有顯示標籤，卡片改為顯示「${tag.name}」` : ''}。`
        : `已從 ${ids.length} 項商品移除「${tag.name}」${r.shown ? `，其中 ${r.shown} 項改為顯示商品的其他標籤` : ''}。`);
      this.loadRows();
      this.loadTags();
    } catch (e) { this.fail(e, '批次套用失敗'); }
    finally { this.busy.set(false); }
  }

  // ---------- blocks ----------
  loadBlocks() {
    this.api.blocks().subscribe({ next: (r) => this.blocks.set(r.items), error: (e) => this.fail(e, '前台內容載入失敗') });
  }
  newBlock(placement: BlockPlacement) {
    this.blockDraft = { id: null, version: null, placement, kicker: placement === 'side_card' ? '專人協助' : '', title: '', body: '', linkUrl: '', linkLabel: '',
      sortOrder: (this.blocksOf(placement).at(-1)?.sortOrder ?? 0) + 1, active: true, starts: '', ends: '' };
    this.blockError.set('');
  }
  editBlock(b: AdminBlock) {
    this.blockDraft = { ...b, starts: b.startsAt ? isoToTaipeiInput(b.startsAt) : '', ends: b.endsAt ? isoToTaipeiInput(b.endsAt) : '' };
    this.blockError.set('');
  }
  private blockProblem(d: BlockDraft): string {
    if (!d.title.trim()) return '請填寫標題。';
    if (d.placement === 'quick_link' && !d.linkUrl.trim()) return '快速選購的連結請填寫網址。';
    if (d.linkUrl.trim() && !/^(\/[^/]|https:\/\/[^/])/.test(d.linkUrl.trim())) return '連結須為站內路徑（例如 /blog）或 https:// 開頭的網址。';
    if (d.starts && d.ends && d.ends <= d.starts) return '結束時間須晚於開始時間。';
    return '';
  }
  async saveBlock() {
    const d = this.blockDraft;
    if (!d) return;
    const problem = this.blockProblem(d);
    if (problem) { this.blockError.set(problem); return; }
    const body: BlockInput = { placement: d.placement, kicker: d.kicker.trim(), title: d.title.trim(), body: d.body.trim(), linkUrl: d.linkUrl.trim(),
      linkLabel: d.linkLabel.trim(), sortOrder: Number(d.sortOrder) || 0, active: d.active,
      startsAt: d.starts ? taipeiInputToIso(d.starts) : null, endsAt: d.ends ? taipeiInputToIso(d.ends) : null };
    this.busy.set(true);
    try {
      const r = await firstValueFrom(d.id ? this.api.updateBlock(d.id, { ...body, expectedVersion: d.version! }) : this.api.createBlock(body));
      this.blockDraft = null;
      this.message.set(`已儲存${PLACEMENT_LABEL[r.item.placement]}「${r.item.title}」。前台約 1 分鐘內更新。`);
      this.loadBlocks();
    } catch (e) {
      this.blockError.set(errorText(e, '儲存失敗'));
      if ((e as HttpErrorResponse).status === 409) this.loadBlocks();
    } finally { this.busy.set(false); }
  }
  async removeBlock(b: AdminBlock) {
    if (!(await dialogs.confirm(`確定刪除${PLACEMENT_LABEL[b.placement]}「${b.title}」？`, { okText: '刪除', danger: true }))) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.deleteBlock(b.id, b.version));
      this.message.set(`已刪除「${b.title}」。`);
      this.loadBlocks();
    } catch (e) { this.fail(e, '刪除失敗'); this.loadBlocks(); }
    finally { this.busy.set(false); }
  }
  /** Shown now? (active and inside its optional time window). */
  live(b: AdminBlock) {
    const now = Date.now();
    return b.active && (!b.startsAt || Date.parse(b.startsAt) <= now) && (!b.endsAt || Date.parse(b.endsAt) > now);
  }
}
