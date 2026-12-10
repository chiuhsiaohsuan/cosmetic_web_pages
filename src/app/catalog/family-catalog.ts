import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  Subject,
  catchError,
  combineLatest,
  debounceTime,
  forkJoin,
  of,
  switchMap,
  startWith,
} from 'rxjs';
import { CatalogApi, CatalogPage, PublicDivision, displayPrice } from './catalog-api';
import { ProductPrice } from '../shared/product-price';
import { QuickCatalog } from '../shared/quick-catalog';
import { EMPTY_STOREFRONT, StorefrontContentApi } from '../shared/storefront-content';
import { toSignal } from '@angular/core/rxjs-interop';
import { CardPromotion, cardPromotion, viewerPrice } from '../shared/promotion-price';
import { CartService } from '../services/cart';
import { divisionFor } from '../shared/business-divisions';
import { PromotionCombosApi, comboBadge, familyCombos } from '../shared/promotion-combos';
import { ReviewSummaries } from '../services/product-reviews';
import { ReviewStars } from '../shared/review-stars';
@Component({
  selector: 'app-family-catalog',
  imports: [RouterLink, ProductPrice, QuickCatalog, ReviewStars],
  templateUrl: './family-catalog.html',
  styleUrls: ['../product/product.css', './family-catalog.css'],
})
export class FamilyCatalog {
  api = inject(CatalogApi);
  private member = inject(CartService).isMember;
  /** 行銷活動 on a card: %OFF badge, the custom tag and the promotion price, for this viewer (member or not). */
  promo(f: { skus: Parameters<typeof cardPromotion>[0] }): CardPromotion | null { return cardPromotion(f.skus, this.member()); }
  /** 優惠組合 the product is part of (組合價 / ranged 搭配優惠): the first one's wording, and how many more. */
  private readonly combos = toSignal(inject(PromotionCombosApi).all$, { initialValue: [] });
  comboNote(f: { familyId: string; skus: Parameters<typeof cardPromotion>[0] & { availability?: string }[] }): { text: string; more: number } | null {
    // Options priced by 打折 / 特價 never join a combo (as at checkout): no note when every option on sale is one of them.
    const onSale = (f.skus ?? []).filter((x) => x.availability !== 'sold_out');
    if (!onSale.some((x) => viewerPrice(x, this.member()).source !== 'promotion')) return null;
    const list = familyCombos(this.combos(), f.familyId);
    return list.length ? { text: comboBadge(list[0]), more: list.length - 1 } : null;
  }
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private destroy = inject(DestroyRef);
  private refresh = new Subject<void>();
  private searchInput = new Subject<string>();
  loading = signal(true);
  error = signal('');
  // The business division exists in the menu but is not open yet (API 409 SKU_DIVISION_UNAVAILABLE).
  unavailable = signal(false);
  page = signal<CatalogPage | null>(null);
  /** 商品評論 (062): average stars of the products on this page (none until a product has an approved review). */
  readonly reviews = inject(ReviewSummaries);
  divisions = signal<PublicDivision[]>([]);
  search = signal('');
  sort = signal('default');
  groupId = signal('');
  categoryId = signal('');
  /** 前台展示: list filtered by a 商品標籤 (快速選購). */
  tag = signal('');
  private storefront = toSignal(inject(StorefrontContentApi).content$, { initialValue: EMPTY_STOREFRONT });
  tagName = computed(() => this.storefront().tags.find((t) => t.id === this.tag())?.name ?? '');
  currentPage = signal(1);
  readonly pageSize = 8;
  divisionSlug = this.route.snapshot.data['division'] || '';
  division = divisionFor(this.divisionSlug);
  title = this.division?.name || '商品與服務';
  /**
   * The heading of a division page: name, eyebrow and intro as set in 後台 › 商品分類 once the list has loaded;
   * until then the built-in name and eyebrow (no intro, so text the admin removed never flashes up).
   */
  heading = computed(() => {
    const live = this.divisionSlug ? this.divisions().find((d) => d.code === this.divisionSlug) : undefined;
    if (live) return { eyebrow: live.eyebrow ?? '', name: live.name, intro: live.intro ?? '' };
    return { eyebrow: this.division?.eyebrow || 'PRODUCTS & SERVICES', name: this.title, intro: '' };
  });
  price = displayPrice;
  groups = computed(() =>
    this.divisions()
      .filter((d) => !this.divisionSlug || d.code === this.divisionSlug)
      .flatMap((d) => d.groups),
  );
  totalPages = computed(() => Math.max(1, Math.ceil(Number(this.page()?.total || 0) / this.pageSize)));
  /** 1 … 4 5 6 … 12 — first, last and the pages around the current one; null marks a gap. */
  pageNumbers = computed<(number | null)[]>(() => {
    const total = this.totalPages(),
      cur = this.currentPage(),
      shown = new Set([1, total, cur - 1, cur, cur + 1].filter((n) => n >= 1 && n <= total));
    if (cur <= 3) [2, 3, 4].forEach((n) => n <= total && shown.add(n));
    if (cur >= total - 2) [total - 1, total - 2, total - 3].forEach((n) => n >= 1 && shown.add(n));
    const sorted = [...shown].sort((a, b) => a - b),
      out: (number | null)[] = [];
    sorted.forEach((n, i) => {
      if (i && n - sorted[i - 1] > 1) out.push(null);
      out.push(n);
    });
    return out;
  });
  categories = computed(() =>
    this.groups()
      .filter((g) => !this.groupId() || g.groupId === this.groupId())
      .flatMap((g) => g.categories),
  );
  constructor() {
    this.searchInput
      .pipe(debounceTime(220), takeUntilDestroyed())
      .subscribe((q) => this.change({ search: q }));
    combineLatest([this.route.queryParamMap, this.refresh.pipe(startWith(undefined))])
      .pipe(
        switchMap(([query]) => {
          this.loading.set(true);
          this.error.set('');
          this.page.set(null);
          this.search.set(query.get('search') || '');
          this.sort.set(query.get('sort') || 'default');
          this.groupId.set(query.get('groupId') || '');
          this.categoryId.set(query.get('categoryId') || '');
          this.tag.set(/^[1-9]\d{0,18}$/.test(query.get('tag') || '') ? query.get('tag')! : '');
          const pageNo = Number(query.get('page') || 1);
          this.currentPage.set(Number.isSafeInteger(pageNo) && pageNo >= 1 && pageNo <= 10000 ? pageNo : 1);
          const filter: Record<string, string> = { sort: this.sort(), limit: String(this.pageSize) };
          for (const [k, v] of Object.entries({
            division: this.divisionSlug,
            q: this.search(),
            groupId: this.groupId(),
            categoryId: this.categoryId(),
            tag: this.tag(),
            page: this.currentPage() > 1 ? String(this.currentPage()) : '',
          }))
            if (v) filter[k] = v;
          this.unavailable.set(false);
          return forkJoin({ catalog: this.api.list(filter), taxonomy: this.api.divisions() }).pipe(
            catchError((e) => {
              if (e?.status === 409 && e?.error?.code === 'SKU_DIVISION_UNAVAILABLE') this.unavailable.set(true);
              return of(null);
            }),
          );
        }),
        takeUntilDestroyed(this.destroy),
      )
      .subscribe((result) => {
        this.loading.set(false);
        if (!result && this.unavailable()) return;
        if (!result) {
          this.error.set('商品資料暫時無法載入，請重試。');
          return;
        }
        this.page.set(result.catalog);
        this.reviews.load(result.catalog.items.map((f) => f.familyId));
        this.divisions.set(result.taxonomy.items);
      });
  }
  queueSearch(q: string) {
    this.search.set(q);
    this.searchInput.next(q);
  }
  change(params: Record<string, string | null>) {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { ...params, page: null },
      queryParamsHandling: 'merge',
    });
  }
  chooseGroup(id: string) {
    this.change({ groupId: id || null, categoryId: null });
  }
  clear() {
    this.router.navigate([], { relativeTo: this.route, queryParams: {} });
  }
  goToPage(n: number) {
    if (n < 1 || n > this.totalPages() || n === this.currentPage()) return;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { page: n > 1 ? n : null },
      queryParamsHandling: 'merge',
    });
    document.querySelector('.product-toolbar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  retry() {
    this.refresh.next();
  }
  failed(event: Event) {
    const img = event.target as HTMLImageElement;
    if (!img.dataset['fallback']) {
      img.dataset['fallback'] = '1';
      img.src = '/catalog-placeholder.svg';
    }
  }
}
