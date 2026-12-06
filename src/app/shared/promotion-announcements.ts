import { Component, DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, of, shareReplay } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';
import { environment } from '../../enviroments/enviroment';

/** Storefront texts of a running promotion (後台 › 行銷活動 › 前台顯示). */
export interface PromotionAnnouncement {
  id: string; name: string; kind: string; membersOnly: boolean;
  bannerText: string; sideTitle: string; sideText: string; endsAt: string;
  /** 滿額優惠 details (kind 'threshold'), for the cart's 「再買 NT$ X」 hint. */
  threshold?: { minAmount: number; discountAmount: number; freeShipping: boolean };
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

const DISMISSED = 'cosmetic.promotion-side-dismissed';
function readDismissed(): string[] {
  try { return JSON.parse(sessionStorage.getItem(DISMISSED) || '[]'); } catch { return []; }
}

/** 公告列: one line under the header; several promotions take turns every 6 s (paused on hover / focus). */
@Component({
  selector: 'app-promotion-bar',
  template: `
    @if (texts().length; as n) {
      <div class="promo-bar" role="region" aria-label="活動公告" (mouseenter)="paused.set(true)" (mouseleave)="paused.set(false)"
        (focusin)="paused.set(true)" (focusout)="paused.set(false)">
        <p>{{ texts()[index() % n] }}</p>
        @if (n > 1) {
          <span class="dots" aria-hidden="true">@for (t of texts(); track $index) { <i [class.on]="$index === index() % n"></i> }</span>
        }
      </div>
    }
  `,
  styles: [`
    .promo-bar { display: flex; align-items: center; justify-content: center; gap: 12px; min-height: 40px; padding: 8px 16px; background: #a9867a; color: #fff; text-align: center; }
    .promo-bar p { margin: 0; font-size: 14px; letter-spacing: .06em; line-height: 1.5; }
    .dots { display: inline-flex; gap: 5px; }
    .dots i { width: 6px; height: 6px; border-radius: 50%; background: rgba(255,255,255,.45); }
    .dots i.on { background: #fff; }
    @media (max-width: 600px) { .promo-bar p { font-size: 13px; } }
  `],
})
export class PromotionBar {
  private readonly items = toSignal(inject(PromotionAnnouncementsApi).items$, { initialValue: [] as PromotionAnnouncement[] });
  readonly texts = computed(() => this.items().map((x) => x.bannerText).filter(Boolean));
  readonly index = signal(0);
  readonly paused = signal(false);
  constructor() {
    const timer = setInterval(() => { if (!this.paused() && this.texts().length > 1) this.index.update((i) => i + 1); }, 6000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}

/** 側邊提示卡: wide screens only (≥ 1,680 px, in the empty side margin), closable (stays closed for this browsing session). */
@Component({
  selector: 'app-promotion-side',
  template: `
    @if (cards().length) {
      <aside class="promo-side" aria-label="活動提示">
        @for (c of cards(); track c.id) {
          <section class="card">
            <button type="button" class="close" (click)="dismiss(c.id)" [attr.aria-label]="'關閉「' + (c.sideTitle || c.name) + '」提示'">✕</button>
            <span class="kicker">{{ c.membersOnly ? '會員限定' : '限時活動' }}</span>
            @if (c.sideTitle) { <strong>{{ c.sideTitle }}</strong> }
            @if (c.sideText) { <p>{{ c.sideText }}</p> }
          </section>
        }
      </aside>
    }
  `,
  styles: [`
    .promo-side { position: fixed; right: 20px; top: 120px; z-index: 40; display: grid; gap: 14px; width: 190px; }
    .card { position: relative; padding: 16px 16px 18px; border: 1px solid #eadcd4; border-radius: 16px; background: #fffaf6; box-shadow: 0 10px 28px rgba(80, 50, 40, .12); }
    .kicker { display: inline-block; margin-bottom: 8px; padding: 2px 10px; border-radius: 999px; background: #a9867a; color: #fff; font-size: 11px; letter-spacing: .08em; }
    strong { display: block; color: #6e4a3e; font-size: 16px; line-height: 1.5; }
    p { margin: 6px 0 0; color: #7d6a62; font-size: 12px; line-height: 1.6; }
    .close { position: absolute; top: -10px; left: -10px; width: 26px; height: 26px; padding: 0; border: 1px solid #e4d6cd; border-radius: 50%; background: #fff; color: #7d6a62; font-size: 12px; cursor: pointer; }
    .close:focus-visible { outline: 2px solid #6e4a3e; outline-offset: 2px; }
    /* Only where the side margin is wide enough (content is 1,300 px wide): never over prices or buttons. */
    @media (max-width: 1679px) { .promo-side { display: none; } }
  `],
})
export class PromotionSide {
  private readonly items = toSignal(inject(PromotionAnnouncementsApi).items$, { initialValue: [] as PromotionAnnouncement[] });
  private readonly dismissed = signal(readDismissed());
  readonly cards = computed(() => this.items().filter((x) => (x.sideTitle || x.sideText) && !this.dismissed().includes(x.id)).slice(0, 2));
  dismiss(id: string) {
    const next = [...this.dismissed(), id];
    this.dismissed.set(next);
    try { sessionStorage.setItem(DISMISSED, JSON.stringify(next)); } catch { /* storage blocked: closed for this page only */ }
  }
}
