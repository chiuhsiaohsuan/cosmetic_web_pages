import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PointsMallCheckoutApi, PublicMallItem } from '../services/points-mall-checkout';
import { PointsService } from '../services/points';
import { AuthService } from '../services/auth';
import { ProductContent } from '../shared/product-content-v2';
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
      <div class="state" role="alert"><p>{{ error() }}</p><button type="button" (click)="load()">重新載入</button></div>
    } @else if (!items().length) {
      <p class="state">兌換商品準備中，敬請期待。</p>
    } @else {
      <div class="grid">
        @for (i of items(); track i.skuId) {
          <a class="card" [routerLink]="['/points-mall/item', i.skuId]">
            <span class="image"><img [src]="api.publicImage(i.imageId)" [alt]="i.name" loading="lazy" (error)="fallback($event)" />
              @if (i.stock === 0) { <span class="sold-out">已兌換完畢</span> }</span>
            <span class="info">
              <span class="name">{{ i.name }}</span>
              @if (i.label && i.label !== '標準') { <span class="label">{{ i.label }}</span> }
              <span class="points"><strong>{{ i.pointsEach | number }}</strong> 點</span>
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
  imports: [RouterLink, DecimalPipe, ProductContent],
  styleUrl: './mall-public.css',
  template: `
  <section class="mall item-page">
    <nav class="crumbs" aria-label="麵包屑"><a routerLink="/points-mall">點數商城</a><span aria-hidden="true">/</span><span>{{ item()?.name || '商品' }}</span></nav>
    @if (loading()) {
      <p class="state" role="status">正在載入…</p>
    } @else if (!item()) {
      <div class="state" role="alert"><p>{{ error() }}</p><a routerLink="/points-mall">回點數商城</a></div>
    } @else {
      @let i = item()!;
      <div class="detail">
        <div class="detail-image"><img [src]="api.publicImage(i.imageId)" [alt]="i.name" (error)="fallback($event)" /></div>
        <div class="detail-info">
          <h1>{{ i.name }}</h1>
          @if (i.label && i.label !== '標準') { <p class="label">規格：{{ i.label }}</p> }
          <p class="points big"><strong>{{ i.pointsEach | number }}</strong> 點</p>
          <ul class="facts">
            <li>{{ i.stock > 0 ? '尚可兌換 ' + i.stock + ' 件' : '已兌換完畢' }}</li>
            <li>每筆最多兌換 {{ i.perOrderLimit }} 件</li>
            @if (i.endsAt) { <li>兌換期限至 {{ deadline(i.endsAt) }}</li> }
          </ul>
          @if (available() !== null) {
            <p class="balance">您目前可用 <strong>{{ available() | number }}</strong> 點
              @if (available()! < i.pointsEach) { <span class="short">（點數不足）</span> }</p>
          }
          <div class="actions">
            @if (i.stock === 0) {
              <button type="button" disabled>已兌換完畢</button>
            } @else if (!signedIn) {
              <a class="primary" routerLink="/login" [queryParams]="{ returnUrl: '/points-mall/item/' + i.skuId }">登入會員後兌換</a>
            } @else {
              <span class="qty" aria-label="兌換數量"><button type="button" class="step" (click)="qty.set(qty() - 1)" [disabled]="qty() <= 1" aria-label="減少">−</button><span>{{ qty() }}</span><button type="button" class="step" (click)="qty.set(qty() + 1)" [disabled]="qty() >= maxQty(i)" aria-label="增加">＋</button></span>
              <button type="button" (click)="addToCart(i)">加入購物車</button>
              <a class="secondary" [routerLink]="['/points-mall', i.skuId, 'confirm']">立即兌換</a>
            }
            <a class="secondary" routerLink="/points-mall">繼續逛逛</a>
          </div>
          @if (added()) { <p class="added" role="status">已加入購物車。<a routerLink="/cart">前往購物車</a></p> }
          <p class="note">可與一般商品一起結帳、合併寄送，只收一次運費；單獨兌換時運費依配送方式計算。</p>
          @if (i.contentLayout && i.description) { <p class="lead">{{ i.description }}</p> }
          @if (!i.contentLayout && i.description) { <div class="description"><h2>商品介紹</h2><p>{{ i.description }}</p></div> }
        </div>
      </div>
      @if (i.contentLayout) { <app-product-content [layout]="i.contentLayout" [name]="i.name" /> }
    }
  </section>`,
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
  private readonly cart = inject(MallCartStore);
  readonly qty = signal(1);
  readonly added = signal(false);
  maxQty(i: PublicMallItem) { return Math.max(1, Math.min(i.perOrderLimit, i.stock)); }
  addToCart(i: PublicMallItem) { if (this.cart.add(i, this.qty())) this.added.set(true); }
  constructor() {
    const id = inject(ActivatedRoute).snapshot.paramMap.get('skuId') || '';
    this.api.publicItem(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (i) => { this.item.set(i); this.loading.set(false); },
      error: (e) => { this.error.set(e?.status === 404 ? '這個商品目前無法兌換。' : '商品暫時無法載入，請稍後再試。'); this.loading.set(false); },
    });
  }
  deadline(iso: string) { const d = new Date(Date.parse(iso) + 8 * 3600000); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`; }
  fallback(event: Event) { const img = event.target as HTMLImageElement; if (!img.dataset['fallback']) { img.dataset['fallback'] = '1'; img.src = '/catalog-placeholder.svg'; } }
}
