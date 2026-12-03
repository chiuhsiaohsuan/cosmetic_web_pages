import {
  Component,
  computed,
  signal,
  ElementRef,
  ViewChild,
  inject,
  DestroyRef,
  HostListener,
  afterEveryRender,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { combineLatest, of, catchError, switchMap, Subject, BehaviorSubject, debounceTime, Subscription } from 'rxjs';
import { ProductService } from '../services/product';
import { ProductPrice } from '../shared/product-price';
import { productFamilies } from '../shared/product-variants';
import { BUSINESS_DEMO, divisionFor } from '../shared/business-divisions';
import { CartService } from '../services/cart';
import { CategoryService, ProductCategory, CategoryGroup } from '../services/category';

@Component({
  selector: 'app-product',
  imports: [RouterLink, ProductPrice],
  templateUrl: './product.html',
  styleUrl: './product.css',
})
export class Product {
  businessDemo=inject(BUSINESS_DEMO);
  businessPage=!!inject(ActivatedRoute).snapshot.data['businessCatalog'];
  divisionSlug:string=inject(ActivatedRoute).snapshot.data['division']||'';
  division=divisionFor(this.divisionSlug);
  groupLabel(group:CategoryGroup){return this.businessPage&&!this.divisionSlug?`${divisionFor(group.division_slug||'')?.adminName||'未歸屬'} / ${group.name}`:group.name;}
  businessPath=this.divisionSlug?['/products',this.divisionSlug]:['/products'];
  visibleGroups=computed(()=>this.groups().filter(g=>!this.businessPage||!!g.division_slug&&(!this.divisionSlug||g.division_slug===this.divisionSlug)));
  private searchChanges = new Subject<string | null>();
  private routeRefresh = new BehaviorSubject(0);
  private catalogRequests = new Subscription();
  private categoryObserver?: ResizeObserver;
  searchDraft = signal('');
  categoryOverflow = signal(false);
  canScrollLeft = signal(false);
  canScrollRight = signal(false);
  constructor() {
    afterEveryRender(() => this.measureCategories());
    this.destroy.onDestroy(() => { this.catalogRequests.unsubscribe(); this.categoryObserver?.disconnect(); });
  }
  private pricing = inject(CartService);
  categoryTooltip=signal<{id:number;text:string;left:number;top:number;width:number}|null>(null);
  showCategoryTooltip(event:Event,category:ProductCategory){
    const button=event.currentTarget as HTMLElement;
    const label=button.querySelector<HTMLElement>('.category-label');
    if(!label || label.scrollWidth<=label.clientWidth){this.hideCategoryTooltip();return;}
    const rect=button.getBoundingClientRect();
    const width=Math.min(320,window.innerWidth-32);
    this.categoryTooltip.set({id:category.id,text:category.name,width,left:Math.max(16,Math.min(rect.left+rect.width/2-width/2,window.innerWidth-width-16)),top:Math.min(rect.bottom+10,window.innerHeight-110)});
  }
  @HostListener('document:keydown.escape')
  @HostListener('window:resize')
  hideCategoryTooltip(){this.categoryTooltip.set(null);}
  categoryScroll?: ElementRef<HTMLDivElement>;
  @ViewChild('categoryScroll') set scrollElement(ref: ElementRef<HTMLDivElement> | undefined) {
    this.categoryObserver?.disconnect(); this.categoryScroll = ref;
    if (ref && typeof ResizeObserver !== 'undefined') { this.categoryObserver = new ResizeObserver(() => this.measureCategories()); this.categoryObserver.observe(ref.nativeElement); }
  }
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private destroy = inject(DestroyRef);
  private categoryService = inject(CategoryService);
  public productService = inject(ProductService);
  products = signal<any[]>([]);
  categories = signal<ProductCategory[]>([]);
  groups = signal<CategoryGroup[]>([]);
  selectedGroup = signal('');
  groupStatus = signal('all');
  directGroup = signal<CategoryGroup|null>(null);
  activeCategory = computed(() => this.directCategory() || this.categories().find(c => [c.slug,c.name].includes(this.selectedCategory())) || null);
  activeGroup = computed(() => this.selectedGroup() || this.activeCategory()?.group_slug || '');
  visibleCategories = computed(()=>this.categories().filter(c=>c.is_active && (!this.businessPage||!!c.division_slug&&(!this.divisionSlug||c.division_slug===this.divisionSlug)) && (!this.activeGroup() || c.group_slug===this.activeGroup())));
  showCategories = computed(() => !!this.activeGroup() || (!this.groups().length && !!this.categories().length));
  pageTitle = computed(()=>this.businessPage?(this.division?.name||'商品與服務'):this.directGroup()?.name || this.directCategory()?.group_name || '商品');
  loading = signal(false);
  error = signal('');
  categoryError = signal('');
  selectedCategory = signal('all');
  selectedSort = signal<'default' | 'price-asc' | 'price-desc'>('default');
  search = signal('');
  currentPage = signal(1);
  pageSize = 8;
  private directCategory = signal<ProductCategory | null>(null);
  categoryStatus = signal('all');
  isLoading = computed(() => this.loading() || this.categoryStatus()==='loading' || this.groupStatus()==='loading');
  loadError = computed(() => this.error() || this.categoryError() || (this.categoryStatus()==='error'?'商品分類載入失敗':this.groupStatus()==='error'?'大分類載入失敗':''));
  unavailable = computed(() => ['inactive','missing'].includes(this.categoryStatus()) || ['inactive','missing'].includes(this.groupStatus()));
  hasFilters = computed(() => !!this.search() || !!this.activeGroup() || this.selectedCategory() !== 'all' || this.selectedSort() !== 'default');
  ngOnInit() {
    if(this.businessPage&&!this.businessDemo)return;
    this.searchChanges.pipe(debounceTime(180), takeUntilDestroyed(this.destroy)).subscribe(value => { if(value!==null) this.changeSearch(value); });
    this.reload();
    combineLatest([this.route.paramMap, this.route.queryParamMap, this.routeRefresh])
      .pipe(
        switchMap(([params, query]) => {
          this.searchDraft.set(query.get('search') || '');
          const groupSlug=params.get('groupSlug')||(this.businessPage?query.get('group'):null);
          this.selectedGroup.set(groupSlug || '');
          this.directGroup.set(null);
          this.groupStatus.set(groupSlug ? 'loading' : 'all');
          if(groupSlug){
            this.selectedCategory.set('all');this.categoryStatus.set('all');this.directCategory.set(null);
            this.selectedSort.set(query.get('sort')==='price-asc'?'price-asc':query.get('sort')==='price-desc'?'price-desc':'default');
            this.search.set(query.get('search')||'');
            const page=Number(query.get('page'));this.currentPage.set(Number.isSafeInteger(page)&&page>0?page:1);
            return this.categoryService.groupBySlug(groupSlug).pipe(
              switchMap(group=>{this.directGroup.set(group);this.groupStatus.set(group.is_active?'active':'inactive');return of(null);}),
              catchError(err=>{this.groupStatus.set(err.status===404?'missing':'error');return of(null);})
            );
          }
          const slug = params.get('slug');
          this.directCategory.set(null);
          this.selectedCategory.set(slug || query.get('category') || 'all');
          const sort = query.get('sort');
          this.selectedSort.set(sort === 'price-asc' || sort === 'price-desc' ? sort : 'default');
          this.search.set(query.get('search') || '');
          const page = Number(query.get('page'));
          this.currentPage.set(Number.isSafeInteger(page) && page > 0 ? page : 1);
          this.categoryStatus.set(slug ? 'loading' : 'all');
          return slug
            ? this.categoryService.bySlug(slug).pipe(
                catchError((err) => {
                  this.categoryStatus.set(err.status === 404 ? 'missing' : 'error');
                  return of(null);
                }),
              )
            : of(null);
        }),
        takeUntilDestroyed(this.destroy),
      )
      .subscribe((category) => {
        if (category) {
          this.selectedGroup.set(category.group_slug || '');
          this.directCategory.set(category);
          this.categoryStatus.set(category.is_active ? 'active' : 'inactive');
        }
      });
  }
  reload() {
    this.catalogRequests.unsubscribe(); this.catalogRequests = new Subscription();
    this.routeRefresh.next(this.routeRefresh.value + 1);
    this.loading.set(true);
    let remaining = 3;
    const settled = () => { if (--remaining === 0) this.loading.set(false); };
    this.categoryError.set('');
    this.catalogRequests.add(this.categoryService.groups().subscribe({next:rows=>{this.groups.set(rows);settled();},error:()=>{this.categoryError.set('大分類載入失敗，請重試');settled();}}));
    this.loading.set(true);
    this.error.set('');
    this.catalogRequests.add(this.productService.getProducts().subscribe({
      next: (rows) => {
        this.products.set(rows);
        settled();
      },
      error: () => {
        settled();
        this.error.set('商品載入失敗，請重試');
      },
    }));
    this.catalogRequests.add(this.categoryService.list().subscribe({
      next: (rows) => {this.categories.set(rows);settled();},
      error: () => {this.categoryError.set('商品分類載入失敗，請重試');settled();},
    }));
  }
  filterProducts = computed(() => {
    const selected = this.selectedCategory(),
      status = this.categoryStatus();
    if (['loading', 'inactive', 'missing', 'error'].includes(status) || ['loading','inactive','missing','error'].includes(this.groupStatus())) return [];
    let rows = this.products();
    if(this.businessPage)rows=rows.filter(p=>!!p.division_slug&&(!this.divisionSlug||p.division_slug===this.divisionSlug));
    if(this.selectedGroup()){
      const ids=new Set(this.categories().filter(c=>c.group_slug===this.selectedGroup()).map(c=>Number(c.id)));
      rows=rows.filter(p=>ids.has(Number(p.category_id)));
    }
    const direct = this.directCategory();
    if (direct) rows = rows.filter((p) => Number(p.category_id) === Number(direct.id));
    else if (selected === 'hot') rows = rows.filter((p) => p.isHot);
    else if (selected !== 'all') {
      const category =
        this.directCategory() ||
        this.categories().find((c) => c.slug === selected || c.name === selected);
      rows = category?.is_active
        ? rows.filter((p) => Number(p.category_id) === Number(category.id))
        : [];
    }
    const q = this.search().trim().toLocaleLowerCase();
    return q ? rows.filter((p) => [p.name,p.product_code,p.variant_label].some(v=>String(v||'').toLocaleLowerCase().includes(q))) : rows;
  });
  sortedProducts = computed(() => {
    const rows = productFamilies(this.filterProducts());
    return this.selectedSort() === 'price-asc'
      ? rows.sort((a, b) => this.catalogSortPrice(a) - this.catalogSortPrice(b))
      : this.selectedSort() === 'price-desc'
        ? rows.sort((a, b) => this.catalogSortPrice(b) - this.catalogSortPrice(a))
        : rows;
  });
  private catalogSortPrice(p:any){return p.catalog_price?(this.pricing.isMember()?p.catalog_price.memberMin:p.catalog_price.regularMin):this.pricing.unitPrice(p);}
  pages = computed(() =>
    Array.from(
      { length: Math.ceil(this.sortedProducts().length / this.pageSize) },
      (_, i) => i + 1,
    ),
  );
  displayPage = computed(() => Math.min(this.currentPage(), this.pages().length || 1));
  pagedProducts = computed(() =>
    this.sortedProducts().slice(
      (this.displayPage() - 1) * this.pageSize,
      this.displayPage() * this.pageSize,
    ),
  );
  changePage(page: number) {
    this.searchChanges.next(null);
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { page, search: this.searchDraft() || null },
      queryParamsHandling: 'merge',
    });
  }
  isSelected(category: ProductCategory) {
    const direct = this.directCategory();
    return direct
      ? Number(direct.id) === Number(category.id)
      : !['all', 'hot'].includes(this.selectedCategory()) &&
          [category.slug, category.name].includes(this.selectedCategory());
  }
  changeCategory(slug: string | null) {
    this.searchChanges.next(null);
    this.hideCategoryTooltip();
    if(this.businessPage){this.router.navigate(this.businessPath,{queryParams:{...this.route.snapshot.queryParams,search:this.searchDraft()||null,category:slug,group:null,page:null}});return;}
    this.router.navigate(slug === null ? ['/product'] : ['/product/category', slug], {
      queryParams: { ...this.route.snapshot.queryParams, search:this.searchDraft()||null, category: null, page: null },
    });
  }
  changeGroup(slug:string){
    this.searchChanges.next(null); this.hideCategoryTooltip();
    if(this.businessPage){this.router.navigate(this.businessPath,{queryParams:{...this.route.snapshot.queryParams,search:this.searchDraft()||null,group:slug||null,category:null,page:null}});return;}
    this.router.navigate(slug?['/product/group',slug]:['/product'],{queryParams:{...this.route.snapshot.queryParams,search:this.searchDraft()||null,category:null,page:null}});
  }
  changeSort(sort: string) {
    this.searchChanges.next(null);
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { sort: sort === 'default' ? null : sort, search:this.searchDraft()||null, page: null },
      queryParamsHandling: 'merge',
    });
  }
  changeSearch(search: string) {
    this.searchDraft.set(search);
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { search: search || null, page: null },
      queryParamsHandling: 'merge',
    });
  }
  scrollCategory(direction: 'left' | 'right') {
    this.categoryScroll?.nativeElement.scrollBy({
      left: direction === 'left' ? -250 : 250,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
  queueSearch(value:string) { this.searchDraft.set(value); this.searchChanges.next(value); }
  clearSearch() { this.searchChanges.next(null); this.changeSearch(''); }
  clearFilters() { this.searchChanges.next(null); this.router.navigate(this.businessPage?this.businessPath:['/product']); }
  measureCategories() {
    const el=this.categoryScroll?.nativeElement;
    this.categoryOverflow.set(!!el && el.scrollWidth > (el.parentElement?.clientWidth ?? el.clientWidth) + 2);
    this.canScrollLeft.set(!!el && el.scrollLeft > 2);
    this.canScrollRight.set(!!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }
  categoryScrolled() { this.hideCategoryTooltip(); this.measureCategories(); }
  imageFailed(event:Event) { const img=event.target as HTMLImageElement; if(img.dataset['fallback'])return;img.dataset['fallback']='true';img.src='/catalog-placeholder.svg';img.alt += '（圖片暫缺）'; }
  productImage(item:any) { return item.image ? this.productService.getImageUrl(item.image) : '/catalog-placeholder.svg'; }
  goDetail(id: number) {
    this.router.navigate(['/product', id]);
  }
}
