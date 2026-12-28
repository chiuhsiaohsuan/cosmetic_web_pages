import { fadingNotice } from '../admin-notice';
import { Component, ElementRef, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { MallProduct, SkuAdminApi, TaxonomyData } from '../../services/sku-admin';
import { POINTS_MALL_SHIPPING_UI } from '../../services/points-mall-shipping';
import { COMMERCE_RELEASE_UI } from '../../commerce/commerce-features';
import { environment } from '../../../enviroments/enviroment';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
type MinTier = 'white' | 'blue' | 'red';
const blank = () => ({ name: '', description: '', categoryId: '', pointsCost: null as number | null, perOrderLimit: 1, stock: 0, active: true, minTier: 'white' as MinTier });
interface RowEdit { pointsCost: number; perOrderLimit: number; active: boolean; minTier: MinTier; delta: number | null; reason: string; }
/** 限定兌換 (084). */
export const MIN_TIER_LABEL: Record<MinTier, string> = { white: '所有會員', blue: '藍鑽以上會員', red: '紅鑽會員' };

/** Points-mall products: add (with image, points and stock), adjust points/limits/stock, switch on/off. */
@Component({
  selector: 'app-admin-mall-products',
  imports: [FormsModule, DecimalPipe, RouterLink],
  templateUrl: './mall-products.html',
  styleUrls: ['../commerce/commerce-admin.css', './mall-products.css'],
})
export class AdminMallProducts implements OnDestroy {
  private readonly api = inject(SkuAdminApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly ordersUI = inject(POINTS_MALL_SHIPPING_UI) || inject(COMMERCE_RELEASE_UI);
  readonly items = signal<MallProduct[]>([]);
  readonly taxonomy = signal<TaxonomyData>({ divisions: [], groups: [], categories: [] });
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = fadingNotice();
  readonly adding = signal(false);
  readonly preview = signal('');
  readonly editing = signal<string | null>(null);
  form = blank();
  edit: RowEdit = { pointsCost: 1, perOrderLimit: 1, active: true, minTier: 'white', delta: null, reason: '' };
  readonly minTiers: MinTier[] = ['white', 'blue', 'red'];
  readonly minTierLabel = MIN_TIER_LABEL;
  private image: File | null = null;
  private readonly assetBase = `${environment.apiUrl}/v2/admin/catalog/assets/`;

  /** Categories visible in the storefront menu (the mall only shows products from those). */
  readonly categories = computed(() => {
    const t = this.taxonomy();
    // Treatment categories (療程) are for treatments only.
    const treatment = t.divisions.find((d) => d.code === 'treatment')?.id;
    return t.categories.filter((c) => c.is_active && c.show_in_nav && c.division_id !== treatment).map((c) => {
      const g = t.groups.find((x) => x.id === c.group_id), d = t.divisions.find((x) => x.id === c.division_id);
      return { id: c.id, label: [d?.name, g?.name, c.name].filter(Boolean).join(' / ') };
    });
  });

  async ngOnInit() {
    try { this.taxonomy.set(await firstValueFrom(this.api.taxonomy())); } catch { /* explained in the form */ }
    await this.load();
  }
  ngOnDestroy() { this.clearImage(); }
  async load(keepMessages = false) {
    this.loading.set(true); if (!keepMessages) this.error.set('');
    try { this.items.set((await firstValueFrom(this.api.mallProducts())).items); }
    catch (e) { this.error.set(this.message(e, '商城商品讀取失敗，請重新整理頁面。')); }
    finally { this.loading.set(false); }
  }
  imageUrl(p: MallProduct) { return p.mainAssetId ? this.assetBase + encodeURIComponent(p.mainAssetId) : ''; }
  selling(p: MallProduct) { return p.familyStatus === 'active' && p.skuStatus === 'active' && p.offerStatus === 'active'; }

  // ---- add ----
  startAdding() { this.adding.set(true); this.form = blank(); this.clearImage(); this.error.set(''); this.notice.set(''); }
  cancelAdding() { this.adding.set(false); this.clearImage(); }
  setImage(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type) || file.size > 40 * 1024 * 1024 /* larger photos are scaled down before upload (shared/image-upload.ts) */) { this.error.set('圖片限 PNG、JPEG 或 WebP，最多 40 MB（過大的圖片會自動縮小）。'); return; }
    this.clearImage(); this.image = file; this.preview.set(URL.createObjectURL(file));
  }
  private clearImage() { if (this.preview()) URL.revokeObjectURL(this.preview()); this.preview.set(''); this.image = null; }
  async create() {
    if (this.busy()) return;
    const f = this.form;
    if (!f.name.trim()) { this.error.set('請填寫商品名稱。'); return; }
    if (!f.categoryId) { this.error.set('請選擇分類。'); return; }
    if (!this.image) { this.error.set('請上傳商品圖片。'); this.host.nativeElement.querySelector<HTMLElement>('.mall-form .image-slot')?.scrollIntoView({ block: 'center' }); this.host.nativeElement.querySelector<HTMLElement>('.mall-form .file-button input')?.focus(); return; }
    if (!Number.isInteger(f.pointsCost) || f.pointsCost! < 1) { this.error.set('所需點數須為正整數。'); return; }
    if (!Number.isInteger(f.perOrderLimit) || f.perOrderLimit < 1 || f.perOrderLimit > 99) { this.error.set('每筆上限須為 1 至 99。'); return; }
    if (!Number.isInteger(f.stock) || f.stock < 0) { this.error.set('庫存須為 0 以上的整數。'); return; }
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try {
      const asset = await firstValueFrom(this.api.uploadAsset(this.image));
      await firstValueFrom(this.api.createMallProduct({ name: f.name.trim(), description: f.description, categoryId: f.categoryId,
        mainAssetId: asset.assetId, pointsCost: f.pointsCost!, perOrderLimit: f.perOrderLimit, stock: f.stock, active: f.active,
        ...(f.minTier !== 'white' ? { minTier: f.minTier } : {}) }));
      this.notice.set(`已新增「${f.name.trim()}」${f.active ? '，點數商城已可兌換' : '（尚未開放兌換）'}。`);
      this.adding.set(false); this.clearImage();
    } catch (e) { this.error.set(this.message(e, '新增失敗。')); }
    finally { this.busy.set(false); await this.load(true); }
  }

  // ---- edit a row ----
  open(p: MallProduct) {
    if (this.editing() === p.skuId) { this.editing.set(null); return; }
    this.editing.set(p.skuId); this.error.set(''); this.notice.set('');
    this.edit = { pointsCost: p.pointsCost ?? 1, perOrderLimit: p.perOrderLimit ?? 1, active: p.offerStatus === 'active', minTier: p.minTier ?? 'white', delta: null, reason: '' };
  }
  async save(p: MallProduct) {
    if (this.busy()) return;
    const e = this.edit;
    if (!Number.isInteger(e.pointsCost) || e.pointsCost < 1) { this.error.set('所需點數須為正整數。'); return; }
    if (!Number.isInteger(e.perOrderLimit) || e.perOrderLimit < 1 || e.perOrderLimit > 99) { this.error.set('每筆上限須為 1 至 99。'); return; }
    if (e.delta !== null && (!Number.isInteger(e.delta) || p.stock + e.delta < 0)) { this.error.set('庫存調整須為整數，且調整後不可小於 0。'); return; }
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try {
      const tierChanged = e.minTier !== (p.minTier ?? 'white');
      if (e.pointsCost !== p.pointsCost || e.perOrderLimit !== p.perOrderLimit || e.active !== (p.offerStatus === 'active') || tierChanged)
        await firstValueFrom(this.api.updateMallOffer(p.skuId, { expectedOfferVersion: p.offerVersion!, pointsCost: e.pointsCost, perOrderLimit: e.perOrderLimit, active: e.active,
          ...(tierChanged ? { minTier: e.minTier } : {}) }));
      if (e.delta) await firstValueFrom(this.api.adjustStock(p.skuId, p.stockVersion, e.delta, e.reason.trim() || '商城庫存調整'));
      this.notice.set(`已更新「${p.name}」。`);
      this.editing.set(null);
    } catch (err) { this.error.set(this.message(err, '更新失敗，請重新整理後再試。')); }
    finally { this.busy.set(false); await this.load(true); }
  }

  private message(e: unknown, fallback: string) {
    const d = e as { status?: number; error?: { message?: string; code?: string } };
    if (d.status === 409 && /VERSION/.test(d.error?.code || '')) return '資料已被其他人更新，請重新整理頁面。';
    if (d.status === 503) return d.error?.code === 'MALL_SCHEMA_MISSING' && d.error.message ? d.error.message : '商品管理功能目前未開放，請聯繫系統管理員。';
    return d.error?.message || fallback;
  }
}
