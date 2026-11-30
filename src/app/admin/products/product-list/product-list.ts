import { AdminState, adminReadError } from '../../admin-state';
import { Component, signal, inject, computed, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { BUSINESS_DEMO, BUSINESS_DIVISIONS, divisionFor } from '../../../shared/business-divisions';
import { ProductService } from '../../../services/product';
import { CategoryService, ProductCategory, CategoryGroup } from '../../../services/category';
import { DecimalPipe } from '@angular/common';
import { RouterLink, Router, ActivatedRoute } from '@angular/router';
import { COMMERCE_RELEASE_UI } from '../../../commerce/commerce-features';

@Component({
  selector: 'app-product-list',
  imports: [AdminState, RouterLink, DecimalPipe],
  templateUrl: './product-list.html',
  styleUrl: './product-list.css',
})
export class ProductList {
  releaseUI=inject(COMMERCE_RELEASE_UI);
  businessDemo=inject(BUSINESS_DEMO);
  divisions=BUSINESS_DIVISIONS;
  selectedDivision=signal('');
  private route=inject(ActivatedRoute);
  private router=inject(Router);
  private destroy=inject(DestroyRef);
  private request?:Subscription;
  visibleGroups=computed(()=>this.groups().filter(g=>!this.selectedDivision()||g.division_slug===this.selectedDivision()));
  divisionName(slug:string){return divisionFor(slug)?.adminName||'未歸屬';}
  changeDivision(slug:string){if(slug&&!this.businessDemo)return;this.selectedGroup.set('');this.selectedCategory.set('');this.currentPage.set(1);this.router.navigate([],{relativeTo:this.route,queryParams:{division:slug||null},queryParamsHandling:'merge'});}
  private productService = inject(ProductService);

  products = signal<any[]>([]);
  productError = signal('');
  loading = signal(false);
  hasFilters() {
    return !!(
      this.skuCodeSearch() ||
      this.searchKeyword() ||
      this.selectedCategory() ||
      this.selectedGroup() ||
      this.selectedStatus() || this.selectedDivision()
    );
  }
  clearFilters() {
    if (this.selectedDivision()) this.changeDivision('');
    this.skuCodeSearch.set('');
    this.searchKeyword.set('');
    this.selectedCategory.set('');
    this.selectedGroup.set('');
    this.selectedStatus.set('');
    this.currentPage.set(1);
    this.loadProducts();
  }
  private categoryService = inject(CategoryService);
  categoryRows = signal<ProductCategory[]>([]);
  groups = signal<CategoryGroup[]>([]);
  selectedGroup = signal('');
  categoryError = signal('');
  filteredCategories = computed(() =>
    this.categoryRows().filter(
      (c) => (!this.selectedDivision()||c.division_slug===this.selectedDivision())&&(!this.selectedGroup() || String(c.group_id) === this.selectedGroup()),
    ),
  );
  groupName(id: number) {
    return this.categoryRows().find((c) => Number(c.id) === Number(id))?.group_name || '未指定';
  }
  onGroupChange(event: Event) {
    this.selectedGroup.set((event.target as HTMLSelectElement).value);
    this.selectedCategory.set('');
    this.currentPage.set(1);
    this.loadProducts();
  }
  searchKeyword = signal('');
  skuCodeSearch = signal('');
  searchSku(value: string) {
    this.skuCodeSearch.set(value);
    this.currentPage.set(1);
    this.loadProducts();
  }
  selectedCategory = signal('');
  selectedStatus = signal('');
  currentPage = signal(1);
  totalPages = signal(1);
  total = signal(0);

  readonly limit = 10;

  ngOnInit() {
    this.destroy.onDestroy(()=>this.request?.unsubscribe());
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(q=>{const slug=q.get('division')||'';this.selectedDivision.set(this.businessDemo&&divisionFor(slug)?slug:'');this.loadProducts();});
    this.loadCategories();
  }
  loadCategories(): void {
    this.categoryService
      .adminList()
      .subscribe({
        next: (rows) => this.categoryRows.set(rows),
        error: () => this.categoryError.set('分類載入失敗，請重新整理'),
      });
    this.categoryService
      .groups(true)
      .subscribe({
        next: (rows) => this.groups.set(rows),
        error: () => this.categoryError.set('母分類載入失敗，請重新整理'),
      });
  }
  loadProducts(): void {
    this.request?.unsubscribe();
    this.productError.set('');
    this.loading.set(true);

    this.request=this.productService
      .getAdminProducts(
        this.currentPage(),
        this.limit,
        this.searchKeyword(),
        this.selectedCategory(),
        this.selectedStatus(),
        this.selectedGroup(),
        '',
        this.selectedDivision(),
        this.skuCodeSearch(),
      )
      .subscribe({
        next: (res) => {
          this.products.set(res.data);
          this.loading.set(false);

          this.total.set(res.total);

          this.totalPages.set(res.totalPages);
        },

        error: (err) => {
          this.products.set([]);
          this.loading.set(false);
          this.productError.set(adminReadError(err, '商品'));
        },
      });
  }
  onSearch(event: Event): void {
    const input = event.target as HTMLInputElement;

    this.searchKeyword.set(input.value);

    // 搜尋後回第一頁
    this.currentPage.set(1);

    this.loadProducts();
  }
  onStatusChange(event: Event): void {
    const select = event.target as HTMLSelectElement;

    this.selectedStatus.set(select.value);

    // 狀態改變後回第一頁
    this.currentPage.set(1);

    this.loadProducts();
  }
  onCategoryChange(event: Event): void {
    const select = event.target as HTMLSelectElement;

    this.selectedCategory.set(select.value);

    // 分類改變後回第一頁
    this.currentPage.set(1);

    this.loadProducts();
  }
  nextPage() {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.update((page) => page + 1);

      this.loadProducts();
    }
  }

  prevPage() {
    if (this.currentPage() > 1) {
      this.currentPage.update((page) => page - 1);

      this.loadProducts();
    }
  }
  usesSkuManagement(product: { family_id?: unknown; sku_version?: unknown }) {
    return product.family_id != null ||
      (product.sku_version != null && String(product.sku_version) !== '0');
  }
  private blockLegacyWrite(id: number) {
    const product = this.products().find((p) => String(p.id) === String(id));
    if (!product || !this.releaseUI && !this.usesSkuManagement(product)) return false;
    this.productError.set('此商品請至 Family / SKU 管理調整上下架；目前不提供刪除。');
    return true;
  }
  // Physical deletion is not offered: products are taken down with toggleProductStatus (下架).
  toggleProductStatus(id: number) {
    if (this.blockLegacyWrite(id)) return;
    this.productService.disableProduct(id).subscribe({
      next: () => {
        this.loadProducts();
      },

      error: (err) => {
        this.productError.set('商品狀態更新失敗，請重新查詢後核對。');
      },
    });
  }
}
