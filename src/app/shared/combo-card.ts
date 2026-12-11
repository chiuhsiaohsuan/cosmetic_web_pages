import { Component, Injector, computed, inject, input, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { firstValueFrom, forkJoin } from 'rxjs';
import { CatalogApi } from '../catalog/catalog-api';
import { SkuCartStore } from '../catalog/sku-cart';
import { ComboOffer, comboHeadline, comboRange, comboSetText } from './promotion-combos';

/**
 * One 優惠組合 on the storefront: a 組合價 set (with 「整組加入購物車」) or a 搭配優惠 (任選 N 件). Display only:
 * checkout applies the combo on the server when the cart holds it.
 */
@Component({
  selector: 'app-combo-card',
  imports: [DecimalPipe, DatePipe, RouterLink],
  template: `
    @let c = combo();
    <article class="combo" [class.bundle]="c.kind === 'bundle'">
      <header>
        <span class="kind">{{ c.kind === 'bundle' ? '組合價' : '搭配優惠' }}@if (c.membersOnly) {・會員限定}</span>
        <h3>{{ c.name }}</h3>
        <p class="headline">{{ headline() }}</p>
      </header>
      @if (c.kind === 'bundle') {
        <div class="pics" aria-hidden="true">
          @for (i of c.items; track i.skuId; let last = $last) {
            <a class="pic" [routerLink]="['/products/family', i.familyId]" tabindex="-1"><img [src]="image(i.imageUrl)" alt="" loading="lazy" decoding="async" />@if (i.quantity > 1) {<span class="times">×{{ i.quantity }}</span>}</a>
            @if (!last) { <span class="plus">＋</span> }
          }
        </div>
        <ul class="items">
          @for (i of c.items; track i.skuId) {
            <li>
              <a [routerLink]="['/products/family', i.familyId]">{{ i.familyName }}</a>@if (i.label) {<small>{{ i.label }}</small>}
              <span class="qty">× {{ i.quantity }}</span>
            </li>
          }
        </ul>
        <p class="price">
          <s>原價 NT$ {{ c.regularTotal | number: '1.0-0' }}</s>
          <strong>NT$ {{ c.setPrice | number: '1.0-0' }}</strong>
          <span class="save">省 NT$ {{ +c.regularTotal! - +c.setPrice! | number: '1.0-0' }}</span>
        </p>
        @if (memberBetter()) { <p class="note">會員價合計已低於組合價，結帳時以較低的會員價計算。</p> }
        <div class="actions">
          <button type="button" class="add" (click)="addSet()" [disabled]="adding() || cart.busy() || cart.loading()">{{ adding() || (done() && cart.busy()) ? '加入中…' : '整組加入購物車' }}</button>
          <a routerLink="/cart">前往購物車</a>
        </div>
        @if (done() && !cart.busy()) {
          @if (cart.error()) { <p class="err" role="alert">{{ cart.error() }}</p> }
          @else { <p class="ok" role="status">已將整組加入購物車，結帳時自動以組合價計算。</p> }
        }
        @if (failure()) { <p class="err" role="alert">{{ failure() }}</p> }
      } @else {
        <p class="range">適用：{{ range() }}</p>
        @if (familyLinks().length) {
          <p class="links">@for (t of familyLinks(); track t.id) {<a [routerLink]="['/products/family', t.id]">{{ t.name }}</a>}</p>
        }
        <p class="note">把符合的商品放進購物車，{{ setText() }}自動成一組折抵（特價中的商品不計入）。</p>
        <div class="actions"><a class="add" [routerLink]="['/offers', c.id]">挑選商品</a></div>
      }
      <footer>活動至 {{ c.endsAt | date: 'yyyy/M/d HH:mm' : '+0800' }}</footer>
    </article>
  `,
  styles: `
    :host { display: block; }
    .combo { display: grid; gap: 10px; height: 100%; box-sizing: border-box; padding: 20px 22px; border: 1px solid var(--promo-gold-line, #e4d3a6); border-radius: 14px; background: #fffdf8; }
    header { display: grid; gap: 4px; }
    .kind { justify-self: start; padding: 2px 10px; border-radius: 999px; background: var(--promo-gold-soft, #f8efd9); color: var(--promo-gold-ink, #6b5213); font-size: 12px; letter-spacing: .08em; }
    h3 { margin: 4px 0 0; font-size: 18px; color: var(--color-ink, #22302a); }
    .headline { margin: 0; color: var(--color-brand-strong, #2f5a3c); font-weight: 700; font-size: 16px; }
    .pics { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 0; }
    .pic { position: relative; display: block; width: 84px; height: 84px; border-radius: 10px; overflow: hidden; background: #f3efe6; border: 1px solid #efe6d0; }
    .pic img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .pic .times { position: absolute; right: 4px; bottom: 4px; padding: 0 6px; border-radius: 999px; background: rgba(34,48,42,.78); color: #fff; font-size: 11px; line-height: 18px; }
    .plus { color: #b39a5e; font-size: 16px; }
    .items { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .items li { display: flex; align-items: baseline; gap: 8px; padding-bottom: 6px; border-bottom: 1px dashed #eadfc4; }
    .items a { color: inherit; text-decoration: none; font-weight: 600; }
    .items a:hover { text-decoration: underline; }
    .items small { color: #6f7a6b; }
    .items .qty { margin-left: auto; color: #4a5547; white-space: nowrap; }
    .price { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; margin: 4px 0 0; }
    .price s { color: #8a8f86; font-size: 14px; }
    .price strong { font-size: 22px; color: var(--color-brand-strong, #2f5a3c); }
    .save { padding: 1px 8px; border-radius: 999px; background: var(--color-brand-strong, #2f5a3c); color: #fff; font-size: 12px; }
    .range, .links, .note, footer { margin: 0; font-size: 13px; color: #5f6b5c; line-height: 1.6; }
    .links { display: flex; flex-wrap: wrap; gap: 4px 12px; }
    .links a { color: var(--color-brand-strong, #2f5a3c); }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; margin-top: 4px; }
    .actions a:not(.add) { color: var(--color-brand-strong, #2f5a3c); font-size: 14px; }
    .add { display: inline-flex; align-items: center; justify-content: center; min-height: 42px; padding: 0 20px; border: 0; border-radius: 999px; background: var(--color-brand-strong, #2f5a3c); color: #fff; font-size: 15px; text-decoration: none; cursor: pointer; }
    .add:disabled { opacity: .55; cursor: default; }
    .ok { margin: 0; color: var(--color-brand-strong, #2f5a3c); font-size: 14px; }
    .err { margin: 0; color: #9e2f26; font-size: 14px; }
    footer { padding-top: 8px; border-top: 1px solid #f0e7d3; color: #8a8f86; font-size: 12px; }
  `,
})
export class ComboCard {
  readonly combo = input.required<ComboOffer>();
  readonly isMember = input(false);
  private readonly api = inject(CatalogApi);
  /** The product picture, or the placeholder. */
  image(value: string | null | undefined) { return this.api.image(value ?? null); }
  private readonly injector = inject(Injector);
  get cart() { return this.injector.get(SkuCartStore); }
  readonly adding = signal(false);
  readonly done = signal(false);
  readonly failure = signal('');
  readonly headline = computed(() => comboHeadline(this.combo()));
  readonly range = computed(() => comboRange(this.combo()));
  readonly setText = computed(() => comboSetText(this.combo()));
  /** 指定商品 targets link straight to the product. */
  readonly familyLinks = computed(() => (this.combo().targets ?? []).filter((t) => t.type === 'family'));
  /** A member whose member prices already add up to less than the set price pays the member prices. */
  readonly memberBetter = computed(() => {
    const c = this.combo();
    if (!this.isMember() || c.kind !== 'bundle') return false;
    const member = (c.items ?? []).reduce((n, i) => n + Number(i.memberPrice ?? i.regularPrice) * i.quantity, 0);
    return member <= Number(c.setPrice);
  });

  async addSet() {
    const c = this.combo();
    if (c.kind !== 'bundle' || this.adding()) return;
    this.adding.set(true); this.done.set(false); this.failure.set('');
    try {
      const ids = [...new Set(c.items!.map((i) => i.familyId))];
      const families = await firstValueFrom(forkJoin(ids.map((id) => this.api.family(id))));
      const parts = c.items!.map((i) => {
        const family = families.find((f) => f.familyId === i.familyId), sku = family?.skus.find((s) => s.skuId === i.skuId);
        return family && sku ? { family, sku, quantity: i.quantity } : null;
      });
      if (parts.some((p) => !p)) { this.failure.set('組合中有商品目前無法購買'); return; }
      const ok = this.cart.addSet(parts as NonNullable<(typeof parts)[number]>[]);
      if (ok) this.done.set(true);
      else this.failure.set(this.cart.error() || '目前無法加入購物車，請稍後再試');
    } catch {
      this.failure.set('組合商品資料載入失敗，請稍後再試');
    } finally {
      this.adding.set(false);
    }
  }
}
