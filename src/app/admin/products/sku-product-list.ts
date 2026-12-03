import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AdminFamily, SkuAdminApi, TaxonomyData } from '../../services/sku-admin';
import { environment } from '../../../enviroments/enviroment';

const PAGE_SIZE = 20;
/** Tab key: a business division id, or 'service' for treatments. */
type Tab = string;

/**
 * Product list: one tab per business division (physical products) plus a treatments tab,
 * one row per product with price range, stock and sale status.
 */
@Component({
  selector: 'app-sku-product-list',
  imports: [FormsModule, DecimalPipe, RouterLink],
  templateUrl: './sku-product-list.html',
  styleUrl: './sku-product-list.css',
})
export class SkuProductList {
  private readonly api = inject(SkuAdminApi);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly taxonomy = signal<TaxonomyData>({ divisions: [], groups: [], categories: [] });
  readonly items = signal<AdminFamily[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly tab = signal<Tab>('');
  search = '';
  categoryId = '';
  status = '';
  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / PAGE_SIZE)));
  readonly isService = computed(() => this.tab() === 'service');
  readonly tabs = computed(() => {
    const rows: { key: Tab; label: string; off: boolean }[] = [...this.taxonomy().divisions].sort((a, b) => a.sort_order - b.sort_order).map((d) =>
      d.code === 'treatment' ? { key: 'service' as Tab, label: d.name, off: !d.is_active } : { key: d.id, label: d.name, off: !d.is_active });
    return rows.some((t) => t.key === 'service') ? rows : [...rows, { key: 'service' as Tab, label: '療程', off: false }];
  });
  /** The 療程 division holds the treatment categories. */
  private readonly treatmentDivision = computed(() => this.taxonomy().divisions.find((d) => d.code === 'treatment')?.id ?? '');
  private readonly assetBase = `${environment.apiUrl}/v2/admin/catalog/assets/`;

  async ngOnInit() {
    try { this.taxonomy.set(await firstValueFrom(this.api.taxonomy())); } catch { /* tabs fall back to treatments only */ }
    const wanted = this.route.snapshot.queryParamMap.get('tab') || '';
    this.tab.set(this.tabs().some((t) => t.key === wanted) ? wanted : this.tabs()[0].key);
    await this.load();
  }
  async choose(tab: Tab) {
    if (tab === this.tab()) return;
    this.tab.set(tab); this.categoryId = ''; if (tab === 'service') this.status = ''; this.page.set(1);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab }, replaceUrl: true });
    await this.load();
  }
  /** Categories of the current division ("母分類 / 分類"); treatments use the 療程 division. */
  categories() {
    const t = this.taxonomy(), division = this.isService() ? this.treatmentDivision() : this.tab();
    return t.categories.filter((c) => c.division_id === division)
      .map((c) => ({ id: c.id, label: `${t.groups.find((g) => g.id === c.group_id)?.name ?? ''} / ${c.name}` }));
  }
  hasFilters() { return !!(this.search.trim() || this.categoryId || this.status); }
  async applyFilters() { this.page.set(1); await this.load(); }
  async clearFilters() { this.search = ''; this.categoryId = ''; this.status = ''; await this.applyFilters(); }
  async go(page: number) { if (page < 1 || page > this.pages()) return; this.page.set(page); await this.load(); }

  async load() {
    this.loading.set(true); this.error.set('');
    try {
      const result = await firstValueFrom(this.api.families({
        q: this.search.trim() || undefined,
        divisionId: this.isService() ? undefined : this.tab() || undefined,
        productKind: this.isService() ? 'service' : 'fixed_physical',
        // Points-mall products are managed on the points mall page.
        channel: this.isService() ? undefined : 'public',
        categoryId: this.categoryId || undefined, status: this.status || undefined, page: this.page(), limit: PAGE_SIZE,
      }));
      this.items.set(result.items);
      this.total.set(Number(result.total));
    } catch (error) {
      const status = (error as { status?: number }).status;
      this.error.set(status === 503 ? '商品管理功能目前未開放，請聯繫系統管理員。' : '商品資料讀取失敗，請重新整理頁面。');
    } finally { this.loading.set(false); }
  }

  image(f: AdminFamily) { return f.mainAssetId ? this.assetBase + encodeURIComponent(f.mainAssetId) : ''; }
  categoryName(f: AdminFamily) {
    const t = this.taxonomy(), c = t.categories.find((x) => x.id === f.categoryId);
    if (!c) return '';
    return `${t.groups.find((g) => g.id === c.group_id)?.name ?? ''} / ${c.name}`;
  }
  priceRange(f: AdminFamily) {
    const prices = f.skus.map((s) => Number(s.regularPrice));
    if (!prices.length) return '—';
    const min = Math.min(...prices), max = Math.max(...prices);
    return min === max ? `NT$ ${min.toLocaleString()}` : `NT$ ${min.toLocaleString()}–${max.toLocaleString()}`;
  }
  selling(f: AdminFamily) { return f.skus.filter((s) => s.status === 'active').length; }
  statusLabel(f: AdminFamily) {
    // A treatment is switched on and off through its single option.
    if (f.productKind === 'service') return f.status === 'active' && f.skus[0]?.status === 'active' ? '販售中' : '已下架';
    return f.status === 'active' ? '販售中' : f.status === 'inactive' ? '已下架' : '尚未上架';
  }
  state(f: AdminFamily) { return f.productKind === 'service' ? (this.statusLabel(f) === '販售中' ? 'active' : 'inactive') : f.status; }
}
