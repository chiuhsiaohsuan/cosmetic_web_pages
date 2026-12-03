import { Component, ElementRef, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { CommerceAdminApi, commerceMessage } from './commerce-admin-api';
import { SkuAdminApi, TaxonomyData } from '../../services/sku-admin';
import { SERVICE_CREATED_NOTICE } from '../products/sku-family-editor';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const blank = () => ({ name: '', description: '', categoryId: '', price: '', memberPrice: '' });

/**
 * New treatment (單次療程). Treatments are listed and edited under 商品管理 (tab 療程);
 * after creating, the treatment opens in the product editor for its page content.
 */
@Component({
  selector: 'app-admin-services',
  imports: [FormsModule, RouterLink],
  templateUrl: './admin-services.html',
  styleUrls: ['./commerce-admin.css', './admin-services.css'],
})
export class AdminServices implements OnDestroy {
  private readonly api = inject(CommerceAdminApi);
  private readonly catalog = inject(SkuAdminApi);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly taxonomy = signal<TaxonomyData>({ divisions: [], groups: [], categories: [] });
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly preview = signal('');
  form = blank();
  private image: File | null = null;

  /** Active categories of the 療程 division, labelled "母分類 / 分類". */
  readonly categories = computed(() => {
    const t = this.taxonomy(), division = t.divisions.find((d) => d.code === 'treatment');
    if (!division?.is_active) return [];
    return t.categories.filter((c) => c.is_active && c.division_id === division.id).flatMap((c) => {
      const g = t.groups.find((x) => x.id === c.group_id);
      return g?.is_active ? [{ id: c.id, label: `${g.name} / ${c.name}` }] : [];
    });
  });

  async ngOnInit() {
    try { this.taxonomy.set(await firstValueFrom(this.catalog.taxonomy())); }
    catch { this.error.set('分類資料讀取失敗，請重新整理頁面。'); }
    finally { this.loading.set(false); }
  }
  ngOnDestroy() { this.clearImage(); }

  setImage(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type) || file.size > 40 * 1024 * 1024 /* larger photos are scaled down before upload (shared/image-upload.ts) */) { this.error.set('圖片限 PNG、JPEG 或 WebP，最多 40 MB（過大的圖片會自動縮小）。'); return; }
    this.clearImage();
    this.image = file;
    this.preview.set(URL.createObjectURL(file));
  }
  private clearImage() { if (this.preview()) URL.revokeObjectURL(this.preview()); this.preview.set(''); this.image = null; }

  async create() {
    if (this.busy()) return;
    const f = this.form, price = String(f.price ?? '').trim(), member = String(f.memberPrice ?? '').trim();
    if (!f.name.trim()) { this.error.set('請填寫療程名稱。'); return; }
    if (!f.categoryId) { this.error.set('請選擇療程分類。'); return; }
    if (!this.image) { this.error.set('請上傳療程主圖。'); this.host.nativeElement.querySelector<HTMLElement>('.image-slot')?.scrollIntoView({ block: 'center' }); this.host.nativeElement.querySelector<HTMLElement>('.file-button input')?.focus(); return; }
    if (!/^[1-9]\d*$/.test(price)) { this.error.set('售價須為正整數。'); return; }
    if (member && (!/^[1-9]\d*$/.test(member) || Number(member) > Number(price))) { this.error.set('會員價須為正整數，且不可高於售價。'); return; }
    this.busy.set(true); this.error.set('');
    try {
      const asset = await firstValueFrom(this.catalog.uploadAsset(this.image));
      const code = 'SV' + Date.now().toString(36).toUpperCase();
      const created = await this.api.createService({ name: f.name.trim(), description: f.description, code, categoryId: f.categoryId, mainAssetId: asset.assetId, price, memberPrice: member || null });
      this.clearImage();
      void this.router.navigate(['/admin/products/families', created.familyId], { state: { notice: SERVICE_CREATED_NOTICE } });
    } catch (e) { this.error.set(commerceMessage(e, '新增療程失敗。')); }
    finally { this.busy.set(false); }
  }
}
