import { multiplyMoney } from '../shared/money';
import { ShareButtons } from '../shared/share-buttons';
import { ProductContent, ProductFacts } from '../shared/product-content-v2';
import { ProductReviews } from './product-reviews';
import { RestockNotify } from './restock-notify';
import { FavoriteButton } from './favorites';
import { RecentlyViewed, RecentlyViewedStrip, RelatedProducts } from './product-strip';
import { ProductLd, productData } from './product-ld';
import { Component, computed, DestroyRef, effect, Injector, inject, signal, untracked } from '@angular/core';
import { AuthService } from '../services/auth';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DecimalPipe, DatePipe, Location } from '@angular/common';
import {
  combineLatest,
  catchError,
  map,
  of,
  Subject,
  switchMap,
  startWith,
  Observable,
} from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CatalogApi, PublicFamily, PublicSku } from './catalog-api';
import { ProductDetail } from '../product-detail/product-detail';
import { CartService } from '../services/cart';
import { memberOnlyOffer, viewerPrice } from '../shared/promotion-price';
import { SkuCartStore } from './sku-cart';
import { ComboCard } from '../shared/combo-card';
import { ComboOffer, PromotionCombosApi } from '../shared/promotion-combos';
import { divisionFor } from '../shared/business-divisions';
@Component({
  selector: 'app-family-detail',
  imports: [ProductContent, ProductFacts, ProductDetail, RouterLink, DecimalPipe, DatePipe, ComboCard, ShareButtons, ProductReviews, RestockNotify, FavoriteButton, RelatedProducts, RecentlyViewedStrip],
  templateUrl: './family-detail.html',
  styleUrls: ['../product-detail/product-detail.css', './family-detail.css'],
})
export class FamilyDetail {
  private injector = inject(Injector);
  get skuCart(){return this.injector.get(SkuCartStore);}
  private recent = inject(RecentlyViewed);
  ngOnInit(){this.skuCart.init();}
  addSku(){const f=this.family(),s=this.selected();if(f&&s)this.skuCart.add(f,s,this.quantity());}
  private auth = inject(AuthService);
  /** 優惠組合 this product belongs to (組合價 sets and 搭配優惠 covering it); read once per product. */
  private readonly combosApi = inject(PromotionCombosApi);
  readonly combos = signal<ComboOffer[]>([]);
  /** Shown in two sections, like the 優惠組合 page: 組合價 first, then 搭配優惠. */
  readonly bundles = computed(() => this.combos().filter((c) => c.kind === 'bundle'));
  readonly mixes = computed(() => this.combos().filter((c) => c.kind === 'mix_match'));
  private combosFor = '';
  private readonly loadCombos = effect(() => {
    const id = this.family()?.familyId ?? '';
    if (!id || id === this.combosFor) return;
    this.combosFor = id;
    untracked(() => { this.combos.set([]); this.combosApi.forFamily(id).subscribe((r) => { if (this.combosFor === id) this.combos.set(r); }); });
  });
  /** 立即購買: put the selection in the cart, then go to checkout (members and guest buyers) or the cart (choose how to check out). */
  readonly buying = signal(false);
  buyNow() {
    const f = this.family(), s = this.selected();
    if (!f || !s || this.buying()) return;
    this.skuCart.error.set('');
    this.buying.set(true);
    this.skuCart.add(f, s, this.quantity());
  }
  private readonly afterBuy = effect(() => {
    const busy = this.skuCart.busy();
    if (!this.buying() || busy) return;
    untracked(() => {
      this.buying.set(false);
      if (this.skuCart.error()) return;
      const user = this.auth.getUser();
      void this.router.navigate([user?.id && user.role !== 'admin' ? '/checkout' : '/cart']);
    });
  });
  /** Member price applies to signed-in members only (guest buyers pay the regular price). */
  readonly memberPricing = computed(() => this.pricing.isMember());
  regularPrice() { return Number(this.selected()?.regularPrice ?? 0); }
  memberPrice() { const m = this.selected()?.memberPrice; return m === null || m === undefined ? null : Number(m); }
  hasMemberPrice() { const m = this.memberPrice(); return m !== null && m < this.regularPrice(); }
  /** What this viewer pays for the selected option — regular, member or 行銷活動 price, the same rule as checkout. */
  readonly viewer = computed(() => { const s = this.selected(); return s ? viewerPrice(s, this.memberPricing()) : null; });
  /** A 會員限定 offer a guest would get by signing in. */
  readonly memberOffer = computed(() => { const s = this.selected(); return s && !this.memberPricing() ? memberOnlyOffer(s) : null; });
  unitPrice() { return this.viewer()?.unit ?? this.regularPrice(); }
  currentUrl() { return this.router.url; }
  api = inject(CatalogApi);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private destroy = inject(DestroyRef);
  private location = inject(Location);
  private pricing = inject(CartService);
  /** Items in the cart (same count as the navbar badge). */
  readonly cartCount = this.skuCart.badgeCount;
  /**
   * Division names as set in 後台 › 商品分類 (null until loaded: the crumb waits rather than flashing an old name).
   * A division that is switched off has no page, so it gets no crumb; if the list cannot load, the built-in name is used.
   */
  private liveDivisions = signal<Map<string, string> | null>(null);
  divisionName(code: string) {
    const live = this.liveDivisions();
    return live ? (live.get(code) ?? '') : '';
  }
  private refresh = new Subject<void>();
  family = signal<PublicFamily | null>(null);
  /** Introduction images as full URLs, for the gallery tab. */
  galleryUrls = computed(() => (this.family()?.mediaUrls ?? []).map((u) => this.api.image(u)));
  selected = signal<PublicSku | null>(null);
  loading = signal(true);
  error = signal('');
  legacy = signal(false);
  quantity = signal(1);
  selectedPrice = computed(() => {
    const s = this.selected();
    return s
      ? {
          price: Number(s.regularPrice),
          member_price: s.memberPrice === null ? null : Number(s.memberPrice),
        }
      : null;
  });
  subtotal = computed(() => Number(multiplyMoney(String(this.unitPrice()), this.quantity())));
  private ld = inject(ProductLd);
  constructor() {
    // schema.org Product (price, stock) for search engines; 顧客評論 adds its rating to the same element.
    effect(() => {
      const f = this.family();
      untracked(() => this.ld.setProduct(f && f.productKind === 'fixed_physical' ? productData(f, (u) => this.api.image(u)) : null));
    });
    // 最近瀏覽 (kept in this browser), recorded once the product has loaded.
    effect(() => { const f = this.family(); if (f) untracked(() => this.recent.record(f)); });
    this.destroy.onDestroy(() => this.ld.setProduct(null));
    this.api.divisions().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (r) => this.liveDivisions.set(new Map(r.items.map((d) => [d.code, d.name]))),
      error: () => this.liveDivisions.set(new Map(['beauty', 'food', 'agriculture'].map((c) => [c, divisionFor(c)?.name ?? '']))),
    });
    combineLatest([
      this.route.paramMap,
      this.route.queryParamMap,
      this.refresh.pipe(startWith(undefined)),
    ])
      .pipe(
        switchMap(([params, q]) => {
          this.loading.set(true);
          this.error.set('');
          this.legacy.set(false);
          const fid = params.get('familyId'),
            id = params.get('id');
          const request: Observable<{
            source: 'legacy' | 'v2';
            family?: PublicFamily;
            selectedSkuId?: string;
          }> = fid
            ? this.api.family(fid).pipe(
                map((f) => ({
                  source: 'v2' as const,
                  family: f,
                  selectedSkuId: q.get('sku') || undefined,
                })),
              )
            : this.api.legacySku(id || '');
          return request.pipe(catchError(() => of(null)));
        }),
        takeUntilDestroyed(this.destroy),
      )
      .subscribe((r) => {
        this.loading.set(false);
        if (!r) {
          this.family.set(null);
          this.selected.set(null);
          this.error.set('此商品或規格尚未公開，或資料暫時無法載入。');
          return;
        }
        if (r.source === 'legacy') {
          this.family.set(null);
          this.selected.set(null);
          this.legacy.set(true);
          return;
        }
        const f = r.family!;
        const sku = r.selectedSkuId
          ? f.skus.find((s) => s.skuId === r.selectedSkuId)
          : f.skus.find((s) => s.availability === 'available') || f.skus[0];
        if (!sku) {
          this.family.set(null);
          this.selected.set(null);
          this.error.set('此規格不屬於目前商品，請重新選擇。');
          return;
        }
        const same = this.family()?.familyId === f.familyId;
        this.family.set(f);
        this.selected.set(sku);
        this.quantity.set(
          sku.maxQuantity ? Math.min(same ? Math.max(this.quantity(), 1) : 1, sku.maxQuantity) : 0,
        );
      });
  }
  choose(s: PublicSku) {
    if (this.route.snapshot.paramMap.get('id')) this.router.navigate(['/product', s.skuId]);
    else
      this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { sku: s.skuId },
        queryParamsHandling: 'merge',
      });
  }
  adjust(delta: number) {
    const s = this.selected();
    if (s?.maxQuantity)
      this.quantity.update((q) => Math.min(s.maxQuantity, Math.max(1, q + delta)));
  }
  back() {
    this.location.back();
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
