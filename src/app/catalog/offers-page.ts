import { Component, Injector, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { CartService } from '../services/cart';
import { ComboCard } from '../shared/combo-card';
import { PromotionCombosApi } from '../shared/promotion-combos';
import { SkuCartStore } from './sku-cart';
import { pageMeta } from '../shared/page-meta';
import { ShareButtons } from '../shared/share-buttons';

/** 優惠組合: every running 組合價 and 搭配優惠 (行銷活動 phase 5). */
@Component({
  selector: 'app-offers-page',
  imports: [ComboCard, RouterLink, ShareButtons],
  template: `
    <section class="offers">
      <header>
        <p class="eyebrow">SPECIAL SETS</p>
        <h1>優惠組合</h1>
        <p class="lead">精選組合與任選優惠。商品放進購物車後，結帳時自動以優惠價計算，可與滿額優惠同時享有。</p>
        <app-share-buttons class="center" path="offers" />
      </header>
      @if (combos() === null) {
        <p class="state" role="status">正在載入優惠…</p>
      } @else if (!combos()!.length) {
        <p class="state">目前沒有進行中的優惠組合。<a routerLink="/products">逛逛全部商品 →</a></p>
      } @else {
        @if (bundles().length) {
          <h2>組合價</h2>
          <div class="grid">@for (c of bundles(); track c.id) { <app-combo-card [combo]="c" [isMember]="isMember()" /> }</div>
        }
        @if (mixes().length) {
          <h2>搭配優惠</h2>
          <div class="grid">@for (c of mixes(); track c.id) { <app-combo-card [combo]="c" [isMember]="isMember()" /> }</div>
        }
      }
    </section>
  `,
  styles: `
    .offers { box-sizing: border-box; width: min(1200px, 100%); margin: 0 auto; padding: 48px 24px 72px; }
    header { display: grid; gap: 6px; margin-bottom: 28px; text-align: center; }
    .eyebrow { margin: 0; color: var(--promo-gold-ink, #6b5213); font-size: 12px; letter-spacing: .3em; }
    h1 { margin: 0; font-size: 30px; color: var(--color-ink, #22302a); }
    .lead { margin: 0 auto; max-width: 640px; color: #5f6b5c; line-height: 1.8; }
    h2 { margin: 32px 0 14px; padding-bottom: 8px; border-bottom: 1px solid #e6e1d4; font-size: 18px; color: var(--color-ink, #22302a); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 20px; }
    .state { padding: 40px 0; text-align: center; color: #5f6b5c; }
    .state a { margin-left: 6px; color: var(--color-brand-strong, #2f5a3c); }
    @media (max-width: 600px) { .offers { padding: 32px 16px 56px; } .grid { grid-template-columns: 1fr; } h1 { font-size: 24px; } }
  `,
})
export class OffersPage {
  private readonly api = inject(PromotionCombosApi);
  readonly isMember = inject(CartService).isMember;
  private readonly injector = inject(Injector);
  readonly combos = toSignal(this.api.all$.pipe(map((x) => x)), { initialValue: null });
  /** The cart reads its settings once per page, like the product page (「整組加入購物車」 needs them). */
  ngOnInit() { this.injector.get(SkuCartStore).init(); }
  readonly bundles = computed(() => (this.combos() ?? []).filter((c) => c.kind === 'bundle'));
  readonly mixes = computed(() => (this.combos() ?? []).filter((c) => c.kind === 'mix_match'));
  private readonly setMeta = pageMeta();
  constructor() {
    // 頁面標題與分享描述: the running combos by name (the first three), else the general line.
    effect(() => {
      const names = (this.combos() ?? []).map((c) => c.name);
      const lead = names.length ? `目前優惠：${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}。` : '';
      this.setMeta({ title: '優惠組合', path: '/offers', description: lead + '組合價整組加入購物車，任選優惠湊滿件數，結帳時自動折抵。' });
    });
  }
}
