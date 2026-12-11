import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { dialogs } from '../../shared/dialog';
import {
  AdminBlock, AdminTag, BlockInput, BlockPlacement, CatalogSectionRow, PLACEMENT_LABEL, PinRow, ProductTagRow, SHAPE_LABEL, SOURCE_LABEL, SectionInput, SectionSource,
  StorefrontAdminApi, TONE_LABEL, TagInput, TagShape, TagTone,
} from '../../services/storefront-admin';
import { SkuAdminApi, TaxonomyDivision } from '../../services/sku-admin';
import { STOREFRONT_ICONS, STOREFRONT_ICON_NAMES, StorefrontIcon } from '../../shared/storefront-icons';
import { Promotion, PromotionsAdminApi, isoToTaipeiInput, taipeiInputToIso, taipeiText } from '../../services/promotions-admin';
import { DragOrder, moved } from '../drag-order';

type Tab = 'tags' | 'catalog' | 'notices' | 'pins';
interface TagDraft extends TagInput { id: string | null; version: string | null; }
interface BlockDraft { id: string | null; version: string | null; placement: BlockPlacement; kicker: string; title: string; body: string; linkUrl: string;
  linkLabel: string; icon: string; image: string; sectionId: string; sortOrder: number; active: boolean; starts: string; ends: string; }
interface SectionDraft extends SectionInput { id: string | null; version: string | null; }
/** A product row: its tags and the one shown on the card. Changes save by themselves (state: 儲存中 / 已儲存 / 失敗). */
interface RowDraft extends ProductTagRow { dirty: boolean; saving: boolean; failed: boolean; saved: boolean; }
/** Common site pages for a 選購指南 link. */
const LINK_PRESETS = [
  { label: '優惠組合', url: '/offers' }, { label: '全部商品', url: '/products' }, { label: '療程與預約', url: '/services' },
  { label: '點數商城', url: '/points-mall' }, { label: '最新消息', url: '/news' }, { label: 'Blog', url: '/blog' },
];
const SUCCESS_MS = 4000;

const errorText = (e: unknown, fallback: string) => (e as HttpErrorResponse)?.error?.message || fallback;

/**
 * 後台 › 前台展示: 商品標籤 (and which products carry them), the 快速選購 catalog, 公告列 and 側邊小卡片.
 * Display only — nothing here changes prices, stock or orders.
 */
@Component({
  selector: 'app-admin-storefront',
  imports: [FormsModule, RouterLink, NgTemplateOutlet, StorefrontIcon],
  templateUrl: './storefront-admin.html',
  styleUrl: './storefront-admin.css',
})
export class StorefrontAdmin {
  private readonly api = inject(StorefrontAdminApi);
  private readonly skuAdmin = inject(SkuAdminApi);
  private readonly promotionsApi = inject(PromotionsAdminApi);
  readonly icons = STOREFRONT_ICONS;
  readonly iconNames = STOREFRONT_ICON_NAMES;
  readonly sourceLabel = SOURCE_LABEL;
  readonly sources = Object.keys(SOURCE_LABEL) as SectionSource[];
  readonly presets = LINK_PRESETS;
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
  private messageTimer?: ReturnType<typeof setTimeout>;
  /** Success notes fade after a few seconds; errors stay until dismissed. */
  notify(text: string) {
    clearTimeout(this.messageTimer);
    this.message.set(text);
    this.messageTimer = setTimeout(() => this.message.set(''), SUCCESS_MS);
  }
  constructor() {
    inject(DestroyRef).onDestroy(() => { clearTimeout(this.messageTimer); clearTimeout(this.searchTimer); for (const t of this.rowTimers.values()) clearTimeout(t); });
  }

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
  uploading = signal(false);

  // 選購指南 sections (059): none = built automatically.
  sections = signal<CatalogSectionRow[]>([]);
  sectionsReady = signal(false);
  sectionsError = signal('');
  sectionDraft: SectionDraft | null = null;
  sectionError = signal('');
  divisions = signal<TaxonomyDivision[]>([]);
  linkSections = computed(() => this.sections().filter((x) => x.source === 'links'));
  divisionName = (id: string | null) => this.divisions().find((d) => d.id === id)?.name ?? '（已移除的事業部）';
  linksIn = (sectionId: string | null) => this.blocksOf('quick_link').filter((b) => (b.sectionId ?? null) === sectionId
    || (sectionId === null && !!b.sectionId && !this.linkSections().some((x) => x.id === b.sectionId)));

  ngOnInit() { this.loadTags(); this.loadRows(); this.loadBlocks(); this.loadSections(); this.loadPromotionNotices(); }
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
      this.notify(`已儲存標籤「${r.item.name}」。`);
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
      next: (r) => { this.total.set(r.total); this.selected.set(new Set()); this.rows.set(r.items.map((x) => ({ ...x, dirty: false, saving: false, failed: false, saved: false }))); this.rowsLoading.set(false); },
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
    this.rows.update((rows) => rows.map((r) => (r.familyId === row.familyId ? { ...r, ...patch, dirty: true, failed: false, saved: false } : r)));
    this.queueRowSave(row.familyId);
  }
  /** Each click saves by itself: quick clicks on one product are gathered into one save. */
  private readonly rowTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private queueRowSave(familyId: string, wait = 500) {
    clearTimeout(this.rowTimers.get(familyId));
    this.rowTimers.set(familyId, setTimeout(() => { this.rowTimers.delete(familyId); this.saveRow(familyId); }, wait));
  }
  pendingRows = computed(() => this.rows().filter((r) => r.dirty || r.saving).length);
  async saveRow(familyId: string) {
    const row = this.rows().find((r) => r.familyId === familyId);
    if (!row || !row.dirty) return;
    if (row.saving) { this.queueRowSave(familyId, 300); return; } // one save per product at a time
    const sent = { tagIds: [...row.tagIds], displayTagId: row.displayTagId };
    const same = (r: RowDraft) => r.displayTagId === sent.displayTagId && r.tagIds.length === sent.tagIds.length && r.tagIds.every((t, i) => t === sent.tagIds[i]);
    this.rows.update((rows) => rows.map((r) => (r.familyId === familyId ? { ...r, saving: true } : r)));
    try {
      const r = await firstValueFrom(this.api.setProductTags(familyId, sent.tagIds, sent.displayTagId));
      // A click made while saving stays unsaved (and is saved next); otherwise the server's answer is kept.
      this.rows.update((rows) => rows.map((x) => (x.familyId !== familyId ? x : same(x) ? { ...x, ...r.item, dirty: false, saving: false, saved: true } : { ...x, saving: false })));
      this.loadTags();
    } catch (e) {
      this.rows.update((rows) => rows.map((x) => (x.familyId === familyId ? { ...x, saving: false, failed: true } : x)));
      this.fail(e, `「${row.name}」的標籤儲存失敗`);
    }
  }
  retryRow(row: RowDraft) { this.patchRow(row, {}); }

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
    if (this.pendingRows()) { this.error.set('有商品的標籤仍在儲存中，請稍候再批次套用。'); return; }
    const question = action === 'add' ? `為 ${ids.length} 項商品加上「${tag.name}」？` : `從 ${ids.length} 項商品移除「${tag.name}」？`;
    if (!(await dialogs.confirm(question, { okText: action === 'add' ? '加上標籤' : '移除標籤', danger: action === 'remove' }))) return;
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.bulkProductTag(tag.id, action, ids));
      this.notify(action === 'add'
        ? `已為 ${ids.length} 項商品加上「${tag.name}」${r.shown ? `，其中 ${r.shown} 項原本沒有顯示標籤，卡片改為顯示「${tag.name}」` : ''}。`
        : `已從 ${ids.length} 項商品移除「${tag.name}」${r.shown ? `，其中 ${r.shown} 項改為顯示商品的其他標籤` : ''}。`);
      this.loadRows();
      this.loadTags();
    } catch (e) { this.fail(e, '批次套用失敗'); }
    finally { this.busy.set(false); }
  }

  // ---------- 行銷活動 texts ----------
  /**
   * 公告列 / 側邊提示卡 texts set in 行銷活動 are shown on the storefront too (while the promotion runs). They are edited
   * there; this page lists the running and upcoming ones so the admin sees everything the storefront shows.
   */
  private readonly promotions = signal<Promotion[]>([]);
  readonly promotionBanners = computed(() => this.promotions().filter((p) => p.bannerText));
  readonly promotionCards = computed(() => this.promotions().filter((p) => p.sideTitle || p.sideText));
  loadPromotionNotices() {
    this.promotionsApi.list().subscribe({
      next: (r) => this.promotions.set((r.items ?? []).filter((p) => p.status === 'active' || p.status === 'scheduled')),
      error: () => this.promotions.set([]),
    });
  }

  // ---------- blocks ----------
  loadBlocks() {
    this.api.blocks().subscribe({ next: (r) => this.blocks.set(r.items), error: (e) => this.fail(e, '前台內容載入失敗') });
  }
  newBlock(placement: BlockPlacement) {
    this.blockDraft = { id: null, version: null, placement, kicker: placement === 'side_card' ? '專人協助' : '', title: '', body: '', linkUrl: '', linkLabel: '',
      icon: placement === 'side_card' ? 'chat' : '', image: '', sectionId: placement === 'quick_link' ? (this.linkSections()[0]?.id ?? '') : '',
      sortOrder: (this.blocksOf(placement).at(-1)?.sortOrder ?? 0) + 1, active: true, starts: '', ends: '' };
    this.blockError.set('');
  }
  editBlock(b: AdminBlock) {
    this.blockDraft = { ...b, icon: b.icon ?? '', image: b.image ?? '', sectionId: b.sectionId ?? '',
      starts: b.startsAt ? isoToTaipeiInput(b.startsAt) : '', ends: b.endsAt ? isoToTaipeiInput(b.endsAt) : '' };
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
      linkLabel: d.linkLabel.trim(), icon: d.placement === 'side_card' && !d.image ? d.icon : '', image: d.placement === 'side_card' ? d.image : '',
      sectionId: d.placement === 'quick_link' && d.sectionId ? d.sectionId : null, sortOrder: Number(d.sortOrder) || 0, active: d.active,
      startsAt: d.starts ? taipeiInputToIso(d.starts) : null, endsAt: d.ends ? taipeiInputToIso(d.ends) : null };
    this.busy.set(true);
    try {
      const r = await firstValueFrom(d.id ? this.api.updateBlock(d.id, { ...body, expectedVersion: d.version! }) : this.api.createBlock(body));
      this.blockDraft = null;
      this.notify(`已儲存${PLACEMENT_LABEL[r.item.placement]}「${r.item.title}」。前台約 1 分鐘內更新。`);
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
      this.notify(`已刪除「${b.title}」。`);
      this.loadBlocks();
    } catch (e) { this.fail(e, '刪除失敗'); this.loadBlocks(); }
    finally { this.busy.set(false); }
  }
  /** 小卡片: a built-in icon, or an uploaded picture (PNG / JPEG / WebP, 5 MiB). Choosing one clears the other. */
  pickIcon(name: string) { if (this.blockDraft) { this.blockDraft.icon = name; this.blockDraft.image = ''; } }
  async uploadImage(event: Event) {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file || !this.blockDraft) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { this.blockError.set('請選擇 PNG、JPEG 或 WebP 圖片。'); return; }
    if (file.size > 5 * 1024 * 1024) { this.blockError.set('圖片不得超過 5 MB。'); return; }
    const draft = this.blockDraft;
    this.uploading.set(true);
    this.blockError.set('');
    try {
      const r = await firstValueFrom(this.api.uploadImage(file));
      draft.image = r.image;
      draft.icon = '';
    } catch (e) { this.blockError.set(errorText(e, '圖片上傳失敗')); }
    finally { this.uploading.set(false); }
  }
  clearMedia() { if (this.blockDraft) { this.blockDraft.image = ''; this.blockDraft.icon = ''; } }
  usePreset(p: { label: string; url: string }) {
    if (!this.blockDraft) return;
    this.blockDraft.linkUrl = p.url;
    if (!this.blockDraft.title.trim()) this.blockDraft.title = p.label;
  }
  sectionTitle(id: string | null | undefined) { return this.sections().find((x) => x.id === id)?.title ?? '更多'; }

  // ---------- 選購指南 sections ----------
  loadSections() {
    this.api.sections().subscribe({
      next: (r) => { this.sections.set(r.items); this.sectionsReady.set(true); this.sectionsError.set(''); },
      error: (e) => { this.sectionsReady.set(true); this.sectionsError.set(errorText(e, '選購指南設定載入失敗')); },
    });
    if (!this.divisions().length) this.skuAdmin.taxonomy().subscribe({ next: (t) => this.divisions.set(t.divisions.filter((d) => d.code !== 'treatment')), error: () => {} });
  }
  async customize() {
    if (!(await dialogs.confirm('改為自訂目錄？會依目前的選購指南建立「精選」、各事業部與「更多」區塊，之後可自由改名、排序、收合、新增或刪除。', { okText: '改為自訂' }))) return;
    this.busy.set(true);
    try { const r = await firstValueFrom(this.api.customizeCatalog()); this.sections.set(r.items); this.loadBlocks(); this.notify('已改為自訂目錄。前台約 1 分鐘內更新。'); }
    catch (e) { this.fail(e, '無法改為自訂目錄'); this.loadSections(); }
    finally { this.busy.set(false); }
  }
  async resetToAuto() {
    if (!(await dialogs.confirm('恢復自動目錄？所有自訂區塊會刪除，自訂連結保留並移到「更多」。', { okText: '恢復自動', danger: true }))) return;
    this.busy.set(true);
    try { await firstValueFrom(this.api.resetCatalog()); this.sections.set([]); this.sectionDraft = null; this.loadBlocks(); this.notify('已恢復自動目錄。'); }
    catch (e) { this.fail(e, '無法恢復自動目錄'); }
    finally { this.busy.set(false); }
  }
  newSection() {
    this.sectionDraft = { id: null, version: null, title: '', source: 'links', divisionId: null, sortOrder: (this.sections().at(-1)?.sortOrder ?? 0) + 10, startOpen: true, active: true };
    this.sectionError.set('');
  }
  editSection(x: CatalogSectionRow) { this.sectionDraft = { ...x }; this.sectionError.set(''); }
  async saveSection() {
    const d = this.sectionDraft;
    if (!d) return;
    if (!d.title.trim() || d.title.trim().length > 20) { this.sectionError.set('請填寫 1～20 字的區塊標題。'); return; }
    if (d.source === 'division' && !d.divisionId) { this.sectionError.set('請選擇事業部。'); return; }
    const body: SectionInput = { title: d.title.trim(), source: d.source, divisionId: d.source === 'division' ? d.divisionId : null,
      sortOrder: Number(d.sortOrder) || 0, startOpen: d.startOpen, active: d.active };
    this.busy.set(true);
    try {
      const r = await firstValueFrom(d.id ? this.api.updateSection(d.id, { ...body, expectedVersion: d.version! }) : this.api.createSection(body));
      this.sectionDraft = null;
      this.notify(`已儲存區塊「${r.item.title}」。前台約 1 分鐘內更新。`);
      this.loadSections();
      this.loadBlocks();
    } catch (e) {
      this.sectionError.set(errorText(e, '區塊儲存失敗'));
      if ((e as HttpErrorResponse).status === 409) this.loadSections();
    } finally { this.busy.set(false); }
  }
  async removeSection(x: CatalogSectionRow) {
    const n = this.linksIn(x.id).length;
    if (!(await dialogs.confirm(`刪除區塊「${x.title}」？${n ? `其中 ${n} 個連結會移到「更多」。` : ''}`, { okText: '刪除', danger: true }))) return;
    this.busy.set(true);
    try { await firstValueFrom(this.api.deleteSection(x.id, x.version)); this.notify(`已刪除區塊「${x.title}」。`); this.loadSections(); this.loadBlocks(); }
    catch (e) { this.fail(e, '刪除失敗'); this.loadSections(); }
    finally { this.busy.set(false); }
  }
  /**
   * 排序: drag a row (or use ↑↓ from the keyboard). The list moves at once on screen and the whole order is saved in one
   * request; if saving fails the list is read again.
   */
  dragFrom = signal<number | null>(null);
  dragOver = signal<number | null>(null);
  dragStart(i: number, e: DragEvent) {
    if (this.busy()) { e.preventDefault(); return; }
    this.dragFrom.set(i);
    e.dataTransfer?.setData('text/plain', String(i)); // Firefox starts a drag only with data
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }
  dragEnter(i: number, e: DragEvent) { if (this.dragFrom() !== null) { e.preventDefault(); this.dragOver.set(i); } }
  dragEnd() { this.dragFrom.set(null); this.dragOver.set(null); }
  drop(i: number, e: DragEvent) {
    e.preventDefault();
    const from = this.dragFrom();
    this.dragEnd();
    if (from !== null && from !== i) void this.reorder(from, i);
  }
  moveSection(x: CatalogSectionRow, step: -1 | 1) {
    const i = this.sections().findIndex((s) => s.id === x.id);
    if (i >= 0 && i + step >= 0 && i + step < this.sections().length) void this.reorder(i, i + step);
  }
  async reorder(from: number, to: number) {
    const list = [...this.sections()];
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    this.sections.set(list);
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.orderSections(list.map((s) => s.id)));
      this.sections.set(r.items);
      this.notify(`已調整目錄順序：「${moved.title}」移到第 ${to + 1} 個。前台約 1 分鐘內更新。`);
    } catch (e) { this.fail(e, '排序失敗'); this.loadSections(); }
    finally { this.busy.set(false); }
  }
  async toggleOpen(x: CatalogSectionRow) {
    this.busy.set(true);
    try { await firstValueFrom(this.api.updateSection(x.id, { title: x.title, source: x.source, divisionId: x.divisionId, sortOrder: x.sortOrder, startOpen: !x.startOpen, active: x.active, expectedVersion: x.version })); }
    catch (e) { this.fail(e, '更新失敗'); }
    finally { this.busy.set(false); this.loadSections(); }
  }

  // ---------- 商品排序: 置頂商品 (060). Every change saves the whole list; the last one wins. ----------
  readonly maxPins = 60;
  pins = signal<PinRow[]>([]);
  pinsReady = signal(true);
  pinsLoaded = signal(false);
  pinState = signal<'' | 'saving' | 'saved' | 'failed'>('');
  pinQuery = '';
  pinResults = signal<ProductTagRow[]>([]);
  pinSearching = signal(false);
  readonly pinDrag = new DragOrder((from, to) => this.setPins(moved(this.pins(), from, to)));
  private pinSaving = false;
  private pinQueued: PinRow[] | null = null;
  openPins() {
    this.tab.set('pins');
    if (this.pinsLoaded()) return;
    this.api.pins().subscribe({
      next: (r) => { this.pinsReady.set(r.ready); this.pins.set(r.items); this.pinsLoaded.set(true); },
      error: (e) => this.fail(e, '置頂商品載入失敗'),
    });
    this.searchPins();
  }
  searchPins() {
    this.pinSearching.set(true);
    this.api.productTags(this.pinQuery.trim(), 1).subscribe({
      next: (r) => { this.pinResults.set(r.items); this.pinSearching.set(false); },
      error: (e) => { this.pinSearching.set(false); this.fail(e, '商品載入失敗'); },
    });
  }
  pinned(familyId: string) { return this.pins().some((p) => p.familyId === familyId); }
  pin(r: ProductTagRow) {
    if (this.pinned(r.familyId) || this.pins().length >= this.maxPins) return;
    this.setPins([...this.pins(), { familyId: r.familyId, name: r.name, status: r.status }]);
  }
  unpin(p: PinRow) { this.setPins(this.pins().filter((x) => x.familyId !== p.familyId)); }
  movePin(i: number, step: -1 | 1) { if (i + step >= 0 && i + step < this.pins().length) this.setPins(moved(this.pins(), i, i + step)); }
  retryPins() { this.setPins(this.pins()); }
  /** Shows the new list at once and saves it; changes made while a save runs are sent next, as one. */
  private setPins(list: PinRow[]) {
    this.pins.set(list);
    this.pinState.set('saving');
    if (this.pinSaving) { this.pinQueued = list; return; }
    void this.sendPins(list);
  }
  private async sendPins(list: PinRow[]) {
    this.pinSaving = true;
    try {
      const r = await firstValueFrom(this.api.savePins(list.map((p) => p.familyId)));
      if (this.pinQueued) { const next = this.pinQueued; this.pinQueued = null; return void (await this.sendPins(next)); }
      this.pins.set(r.items);
      this.pinState.set('saved');
    } catch (e) {
      this.pinQueued = null;
      this.pinState.set('failed');
      this.fail(e, '置頂商品儲存失敗');
    } finally { this.pinSaving = false; }
  }

  /** Shown now? (active and inside its optional time window). */
  live(b: AdminBlock) {
    const now = Date.now();
    return b.active && (!b.startsAt || Date.parse(b.startsAt) <= now) && (!b.endsAt || Date.parse(b.endsAt) > now);
  }
}
