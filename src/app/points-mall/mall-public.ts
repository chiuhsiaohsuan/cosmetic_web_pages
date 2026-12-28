import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PointsMallCheckoutApi, PublicMallItem } from '../services/points-mall-checkout';
import { PointsService } from '../services/points';
import { AuthService } from '../services/auth';
import { ProductContent, ProductFacts } from '../shared/product-content-v2';
import { MallCartStore } from './mall-cart';

/** Signed-in member's available points, or null for guests / when unavailable. */
function memberPoints(points: PointsService, auth: AuthService, destroy: DestroyRef) {
  const available = signal<number | null>(null);
  if (auth.getUser()?.role === 'member')
    points.summary().pipe(takeUntilDestroyed(destroy)).subscribe({ next: (s) => available.set(s.available), error: () => available.set(null) });
  return available;
}

/** Points mall list: anyone can browse; redeeming needs a member account. */
@Component({
  selector: 'app-mall-catalog',
  imports: [RouterLink, DecimalPipe],
  styleUrl: './mall-public.css',
  template: `
  <section class="mall">
    <header class="mall-heading">
      <p class="eyebrow">POINTS MALL</p>
      <h1>點數商城</h1>
      <p class="heading-note">購物累積的點數，可以兌換喜歡的好物。</p>
      @if (available() !== null) {
        <p class="balance">您目前可用 <strong>{{ available() | number }}</strong> 點 · <a routerLink="/member/points">點數明細</a></p>
      } @else if (!signedIn) {
        <p class="balance"><a routerLink="/login" [queryParams]="{ returnUrl: '/points-mall' }">登入會員</a>即可查看點數並兌換</p>
      }
    </header>
    @if (loading()) {
      <p class="state" role="status">正在載入商品…</p>
    } @else if (error()) {
      <div class="state" role="alert"><p>{{ error() }}</p><button type="button" (click)="load()" class="refresh-btn" aria-label="重新載入" title="重新載入">↻</button></div>
    } @else if (!items().length) {
      <p class="state">兌換商品準備中，敬請期待。</p>
    } @else {
      <div class="grid sf-grid mall-grid">
        @for (i of items(); track i.skuId) {
          <a class="card sf-card" [class.is-sold-out]="i.stock === 0" [routerLink]="['/points-mall/item', i.skuId]">
            <span class="image sf-card-image"><img [src]="api.publicImage(i.imageId)" [alt]="i.name" loading="lazy" draggable="false" (error)="fallback($event)" />
              @if (i.stock === 0) { <span class="sold-out">已兌換完畢</span> }
              <span class="card-cta" aria-hidden="true">查看商品</span></span>
            <span class="info sf-card-body">
              <span class="name sf-card-name">{{ i.name }}</span>
              @if (i.minTier === 'blue' || i.minTier === 'red') { <span class="tier-limit" [attr.data-tier]="i.minTier">{{ i.minTier === 'blue' ? '藍鑽以上會員' : '紅鑽會員' }}限定</span> }
              @if (i.label && i.label !== '標準') { <span class="label sf-card-meta">{{ i.label }}</span> }
              <span class="points sf-card-price"><strong>{{ i.pointsEach | number }} 點</strong></span>
            </span>
          </a>
        }
      </div>
      @if (nextBefore()) { <div class="more"><button type="button" (click)="load(nextBefore())">載入更多</button></div> }
    }
  </section>`,
})
export class MallCatalog {
  readonly api = inject(PointsMallCheckoutApi);
  private readonly destroy = inject(DestroyRef);
  private readonly auth = inject(AuthService);
  readonly signedIn = !!this.auth.getUser();
  readonly available = memberPoints(inject(PointsService), this.auth, this.destroy);
  readonly items = signal<PublicMallItem[]>([]);
  readonly nextBefore = signal<string | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  constructor() { this.load(); }
  load(before: string | null = null) {
    if (!before) this.loading.set(true);
    this.error.set('');
    this.api.publicCatalog(before).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (r) => { this.items.update((list) => (before ? [...list, ...r.data] : r.data)); this.nextBefore.set(r.nextBefore); this.loading.set(false); },
      error: () => { this.error.set('商城暫時無法載入，請稍後再試。'); this.loading.set(false); },
    });
  }
  fallback(event: Event) { const img = event.target as HTMLImageElement; if (!img.dataset['fallback']) { img.dataset['fallback'] = '1'; img.src = '/catalog-placeholder.svg'; } }
}

/** One mall item: image, description, points and how to redeem it. */
@Component({
  selector: 'app-mall-item',
  imports: [RouterLink, DecimalPipe, ProductContent, ProductFacts],
  styleUrl: './mall-public.css',
  template: `
  <div class="sf-detail">
    <nav class="sf-crumbs" aria-label="麵包屑"><a routerLink="/points-mall">點數商城</a><span aria-hidden="true">/</span><span aria-current="page">{{ item()?.name || '商品' }}</span></nav>
    @if (loading()) {
      <p class="sf-state" role="status">正在載入…</p>
    } @else if (!item()) {
      <div class="sf-state" role="alert"><p>{{ error() }}</p><a routerLink="/points-mall">回點數商城</a></div>
    } @else {
      @let i = item()!;
      <div class="sf-main">
        <figure class="sf-media"><img [src]="api.publicImage(i.imageId)" [alt]="i.name" loading="lazy" decoding="async" (error)="fallback($event)" /></figure>
        <div class="sf-info">
          <p class="sf-eyebrow">點數商城・會員兌換</p>
          <h1 class="sf-title">{{ i.name }}</h1>
          @if (i.minTier === 'blue' || i.minTier === 'red') { <p class="tier-limit" [attr.data-tier]="i.minTier">限{{ i.minTier === 'blue' ? '藍鑽以上會員' : '紅鑽會員' }}兌換・<a routerLink="/member/tier">查看會員等級</a></p> }
          @if (i.description) { <p class="sf-lead">{{ i.description }}</p> }
          <app-product-facts [layout]="i.contentLayout" [extra]="facts(i)" />
          <div class="sf-price" aria-live="polite">
            <p class="sf-price-now">{{ i.pointsEach | number }}<small>點</small></p>
            @if (available() !== null) {
              @if (available()! < i.pointsEach * qty()) {
                <p class="sf-price-sub warn">點數不足：您目前可用 {{ available() | number }} 點，還差 {{ (i.pointsEach * qty() - available()!) | number }} 點</p>
              } @else {
                <p class="sf-price-sub">您目前可用 {{ available() | number }} 點・兌換後剩餘 {{ (available()! - i.pointsEach * qty()) | number }} 點</p>
              }
            }
          </div>
          <div class="sf-panel">
            @if (signedIn && i.stock > 0) {
              <div class="sf-qty-row">
                <span class="sf-label" id="mall-qty">數量</span>
                <div class="sf-qty" role="group" aria-labelledby="mall-qty"><button type="button" (click)="qty.set(qty() - 1)" [disabled]="qty() <= 1" aria-label="減少數量">−</button><span aria-live="polite">{{ qty() }}</span><button type="button" (click)="qty.set(qty() + 1)" [disabled]="qty() >= maxQty(i)" aria-label="增加數量">＋</button></div>
                <p class="sf-stock">尚可兌換 {{ i.stock }} 件・每筆最多 {{ i.perOrderLimit }} 件</p>
                <p class="sf-subtotal">合計 <strong>{{ (i.pointsEach * qty()) | number }} 點</strong></p>
              </div>
            } @else if (i.stock === 0) {
              <div class="sf-qty-row"><p class="sf-stock out">已兌換完畢</p></div>
            }
            <div class="sf-buy">
              @if (i.stock === 0) {
                <button type="button" class="sf-btn solid" disabled>已兌換完畢</button>
              } @else if (!signedIn) {
                <a class="sf-btn solid" routerLink="/login" [queryParams]="{ returnUrl: '/points-mall/item/' + i.skuId }">登入會員後兌換</a>
              } @else {
                <button type="button" class="sf-btn outline" (click)="addToCart(i)">加入購物車</button>
                <button type="button" class="sf-btn solid" (click)="redeemNow(i)">立即兌換</button>
                <a class="sf-cart" routerLink="/cart" aria-label="查看購物車" data-tip="查看購物車">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2l2.4 10.2a1.5 1.5 0 0 0 1.5 1.1h8.6a1.5 1.5 0 0 0 1.5-1.1L21 8H6.2" /><circle cx="9.5" cy="19.5" r="1.3" /><circle cx="17" cy="19.5" r="1.3" /></svg>
                  @if (cart.count()) { <span class="sf-cart-count">{{ cart.count() }}</span> }
                </a>
              }
            </div>
            @if (added()) { <p class="sf-note ok" role="status">已加入購物車。<a routerLink="/cart">前往購物車</a></p> }
            @if (cartError()) { <p class="sf-note" role="alert">{{ cartError() }}</p> }
          </div>
        </div>
      </div>
      @if (i.contentLayout) { <app-product-content class="sf-content" [layout]="i.contentLayout" [name]="i.name" [showAttributes]="false" /> }
    }
  </div>`,
})
export class MallItem {
  readonly api = inject(PointsMallCheckoutApi);
  private readonly destroy = inject(DestroyRef);
  private readonly auth = inject(AuthService);
  readonly signedIn = !!this.auth.getUser();
  readonly available = memberPoints(inject(PointsService), this.auth, this.destroy);
  readonly item = signal<PublicMallItem | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly cart = inject(MallCartStore);
  private readonly router = inject(Router);
  readonly qty = signal(1);
  readonly added = signal(false);
  readonly cartError = signal('');
  maxQty(i: PublicMallItem) { return Math.max(1, Math.min(i.perOrderLimit, i.stock)); }
  addToCart(i: PublicMallItem) {
    this.cartError.set('');
    if (this.cart.add(i, this.qty())) this.added.set(true);
    else this.cartError.set('點數兌換需使用會員帳號登入。');
  }
  /** 立即兌換: put the item in the cart and go straight to checkout (same place as every other order). */
  redeemNow(i: PublicMallItem) {
    this.cartError.set('');
    const inCart = this.cart.items().some((x) => x.skuId === i.skuId);
    if (inCart || this.cart.add(i, this.qty())) void this.router.navigate(['/checkout']);
    else this.cartError.set('點數兌換需使用會員帳號登入。');
  }
  constructor() {
    const id = inject(ActivatedRoute).snapshot.paramMap.get('skuId') || '';
    this.api.publicItem(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (i) => { this.item.set(i); this.loading.set(false); },
      error: (e) => { this.error.set(e?.status === 404 ? '這個商品目前無法兌換。' : '商品暫時無法載入，請稍後再試。'); this.loading.set(false); },
    });
  }
  /** Extra basic-info rows: 規格 and 兌換期限. */
  facts(i: PublicMallItem) {
    return [
      ...(i.label && i.label !== '標準' ? [{ label: '規格', value: i.label }] : []),
      ...(i.endsAt ? [{ label: '兌換期限', value: this.deadline(i.endsAt) + ' 止' }] : []),
    ];
  }
  deadline(iso: string) { const d = new Date(Date.parse(iso) + 8 * 3600000); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`; }
  fallback(event: Event) { const img = event.target as HTMLImageElement; if (!img.dataset['fallback']) { img.dataset['fallback'] = '1'; img.src = '/catalog-placeholder.svg'; } }
}
