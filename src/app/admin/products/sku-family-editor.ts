import { fadingNotice } from '../admin-notice';
import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { SkuAdminApi, AdminFamily, AdminSku, SkuInput, TaxonomyData } from '../../services/sku-admin';
import { COMMERCE_RELEASE_UI } from '../../commerce/commerce-features';
import { environment } from '../../../enviroments/enviroment';
import { ContentLayoutEditor } from './content-layout-editor';
import { SortGroup, SortItem, moveItem } from '../../shared/sortable';
import { ContentLayout, SKIN_TYPES, SkinTypeCode, cleanLayout, layoutFromTemplate, templateFor } from '../../shared/product-content-v2';
import { CommerceAdminApi, CommerceService, commerceMessage } from '../commerce/commerce-admin-api';
import { dialogs } from '../../shared/dialog';

/** One sellable option (規格) of a product, as edited on screen. */
export interface SkuRow {
  skuId: string | null;
  code: string;               // product number; generated when left blank
  label: string;
  options: Record<string, unknown>;
  regularPrice: string;
  memberPrice: string;
  selling: boolean;           // SKU status active
  stock: number;              // current stock (saved SKUs)
  initialStock: number;       // new SKUs: stock to add right after creation
  skuVersion: string;
  stockVersion: string;
  imageAssetId: string | null;
  imageFile: File | null;
  imagePreview: string;
  adjusting: boolean;
  stockDelta: number;
  stockReason: string;
}
interface GalleryRow { assetId: string | null; file: File | null; preview: string; }
/** 包堂加贈 (087): bonus = free sessions, gift = 加贈贈品 (text). */
interface PlanRow { sessions: string; price: string; memberPrice: string; bonus: string; gift: string; }
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_IMAGE = 40 * 1024 * 1024 /* larger photos are scaled down before upload (shared/image-upload.ts) */;
const CREATED_NOTICE = '商品已建立。確認內容無誤後，按「儲存並上架販售」即可在前台販售。';
/** Shown after the treatments form creates a treatment and opens it here. */
export const SERVICE_CREATED_NOTICE = '療程已建立並上架。可以在這裡補充療程頁內容與介紹圖片。';
const newRow = (): SkuRow => ({
  skuId: null, code: '', label: '', options: {}, regularPrice: '', memberPrice: '', selling: true, stock: 0, initialStock: 0,
  skuVersion: '0', stockVersion: '0', imageAssetId: null, imageFile: null, imagePreview: '', adjusting: false, stockDelta: 0, stockReason: '',
});

/**
 * Product editor: basic information, photos, options (規格) with price and stock, and publishing.
 * Technical details (option JSON, product numbers, delivery approval) are handled automatically.
 */
@Component({
  selector: 'app-sku-family-editor',
  imports: [FormsModule, RouterLink, ContentLayoutEditor, SortItem],
  templateUrl: './sku-family-editor.html',
  styleUrl: './sku-family-editor.css',
})
export class SkuFamilyEditor implements OnDestroy {
  releaseUI = inject(COMMERCE_RELEASE_UI);
  private readonly api = inject(SkuAdminApi);
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly taxonomy = signal<TaxonomyData>({ divisions: [], groups: [], categories: [] });
  readonly family = signal<AdminFamily | null>(null);
  readonly familyId = signal<string | null>(null);
  readonly name = signal('');
  readonly description = signal('');
  readonly divisionId = signal('');
  readonly categoryId = signal('');
  readonly rows = signal<SkuRow[]>([newRow()]);
  readonly gallery = signal<GalleryRow[]>([]);
  readonly mainImage = signal<File | null>(null);
  readonly mainPreview = signal('');
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly isEdit = signal(false);
  /** Product page content (basic-info rows and tabbed blocks). */
  readonly layout = signal<ContentLayout>(layoutFromTemplate('beauty'));
  /** 首頁熱門商品 and 適合膚質 (beauty products; used for skin test recommendations). Saved with the page content. */
  readonly featured = signal(false);
  readonly skinTypes = signal<SkinTypeCode[]>([]);
  readonly skinOptions = SKIN_TYPES;
  readonly isBeauty = computed(() => this.divisionCode() === 'beauty');
  /** Treatment price (whole NT$); saved with 儲存變更. */
  readonly servicePrice = signal('');
  readonly serviceMemberPrice = signal('');
  /** 包堂方案 being edited (堂數, 售價, 會員價 as typed) and the ones on the server, to tell whether they changed. */
  readonly plans = signal<PlanRow[]>([]);
  private savedPlans: PlanRow[] = [];
  readonly maxPlans = 10;
  /** Treatments: price is set when created; sale status is switched here. */
  readonly isService = computed(() => this.family()?.productKind === 'service');
  /** Points-mall products: points, stock and on/off live on the points mall page. */
  readonly isMall = computed(() => !this.isService() && !!this.family()?.skus.length && this.family()!.skus.every((s) => s.pointsOnly));
  readonly managedElsewhere = computed(() => this.isService() || this.isMall());
  private readonly objectUrls = new Set<string>();
  private readonly assetBase = `${environment.apiUrl}/v2/admin/catalog/assets/`;

  private readonly commerce = inject(CommerceAdminApi);
  /** Treatments have their own division (療程) and are added from the treatments form; they move only among treatment categories. */
  readonly divisions = computed(() => this.taxonomy().divisions.filter((d) => d.id === this.divisionId() || d.id === this.family()?.divisionId ||
    (d.is_active && (this.isService() ? d.code === 'treatment' : d.code !== 'treatment'))));
  /** Editing: the division or category was changed on screen (moved when saved, after a confirmation). */
  readonly categoryMoved = computed(() => { const f = this.family(); return !!f && (this.divisionId() !== f.divisionId || this.categoryId() !== f.categoryId); });
  /** Treatment on sale (its single SKU is active). */
  readonly serviceSelling = computed(() => this.family()?.skus[0]?.status === 'active');
  /** Categories a product can be saved in: active ones under an active 母分類, plus the product's current one (so it still shows if turned off later). */
  readonly availableCategories = () => {
    const groups = this.taxonomy().groups.filter((g) => g.division_id === this.divisionId());
    return this.taxonomy().categories.filter((c) => c.division_id === this.divisionId() && c.group_id && (c.id === this.family()?.categoryId ||
      (c.is_active && groups.some((g) => g.id === c.group_id && g.is_active))) && groups.some((g) => g.id === c.group_id));
  };
  readonly availableGroups = () => { const cats = this.availableCategories(); return this.taxonomy().groups.filter((g) => g.division_id === this.divisionId() && cats.some((c) => c.group_id === g.id)); };
  readonly noCategories = computed(() => !this.loading() && !!this.divisionId() && !this.availableCategories().length);

  /** Publishing checklist shown on saved products. */
  readonly checklist = computed(() => {
    const f = this.family();
    if (!f) return [];
    const selling = f.skus.filter((s) => s.status === 'active');
    return [
      { done: !!f.mainAssetId, label: '已設定商品主圖' },
      { done: selling.length > 0, label: '至少一個規格開放販售' },
      { done: selling.some((s) => s.stock > 0), label: '販售中的規格有庫存' },
      { done: !!f.deliveryApproved, label: '配送設定（上架時自動套用）', auto: true },
    ];
  });
  readonly statusLabel = computed(() => {
    const status = this.family()?.status;
    return status === 'active' ? '販售中' : status === 'inactive' ? '已下架' : '尚未上架';
  });

  async ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    this.familyId.set(id && id !== 'add' ? id : null);
    this.isEdit.set(!!this.familyId());
    try {
      const taxonomy = await firstValueFrom(this.api.taxonomy());
      this.taxonomy.set(taxonomy);
      if (this.familyId()) this.loadFamily(await firstValueFrom(this.api.family(this.familyId()!)));
      else { this.divisionId.set(taxonomy.divisions.find((row) => row.is_active && row.code !== 'treatment')?.id || ''); this.suggestTemplate(); }
      const carried = (globalThis.history?.state as { notice?: unknown } | null)?.notice;
      if (carried === CREATED_NOTICE || carried === SERVICE_CREATED_NOTICE) this.notice.set(carried);
    } catch (error) {
      this.error.set(this.messageFor(error, '無法載入商品或分類資料，請重新整理頁面。'));
    } finally {
      this.loading.set(false);
    }
  }
  ngOnDestroy() { for (const url of this.objectUrls) URL.revokeObjectURL(url); }

  assetUrl(id: string | null) { return id ? this.assetBase + encodeURIComponent(id) : ''; }
  private preview(file: File) { const url = URL.createObjectURL(file); this.objectUrls.add(url); return url; }
  private imageOk(file: File) {
    if (IMAGE_TYPES.includes(file.type) && file.size > 0 && file.size <= MAX_IMAGE) return true;
    this.error.set('圖片限 PNG、JPEG 或 WebP，每張最多 40 MB（過大的圖片會自動縮小）。');
    return false;
  }
  /** 「事業部 / 分類」 for the move confirmation. */
  categoryPath(divisionId: string, categoryId: string) {
    const t = this.taxonomy();
    return `${t.divisions.find((d) => d.id === divisionId)?.name ?? '—'} / ${t.categories.find((c) => c.id === categoryId)?.name ?? '—'}`;
  }
  private async confirmMove(f: AdminFamily) {
    return dialogs.confirm(`要把「${f.name}」移到新的分類嗎？

原分類：${this.categoryPath(f.divisionId, f.categoryId)}
新分類：${this.categoryPath(this.divisionId(), this.categoryId())}

所有規格會一起移動；已成立的訂單不受影響。以分類或事業部設定的優惠活動，之後會依新分類計算。`, { title: '變更商品分類', okText: '確定移動' });
  }
  private divisionCode(id = this.divisionId()) { return this.taxonomy().divisions.find((d) => d.id === id)?.code; }
  /** New products start from the template of their business division (until content is typed in). */
  suggestTemplate() {
    if (this.isEdit() || cleanLayout(this.layout())?.attributes.length || this.layout().sections.some((s) => s.kind === 'text' && s.body.trim())) return;
    this.layout.set(layoutFromTemplate(templateFor(this.divisionCode())));
  }
  private loadFamily(family: AdminFamily) {
    this.family.set(family);
    this.name.set(family.name);
    this.description.set(family.description);
    this.divisionId.set(family.divisionId);
    const kind = family.productKind === 'service' ? 'service' : family.skus.length && family.skus.every((s) => s.pointsOnly) ? 'mall' : null;
    this.layout.set(family.contentLayout ? structuredClone(family.contentLayout) : layoutFromTemplate(templateFor(this.divisionCode(family.divisionId), kind)));
    this.featured.set(!!family.contentLayout?.featured);
    this.skinTypes.set([...(family.contentLayout?.skinTypes ?? [])]);
    this.categoryId.set(family.categoryId);
    this.rows.set(family.skus.map((sku) => this.rowFromSku(sku)));
    const first = family.skus[0];
    this.servicePrice.set(first ? String(Number(first.regularPrice)) : '');
    this.serviceMemberPrice.set(first?.memberPrice == null ? '' : String(Number(first.memberPrice)));
    if (family.productKind === 'service' && first) void this.loadPlans(first.skuId);
    this.gallery.set((family.mediaAssetIds || []).map((assetId) => ({ assetId, file: null, preview: '' })));
  }
  private rowFromSku(sku: AdminSku): SkuRow {
    return { ...newRow(), skuId: sku.skuId, code: sku.code, label: sku.label, options: sku.options, regularPrice: String(Number(sku.regularPrice)),
      memberPrice: sku.memberPrice === null ? '' : String(Number(sku.memberPrice)), selling: sku.status === 'active', stock: sku.stock,
      skuVersion: sku.skuVersion, stockVersion: sku.stockVersion, imageAssetId: sku.imageAssetId };
  }

  // ---------- images ----------
  setMainImage(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file || !this.imageOk(file)) return;
    this.mainImage.set(file);
    this.mainPreview.set(this.preview(file));
    this.error.set('');
  }
  setSkuImage(event: Event, row: SkuRow) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file || !this.imageOk(file)) return;
    row.imageFile = file;
    row.imagePreview = this.preview(file);
    this.error.set('');
  }
  clearSkuImage(row: SkuRow) { row.imageFile = null; row.imagePreview = ''; row.imageAssetId = null; }
  addGalleryImages(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files || []);
    input.value = '';
    if (this.gallery().length + files.length > 10) { this.error.set('商品介紹圖片最多 10 張。'); return; }
    if (!files.every((file) => this.imageOk(file))) return;
    this.gallery.update((rows) => [...rows, ...files.map((file) => ({ assetId: null, file, preview: this.preview(file) }))]);
    this.error.set('');
  }
  moveGallery(index: number, direction: number) {
    const next = [...this.gallery()], target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this.gallery.set(next);
  }
  removeGallery(index: number) { this.gallery.update((rows) => rows.filter((_, i) => i !== index)); }
  /** Drag-and-drop order for gallery images and options; arrow keys on a focused item move it too. */
  readonly gallerySort = new SortGroup((from, to) => this.gallery.update((rows) => moveItem(rows, from, to)));
  readonly skuSort = new SortGroup((from, to) => this.rows.update((rows) => moveItem(rows, from, to)));
  keyMoveGallery(event: KeyboardEvent, i: number) {
    const d = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!d || i + d < 0 || i + d >= this.gallery().length) return;
    event.preventDefault();
    this.gallery.update((rows) => moveItem(rows, i, i + d));
    const list = (event.currentTarget as HTMLElement).parentElement;
    setTimeout(() => list?.querySelectorAll<HTMLElement>('figure')[i + d]?.focus());
  }
  keyMoveSku(event: KeyboardEvent, row: SkuRow) {
    const d = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!d) return;
    event.preventDefault();
    const at = this.rows().indexOf(row);
    this.move(row, d);
    const list = (event.target as HTMLElement).closest('.sku-list');
    setTimeout(() => list?.querySelectorAll<HTMLElement>('.handle')[at + d]?.focus());
  }

  // ---------- options ----------
  addSku() { if (this.rows().length < 30) this.rows.update((rows) => [...rows, newRow()]); }
  removeNewSku(row: SkuRow) { if (!row.skuId && this.rows().length > 1) this.rows.update((rows) => rows.filter((item) => item !== row)); }
  move(row: SkuRow, delta: number) {
    const rows = [...this.rows()], at = rows.indexOf(row), to = at + delta;
    if (to < 0 || to >= rows.length) return;
    [rows[at], rows[to]] = [rows[to], rows[at]];
    this.rows.set(rows);
  }
  /** Product numbers are optional on screen: blank ones get a unique generated value. */
  private fillCodes() {
    const stamp = Date.now().toString(36).toUpperCase();
    this.rows().forEach((row, i) => { if (!row.code.trim()) row.code = `P${stamp}-${i + 1}`; else row.code = row.code.trim(); });
  }
  private skuInput(row: SkuRow, imageAssetId: string | null, creating = false): SkuInput {
    const label = row.label.trim();
    if (!label || label.length > 80) throw Error('請為每個規格填寫名稱（最多 80 字），例如「30ml」或「標準」。');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(row.code)) throw Error(`「${label}」的商品編號只能使用英文、數字、底線或連字號。`);
    const regularPrice = this.money(row.regularPrice, `「${label}」的售價`);
    const memberPrice = String(row.memberPrice ?? '') === '' ? null : this.money(row.memberPrice, `「${label}」的會員價`);
    if (memberPrice !== null && this.cents(memberPrice) > this.cents(regularPrice)) throw Error(`「${label}」的會員價不可高於售價。`);
    // The option record identifies the variant; keep any existing keys and follow the name.
    const options = { ...row.options, schemaVersion: 1, variant: label };
    return { code: row.code, label, options, regularPrice, memberPrice, status: creating ? 'inactive' : row.selling ? 'active' : 'inactive', imageAssetId, ...(creating ? { initialStock: 0 as const } : {}) };
  }
  private money(value: unknown, what: string) {
    const raw = String(value ?? '').trim();
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw)) throw Error(`${what}請填寫 0 以上的金額。`);
    const [whole, fraction = ''] = raw.split('.');
    if (this.releaseUI && fraction && BigInt(fraction) !== 0n) throw Error(`${what}須為整數元。`);
    if (BigInt(whole) > 2147483647n) throw Error(`${what}超出允許範圍。`);
    return `${whole}.${fraction.padEnd(2, '0')}`;
  }
  private cents(value: string) {
    const [whole, fraction] = value.split('.');
    return BigInt(whole) * 100n + BigInt(fraction);
  }
  private async asset(file: File | null, retained: string | null) {
    if (!file) return retained;
    return (await firstValueFrom(this.api.uploadAsset(file))).assetId;
  }

  // ---------- save ----------
  private validate() {
    if (!this.name().trim()) return '請填寫商品名稱。';
    if (!this.divisionId() || !this.categoryId()) return '請選擇事業部與商品分類。';
    if (!this.family() && !this.mainImage()) return '請上傳商品主圖。';
    if (this.rows().some((row) => !Number.isInteger(row.initialStock) || row.initialStock < 0)) return '庫存須為 0 以上的整數。';
    const codes = this.rows().map((row) => row.code.trim().toUpperCase()).filter(Boolean);
    if (new Set(codes).size !== codes.length) return '商品編號不可重複。';
    const labels = this.rows().map((row) => row.label.trim());
    if (new Set(labels).size !== labels.length) return '規格名稱不可重複。';
    return '';
  }
  async save(): Promise<boolean> {
    if (this.saving() || this.loading()) return false;
    this.error.set(''); this.notice.set('');
    const problem = this.isService() ? this.servicePriceProblem() : this.validate();
    if (problem) { this.error.set(problem); return false; }
    if (this.categoryMoved() && !(await this.confirmMove(this.family()!))) return false;
    this.fillCodes();
    this.saving.set(true);
    const creating = !this.family();
    try {
      let current = this.family();
      const mainAssetId = await this.asset(this.mainImage(), current?.mainAssetId || null);
      if (!mainAssetId) throw Error('請上傳商品主圖。');
      if (!current) {
        const skus = await Promise.all(this.rows().map(async (row) => this.skuInput(row, await this.asset(row.imageFile, null), true)));
        current = await firstValueFrom(this.api.createFamily({ name: this.name().trim(), description: this.description(), divisionId: this.divisionId(), categoryId: this.categoryId(), mainAssetId, status: 'draft', productKind: 'fixed_physical', skus }));
        current = await this.afterCreate(current);
      } else {
        if (this.divisionId() !== current.divisionId || this.categoryId() !== current.categoryId)
          current = await firstValueFrom(this.api.moveCategory(current.familyId, { expectedVersion: current.version, divisionId: this.divisionId(), categoryId: this.categoryId() }));
        current = await firstValueFrom(this.api.patchFamily(current.familyId, { expectedVersion: current.version, name: this.name().trim(), description: this.description(), ...(this.layoutChanged(current) ? { contentLayout: this.savedLayout() } : {}), ...(mainAssetId !== current.mainAssetId ? { mainAssetId } : {}) }));
        const sku = current.skus[0];
        if (this.isService() && sku && this.servicePriceChanged(sku)) {
          await this.commerce.setServicePrice({ id: sku.skuId, sku_version: sku.skuVersion }, this.servicePrice().trim(), this.serviceMemberPrice().trim() || null);
          current = await firstValueFrom(this.api.family(current.familyId));
        }
        if (this.isService() && current.skus[0] && this.plansChanged()) {
          const head = current.skus[0];
          await this.commerce.setServicePackages({ id: head.skuId, sku_version: head.skuVersion }, this.plans().map((p) => ({ sessions: Number(p.sessions), price: p.price.trim(), memberPrice: p.memberPrice.trim() || null, bonusSessions: Number(p.bonus.trim() || 0), giftNote: p.gift.trim() || null })));
          current = await firstValueFrom(this.api.family(current.familyId));
        }
        for (const row of this.managedElsewhere() ? [] : this.rows()) {
          const sku = this.skuInput(row, await this.asset(row.imageFile, row.imageAssetId));
          if (row.skuId) current = await firstValueFrom(this.api.patchSku(current.familyId, row.skuId, { ...sku, expectedSkuVersion: current.skus.find((item) => item.skuId === row.skuId)!.skuVersion, expectedFamilyVersion: current.version }));
          else {
            current = await firstValueFrom(this.api.addSku(current.familyId, { expectedFamilyVersion: current.version, sku: { ...sku, status: 'inactive', initialStock: 0 } }));
            current = await this.prepareNewSku(current, row);
          }
        }
        const order = this.managedElsewhere() ? [] : this.rows().map((row) => row.skuId || current!.skus.find((sku) => sku.code === row.code)?.skuId || '').filter(Boolean);
        if (order.length === current.skus.length && order.join() !== current.skus.map((s) => s.skuId).join())
          current = await firstValueFrom(this.api.reorder(current.familyId, current.version, order));
      }
      const mediaAssetIds = await Promise.all(this.gallery().map(async (item) => this.asset(item.file, item.assetId)));
      if (JSON.stringify(mediaAssetIds) !== JSON.stringify(current.mediaAssetIds || []))
        current = await firstValueFrom(this.api.setFamilyMedia(current.familyId, { expectedVersion: current.version, assetIds: mediaAssetIds as string[] }));
      if (creating && this.savedLayout())
        current = await firstValueFrom(this.api.patchFamily(current.familyId, { expectedVersion: current.version, contentLayout: this.savedLayout() }));
      this.loadFamily(current);
      this.mainImage.set(null);
      this.mainPreview.set('');
      if (creating) {
        // The edit route creates a fresh editor; carry the message over in the navigation state.
        void this.router.navigate(['/admin/products/families', current.familyId], { replaceUrl: true, state: { notice: CREATED_NOTICE } });
      } else this.notice.set('已儲存變更。');
      return true;
    } catch (error) {
      this.error.set(this.messageFor(error, '儲存失敗，請重新整理後確認資料是否已更新。'));
      return false;
    } finally { this.saving.set(false); }
  }
  /** New options are created closed with no stock: add the entered stock, then open them for sale. */
  private async afterCreate(current: AdminFamily) {
    for (const row of this.rows()) current = await this.prepareNewSku(current, row);
    return current;
  }
  private async prepareNewSku(current: AdminFamily, row: SkuRow) {
    const sku = current.skus.find((item) => item.code.toUpperCase() === row.code.toUpperCase());
    if (!sku) return current;
    if (row.initialStock > 0) await firstValueFrom(this.api.adjustStock(sku.skuId, sku.stockVersion, row.initialStock, '建立規格時的初始庫存'));
    if (row.selling) {
      const fresh = await firstValueFrom(this.api.family(current.familyId));
      const now = fresh.skus.find((item) => item.skuId === sku.skuId)!;
      const input = this.skuInput({ ...row, skuId: now.skuId }, now.imageAssetId);
      return firstValueFrom(this.api.patchSku(fresh.familyId, now.skuId, { ...input, status: 'active', expectedSkuVersion: now.skuVersion, expectedFamilyVersion: fresh.version }));
    }
    return firstValueFrom(this.api.family(current.familyId));
  }

  // ---------- stock ----------
  async adjustStock(row: SkuRow) {
    if (!row.skuId) return;
    if (!Number.isSafeInteger(row.stockDelta) || row.stockDelta === 0) { this.error.set('請輸入要增加（正數）或減少（負數）的數量。'); return; }
    if (row.stock + row.stockDelta < 0) { this.error.set('調整後庫存不可小於 0。'); return; }
    this.error.set(''); this.notice.set('');
    try {
      const result = await firstValueFrom(this.api.adjustStock(row.skuId, row.stockVersion, row.stockDelta, row.stockReason.trim() || '後台調整庫存'));
      row.stock = result.after; row.stockVersion = result.stockVersion; row.stockDelta = 0; row.stockReason = ''; row.adjusting = false;
      this.family.set(await firstValueFrom(this.api.family(this.family()!.familyId)));
      this.notice.set(`「${row.label}」庫存已更新為 ${result.after}。`);
    } catch (error) { this.error.set(this.messageFor(error, '庫存未更新，請重新整理後再試。')); }
  }

  // ---------- publishing ----------
  /** Save pending edits, apply the approved delivery policy if needed, then put the product on sale. */
  async publish() {
    const family = this.family();
    if (!family || this.saving()) return;
    if (!(await this.save())) return;
    this.saving.set(true);
    try {
      let current = this.family()!;
      if (!current.skus.some((s) => s.status === 'active')) throw Error('請至少勾選一個「販售」的規格並儲存。');
      if (!current.deliveryApproved) {
        await firstValueFrom(this.http.post(`${environment.apiUrl}/commerce/admin/families/${encodeURIComponent(current.familyId)}/delivery`,
          { expectedVersion: current.version }, { headers: { 'Idempotency-Key': crypto.randomUUID() } }));
        current = await firstValueFrom(this.api.family(current.familyId));
      }
      this.loadFamily(await firstValueFrom(this.api.setFamilyStatus(current.familyId, { expectedVersion: current.version, status: 'active' })));
      this.notice.set('商品已上架，前台現在可以看到並購買。');
    } catch (error) { this.error.set(this.messageFor(error, '上架未完成，請重新整理後再試。')); }
    finally { this.saving.set(false); }
  }
  async unpublish() {
    const family = this.family();
    if (!family || this.saving()) return;
    this.error.set(''); this.notice.set(''); this.saving.set(true);
    try {
      this.loadFamily(await firstValueFrom(this.api.setFamilyStatus(family.familyId, { expectedVersion: family.version, status: 'inactive' })));
      this.notice.set('商品已下架，前台不再顯示。');
    } catch (error) { this.error.set(this.messageFor(error, '下架未完成，請重新整理後再試。')); }
    finally { this.saving.set(false); }
  }

  /** Treatments: open or close for sale (on the storefront treatments page). */
  async toggleService() {
    const family = this.family(), sku = family?.skus[0];
    if (!family || !sku || this.saving()) return;
    const next = sku.status === 'active' ? 'inactive' : 'active';
    this.error.set(''); this.notice.set(''); this.saving.set(true);
    try {
      await this.commerce.setServiceStatus({ id: sku.skuId, sku_version: sku.skuVersion } as CommerceService, next);
      this.loadFamily(await firstValueFrom(this.api.family(family.familyId)));
      this.notice.set(next === 'active' ? '療程已上架，前台可以購買。' : '療程已下架，前台不再顯示。');
    } catch (error) { this.error.set(commerceMessage(error, '狀態未更新，請重新整理後再試。')); }
    finally { this.saving.set(false); }
  }
  text(value: unknown) { return value === null || value === undefined ? '' : String(value); }
  private servicePriceProblem() {
    const price = this.servicePrice().trim(), member = this.serviceMemberPrice().trim();
    if (!/^[1-9]\d*$/.test(price)) return '療程售價須為正整數。';
    if (member && (!/^[1-9]\d*$/.test(member) || Number(member) > Number(price))) return '會員價須為正整數，且不可高於售價。';
    return this.planProblem();
  }
  // ---------- 包堂方案 ----------
  private async loadPlans(productId: string) {
    try {
      const service = (await this.commerce.services()).find((s) => s.id === productId);
      const rows = (service?.packages ?? []).filter((p) => p.status === 'active')
        .map((p) => ({ sessions: String(p.sessions), price: String(Number(p.price)), memberPrice: p.member_price == null ? '' : String(Number(p.member_price)),
          bonus: p.bonus_sessions ? String(p.bonus_sessions) : '', gift: p.gift_note ?? '' }));
      this.savedPlans = rows.map((r) => ({ ...r }));
      this.plans.set(rows);
    } catch { this.savedPlans = []; this.plans.set([]); }
  }
  addPlan() { if (this.plans().length < this.maxPlans) this.plans.update((list) => [...list, { sessions: '', price: '', memberPrice: '', bonus: '', gift: '' }]); }
  removePlan(index: number) { this.plans.update((list) => list.filter((_, i) => i !== index)); }
  setPlan(index: number, field: keyof PlanRow, value: unknown) {
    this.plans.update((list) => list.map((p, i) => (i === index ? { ...p, [field]: this.text(value) } : p)));
  }
  /** 每堂均價 of a plan as typed (member price when set), or '' while it is not a valid number yet. */
  planAverage(p: PlanRow) {
    const sessions = Number(p.sessions), price = Number(p.memberPrice.trim() || p.price);
    return sessions >= 2 && price > 0 ? Math.round(price / sessions).toLocaleString('zh-TW') : '';
  }
  private planProblem() {
    const seen = new Set<number>();
    for (const p of this.plans()) {
      if (!/^[1-9]\d*$/.test(p.sessions.trim()) || Number(p.sessions) < 2 || Number(p.sessions) > 50) return '包堂堂數須為 2 到 50 的整數。';
      if (seen.has(Number(p.sessions))) return '包堂堂數不可重複。';
      seen.add(Number(p.sessions));
      if (!/^[1-9]\d*$/.test(p.price.trim())) return '包堂售價須為正整數。';
      const member = p.memberPrice.trim();
      if (member && (!/^[1-9]\d*$/.test(member) || Number(member) > Number(p.price))) return '包堂會員價須為正整數，且不可高於包堂售價。';
      const bonus = p.bonus.trim();
      if (bonus && (!/^\d+$/.test(bonus) || Number(bonus) > 20 || Number(p.sessions) + Number(bonus) > 50)) return '加贈堂數須為 0 到 20 的整數，且與包堂堂數合計不超過 50 堂。';
      if (p.gift.trim().length > 100) return '加贈贈品最多 100 字。';
    }
    return '';
  }
  private plansChanged() {
    const key = (list: PlanRow[]) => JSON.stringify(list.map((p) => [Number(p.sessions), Number(p.price), p.memberPrice.trim() ? Number(p.memberPrice) : null, Number(p.bonus.trim() || 0), p.gift.trim()]).sort((a, b) => Number(a[0]) - Number(b[0])));
    return key(this.plans()) !== key(this.savedPlans);
  }
  private servicePriceChanged(sku: AdminSku) {
    const member = this.serviceMemberPrice().trim();
    return Number(this.servicePrice()) !== Number(sku.regularPrice) || (member ? Number(member) : null) !== (sku.memberPrice == null ? null : Number(sku.memberPrice));
  }
  toggleSkin(code: SkinTypeCode, on: boolean) {
    this.skinTypes.update((list) => (on ? [...new Set([...list, code])] : list.filter((c) => c !== code)));
  }
  /** Page content plus the home-page and skin-type flags (skin types only for beauty products). */
  private savedLayout() {
    return cleanLayout({ ...this.layout(), featured: this.featured() && !this.managedElsewhere(), skinTypes: this.isBeauty() && !this.managedElsewhere() ? this.skinTypes() : [] });
  }
  private layoutChanged(f: AdminFamily) { return JSON.stringify(this.savedLayout()) !== JSON.stringify(f.contentLayout ?? null); }
  private messageFor(error: unknown, fallback: string) {
    if (error instanceof Error && !(error as { status?: number }).status) return error.message;
    const detail = error as { error?: { message?: string; code?: string }; status?: number };
    if (detail.error?.code === 'SKU_ACTIVATION_NOT_OPEN') return '商品上架功能尚未開放，請聯繫系統管理員。';
    if (detail.status === 409 && /VERSION/.test(detail.error?.code || '')) return '資料已被其他人更新，請重新整理頁面後再操作。';
    return detail.error?.message || (detail.status === 503 ? '商品管理功能目前未開放，請聯繫系統管理員。' : fallback);
  }
}
