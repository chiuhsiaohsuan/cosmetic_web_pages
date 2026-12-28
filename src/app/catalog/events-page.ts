import { Component, computed, effect, inject } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { CartService } from '../services/cart';
import { ComboCard } from '../shared/combo-card';
import { ComboOffer, PromotionCombosApi } from '../shared/promotion-combos';
import { PromotionEvent, PromotionEventsApi, eventHeadline } from '../shared/promotion-events';
import { StorefrontContentApi } from '../shared/storefront-content';
import { pageMeta } from '../shared/page-meta';
import { ShareButtons } from '../shared/share-buttons';

/** The page's name when the admin has not named one: the 選購指南 section showing 搭配優惠 (後台 › 前台展示) names it. */
export const EVENTS_TITLE = '活動專區';

/**
 * 活動專區: every running 打折 / 特價, 搭配優惠, 滿額優惠 and 點數贈點 on one page. 組合價 keep their own page (/offers), linked here
 * while one runs. Display only: checkout applies each promotion on the server.
 */
@Component({
  selector: 'app-events-page',
  imports: [ComboCard, DatePipe, NgTemplateOutlet, RouterLink, ShareButtons],
  template: `
    <section class="events">
      <header>
        <p class="eyebrow">EVENTS</p>
        <h1>{{ title() }}</h1>
        <p class="lead">目前進行中的優惠活動，符合條件時結帳自動套用。</p>
        <app-share-buttons class="center" path="events" />
      </header>
      @if (loading()) {
        <p class="state" role="status">正在載入活動…</p>
      } @else if (!prices().length && !mixes().length && !thresholds().length && !bonuses().length) {
        <p class="state">目前沒有進行中的活動。<a routerLink="/products">逛逛全部商品 →</a></p>
      } @else {
        @if (prices().length) {
          <h2>打折與特價</h2>
          <div class="grid">@for (e of prices(); track e.id) { <ng-container *ngTemplateOutlet="card; context: { $implicit: e }" /> }</div>
        }
        @if (mixes().length) {
          <h2>搭配優惠</h2>
          <div class="grid">@for (c of mixes(); track c.id) { <app-combo-card [combo]="c" [isMember]="isMember()" /> }</div>
        }
        @if (thresholds().length) {
          <h2>滿額優惠</h2>
          <div class="grid">@for (e of thresholds(); track e.id) { <ng-container *ngTemplateOutlet="card; context: { $implicit: e }" /> }</div>
        }
        @if (bonuses().length) {
          <h2>點數活動</h2>
          <div class="grid">@for (e of bonuses(); track e.id) { <ng-container *ngTemplateOutlet="card; context: { $implicit: e }" /> }</div>
        }
      }
      @if (hasBundles()) { <p class="more"><a routerLink="/offers">另有組合價優惠：看優惠組合 →</a></p> }
    </section>

    <ng-template #card let-e>
      <article class="event">
        <header>
          <span class="kind">{{ label(e) }}@if (e.tier === 'blue') {・藍鑽以上限定} @else if (e.tier === 'red') {・紅鑽限定} @else if (e.membersOnly) {・會員限定}</span>
          <h3>{{ e.name }}</h3>
          <p class="headline">{{ headline(e) }}</p>
        </header>
        @if (e.percent?.targets?.length) { <p class="note">適用：{{ rangeText(e) }}</p> }
        @if (e.sale) {
          <p class="links">@for (f of e.sale.families; track f.id) {<a [routerLink]="['/products/family', f.id]">{{ f.name }}</a>}@if (e.sale.count > e.sale.families.length) {<span>等 {{ e.sale.count }} 項</span>}</p>
        }
        @if (e.sideTitle || e.sideText) { <p class="note">@if (e.sideTitle) {<strong>{{ e.sideTitle }}</strong> }{{ e.sideText }}</p> }
        <p class="note">{{ note(e) }}</p>
        <div class="actions"><a class="go" [routerLink]="shopLink(e).path" [queryParams]="shopLink(e).query">去逛逛</a></div>
        <footer>活動至 {{ e.endsAt | date: 'yyyy/M/d HH:mm' : '+0800' }}</footer>
      </article>
    </ng-template>
  `,
  styles: `
    .events { box-sizing: border-box; width: min(1200px, 100%); margin: 0 auto; padding: 48px 24px 72px; }
    .events > header { display: grid; gap: 6px; margin-bottom: 12px; text-align: center; }
    .eyebrow { margin: 0; color: var(--promo-gold-ink, #6b5213); font-size: 12px; letter-spacing: .3em; }
    h1 { margin: 0; font-size: 30px; color: var(--color-ink, #22302a); }
    .lead { margin: 0 auto; max-width: 640px; color: #5f6b5c; line-height: 1.8; }
    h2 { margin: 32px 0 14px; padding-bottom: 8px; border-bottom: 1px solid #e6e1d4; font-size: 18px; color: var(--color-ink, #22302a); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 20px; }
    .state { padding: 40px 0; text-align: center; color: #5f6b5c; }
    .state a, .more a { margin-left: 6px; color: var(--color-brand-strong, #2f5a3c); }
    .more { margin: 32px 0 0; text-align: center; }
    .event { display: grid; gap: 10px; align-content: start; height: 100%; box-sizing: border-box; padding: 20px 22px; border: 1px solid var(--promo-gold-line, #e4d3a6); border-radius: 14px; background: #fffdf8; }
    .event header { display: grid; gap: 4px; }
    .kind { justify-self: start; padding: 2px 10px; border-radius: 999px; background: var(--promo-gold-soft, #f8efd9); color: var(--promo-gold-ink, #6b5213); font-size: 12px; letter-spacing: .08em; }
    h3 { margin: 4px 0 0; font-size: 18px; color: var(--color-ink, #22302a); }
    .headline { margin: 0; color: var(--color-brand-strong, #2f5a3c); font-weight: 700; font-size: 16px; }
    .note, .event footer { margin: 0; font-size: 13px; color: #5f6b5c; line-height: 1.6; }
    .links { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 0; font-size: 13px; }
    .links a { color: var(--color-brand-strong, #2f5a3c); }
    .links span { color: #5f6b5c; }
    .go { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: 0 20px; border-radius: 999px; background: var(--color-brand-strong, #2f5a3c); color: #fff; font-size: 15px; text-decoration: none; }
    .note strong { margin-right: 6px; color: var(--color-ink, #22302a); }
    .event footer { margin-top: auto; padding-top: 8px; border-top: 1px solid #f0e7d3; color: #8a8f86; font-size: 12px; }
    @media (max-width: 600px) { .events { padding: 32px 16px 56px; } .grid { grid-template-columns: 1fr; } h1 { font-size: 24px; } }
  `,
})
export class EventsPage {
  readonly isMember = inject(CartService).isMember;
  private readonly combos = toSignal(inject(PromotionCombosApi).all$, { initialValue: null });
  private readonly events = toSignal(inject(PromotionEventsApi).items$, { initialValue: null });
  private readonly content = toSignal(inject(StorefrontContentApi).content$, { initialValue: null });
  readonly loading = computed(() => this.combos() === null || this.events() === null);
  readonly mixes = computed(() => (this.combos() ?? []).filter((c) => c.kind === 'mix_match'));
  readonly hasBundles = computed(() => (this.combos() ?? []).some((c) => c.kind === 'bundle'));
  readonly prices = computed(() => (this.events() ?? []).filter((e) => e.kind === 'percent_off' || e.kind === 'sale_price'));
  readonly thresholds = computed(() => (this.events() ?? []).filter((e) => e.kind === 'threshold'));
  readonly bonuses = computed(() => (this.events() ?? []).filter((e) => e.kind === 'bonus_points'));
  /** Named after the 選購指南 section that lists 搭配優惠, when the admin set one. */
  readonly title = computed(() => this.content()?.catalog?.find((s) => s.source === 'mixes')?.title || EVENTS_TITLE);
  readonly headline = eventHeadline;
  readonly kindLabel: Record<PromotionEvent['kind'], string> = { percent_off: '打折', sale_price: '特價', threshold: '滿額優惠', bonus_points: '點數活動' };
  readonly noteText: Record<PromotionEvent['kind'], string> = {
    percent_off: '商品頁與購物車直接顯示折扣後的價格。',
    sale_price: '商品頁與購物車直接顯示特價。',
    threshold: '購物車金額達到門檻時，結帳自動折抵；同時有多個滿額優惠時，以最划算的一個計算。',
    bonus_points: '會員購物完成後自動加贈點數。',
  };
  label(e: PromotionEvent) { return this.kindLabel[e.kind]; }
  note(e: PromotionEvent) { return this.noteText[e.kind]; }
  rangeText(e: PromotionEvent) { return (e.percent?.targets ?? []).map((t) => t.name).join('、'); }
  /** 「去逛逛」: the one tagged list or product a 打折 covers, the one product on 特價, else every product. */
  shopLink(e: PromotionEvent): { path: string[]; query: Record<string, string> | null } {
    const t = e.percent?.scope === 'targets' && e.percent.targets.length === 1 ? e.percent.targets[0] : null;
    if (t?.type === 'tag') return { path: ['/products'], query: { tag: t.id } };
    if (t?.type === 'family') return { path: ['/products/family', t.id], query: null };
    if (e.sale?.count === 1) return { path: ['/products/family', e.sale.families[0].id], query: null };
    return { path: ['/products'], query: null };
  }
  private readonly setMeta = pageMeta();
  constructor() {
    effect(() => {
      const names = [...this.prices(), ...this.mixes(), ...this.thresholds(), ...this.bonuses()].map((x) => x.name);
      const lead = names.length ? `目前活動：${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}。` : '';
      this.setMeta({ title: this.title(), path: '/events', description: lead + '符合條件時結帳自動套用。' });
    });
  }
}
