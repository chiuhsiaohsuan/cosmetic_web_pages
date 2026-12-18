import { Component, Injectable, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, of } from 'rxjs';
import { CatalogApi, PublicFamily } from './catalog-api';
import { CartService } from '../services/cart';

/** What a product card in a strip shows (also what 最近瀏覽 keeps in this browser). */
export interface StripItem { familyId: string; name: string; imageUrl: string | null; regular: string | null; member: string | null; from: boolean; soldOut: boolean }

export function stripItem(f: PublicFamily): StripItem {
  const p = f.priceSummary;
  return {
    familyId: f.familyId, name: f.name, imageUrl: f.imageUrl,
    regular: p.regular?.min ?? null, member: p.member?.min ?? null,
    from: !!(p.regular && (p.regular.from || p.regular.min !== p.regular.max)),
    soldOut: f.availability === 'sold_out',
  };
}

const RECENT_KEY = 'recently-viewed';
const RECENT_MAX = 12;
/** 最近瀏覽: products opened in this browser, newest first (kept locally; nothing is sent to the shop). */
@Injectable({ providedIn: 'root' })
export class RecentlyViewed {
  readonly items = signal<StripItem[]>(this.read());
  private read(): StripItem[] {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(v) ? v.filter((x) => x && typeof x.familyId === 'string' && typeof x.name === 'string').slice(0, RECENT_MAX) : [];
    } catch { return []; }
  }
  record(f: PublicFamily) {
    const item = stripItem(f);
    const next = [item, ...this.items().filter((x) => x.familyId !== item.familyId)].slice(0, RECENT_MAX);
    this.items.set(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage unavailable: this visit only */ }
  }
}

/** A titled row of product cards (scrolls sideways on a phone). */
@Component({
  selector: 'app-product-strip',
  imports: [DecimalPipe, RouterLink],
  template: `@if (items().length) {
    <section class="strip" [attr.aria-label]="title()">
      <h2>{{ title() }}</h2>
      <ul>
        @for (p of items(); track p.familyId) {
          <li>
            <a [routerLink]="['/products/family', p.familyId]">
              <span class="img"><img [src]="api.image(p.imageUrl)" [alt]="p.name" loading="lazy" decoding="async" /></span>
              <span class="name">{{ p.name }}</span>
              @if (p.soldOut) {
                <span class="out">目前售完</span>
              } @else if (member() && p.member) {
                <span class="price">會員價 NT$ {{ p.member | number: '1.0-0' }}{{ p.from ? ' 起' : '' }}</span>
              } @else if (p.regular) {
                <span class="price">NT$ {{ p.regular | number: '1.0-0' }}{{ p.from ? ' 起' : '' }}</span>
              }
            </a>
          </li>
        }
      </ul>
    </section>
  }`,
  styles: `
    .strip { margin: 40px 0 8px; }
    .strip h2 { font-size: 20px; font-weight: 500; margin: 0 0 16px; }
    ul { list-style: none; margin: 0; padding: 0 0 6px; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(150px, calc((100% - 48px) / 4)); gap: 16px; overflow-x: auto; scroll-snap-type: x mandatory; }
    li { scroll-snap-align: start; }
    a { display: grid; gap: 6px; color: inherit; text-decoration: none; }
    .img { display: block; aspect-ratio: 1; border-radius: 10px; background: #f3f5ef; overflow: hidden; }
    img { width: 100%; height: 100%; object-fit: contain; transition: transform .3s; }
    a:hover img { transform: scale(1.03); }
    .name { font-size: 14px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .price { font-size: 14px; color: #34563f; }
    .out { font-size: 13px; color: #8b3d35; }
    a:focus-visible { outline: 2px solid #456a4f; outline-offset: 3px; border-radius: 10px; }
    @media (max-width: 768px) { ul { grid-auto-columns: 42%; } }
  `,
})
export class ProductStrip {
  readonly title = input.required<string>();
  readonly items = input.required<StripItem[]>();
  readonly api = inject(CatalogApi);
  readonly member = inject(CartService).isMember;
}

/** 你可能也喜歡: other products of the same category (then the same group), on sale first. */
@Component({
  selector: 'app-related-products',
  imports: [ProductStrip],
  template: `<app-product-strip title="你可能也喜歡" [items]="items()" />`,
})
export class RelatedProducts {
  readonly family = input.required<PublicFamily>();
  private api = inject(CatalogApi);
  readonly items = signal<StripItem[]>([]);
  constructor() {
    effect(() => {
      const f = this.family();
      untracked(() => this.load(f));
    });
  }
  private load(f: PublicFamily) {
    this.items.set([]);
    const ask = (q: Record<string, string>) => this.api.list({ ...q, limit: '12', sort: 'default' }).pipe(catchError(() => of(null)));
    forkJoin([f.category?.id ? ask({ categoryId: f.category.id }) : of(null), f.group?.id ? ask({ groupId: f.group.id }) : of(null)]).subscribe(([byCategory, byGroup]) => {
      if (this.family().familyId !== f.familyId) return;
      const seen = new Set([f.familyId]), list: PublicFamily[] = [];
      for (const x of [...(byCategory?.items ?? []), ...(byGroup?.items ?? [])]) if (!seen.has(x.familyId)) { seen.add(x.familyId); list.push(x); }
      list.sort((a, b) => Number(a.availability === 'sold_out') - Number(b.availability === 'sold_out'));
      this.items.set(list.slice(0, 8).map(stripItem));
    });
  }
}

/** 最近瀏覽, without the product being looked at. */
@Component({
  selector: 'app-recently-viewed',
  imports: [ProductStrip],
  template: `<app-product-strip title="最近瀏覽" [items]="items()" />`,
})
export class RecentlyViewedStrip {
  readonly exclude = input<string | null>(null);
  private recent = inject(RecentlyViewed);
  readonly items = computed(() => this.recent.items().filter((x) => x.familyId !== this.exclude()).slice(0, 8));
}
