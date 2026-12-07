import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { dialogs } from '../../shared/dialog';
import {
  AdminBlock, AdminTag, BlockInput, BlockPlacement, PLACEMENT_LABEL, ProductTagRow, StorefrontAdminApi, TONE_LABEL, TagInput, TagTone,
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

  // 商品貼標籤
  search = '';
  page = signal(1);
  total = signal(0);
  rows = signal<RowDraft[]>([]);
  rowsLoading = signal(false);
  pages = computed(() => Math.max(1, Math.ceil(this.total() / 30)));
  private searchTimer?: ReturnType<typeof setTimeout>;

  // 公告列 / 小卡片 / 快速選購連結
  blocks = signal<AdminBlock[]>([]);
  blocksOf = (p: BlockPlacement) => this.blocks().filter((b) => b.placement === p);
  blockDraft: BlockDraft | null = null;
  blockError = signal('');

  ngOnInit() { this.loadTags(); this.loadRows(); this.loadBlocks(); }
  private fail(e: unknown, fallback: string) { this.error.set(errorText(e, fallback)); }

  // ---------- tags ----------
  loadTags() {
    this.api.tags().subscribe({ next: (r) => this.tags.set(r.items), error: (e) => this.fail(e, '商品標籤載入失敗') });
  }
  newTag() {
    this.tagDraft = { id: null, version: null, name: '', tone: 'green', sortOrder: (this.tags().at(-1)?.sortOrder ?? 0) + 1, showInNav: true, active: true };
    this.tagError.set('');
  }
  editTag(t: AdminTag) { this.tagDraft = { ...t }; this.tagError.set(''); }
  async saveTag() {
    const d = this.tagDraft;
    if (!d) return;
    if (!d.name.trim() || d.name.trim().length > 20) { this.tagError.set('請填寫 1～20 字的標籤名稱。'); return; }
    const body: TagInput = { name: d.name.trim(), tone: d.tone, sortOrder: Number(d.sortOrder) || 0, showInNav: d.showInNav, active: d.active };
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
      next: (r) => { this.total.set(r.total); this.rows.set(r.items.map((x) => ({ ...x, dirty: false, saving: false }))); this.rowsLoading.set(false); },
      error: (e) => { this.rowsLoading.set(false); this.fail(e, '商品載入失敗'); },
    });
  }
  hasTag(row: RowDraft, id: string) { return row.tagIds.includes(id); }
  toggleRowTag(row: RowDraft, id: string) {
    const tagIds = this.hasTag(row, id) ? row.tagIds.filter((x) => x !== id) : [...row.tagIds, id];
    // The shown tag must stay one of the product's tags.
    this.patchRow(row, { tagIds, displayTagId: row.displayTagId && tagIds.includes(row.displayTagId) ? row.displayTagId : null });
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
