import { Component, computed, inject, output, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { SkuCartStore } from '../catalog/sku-cart';
import { CatalogApi } from '../catalog/catalog-api';
import { MallCartStore } from '../points-mall/mall-cart';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { ServiceCartStore } from '../commerce/service-cart';
import { ConfirmRemove } from '../shared/confirm-remove';
import { toSignal } from '@angular/core/rxjs-interop';
import { PromotionAnnouncement, PromotionAnnouncementsApi, thresholdProgress } from '../shared/promotion-announcements';
import { CartService } from '../services/cart';
import { sumMoney } from '../shared/money';
import { FavoritesStore } from '../catalog/favorites';

type Kind = 'sku' | 'mall' | 'service';
interface Row { kind: Kind; id: string; name: string; label: string; image: string; price: string; link: unknown[]; familyId?: string | null }

/**
 * 迷你購物車 (2026-12-17): the panel under the header cart icon on a desktop pointer. Lists what is in the cart
 * (newest first), removes a line after the same confirmation as the cart page, and leads on to the cart or checkout.
 */
@Component({
  selector: 'app-mini-cart',
  imports: [RouterLink, ConfirmRemove],
  template: `<div class="mini-cart" role="region" aria-label="購物車內容">
    @if (rows().length) {
      <p class="title">購物車 <span>（{{ rows().length }} 項）</span></p>
      <ul>
        @for (r of rows(); track r.kind + r.id) {
          <li>
            <img [src]="r.image" [alt]="r.name" loading="lazy" decoding="async" />
            <div class="text">
              <a [routerLink]="r.link" (click)="leave.emit()">{{ r.name }}</a>
              @if (r.label) { <span class="label">{{ r.label }}</span> }
              <span class="price">{{ r.price }}</span>
            </div>
            <button type="button" class="drop" [attr.aria-label]="'移除 ' + r.name" title="移除" (click)="removing.set(r)" [disabled]="busy(r.kind)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l1 2h4v2H4V5h4l1-2Zm-3 6h12l-1 12H7L6 9Zm4 2v8h2v-8h-2Zm4 0v8h2v-8h-2Z"/></svg>
            </button>
          </li>
        }
      </ul>
      @if (progress(); as h) {
        <div class="threshold" role="status">
          @if (h.next) {
            <p>再買 <strong>NT$ {{ h.next.missingText }}</strong> 即享「{{ h.next.name }}」（{{ h.next.text }}）</p>
            <div class="bar" role="progressbar" aria-label="滿額優惠進度" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="h.next.percent"><span [style.width.%]="h.next.percent"></span></div>
          } @else if (h.reached) {
            <p>已達「{{ h.reached.name }}」（{{ h.reached.text }}），結帳時自動折抵。</p>
          }
        </div>
      }
      <div class="actions">
        <a class="secondary" routerLink="/cart" (click)="leave.emit()">查看購物車</a>
        <a class="primary" [routerLink]="checkoutUrl()" (click)="leave.emit()">結帳</a>
      </div>
    } @else {
      <p class="empty">購物車尚無商品</p>
    }
  </div>
  <app-confirm-remove [name]="removing()?.name ?? null" [canFavorite]="canFavorite()" (favorite)="moveToFavorites()" (confirmed)="confirm()" (cancelled)="removing.set(null); settled.emit()" />`,
  styles: `
    :host { position: absolute; top: 100%; right: 0; z-index: 30; padding-top: 6px; }
    .mini-cart { width: 340px; max-width: calc(100vw - 24px); padding: 14px 16px 16px; border: 1px solid #e3e6df; border-radius: 10px; background: #fff; box-shadow: 0 10px 30px rgba(0,0,0,.12); color: #3f463f; text-align: left; }
    .title { margin: 0 0 8px; font-size: 14px; font-weight: 600; }
    .title span { font-weight: 400; color: #6d7a70; }
    ul { list-style: none; margin: 0; padding: 0; max-height: 320px; overflow-y: auto; }
    li { display: grid; grid-template-columns: 56px minmax(0, 1fr) 36px; gap: 12px; align-items: center; padding: 10px 0; border-bottom: 1px solid #eceee8; }
    img { width: 56px; height: 56px; object-fit: contain; background: #f3f5ef; border-radius: 6px; }
    .text { display: grid; gap: 2px; min-width: 0; font-size: 13px; line-height: 1.5; }
    .text a { color: inherit; text-decoration: none; font-weight: 600; overflow-wrap: anywhere; }
    .text a:hover { text-decoration: underline; }
    .label { color: #6d7a70; font-size: 12px; }
    .price { color: #34563f; }
    .drop { width: 36px; height: 36px; padding: 0; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: #6d7a70; cursor: pointer; }
    .drop svg { width: 20px; height: 20px; fill: currentColor; }
    .drop:hover:not(:disabled) { background: #eff3eb; color: #2f3a31; }
    .drop:disabled { opacity: .5; cursor: not-allowed; }
    .threshold { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #f6f1e4; font-size: 13px; line-height: 1.6; }
    .threshold p { margin: 0; }
    .bar { height: 6px; margin-top: 8px; border-radius: 999px; background: #e6dcc4; overflow: hidden; }
    .bar span { display: block; height: 100%; border-radius: inherit; background: #b08a3e; transition: width .3s; }
    .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 14px; }
    .actions a { display: flex; align-items: center; justify-content: center; min-height: 42px; border-radius: 7px; font-size: 14px; text-decoration: none; }
    .secondary { border: 1px solid #ced8ca; color: inherit; }
    .secondary:hover { background: #eff3eb; }
    .primary { background: #34563f; color: #fff; }
    .primary:hover { background: #254431; }
    .empty { margin: 4px 0; font-size: 14px; color: #6d7a70; text-align: center; }
    a:focus-visible, button:focus-visible { outline: 2px solid #456a4f; outline-offset: 2px; }
  `,
})
export class MiniCart {
  readonly leave = output<void>();
  readonly settled = output<void>();
  private readonly store = inject(SkuCartStore);
  private readonly api = inject(CatalogApi);
  private readonly mall = inject(MallCartStore);
  private readonly mallApi = inject(PointsMallCheckoutApi);
  private readonly services = inject(ServiceCartStore);
  private readonly money = new DecimalPipe('en-US');
  readonly removing = signal<Row | null>(null);

  constructor() { this.mall.sync(); }

  readonly rows = computed<Row[]>(() => {
    const nt = (v: string | number | null) => (v === null ? '' : 'NT$ ' + this.money.transform(v, '1.0-0'));
    const goods = this.store.lines().map((l): Row => ({
      kind: 'sku', id: l.skuId, name: l.name, label: l.label, image: this.api.image(l.imageUrl), link: ['/product', l.skuId], familyId: l.familyId,
      price: l.unitPrice === null ? '' : `${nt(l.unitPrice)} × ${l.quantity}`,
    }));
    const mall = this.mall.items().map((m): Row => ({
      kind: 'mall', id: m.skuId, name: m.name, label: m.label && m.label !== '標準' ? m.label : '', image: this.mallApi.publicImage(m.imageId),
      link: ['/points-mall/item', m.skuId], price: `${this.money.transform(m.pointsEach)} 點 × ${m.quantity}`,
    }));
    const treatments = this.services.items().map((t): Row => ({
      kind: 'service', id: t.serviceId, name: t.name, label: '療程', image: this.api.image(t.imageUrl),
      link: ['/services', t.serviceId], price: nt(t.memberPrice ?? t.price),
    }));
    // Newest first: each store appends what is added.
    return [...goods.reverse(), ...mall.reverse(), ...treatments.reverse()];
  });
  private readonly announcements = toSignal(inject(PromotionAnnouncementsApi).items$, { initialValue: [] as PromotionAnnouncement[] });
  private readonly member = inject(CartService).isMember;
  private readonly tier = inject(CartService).memberTier;
  /** 滿額優惠 progress for the goods in the cart (as on the cart page; checkout decides). */
  readonly progress = computed(() => {
    const lines = this.store.lines();
    if (!lines.length) return null;
    const goods = Number(sumMoney(lines.map((l) => l.subtotal ?? '0.00')));
    const h = thresholdProgress(this.announcements(), goods, this.member(), this.tier());
    if (!h) return null;
    return { reached: h.reached, next: h.next ? { ...h.next, missingText: this.money.transform(h.next.missing, '1.0-0'), percent: Math.round(h.next.ratio * 100) } : null };
  });
  /** Goods (or points items) go to the checkout form; treatments alone are checked out on the cart page. */
  readonly checkoutUrl = computed(() => (this.store.lines().length || this.mall.items().length ? '/checkout' : '/cart'));

  busy(kind: Kind) { return kind === 'sku' && this.store.busy(); }
  confirm() {
    const r = this.removing();
    this.removing.set(null);
    if (r?.kind === 'sku') this.store.set(r.id, 0);
    else if (r?.kind === 'mall') this.mall.set(r.id, 0);
    else if (r) this.services.remove(r.id);
    this.settled.emit();
  }
  private readonly favorites = inject(FavoritesStore);
  canFavorite() { const r = this.removing(); return !!r && r.kind === 'sku' && !!r.familyId && this.favorites.member(); }
  async moveToFavorites() {
    const r = this.removing();
    this.removing.set(null);
    if (r?.familyId && (await this.favorites.set(r.familyId, true))) this.store.set(r.id, 0);
    this.settled.emit();
  }
  /** The header keeps the panel open while the confirmation is up. */
  isConfirming() { return this.removing() !== null; }
}
