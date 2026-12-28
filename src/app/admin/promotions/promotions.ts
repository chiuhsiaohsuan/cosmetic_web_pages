import { fadingNotice } from '../admin-notice';
import { ChangeDetectorRef, Component, ElementRef, computed, effect, inject, linkedSignal, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { dialogs } from '../../shared/dialog';
import { MoneyPipe } from '../../shared/money.pipe';
import { AdminFamily, SkuAdminApi, TaxonomyData } from '../../services/sku-admin';
import {
  KIND_LABEL, Promotion, PromotionInput, PromotionKind, PromotionPreview, PromotionStatus, PromotionTarget, PromotionsAdminApi, STATUS_LABEL, ZONE_NAMES,
  bpsFromZhe, isoToTaipeiInput, summary, taipeiInputToIso, taipeiText, zheFromBps,
} from '../../services/promotions-admin';
import { AdminSku } from '../../services/sku-admin';
import { AdminTag, StorefrontAdminApi } from '../../services/storefront-admin';

/** A sale-price line in the editor: one product option with its prices. */
interface PriceLine { skuId: string; familyName: string; label: string; regularPrice: number; memberPrice: number | null; price: number | null; }
/** A 組合價 line: one option of the set and how many of it. */
interface BundleLine { skuId: string; familyName: string; label: string; regularPrice: number; memberPrice: number | null; quantity: number | null; }
type MixReward = 'percent' | 'amount' | 'set';
/** 分區搭配 (065): one 區 being edited. */
interface ZoneDraft { quantity: number | null; targets: PromotionTarget[]; }
const MAX_ZONES = 3;
interface Draft {
  id: string | null; version: string | null; name: string; campaignTag: string; kind: PromotionKind; enabled: boolean; audience: 'all' | 'members' | 'blue' | 'red';
  starts: string; ends: string;
  zhe: number | null; scope: 'all' | 'targets'; targets: PromotionTarget[];
  prices: PriceLine[];
  minAmount: number | null; discountAmount: number | null; freeShipping: boolean;
  bonusMode: 'points' | 'times'; bonusPoints: number | null; pointsMultiplier: number | null;
  minQuantity: number | null; mixReward: MixReward; setPrice: number | null; items: BundleLine[];
  /** 搭配優惠: 分區挑選 (each 區 its own range and quantity) instead of one range. */
  zoned: boolean; zones: ZoneDraft[];
  badgeText: string; bannerText: string; sideTitle: string; sideText: string;
  /** 滿額贈 (075) */
  giftName: string; giftQuantity: number | null; giftStock: number | null;
  /** 加價購 (075): the option picked, with its name and regular price for the editor. */
  addon: { skuId: string; familyName: string; label: string; regularPrice: number } | null; addonPrice: number | null; addonLimit: number | null;
}
type Filter = 'all' | PromotionStatus;
/** 「全部」 folds away promotions that ended (or were switched off) this many days ago; their own tabs still list them. */
const OLD_DAYS = 30;
/** Rows listed at once; 「顯示更多」 adds as many again. */
const LIST_PAGE = 50;

const DAY = 86400e3;
const SEARCH_PAGE = 40;
function blank(kind: PromotionKind = 'percent_off'): Draft {
  const today = isoToTaipeiInput(new Date().toISOString()).slice(0, 10);
  const inAWeek = isoToTaipeiInput(new Date(Date.now() + 7 * DAY).toISOString()).slice(0, 10);
  return {
    id: null, version: null, name: '', campaignTag: '', kind, enabled: true, audience: 'all', starts: `${today}T00:00`, ends: `${inAWeek}T23:59`,
    zhe: 90, scope: 'all', targets: [], prices: [], minAmount: null, discountAmount: null, freeShipping: false,
    bonusMode: 'times', bonusPoints: null, pointsMultiplier: 2, minQuantity: 2, mixReward: 'percent', setPrice: null, items: [],
    zoned: false, zones: [{ quantity: 1, targets: [] }, { quantity: 1, targets: [] }], badgeText: '', bannerText: '', sideTitle: '', sideText: '',
    giftName: '', giftQuantity: 1, giftStock: null, addon: null, addonPrice: null, addonLimit: 1,
  };
}

/**
 * 後台 › 行銷活動. Phase 1: promotions are stored and previewed here; checkout does not apply them yet.
 * Only a switched-off promotion can be deleted; the record stays (064) so orders can always name the promotion they used.
 */
@Component({
  selector: 'app-admin-promotions',
  imports: [FormsModule, MoneyPipe, NgTemplateOutlet],
  templateUrl: './promotions.html',
  styleUrl: './promotions.css',
})
export class Promotions {
  private readonly api = inject(PromotionsAdminApi);
  private readonly catalog = inject(SkuAdminApi);
  private readonly storefront = inject(StorefrontAdminApi);
  /** 商品標籤 for a 搭配優惠 range (059); loaded when first needed. */
  tags = signal<AdminTag[] | null>(null);
  ensureTags() {
    if (this.tags()) return;
    this.tags.set([]);
    this.storefront.tags().subscribe({ next: (r) => this.tags.set(r.items), error: () => this.tags.set([]) });
  }
  tagName = (id: string) => this.tags()?.find((t) => t.id === id)?.name ?? `標籤 #${id}`;
  private readonly box = viewChild<ElementRef<HTMLDialogElement>>('editor');
  private readonly cd = inject(ChangeDetectorRef);
  readonly kindLabel = KIND_LABEL;
  readonly statusLabel = STATUS_LABEL;
  readonly summary = summary;
  readonly when = taipeiText;
  readonly kinds = Object.keys(KIND_LABEL) as PromotionKind[];
  readonly zoneNames = ZONE_NAMES;
  readonly maxZones = MAX_ZONES;
  readonly filters: { id: Filter; label: string }[] = [
    { id: 'all', label: '全部' }, { id: 'active', label: '進行中' }, { id: 'scheduled', label: '排程中' }, { id: 'ended', label: '已結束' }, { id: 'disabled', label: '已停用' },
  ];

  rows = signal<Promotion[]>([]);
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = fadingNotice();
  formError = signal('');
  filter = signal<Filter>('all');
  /** 活動標籤 filter: '' = every tag. */
  tagFilter = signal('');
  /** The tags in use, for the filter and the editor's suggestions. */
  campaignTags = computed(() => [...new Set(this.rows().map((p) => p.campaignTag).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  /** Editor suggestions: this page's tags plus those used on 優惠券. */
  private readonly sharedTags = signal<string[]>([]);
  suggestedTags = computed(() => [...new Set([...this.campaignTags(), ...this.sharedTags()])].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  /** Name search; while searching nothing is folded away. */
  nameQuery = signal('');
  private named = computed(() => { const q = this.nameQuery().trim().toLowerCase(); return q ? this.rows().filter((p) => p.name.toLowerCase().includes(q)) : this.rows(); });
  private tagged = computed(() => (this.tagFilter() ? this.named().filter((p) => p.campaignTag === this.tagFilter()) : this.named()));
  private filtered = computed(() => this.filter() === 'all' ? this.tagged() : this.tagged().filter((p) => p.status === this.filter()));
  readonly oldDays = OLD_DAYS;
  /** 「全部」 shows promotions over OLD_DAYS days past their end only when asked. */
  showOld = signal(false);
  private isOld = (p: Promotion) => (p.status === 'ended' || p.status === 'disabled') && Date.parse(p.endsAt) < Date.now() - OLD_DAYS * 86_400_000;
  private folding = computed(() => this.filter() === 'all' && !this.showOld() && !this.nameQuery().trim());
  hiddenOld = computed(() => (this.folding() ? this.filtered().filter(this.isOld).length : 0));
  private listed = computed(() => (this.folding() ? this.filtered().filter((p) => !this.isOld(p)) : this.filtered()));
  /** Back to the first page whenever the tab, the tag or the folding changes. */
  limit = linkedSignal({ source: () => [this.filter(), this.tagFilter(), this.showOld(), this.nameQuery()], computation: () => LIST_PAGE });
  shown = computed(() => this.listed().slice(0, this.limit()));
  moreCount = computed(() => this.listed().length - this.shown().length);
  showMoreRows() { this.limit.update((n) => n + LIST_PAGE); }
  filterLabel() { const f = this.filter(); return (this.tagFilter() ? `「${this.tagFilter()}」` : '') + (f === 'all' ? '' : STATUS_LABEL[f]); }
  count = (f: Filter) => (f === 'all' ? this.tagged().length : this.tagged().filter((p) => p.status === f).length);

  draft: Draft = blank();
  /** 分區搭配: the 區 whose range the picker edits. */
  activeZone = 0;
  editing = signal(false);
  preview = signal<PromotionPreview | null>(null);
  previewing = signal(false);

  // Target / product pickers.
  taxonomy = signal<TaxonomyData | null>(null);
  familyNames = signal(new Map<string, string>());
  searchText = '';
  searchResults = signal<AdminFamily[]>([]);
  searching = signal(false);
  searchMore = signal(false);
  private searchPage = 1;
  private searchSeq = 0;
  private searchTimer?: ReturnType<typeof setTimeout>;

  ngOnInit() { this.load(); }
  load() {
    this.api.campaignTags().subscribe({ next: (r) => this.sharedTags.set(r.items ?? []), error: () => this.sharedTags.set([]) });
    this.loading.set(true);
    this.error.set('');
    this.api.list().subscribe({
      next: (r) => {
        this.rows.set(r.items ?? []);
        if (this.tagFilter() && !this.campaignTags().includes(this.tagFilter())) this.tagFilter.set('');
        this.loading.set(false);
      },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set(e.error?.message || '行銷活動載入失敗'); },
    });
  }

  // ---------- editor ----------
  divisions = computed(() => (this.taxonomy()?.divisions ?? []).filter((d) => d.code !== 'treatment'));
  categoriesOf = (divisionId: string) => (this.taxonomy()?.categories ?? []).filter((c) => c.division_id === divisionId);
  private ensureTaxonomy() {
    if (this.taxonomy()) return;
    this.catalog.taxonomy().subscribe({ next: (t) => this.taxonomy.set(t), error: () => this.formError.set('分類資料載入失敗，請稍後再試') });
  }
  startCreate(kind: PromotionKind = 'percent_off') { this.openEditor(blank(kind)); }
  startEdit(p: Promotion, copy = false) {
    const d: Draft = {
      ...blank(p.kind),
      id: copy ? null : p.id, version: copy ? null : p.version, name: copy ? `${p.name}（複製）` : p.name, campaignTag: p.campaignTag ?? '', enabled: copy ? false : p.enabled,
      audience: p.audience, starts: isoToTaipeiInput(p.startsAt), ends: isoToTaipeiInput(p.endsAt),
      zhe: p.percentOffBps ? zheFromBps(p.percentOffBps) : 90, scope: p.scope, targets: p.targets.map((t) => ({ ...t })),
      minAmount: p.minAmount, discountAmount: p.discountAmount, freeShipping: p.freeShipping,
      bonusMode: p.bonusPoints ? 'points' : 'times', bonusPoints: p.bonusPoints, pointsMultiplier: p.pointsMultiplier ?? 2,
      badgeText: p.badgeText, bannerText: p.bannerText, sideTitle: p.sideTitle, sideText: p.sideText,
      minQuantity: p.minQuantity ?? 2, setPrice: p.setPrice ?? null,
      mixReward: p.kind === 'mix_match' ? (p.percentOffBps ? 'percent' : p.discountAmount ? 'amount' : 'set') : 'percent',
      items: (p.items ?? []).map((x) => ({ skuId: x.skuId, familyName: x.familyName || `規格 #${x.skuId}`, label: x.label, regularPrice: x.regularPrice ?? 0, memberPrice: x.memberPrice, quantity: x.quantity })),
      prices: p.prices.map((x) => ({ skuId: x.skuId, familyName: '', label: '', regularPrice: 0, memberPrice: null, price: x.price })),
      giftName: p.giftName ?? '', giftQuantity: p.giftQuantity ?? 1, giftStock: p.giftStock ?? null,
      addon: p.addonSkuId ? (p.addonSku ?? { skuId: p.addonSkuId, familyName: `規格 #${p.addonSkuId}`, label: '', regularPrice: 0 }) : null,
      addonPrice: p.addonPrice ?? null, addonLimit: p.addonLimit ?? 1,
    };
    if (p.zones?.length) { d.zoned = true; d.zones = p.zones.map((z) => ({ quantity: z.quantity, targets: z.targets.map((t) => ({ ...t })) })); }
    this.openEditor(d);
    if (p.kind === 'sale_price' && p.prices.length) this.hydratePrices(p);
    for (const t of [...p.targets, ...(p.zones ?? []).flatMap((z) => z.targets)]) if (t.type === 'family' && !this.familyNames().has(t.id)) this.loadFamilyName(t.id);
  }
  private openEditor(d: Draft) {
    this.draft = d;
    this.activeZone = 0;
    this.ensureTags();
    this.formError.set('');
    this.message.set('');
    this.preview.set(null);
    this.searchText = '';
    this.searchResults.set([]);
    this.ensureTaxonomy();
    this.editing.set(true);
  }
  // The dialog exists only while editing: open it as a modal once it is rendered.
  private readonly showEditor = effect(() => {
    const el = this.box()?.nativeElement;
    if (el && this.editing() && !el.open) { if (typeof el.showModal === 'function') el.showModal(); else el.setAttribute('open', ''); }
  });
  close() {
    const el = this.box()?.nativeElement;
    if (el?.open) typeof el.close === 'function' ? el.close() : el.removeAttribute('open');
    this.editing.set(false);
  }
  async requestClose() {
    if (this.saving()) return;
    if (await dialogs.confirm('關閉後未儲存的內容會遺失，確定關閉？', { okText: '關閉', cancelText: '繼續編輯' })) this.close();
  }
  changeKind(kind: PromotionKind) { if (!this.draft.id) { this.draft = { ...this.draft, kind }; this.preview.set(null); } }

  // Sale-price lines for an existing promotion: names and prices come from the preview of its own price list.
  private hydratePrices(p: Promotion) {
    this.api.preview({ kind: 'sale_price', startsAt: p.startsAt, endsAt: p.endsAt, prices: p.prices, id: p.id }).subscribe({
      next: (r) => {
        const all = r.rows;
        this.draft.prices = this.draft.prices.map((line) => {
          const row = all.find((x) => x.skuId === line.skuId);
          return row ? { ...line, familyName: row.familyName, label: row.label, regularPrice: Number(row.regularPrice), memberPrice: row.memberPrice === null ? null : Number(row.memberPrice) }
            : { ...line, familyName: `規格 #${line.skuId}`, label: '目前未上架' };
        });
        this.cd.markForCheck();
      },
      error: () => this.formError.set('特價商品資料載入失敗'),
    });
  }
  private loadFamilyName(id: string) {
    this.catalog.family(id).subscribe({ next: (f) => this.familyNames.update((m) => new Map(m).set(id, f.name)), error: () => undefined });
  }

  // Targets: the promotion's range, or (分區搭配) the range of the 區 being edited.
  zonedMix() { return this.draft.kind === 'mix_match' && this.draft.zoned; }
  private targetList(): PromotionTarget[] { return this.zonedMix() ? this.draft.zones[this.activeZone]?.targets ?? [] : this.draft.targets; }
  hasTarget(type: PromotionTarget['type'], id: string) { return this.targetList().some((t) => t.type === type && t.id === id); }
  toggleTarget(type: PromotionTarget['type'], id: string) {
    const list = this.hasTarget(type, id) ? this.targetList().filter((t) => !(t.type === type && t.id === id)) : [...this.targetList(), { type, id }];
    if (this.zonedMix()) this.draft.zones[this.activeZone].targets = list;
    else this.draft.targets = list;
    this.preview.set(null);
  }
  familyTargets() { return this.targetList().filter((t) => t.type === 'family'); }

  // 分區搭配
  addZone() { if (this.draft.zones.length < MAX_ZONES) { this.draft.zones = [...this.draft.zones, { quantity: 1, targets: [] }]; this.activeZone = this.draft.zones.length - 1; this.preview.set(null); } }
  removeZone(k: number) {
    if (this.draft.zones.length <= 2) return;
    this.draft.zones = this.draft.zones.filter((_, i) => i !== k);
    this.activeZone = Math.min(this.activeZone, this.draft.zones.length - 1);
    this.preview.set(null);
  }
  /** A 區's range in words: 「精華、乳霜」, or a prompt while empty. */
  zoneRange(z: ZoneDraft) { return z.targets.length ? z.targets.map((t) => this.targetName(t)).join('、') : '尚未選擇範圍'; }
  private targetName(t: PromotionTarget) {
    const tax = this.taxonomy();
    if (t.type === 'division') return tax?.divisions.find((d) => d.id === t.id)?.name ?? `事業部 #${t.id}`;
    if (t.type === 'category') return tax?.categories.find((c) => c.id === t.id)?.name ?? `分類 #${t.id}`;
    if (t.type === 'tag') return (this.tags() ?? []).find((x) => x.id === t.id)?.name ?? `標籤 #${t.id}`;
    return this.familyName(t.id);
  }
  /** 「A 區 1 件 + B 區 2 件」 */
  zonesText() { return this.draft.zones.map((z, k) => `${ZONE_NAMES[k]} ${z.quantity ?? '?'} 件`).join(' + '); }
  familyName(id: string) { return this.familyNames().get(id) || `商品 #${id}`; }

  // Product search (targets and sale prices)
  queueSearch() {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.search(), 300);
  }
  /** An empty box lists every general product (40 at a time), so the admin can pick without knowing the name. */
  async search(page = 1) {
    const q = this.searchText.trim(), seq = ++this.searchSeq;
    this.searching.set(true);
    try {
      const r = await firstValueFrom(this.catalog.families({ productKind: 'fixed_physical', channel: 'public', ...(q ? { q } : {}), page, limit: SEARCH_PAGE }));
      if (seq !== this.searchSeq) return;
      const found = r.items.filter((f) => f.skus.some((s) => !s.pointsOnly));
      this.searchResults.set(page === 1 ? found : [...this.searchResults(), ...found]);
      this.searchPage = page;
      this.searchMore.set(page * SEARCH_PAGE < Number(r.total));
    } catch { if (seq === this.searchSeq) this.formError.set('商品搜尋失敗，請稍後再試'); }
    finally { if (seq === this.searchSeq) this.searching.set(false); }
  }
  /** Opening the picker shows the product list at once. */
  browse() { if (!this.searchResults().length && !this.searching()) void this.search(); }
  showMore() { void this.search(this.searchPage + 1); }
  addFamilyTarget(f: AdminFamily) {
    this.familyNames.update((m) => new Map(m).set(f.familyId, f.name));
    if (!this.hasTarget('family', f.familyId)) this.toggleTarget('family', f.familyId);
  }
  addFamilyPrices(f: AdminFamily) {
    const have = new Set(this.draft.prices.map((x) => x.skuId));
    const lines = f.skus.filter((s) => !s.pointsOnly && !have.has(s.skuId)).map((s) => ({
      skuId: s.skuId, familyName: f.name, label: s.label, regularPrice: Number(s.regularPrice),
      memberPrice: s.memberPrice === null ? null : Number(s.memberPrice), price: null,
    }));
    this.draft.prices = [...this.draft.prices, ...lines];
    this.preview.set(null);
  }
  removePrice(skuId: string) { this.draft.prices = this.draft.prices.filter((x) => x.skuId !== skuId); this.preview.set(null); }

  // 組合價: pick options one by one (a product may have several 規格).
  addBundleItem(f: AdminFamily, s: AdminSku) {
    const have = this.draft.items.find((x) => x.skuId === s.skuId);
    if (have) { have.quantity = (have.quantity ?? 0) + 1; this.draft.items = [...this.draft.items]; return; }
    this.draft.items = [...this.draft.items, { skuId: s.skuId, familyName: f.name, label: s.label, regularPrice: Number(s.regularPrice),
      memberPrice: s.memberPrice === null ? null : Number(s.memberPrice), quantity: 1 }];
  }
  /** 加價購: the one option sold at the add-on price. */
  pickAddon(f: AdminFamily, s: AdminSku) { this.draft.addon = { skuId: s.skuId, familyName: f.name, label: s.label, regularPrice: Number(s.regularPrice) }; }
  removeBundleItem(skuId: string) { this.draft.items = this.draft.items.filter((x) => x.skuId !== skuId); }
  inBundle(skuId: string) { return this.draft.items.some((x) => x.skuId === skuId); }
  saleSkus(f: AdminFamily) { return f.skus.filter((s) => !s.pointsOnly); }
  /** Regular and member totals of one set, and what the set price saves against each. */
  bundleTotals() {
    const q = (x: BundleLine) => x.quantity ?? 0;
    const regular = this.draft.items.reduce((n, x) => n + x.regularPrice * q(x), 0);
    const member = this.draft.items.reduce((n, x) => n + (x.memberPrice ?? x.regularPrice) * q(x), 0);
    const set = this.draft.setPrice ?? 0;
    return { regular, member, saveRegular: regular - set, saveMember: member - set };
  }
  /** 搭配優惠 example: what a set of the cheapest NT$ 1,000 items costs with this reward. */
  mixExample() {
    const d = this.draft, n = d.zoned ? d.zones.reduce((s, z) => s + (z.quantity ?? 0), 0) : d.minQuantity ?? 0;
    if (!n || n < 2) return '';
    const value = 1000 * n, pick = d.zoned ? this.zonesText() : `任選 ${n} 件`;
    if (d.mixReward === 'percent') return d.zhe && d.zhe >= 5 && d.zhe <= 99 ? `例：${pick}、每件 NT$ 1,000 → NT$ ${Math.ceil((value * d.zhe) / 100).toLocaleString('en-US')}` : '';
    if (d.mixReward === 'amount') return d.discountAmount ? `例：${pick}、每件 NT$ 1,000 → NT$ ${Math.max(0, value - d.discountAmount).toLocaleString('en-US')}` : '';
    return d.setPrice ? `例：${pick}、每件 NT$ 1,000（合計 NT$ ${value.toLocaleString('en-US')}）→ NT$ ${Math.min(value, d.setPrice).toLocaleString('en-US')}` : '';
  }

  // ---------- validation + payload ----------
  private problem(d: Draft): string {
    if (!d.name.trim()) return '請填寫活動名稱。';
    if (!d.starts || !d.ends) return '請設定活動期間。';
    if (d.ends <= d.starts) return '結束時間須晚於開始時間。';
    const whole = (v: number | null, min: number, max: number) => v !== null && Number.isInteger(v) && v >= min && v <= max;
    switch (d.kind) {
      case 'percent_off':
        if (!whole(d.zhe, 5, 99)) return '折數請填 5～99 的整數（85 折填 85，9 折填 90）。';
        if (d.scope === 'targets' && !d.targets.length) return '請選擇至少一個適用的事業部、分類、商品或標籤。';
        return '';
      case 'sale_price':
        if (!d.prices.length) return '請加入至少一個特價商品。';
        for (const x of d.prices) {
          if (!whole(x.price, 1, 1000000)) return `請填寫「${x.familyName} ${x.label}」的特價（整數）。`;
          if (x.regularPrice && x.price! >= x.regularPrice) return `「${x.familyName} ${x.label}」的特價須低於原價。`;
        }
        return '';
      case 'threshold':
        if (!whole(d.minAmount, 1, 10000000)) return '請填寫滿額門檻（整數）。';
        if (d.discountAmount !== null && !whole(d.discountAmount, 1, 1000000)) return '折抵金額須為整數。';
        if (!d.discountAmount && !d.freeShipping) return '請設定折抵金額或勾選免運。';
        if (d.discountAmount && d.discountAmount >= d.minAmount!) return '折抵金額須小於滿額門檻。';
        return '';
      case 'mix_match':
        if (d.zoned) {
          for (const [k, z] of d.zones.entries()) {
            if (!whole(z.quantity, 1, 20)) return `${ZONE_NAMES[k]}的件數請填 1～20 的整數。`;
            if (!z.targets.length) return `請選擇 ${ZONE_NAMES[k]}的適用範圍。`;
          }
          if (d.zones.reduce((s, z) => s + z.quantity!, 0) > 20) return '各區件數合計不能超過 20 件。';
        } else if (!whole(d.minQuantity, 2, 20)) return '件數請填 2～20 的整數。';
        if (d.mixReward === 'percent' && !whole(d.zhe, 5, 99)) return '折數請填 5～99 的整數（85 折填 85，9 折填 90）。';
        if (d.mixReward === 'amount' && !whole(d.discountAmount, 1, 1000000)) return '請填寫每組折抵金額（整數）。';
        if (d.mixReward === 'set' && !whole(d.setPrice, 1, 10000000)) return '請填寫每組價格（整數）。';
        if (!d.zoned && d.scope === 'targets' && !d.targets.length) return '請選擇至少一個適用的事業部、分類、商品或標籤。';
        return '';
      case 'bundle': {
        if (!d.items.length) return '請加入組合內容。';
        for (const x of d.items) if (!whole(x.quantity, 1, 20)) return `「${x.familyName} ${x.label}」的數量請填 1～20。`;
        if (d.items.reduce((n, x) => n + (x.quantity ?? 0), 0) < 2) return '組合至少要有 2 件商品。';
        if (!whole(d.setPrice, 1, 10000000)) return '請填寫組合價（整數）。';
        if (d.setPrice! >= this.bundleTotals().regular) return '組合價須低於組合內容的原價合計。';
        return '';
      }
      case 'gift':
        if (!whole(d.minAmount, 1, 10000000)) return '請填寫滿額門檻（整數）。';
        if (!d.giftName.trim()) return '請填寫贈品名稱。';
        if (!whole(d.giftQuantity, 1, 10)) return '每筆贈送數量請填 1～10。';
        if (d.giftStock !== null && !whole(d.giftStock, 0, 1000000)) return '贈品數量須為整數（不限數量請留空）。';
        return '';
      case 'addon':
        if (d.minAmount !== null && !whole(d.minAmount, 0, 10000000)) return '滿額門檻須為整數（不限金額請留空）。';
        if (!d.addon) return '請選擇加購的商品規格。';
        if (!whole(d.addonPrice, 1, 1000000)) return '請填寫加購價（整數）。';
        if (d.addon.regularPrice && d.addonPrice! >= d.addon.regularPrice) return '加購價須低於原價。';
        if (!whole(d.addonLimit, 1, 10)) return '每筆可加購數量請填 1～10。';
        return '';
      case 'bonus_points':
        if (d.minAmount !== null && !whole(d.minAmount, 0, 10000000)) return '滿額門檻須為整數（不限金額請留空）。';
        if (d.bonusMode === 'points' ? !whole(d.bonusPoints, 1, 100000) : !whole(d.pointsMultiplier, 2, 10))
          return d.bonusMode === 'points' ? '加贈點數請填 1～100,000 的整數。' : '點數倍數請填 2～10 的整數。';
        return '';
    }
  }
  payload(d: Draft = this.draft): PromotionInput {
    const base: PromotionInput = {
      name: d.name.trim(), campaignTag: d.campaignTag.trim(), kind: d.kind, enabled: d.enabled, audience: d.kind === 'bonus_points' ? 'members' : d.audience, startsAt: taipeiInputToIso(d.starts), endsAt: taipeiInputToIso(d.ends),
      bannerText: d.bannerText.trim(), sideTitle: d.sideTitle.trim(), sideText: d.sideText.trim(),
    };
    switch (d.kind) {
      case 'percent_off':
        return { ...base, badgeText: d.badgeText.trim(), percentOffBps: bpsFromZhe(d.zhe!), scope: d.scope, targets: d.scope === 'targets' ? d.targets : [] };
      case 'sale_price':
        return { ...base, badgeText: d.badgeText.trim(), prices: d.prices.map((x) => ({ skuId: x.skuId, price: x.price! })) };
      case 'threshold':
        return { ...base, minAmount: d.minAmount, discountAmount: d.discountAmount || null, freeShipping: d.freeShipping };
      case 'mix_match':
        return { ...base, badgeText: d.badgeText.trim(),
          ...(d.zoned
            ? { scope: 'targets' as const, targets: [], minQuantity: d.zones.reduce((s, z) => s + z.quantity!, 0), zones: d.zones.map((z) => ({ quantity: z.quantity!, targets: z.targets })) }
            : { scope: d.scope, targets: d.scope === 'targets' ? d.targets : [], minQuantity: d.minQuantity }),
          ...(d.mixReward === 'percent' ? { percentOffBps: bpsFromZhe(d.zhe!) } : d.mixReward === 'amount' ? { discountAmount: d.discountAmount } : { setPrice: d.setPrice }) };
      case 'bundle':
        return { ...base, badgeText: d.badgeText.trim(), setPrice: d.setPrice, items: d.items.map((x) => ({ skuId: x.skuId, quantity: x.quantity! })) };
      case 'gift':
        return { ...base, minAmount: d.minAmount, giftName: d.giftName.trim(), giftQuantity: d.giftQuantity, giftStock: d.giftStock };
      case 'addon':
        return { ...base, minAmount: d.minAmount ?? 0, addonSkuId: d.addon!.skuId, addonPrice: d.addonPrice, addonLimit: d.addonLimit };
      case 'bonus_points':
        return { ...base, minAmount: d.minAmount ?? 0, ...(d.bonusMode === 'points' ? { bonusPoints: d.bonusPoints } : { pointsMultiplier: d.pointsMultiplier }) };
    }
  }
  /** 85 折 on NT$ 1,000 → 850 (rounded up to a whole NT$, like checkout). */
  example() { const z = this.draft.zhe; return z && z >= 5 && z <= 99 ? Math.ceil((1000 * z) / 100) : null; }
  zheText(zhe: number | null) { return zhe === null ? '' : zhe % 10 === 0 ? `${zhe / 10} 折` : `${zhe} 折`; }

  runPreview() {
    const problem = this.problem(this.draft);
    if (problem) { this.formError.set(problem); return; }
    this.formError.set('');
    this.previewing.set(true);
    const { enabled, name, campaignTag, ...body } = this.payload();
    this.api.preview({ ...body, ...(this.draft.id ? { id: this.draft.id } : {}) }).subscribe({
      next: (r) => { this.preview.set(r); this.previewing.set(false); },
      error: (e: HttpErrorResponse) => { this.previewing.set(false); this.formError.set(e.error?.message || '預覽失敗，請稍後再試'); },
    });
  }
  /** What a member actually pays for a previewed option: the lower of the member price and the promotion price. */
  /** What a guest buyer pays: the promotion price, unless the promotion is 會員限定. */
  guestPays(r: { regularPrice: string; promotionPrice: string }) {
    return this.draft.audience === 'members' ? Number(r.regularPrice) : Number(r.promotionPrice);
  }
  memberPays(r: { memberPrice: string | null; promotionPrice: string }) {
    return r.memberPrice !== null && Number(r.memberPrice) < Number(r.promotionPrice) ? Number(r.memberPrice) : Number(r.promotionPrice);
  }

  save() {
    const d = this.draft, problem = this.problem(d);
    if (problem) { this.formError.set(problem); return; }
    const body = this.payload(d);
    const request = d.id ? this.api.update(d.id, { ...body, expectedVersion: d.version! }) : this.api.create(body);
    this.saving.set(true);
    this.formError.set('');
    request.subscribe({
      next: (r) => {
        this.saving.set(false);
        this.close();
        this.message.set(`已儲存「${r.item.name}」（${STATUS_LABEL[r.item.status]}）。`);
        this.load();
      },
      error: (e: HttpErrorResponse) => {
        this.saving.set(false);
        this.formError.set(e.error?.message || '儲存失敗，請稍後再試');
        if (e.status === 409) this.load();
      },
    });
  }
  async toggleEnabled(p: Promotion) {
    const turnOff = p.enabled;
    if (turnOff && !(await dialogs.confirm(`確定停用「${p.name}」？停用後前台與結帳都不再套用（已成立的訂單不受影響）。`, { okText: '停用', danger: true }))) return;
    this.saving.set(true);
    this.api.setEnabled(p.id, !turnOff, p.version).subscribe({
      next: (r) => { this.saving.set(false); this.message.set(`「${r.item.name}」已${turnOff ? '停用' : '啟用'}（${STATUS_LABEL[r.item.status]}）。`); this.load(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.error.set(e.error?.message || '更新失敗，請稍後再試'); this.load(); },
    });
  }
  /** Deletes a switched-off promotion: it leaves this list; orders that used it keep its name. */
  async remove(p: Promotion) {
    if (p.enabled) return;
    if (!(await dialogs.confirm(`確定刪除「${p.name}」？刪除後不再顯示於此列表，也無法復原；已使用這個活動的訂單紀錄不受影響。`, { okText: '刪除', danger: true }))) return;
    this.saving.set(true);
    this.api.remove(p.id, p.version).subscribe({
      next: () => { this.saving.set(false); this.message.set(`已刪除「${p.name}」。`); this.load(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.error.set(e.error?.message || '刪除失敗，請稍後再試'); this.load(); },
    });
  }
}
