import { ChangeDetectorRef, Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { dialogs } from '../../shared/dialog';
import { MoneyPipe } from '../../shared/money.pipe';
import { AdminFamily, SkuAdminApi, TaxonomyData } from '../../services/sku-admin';
import {
  KIND_LABEL, Promotion, PromotionInput, PromotionKind, PromotionPreview, PromotionStatus, PromotionTarget, PromotionsAdminApi, STATUS_LABEL,
  bpsFromZhe, isoToTaipeiInput, summary, taipeiInputToIso, taipeiText, zheFromBps,
} from '../../services/promotions-admin';

/** A sale-price line in the editor: one product option with its prices. */
interface PriceLine { skuId: string; familyName: string; label: string; regularPrice: number; memberPrice: number | null; price: number | null; }
interface Draft {
  id: string | null; version: string | null; name: string; kind: PromotionKind; enabled: boolean; audience: 'all' | 'members';
  starts: string; ends: string;
  zhe: number | null; scope: 'all' | 'targets'; targets: PromotionTarget[];
  prices: PriceLine[];
  minAmount: number | null; discountAmount: number | null; freeShipping: boolean;
  bonusMode: 'points' | 'times'; bonusPoints: number | null; pointsMultiplier: number | null;
  badgeText: string; bannerText: string; sideTitle: string; sideText: string;
}
type Filter = 'all' | PromotionStatus;

const DAY = 86400e3;
function blank(kind: PromotionKind = 'percent_off'): Draft {
  const today = isoToTaipeiInput(new Date().toISOString()).slice(0, 10);
  const inAWeek = isoToTaipeiInput(new Date(Date.now() + 7 * DAY).toISOString()).slice(0, 10);
  return {
    id: null, version: null, name: '', kind, enabled: true, audience: 'all', starts: `${today}T00:00`, ends: `${inAWeek}T23:59`,
    zhe: 90, scope: 'all', targets: [], prices: [], minAmount: null, discountAmount: null, freeShipping: false,
    bonusMode: 'times', bonusPoints: null, pointsMultiplier: 2, badgeText: '', bannerText: '', sideTitle: '', sideText: '',
  };
}

/**
 * 後台 › 行銷活動. Phase 1: promotions are stored and previewed here; checkout does not apply them yet.
 * Promotions are switched off, never deleted, so orders can always name the promotion they used.
 */
@Component({
  selector: 'app-admin-promotions',
  imports: [FormsModule, MoneyPipe],
  templateUrl: './promotions.html',
  styleUrl: './promotions.css',
})
export class Promotions {
  private readonly api = inject(PromotionsAdminApi);
  private readonly catalog = inject(SkuAdminApi);
  private readonly box = viewChild<ElementRef<HTMLDialogElement>>('editor');
  private readonly cd = inject(ChangeDetectorRef);
  readonly kindLabel = KIND_LABEL;
  readonly statusLabel = STATUS_LABEL;
  readonly summary = summary;
  readonly when = taipeiText;
  readonly kinds = Object.keys(KIND_LABEL) as PromotionKind[];
  readonly filters: { id: Filter; label: string }[] = [
    { id: 'all', label: '全部' }, { id: 'active', label: '進行中' }, { id: 'scheduled', label: '排程中' }, { id: 'ended', label: '已結束' }, { id: 'disabled', label: '已停用' },
  ];

  rows = signal<Promotion[]>([]);
  loading = signal(false);
  saving = signal(false);
  error = signal('');
  message = signal('');
  formError = signal('');
  filter = signal<Filter>('all');
  shown = computed(() => this.filter() === 'all' ? this.rows() : this.rows().filter((p) => p.status === this.filter()));
  filterLabel() { const f = this.filter(); return f === 'all' ? '' : STATUS_LABEL[f]; }
  count = (f: Filter) => (f === 'all' ? this.rows().length : this.rows().filter((p) => p.status === f).length);

  draft: Draft = blank();
  editing = signal(false);
  preview = signal<PromotionPreview | null>(null);
  previewing = signal(false);

  // Target / product pickers.
  taxonomy = signal<TaxonomyData | null>(null);
  familyNames = signal(new Map<string, string>());
  searchText = '';
  searchResults = signal<AdminFamily[]>([]);
  searching = signal(false);
  private searchSeq = 0;
  private searchTimer?: ReturnType<typeof setTimeout>;

  ngOnInit() { this.load(); }
  load() {
    this.loading.set(true);
    this.error.set('');
    this.api.list().subscribe({
      next: (r) => { this.rows.set(r.items ?? []); this.loading.set(false); },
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
      id: copy ? null : p.id, version: copy ? null : p.version, name: copy ? `${p.name}（複製）` : p.name, enabled: copy ? false : p.enabled,
      audience: p.audience, starts: isoToTaipeiInput(p.startsAt), ends: isoToTaipeiInput(p.endsAt),
      zhe: p.percentOffBps ? zheFromBps(p.percentOffBps) : 90, scope: p.scope, targets: p.targets.map((t) => ({ ...t })),
      minAmount: p.minAmount, discountAmount: p.discountAmount, freeShipping: p.freeShipping,
      bonusMode: p.bonusPoints ? 'points' : 'times', bonusPoints: p.bonusPoints, pointsMultiplier: p.pointsMultiplier ?? 2,
      badgeText: p.badgeText, bannerText: p.bannerText, sideTitle: p.sideTitle, sideText: p.sideText,
      prices: p.prices.map((x) => ({ skuId: x.skuId, familyName: '', label: '', regularPrice: 0, memberPrice: null, price: x.price })),
    };
    this.openEditor(d);
    if (p.kind === 'sale_price' && p.prices.length) this.hydratePrices(p);
    for (const t of p.targets) if (t.type === 'family' && !this.familyNames().has(t.id)) this.loadFamilyName(t.id);
  }
  private openEditor(d: Draft) {
    this.draft = d;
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

  // Targets
  hasTarget(type: PromotionTarget['type'], id: string) { return this.draft.targets.some((t) => t.type === type && t.id === id); }
  toggleTarget(type: PromotionTarget['type'], id: string) {
    this.draft.targets = this.hasTarget(type, id) ? this.draft.targets.filter((t) => !(t.type === type && t.id === id)) : [...this.draft.targets, { type, id }];
    this.preview.set(null);
  }
  familyTargets() { return this.draft.targets.filter((t) => t.type === 'family'); }
  familyName(id: string) { return this.familyNames().get(id) || `商品 #${id}`; }

  // Product search (targets and sale prices)
  queueSearch() {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.search(), 300);
  }
  async search() {
    const q = this.searchText.trim(), seq = ++this.searchSeq;
    if (!q) { this.searchResults.set([]); return; }
    this.searching.set(true);
    try {
      const r = await firstValueFrom(this.catalog.families({ productKind: 'fixed_physical', channel: 'public', q, limit: 20 }));
      if (seq !== this.searchSeq) return;
      this.searchResults.set(r.items.filter((f) => f.skus.some((s) => !s.pointsOnly)));
    } catch { if (seq === this.searchSeq) this.formError.set('商品搜尋失敗，請稍後再試'); }
    finally { if (seq === this.searchSeq) this.searching.set(false); }
  }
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

  // ---------- validation + payload ----------
  private problem(d: Draft): string {
    if (!d.name.trim()) return '請填寫活動名稱。';
    if (!d.starts || !d.ends) return '請設定活動期間。';
    if (d.ends <= d.starts) return '結束時間須晚於開始時間。';
    const whole = (v: number | null, min: number, max: number) => v !== null && Number.isInteger(v) && v >= min && v <= max;
    switch (d.kind) {
      case 'percent_off':
        if (!whole(d.zhe, 5, 99)) return '折數請填 5～99 的整數（85 折填 85，9 折填 90）。';
        if (d.scope === 'targets' && !d.targets.length) return '請選擇至少一個適用的事業部、分類或商品。';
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
      case 'bonus_points':
        if (d.minAmount !== null && !whole(d.minAmount, 0, 10000000)) return '滿額門檻須為整數（不限金額請留空）。';
        if (d.bonusMode === 'points' ? !whole(d.bonusPoints, 1, 100000) : !whole(d.pointsMultiplier, 2, 10))
          return d.bonusMode === 'points' ? '加贈點數請填 1～100,000 的整數。' : '點數倍數請填 2～10 的整數。';
        return '';
    }
  }
  payload(d: Draft = this.draft): PromotionInput {
    const base: PromotionInput = {
      name: d.name.trim(), kind: d.kind, enabled: d.enabled, audience: d.kind === 'bonus_points' ? 'members' : d.audience, startsAt: taipeiInputToIso(d.starts), endsAt: taipeiInputToIso(d.ends),
      bannerText: d.bannerText.trim(), sideTitle: d.sideTitle.trim(), sideText: d.sideText.trim(),
    };
    switch (d.kind) {
      case 'percent_off':
        return { ...base, badgeText: d.badgeText.trim(), percentOffBps: bpsFromZhe(d.zhe!), scope: d.scope, targets: d.scope === 'targets' ? d.targets : [] };
      case 'sale_price':
        return { ...base, badgeText: d.badgeText.trim(), prices: d.prices.map((x) => ({ skuId: x.skuId, price: x.price! })) };
      case 'threshold':
        return { ...base, minAmount: d.minAmount, discountAmount: d.discountAmount || null, freeShipping: d.freeShipping };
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
    const { enabled, name, ...body } = this.payload();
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
}
