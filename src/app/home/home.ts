import { Component, OnDestroy, OnInit, signal, computed, Inject, inject, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DEFAULT_HOME_BANNERS, HomeBannerService } from '../services/home-banners';
import { ProductPrice } from '../shared/product-price';
import { DOCUMENT } from '@angular/common';
import { Title, Meta } from '@angular/platform-browser';
import { RouterLink } from "@angular/router";
import { ProductService } from '../services/product';
import { NewsService, News } from '../services/news';
import { environment } from '../../enviroments/enviroment';
import { CatalogApi, PublicFamily, displayPrice } from '../catalog/catalog-api';
import { CardPromotion, cardPromotion } from '../shared/promotion-price';
import { CartService } from '../services/cart';
import { catchError, map, of, switchMap } from 'rxjs';

@Component({
  selector: 'app-home',
  imports: [RouterLink, ProductPrice],
  templateUrl: './home.html',
  styleUrl: './home.css',
})
export class Home implements OnInit, OnDestroy {
  private banners = inject(HomeBannerService);
  private destroy = inject(DestroyRef);
  slides = signal((this.banners.remembered() ?? DEFAULT_HOME_BANNERS).map(b => ({id: b.id, src: this.banners.imageUrl(b.image), alt: b.alt})));
  environment = environment;
  private catalog = inject(CatalogApi);
  products = signal<any[]>([]);
  families = signal<PublicFamily[]>([]);
  price = displayPrice;
  private member = inject(CartService).isMember;
  /** 行銷活動 badge and price on a featured product. */
  promo(f: PublicFamily): CardPromotion | null { return cardPromotion(f.skus, this.member()); }
  catalogImage = (value: string | null) => this.catalog.image(value);
  latestNews = signal<News[]>([]);
  hotProducts = computed(()=>{

  return this.products()
    .filter(product => product.isHot == 1)
    .slice(0,4);

  });
  constructor(
    public productService: ProductService,
    private newsService: NewsService,
    private title: Title, 
    private meta: Meta, 
    @Inject(DOCUMENT) private document: Document
  ){}

  currentSlide = signal(0);
  activeCategory = signal('all');
  private autoplayId?: ReturnType<typeof setInterval>;
  private pointerStartX: number | null = null;
  private activePointerId: number | null = null;
  private readonly swipeThreshold = 50;

  ngOnInit() {
    this.setHomeSeo();
    this.startAutoplay();
    this.banners.publicList().pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: data => {
        if (data.items.length) this.banners.remember(data.items);
        const next = data.items.map(b => this.banners.imageUrl(b.image)).join('\n');
        if (next === this.slides().map(x => x.src).join('\n')) return; // already showing these (remembered from last visit)
        this.slides.set(data.items.map(b => ({id: b.id, src: this.banners.imageUrl(b.image), alt: b.alt})));
        this.currentSlide.set(0); this.restartAutoplay();
      },
      error: () => { /* Keep the existing homepage banners if management is unavailable. */ },
    });
    // New catalogue: products marked 首頁熱門商品 (newest ones until any are marked); legacy catalogue: products flagged as hot.
    this.catalog.capabilities().pipe(
      switchMap(c => c.source === 'v2'
        ? this.catalog.list({ featured: '1', sort: 'default', limit: '4' }).pipe(
            switchMap(page => page.items.length ? of(page) : this.catalog.list({ sort: 'default', limit: '4' })),
            map(page => ({ families: page.items, products: [] as any[] })))
        : this.productService.getProducts().pipe(map(products => ({ families: [] as PublicFamily[], products })))),
      catchError(() => of({ families: [] as PublicFamily[], products: [] as any[] })),
      takeUntilDestroyed(this.destroy),
    ).subscribe(result => {
      this.families.set(result.families);
      this.products.set(result.products);
    });

    this.newsService.getNews().subscribe({
      next: (news) => this.latestNews.set(news.slice(0, 3)),
      error: (error) => console.error('Failed to load news:', error)
    });

  }

  ngOnDestroy() {
    this.stopAutoplay();
  }
  private setHomeSeo(): void {
    const title = '承檍生技｜美妝・保養・美容';
    const description = '承檍提供智慧肌膚檢測、美容保養產品、肌膚管理與美容資訊，幫助你找到適合自己的肌膚保養方式。';
    const canonicalUrl = 'https://chengyi-group.com.tw/';
    this.title.setTitle(title);
    this.meta.updateTag({ name: 'description', content: description });
    this.meta.updateTag({ name: 'robots', content: 'index, follow' });
    this.meta.updateTag({ property: 'og:title', content: title });
    this.meta.updateTag({ property: 'og:description', content: description });
    this.meta.updateTag({ property: 'og:url', content: canonicalUrl });
    this.meta.updateTag({ property: 'og:type', content: 'website' });
    this.meta.updateTag({ property: 'og:site_name', content: '承檍' });
    this.setCanonical(canonicalUrl);
  }
  private setCanonical( url: string ): void {
    let canonicalLink = this.document.querySelector( 'link[rel="canonical"]' ) as HTMLLinkElement | null;
    if (!canonicalLink) { 
      canonicalLink = this.document.createElement( 'link' ); 
      canonicalLink.setAttribute( 'rel', 'canonical' ); 
      this.document.head.appendChild( canonicalLink ); 
    }
    canonicalLink.setAttribute( 'href', url );
  }
  goToSlide(index: number) {
    this.currentSlide.set(index);
    this.restartAutoplay();
  }

  onCarouselPointerDown(event: PointerEvent) {
    if (!event.isPrimary) return;

    this.pointerStartX = event.clientX;
    this.activePointerId = event.pointerId;
    this.stopAutoplay();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  onCarouselPointerUp(event: PointerEvent) {
    if (
      this.pointerStartX === null ||
      this.activePointerId !== event.pointerId
    ) return;

    const distance = event.clientX - this.pointerStartX;

    if (Math.abs(distance) >= this.swipeThreshold) {
      distance < 0 ? this.nextSlide() : this.previousSlide();
    }

    this.resetPointer();
    this.startAutoplay();
  }

  onCarouselPointerCancel() {
    this.resetPointer();
    this.startAutoplay();
  }

  private previousSlide() {
    this.currentSlide.update((index) =>
      index === 0 ? this.slides().length - 1 : index - 1
    );
  }

  private nextSlide() {
    this.currentSlide.update((index) =>
      index === this.slides().length - 1 ? 0 : index + 1
    );
  }

  private startAutoplay() {
    if (this.slides().length > 1) {
      this.autoplayId = setInterval(() => this.nextSlide(), 3500);
    }
  }

  private stopAutoplay() {
    if (this.autoplayId) {
      clearInterval(this.autoplayId);
      this.autoplayId = undefined;
    }
  }

  private restartAutoplay() {
    this.stopAutoplay();
    this.startAutoplay();
  }

  private resetPointer() {
    this.pointerStartX = null;
    this.activePointerId = null;
  }
}
