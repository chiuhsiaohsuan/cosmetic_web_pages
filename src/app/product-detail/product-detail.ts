import { multiplyMoney } from '../shared/money';
import { Component, OnInit, signal, Inject, computed, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { switchMap, of, forkJoin, catchError, combineLatest, BehaviorSubject } from 'rxjs';
import { SKU_DEMO_PORT } from '../shared/sku-demo-port';
import { SkuDemoScenarios } from '../shared/sku-demo-scenarios';
import { reliablePrice, stockQuantity } from '../shared/catalog-price';
import { matchingVariants } from '../shared/product-variants';
import { parseProductLayout, legacyProductLayout } from '../shared/product-content';
import { ActivatedRoute, Router } from '@angular/router';
import { ProductService } from '../services/product';
import { CartService } from '../services/cart';
import { AuthService } from '../services/auth';
import { Location, DecimalPipe } from '@angular/common';
import { Title, Meta } from '@angular/platform-browser';
import { DOCUMENT } from '@angular/common';
import { environment } from '../../enviroments/enviroment';
import { ProductPrice } from '../shared/product-price';

@Component({
  selector: 'app-product-detail',
  imports: [ProductPrice,DecimalPipe,SkuDemoScenarios],
  templateUrl: './product-detail.html',
  styleUrl: './product-detail.css',
})
export class ProductDetail implements OnInit {
  skuDemo=inject(SKU_DEMO_PORT);routeId=signal(0);private refresh=new BehaviorSubject(0);
  retry(){this.refresh.next(this.refresh.value+1);}
  demoChanged(){this.loading.set(true);if(this.routeId()===902)this.router.navigate(['/product',901]);else this.retry();}
  validPrice(p:any){return reliablePrice(p);}
  stockText(p:any){const n=stockQuantity(p);return n===null?'庫存待確認':n===0?'缺貨・不可購買':'庫存 '+n+' 件';}
  maxQuantity=computed(()=>stockQuantity(this.product())??0);
  canPurchase=computed(()=>!this.loading()&&!!this.product()&&this.validPrice(this.product())&&!this.product().demo_sale_blocked&&(!this.product().status||this.product().status==='active')&&this.quantity()>0&&this.quantity()<=this.maxQuantity());
  unitPrice=computed(()=>this.product()?this.cartService.unitPrice(this.product()):0);
  subtotal=computed(()=>Number(multiplyMoney(this.unitPrice(),this.quantity())));
  imageFailed(event:Event){const img=event.target as HTMLImageElement;if(img.dataset['fallback'])return;img.dataset['fallback']='true';img.src='/catalog-placeholder.svg';}
  private destroy=inject(DestroyRef);
  private router=inject(Router);
  variants=signal<any[]>([]);
  loading=signal(false);
  loadError=signal('');
  selectVariant(id:any){if(String(id)!==String(this.product()?.id))this.router.navigate(['/product',id]);}
  product = signal<any>(null);
  content = computed(() => {
    const p = this.product();
    if (!p) return null;
    return p.content_layout == null ? legacyProductLayout(p) : parseProductLayout(p.content_layout);
  });
  contentSections = computed(() => this.content()?.sections.filter((s) => s.body.trim()) || []);
  quantity = signal(1);
  detailImages = signal<any[]>([]);
  environment = environment;
  activeTab = signal('feature');

  constructor(
    private route: ActivatedRoute,
    public productService: ProductService,
    public cartService: CartService,
    private authService: AuthService,
    private location: Location,
    private title: Title,
    private meta: Meta,
    @Inject(DOCUMENT) private document: Document,
  ) {}

  changeTab(tab: string) {
    this.activeTab.set(tab);
  }
  goBack() {
    this.location.back();
  }
  addCart() {
    if(!this.canPurchase())return;
    const item = {
      ...this.product(),

      quantity: this.quantity(),
    };

    this.cartService.addToCart(item);
  }
  increase() {
    this.quantity.update((q) => Math.max(1,Math.min(q+1,this.maxQuantity())));
  }
  decrease() {
    this.quantity.update((q) => {
      if (q > 1) {
        return q - 1;
      }

      return q;
    });
  }

  ngOnInit() {
    combineLatest([this.route.params,this.refresh]).pipe(switchMap(([params])=>{
      this.loading.set(true);this.product.set(null);this.variants.set([]);this.detailImages.set([]);this.quantity.set(1);this.loadError.set('');
      const id = Number(params['id']);
      this.routeId.set(id);
      if (!Number.isInteger(id) || id <= 0) {
        return of(null);
      }
      return this.productService.getProductById(id).pipe(switchMap(data=>data?forkJoin({
        data:of(data),images:this.productService.getDetailImages(data.id).pipe(catchError(()=>of([]))),
        variants:data.variant_group?this.productService.getProducts():of([]),
      }):of(null)),catchError(()=>of(null)));
    }),takeUntilDestroyed(this.destroy)).subscribe(result=>{
      this.loading.set(false);
      if(!result||!this.validPrice(result.data)){this.loadError.set('商品暫時無法載入，請返回列表重新選擇。');this.setDefaultSeo();return;}
      this.product.set(result.data);this.detailImages.set(result.images);this.variants.set(matchingVariants(result.data,result.variants));
      this.activeTab.set('feature');this.setProductSeo(result.data,result.data.id);
    });
  }
  private setProductSeo(product: any, id: number): void {
    const productName = this.getProductName(product);
    const description = this.createDescription(product, productName);
    const canonicalUrl = `https://chengyi-group.com.tw/product/${id}`;
    this.title.setTitle(`${productName}｜承檍`);
    this.meta.updateTag({ name: 'description', content: description });
    this.meta.updateTag({ property: 'og:title', content: `${productName}｜承檍` });
    this.meta.updateTag({ property: 'og:description', content: description });
    this.meta.updateTag({ property: 'og:url', content: canonicalUrl });
    this.meta.updateTag({ property: 'og:type', content: 'product' });
    this.setCanonical(canonicalUrl);
  }
  private getProductName(product: any): string {
    return product.name || product.productName || product.product_name || '美容保養產品';
  }
  private setDefaultSeo(): void {
    const title = '美容保養產品｜承檍';
    const description = '探索承檍美容保養產品，了解產品特色、使用方式與肌膚管理資訊。';
    this.title.setTitle(title);
    this.meta.updateTag({ name: 'description', content: description });
    this.meta.updateTag({ property: 'og:title', content: title });
    this.meta.updateTag({ property: 'og:description', content: description });
    this.meta.updateTag({ property: 'og:type', content: 'product' });
    this.setCanonical('https://chengyi-group.com.tw/product');
  }
  private createDescription(product: any, productName: string): string {
    const rawDescription =
      product.description || product.productDescription || product.product_description || '';
    const description = String(rawDescription)
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (description) {
      return description.slice(0, 160);
    }
    return `了解 ${productName} 的商品資訊、產品特色與使用方式，探索適合你的美容保養產品。`;
  }
  private setCanonical(url: string): void {
    let canonicalLink = this.document.querySelector(
      'link[rel="canonical"]',
    ) as HTMLLinkElement | null;
    if (!canonicalLink) {
      canonicalLink = this.document.createElement('link');
      canonicalLink.setAttribute('rel', 'canonical');
      this.document.head.appendChild(canonicalLink);
    }
    canonicalLink.setAttribute('href', url);
  }
}
