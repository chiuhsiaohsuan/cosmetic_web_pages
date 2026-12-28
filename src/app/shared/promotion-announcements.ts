import { Component, DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, of, shareReplay } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { environment } from '../../enviroments/enviroment';
import { EMPTY_STOREFRONT, StorefrontContentApi } from './storefront-content';
import { StorefrontIcon } from './storefront-icons';
import { TIER_LIMIT_TEXT, Tier, mayGet } from './member-tier';

/** Storefront texts of a running promotion (後台 › 行銷活動 › 前台顯示). */
export interface PromotionAnnouncement {
  id: string; name: string; kind: string; membersOnly: boolean;
  /** 會員等級 (084): 藍鑽以上 / 紅鑽 only. */
  tier?: 'blue' | 'red' | null;
  bannerText: string; sideTitle: string; sideText: string; endsAt: string;
  /** 滿額優惠 details (kind 'threshold'), for the cart's 「再買 NT$ X」 hint. */
  threshold?: { minAmount: number; discountAmount: number; freeShipping: boolean };
}

/**
 * 滿額優惠 progress for a goods subtotal: the best threshold reached and the next one (with how much is missing and how
 * far along the buyer is, 0–1). Only promotions this buyer may get (會員限定 for members). Display only.
 */
export function thresholdProgress(list: PromotionAnnouncement[], goods: number, member: boolean, tier: Tier = 'white') {
  const all = list.filter((a) => a.threshold && mayGet(a, member, tier)).map((a) => ({ ...a.threshold!, name: a.name }));
  if (!all.length) return null;
  const text = (t: { discountAmount: number; freeShipping: boolean }) =>
    [t.discountAmount ? '折 NT$ ' + t.discountAmount.toLocaleString('en-US') : '', t.freeShipping ? '免運' : ''].filter(Boolean).join('・');
  const reached = all.filter((t) => goods >= t.minAmount).sort((a, b) => b.discountAmount - a.discountAmount || Number(b.freeShipping) - Number(a.freeShipping))[0];
  const next = all.filter((t) => goods < t.minAmount).sort((a, b) => a.minAmount - b.minAmount)[0];
  return {
    reached: reached ? { name: reached.name, text: text(reached) } : null,
    next: next ? { name: next.name, text: text(next), missing: next.minAmount - goods, ratio: Math.max(0, Math.min(1, goods / next.minAmount)) } : null,
  };
}
@Injectable({ providedIn: 'root' })
export class PromotionAnnouncementsApi {
  private readonly http = inject(HttpClient);
  /** Read once per page load; announcements are decoration, so a failure shows nothing. */
  readonly items$ = this.http.get<{ items: PromotionAnnouncement[] }>(`${environment.apiUrl}/promotions/active`).pipe(
    map((r) => (Array.isArray(r?.items) ? r.items.filter((x) => x && typeof x.id === 'string') : [])),
    catchError(() => of([] as PromotionAnnouncement[])),
    shareReplay(1),
  );
}


/** 公告列: a quiet line under the header; several lines fade in turn every 6 s (paused on hover / focus). */
@Component({
  selector: 'app-promotion-bar',
  template: `
    @if (texts().length; as n) {
      <div class="promo-bar" role="region" aria-label="公告" (mouseenter)="paused.set(true)" (mouseleave)="paused.set(false)"
        (focusin)="paused.set(true)" (focusout)="paused.set(false)">
        @for (t of [texts()[index() % n]]; track index()) { <p>{{ t }}</p> }
        @if (n > 1) {
          <span class="count" aria-hidden="true">{{ (index() % n) + 1 }} / {{ n }}</span>
        }
      </div>
    }
  `,
  styles: [`
    .promo-bar { position: relative; display: flex; align-items: center; justify-content: center; min-height: 38px; padding: 8px 64px;
      border-bottom: 1px solid var(--color-line, #dce2d8); background: var(--color-brand-soft, #e9eee5); color: var(--color-brand-strong, #304b3b); text-align: center; }
    .promo-bar p { margin: 0; font-size: 13px; letter-spacing: .14em; line-height: 1.5; animation: fade-in 600ms ease both; }
    .count { position: absolute; right: 20px; color: var(--color-muted, #66736a); font-family: var(--font-heading, serif); font-size: 11px; letter-spacing: .1em; }
    @keyframes fade-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
    @media (max-width: 600px) { .promo-bar { padding: 8px 44px 8px 16px; } .promo-bar p { font-size: 12px; letter-spacing: .08em; } .count { right: 12px; } }
    @media (prefers-reduced-motion: reduce) { .promo-bar p { animation: none; } }
  `],
})
export class PromotionBar {
  private readonly items = toSignal(inject(PromotionAnnouncementsApi).items$, { initialValue: [] as PromotionAnnouncement[] });
  private readonly content = toSignal(inject(StorefrontContentApi).content$, { initialValue: EMPTY_STOREFRONT });
  /** 前台展示 公告列 lines, then the running promotions' lines. */
  readonly texts = computed(() => [...this.content().banners.map((b) => b.title), ...this.items().map((x) => x.bannerText)].filter(Boolean));
  readonly index = signal(0);
  readonly paused = signal(false);
  constructor() {
    const timer = setInterval(() => { if (!this.paused() && this.texts().length > 1) this.index.update((i) => i + 1); }, 6000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}

/**
 * 活動・服務: the 側邊小卡片 (前台展示) and the running promotions' cards behind one 書籤 tab on the right edge.
 * Nothing covers the page until the visitor opens it; Escape or the close button puts it away.
 */
@Component({
  selector: 'app-promotion-side',
  imports: [RouterLink, StorefrontIcon],
  host: { '(document:keydown.escape)': 'open.set(false)' },
  template: `
    @if (cards().length) {
      <button type="button" class="tab" [class.hidden]="open()" (click)="open.set(true)" aria-controls="promo-panel" [attr.aria-expanded]="open()">
        <span class="label">活動・服務</span><span class="n">{{ cards().length }}</span>
      </button>
      @if (open()) {
        <aside id="promo-panel" class="panel" aria-label="活動與服務">
          <header><p class="eyebrow">NOTES</p><h2>活動・服務</h2>
            <button type="button" class="close" (click)="open.set(false)" aria-label="收起活動與服務">✕</button></header>
          @for (c of cards(); track c.key) {
            <section class="note" [class.with-icon]="!!c.icon && !c.image">
              @if (c.image) { <img class="pic" [src]="c.image" alt="" loading="lazy" decoding="async" /> }
              @else if (c.icon) { <span class="icon"><app-sf-icon [name]="c.icon" /></span> }
              <div class="text">
                @if (c.kicker) { <p class="kicker">{{ c.kicker }}</p> }
                @if (c.title) { <h3>{{ c.title }}</h3> }
                @if (c.body) { <p class="body">{{ c.body }}</p> }
                @if (c.linkUrl) {
                  @if (c.linkUrl.startsWith('/')) { <a [routerLink]="c.linkUrl" (click)="open.set(false)">{{ c.linkLabel || '查看' }}<span aria-hidden="true">→</span></a> }
                  @else { <a [href]="c.linkUrl" target="_blank" rel="noopener noreferrer">{{ c.linkLabel || '查看' }}<span aria-hidden="true">↗</span></a> }
                }
              </div>
            </section>
          }
        </aside>
      }
    }
  `,
  styles: [`
    .tab { position: fixed; right: 0; top: 42%; z-index: 45; display: flex; flex-direction: column; align-items: center; gap: 8px; width: 30px; padding: 14px 0 12px;
      border: 1px solid var(--color-brand, #405e48); border-right: 0; border-radius: 10px 0 0 10px; background: var(--color-brand, #405e48); color: #fff;
      font-family: var(--font-heading, serif); font-size: 12px; letter-spacing: .28em; cursor: pointer;
      box-shadow: -4px 6px 18px rgba(40, 60, 45, .16); transition: transform 220ms ease, opacity 220ms ease; }
    .tab:hover { background: var(--color-brand-strong, #304b3b); }
    .tab.hidden { transform: translateX(100%); opacity: 0; pointer-events: none; }
    .label { writing-mode: vertical-rl; line-height: 1; }
    .n { min-width: 18px; height: 18px; border-radius: 50%; background: var(--promo-gold, #8c6d32); font-family: inherit; font-size: 10px; line-height: 18px; letter-spacing: 0; text-align: center; }
    .panel { position: fixed; right: 0; top: 50%; z-index: 46; width: min(320px, calc(100vw - 32px)); max-height: min(560px, calc(100vh - 140px)); overflow: auto;
      padding: 22px 22px 24px; border: 1px solid var(--color-line, #dce2d8); border-right: 0; border-radius: 14px 0 0 14px; background: var(--color-card, #fffefa);
      box-shadow: -10px 14px 36px rgba(40, 60, 45, .14); transform: translateY(-50%); animation: slide-in 260ms ease both; }
    header { position: relative; padding-bottom: 12px; border-bottom: 1px solid var(--color-line, #dce2d8); }
    .eyebrow { margin: 0; color: var(--color-muted, #66736a); font-size: 11px; letter-spacing: .22em; }
    h2 { margin: 2px 0 0; color: var(--color-ink, #2f3b33); font-family: var(--font-heading, serif); font-size: 19px; font-weight: 500; letter-spacing: .12em; }
    .close { position: absolute; top: 0; right: 0; width: 30px; height: 30px; padding: 0; border: 1px solid var(--color-line, #dce2d8); border-radius: 50%;
      background: #fff; color: var(--color-muted, #66736a); font-size: 12px; cursor: pointer; }
    .note { padding: 16px 0; border-bottom: 1px solid #ebeee7; }
    .note:last-child { border-bottom: 0; padding-bottom: 0; }
    .note.with-icon { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 14px; align-items: start; }
    .icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: #eef2ea; color: var(--color-brand-strong, #304b3b); }
    .icon app-sf-icon { width: 21px; height: 21px; }
    .pic { display: block; width: 100%; aspect-ratio: 16 / 9; margin-bottom: 12px; border-radius: 10px; object-fit: cover; background: #eef2ea; }
    .kicker { margin: 0 0 4px; color: var(--promo-gold-ink, #6f5526); font-size: 11px; letter-spacing: .2em; }
    h3 { margin: 0; color: var(--color-ink, #2f3b33); font-family: var(--font-heading, serif); font-size: 16px; font-weight: 500; letter-spacing: .06em; line-height: 1.5; }
    .body { margin: 4px 0 0; color: var(--color-muted, #66736a); font-size: 13px; line-height: 1.7; }
    .note a { display: inline-flex; gap: 6px; margin-top: 10px; padding-bottom: 2px; border-bottom: 1px solid var(--color-brand, #405e48);
      color: var(--color-brand-strong, #304b3b); font-size: 13px; letter-spacing: .08em; text-decoration: none; }
    .tab:focus-visible, .close:focus-visible, .note a:focus-visible { outline: 2px solid var(--color-focus, #b9975b); outline-offset: 2px; }
    @keyframes slide-in { from { opacity: 0; transform: translate(24px, -50%); } to { opacity: 1; transform: translate(0, -50%); } }
    /* The cart's 結帳列 covers the bottom of the screen on phones: the tab sits above it and the 客服 button. */
    @media (max-width: 600px) { :host-context(body.has-checkout-bar) .tab { bottom: 236px !important; } }
    @media (max-width: 600px) { .tab { top: auto; bottom: 96px; width: 28px; padding: 12px 0 10px; font-size: 11px; } .panel { top: auto; bottom: 24px; transform: none; animation: none; } }
    @media (prefers-reduced-motion: reduce) { .tab, .panel { transition: none; animation: none; } }
  `],
})
export class PromotionSide {
  private readonly items = toSignal(inject(PromotionAnnouncementsApi).items$, { initialValue: [] as PromotionAnnouncement[] });
  private readonly content = toSignal(inject(StorefrontContentApi).content$, { initialValue: EMPTY_STOREFRONT });
  readonly open = signal(false);
  /** 前台展示 小卡片 (with an optional link), then the running promotions' cards. */
  readonly cards = computed(() => [
    ...this.content().sideCards.map((b) => ({ key: 'block:' + b.id, kicker: b.kicker, title: b.title, body: b.body, linkUrl: b.linkUrl, linkLabel: b.linkLabel,
      icon: b.icon ?? '', image: b.image ?? '' })),
    ...this.items().filter((x) => x.sideTitle || x.sideText).map((x) => ({ key: 'promo:' + x.id, kicker: x.tier ? TIER_LIMIT_TEXT[x.tier] : x.membersOnly ? '會員限定' : '限時活動', title: x.sideTitle, body: x.sideText,
      linkUrl: '', linkLabel: '', icon: 'tag', image: '' })),
  ].slice(0, 6));
}
