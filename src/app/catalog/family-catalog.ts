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
import { divisionFor } from '../shared/business-divisions';
@Component({
  selector: 'app-family-catalog',
  imports: [RouterLink, ProductPrice],
  templateUrl: './family-catalog.html',
  styleUrls: ['../product/product.css', './family-catalog.css'],
})
export class FamilyCatalog {
  api = inject(CatalogApi);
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
  divisions = signal<PublicDivision[]>([]);
  search = signal('');
  sort = signal('default');
  groupId = signal('');
  categoryId = signal('');
  cursor = signal('');
  divisionSlug = this.route.snapshot.data['division'] || '';
  division = divisionFor(this.divisionSlug);
  title = this.division?.name || '商品與服務';
  price = displayPrice;
  groups = computed(() =>
    this.divisions()
      .filter((d) => !this.divisionSlug || d.code === this.divisionSlug)
      .flatMap((d) => d.groups),
  );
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
          this.cursor.set(query.get('cursor') || '');
          const filter: Record<string, string> = { sort: this.sort(), limit: '8' };
          for (const [k, v] of Object.entries({
            division: this.divisionSlug,
            q: this.search(),
            groupId: this.groupId(),
            categoryId: this.categoryId(),
            cursor: this.cursor(),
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
      queryParams: { ...params, cursor: null },
      queryParamsHandling: 'merge',
    });
  }
  chooseGroup(id: string) {
    this.change({ groupId: id || null, categoryId: null });
  }
  clear() {
    this.router.navigate([], { relativeTo: this.route, queryParams: {} });
  }
  next() {
    const cursor = this.page()?.nextCursor;
    if (cursor)
      this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { cursor },
        queryParamsHandling: 'merge',
      });
  }
  first() {
    this.change({});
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
