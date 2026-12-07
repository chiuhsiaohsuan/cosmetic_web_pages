import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of } from 'rxjs';
import { EMPTY_STOREFRONT, StorefrontContentApi } from './storefront-content';
import { CatalogApi, PublicDivision } from '../catalog/catalog-api';

/**
 * 選購指南 (後台 › 前台展示 › 快速選購): 商品標籤, 商品分類 and custom links, set like a book's contents page —
 * a column beside the products on wide screens (it follows the scroll), a row of underlined words on narrow ones.
 */
@Component({
  selector: 'app-quick-catalog',
  imports: [RouterLink],
  host: { '[class.has-content]': 'hasAny()' },
  template: `
    @if (hasAny()) {
      <aside class="guide" aria-label="選購指南">
        <p class="eyebrow">SHOP GUIDE</p>
        <h2>選購指南</h2>
        @if (content().tags.length) {
          <section>
            <h3>精選</h3>
            @for (t of content().tags; track t.id) {
              <a [routerLink]="['/products']" [queryParams]="{ tag: t.id }" [class.on]="activeTag() === t.id" [attr.aria-current]="activeTag() === t.id ? 'page' : null">{{ t.name }}</a>
            }
          </section>
        }
        @for (d of divisions(); track d.code) {
          @if (categoriesOf(d).length) {
            <section>
              <h3>{{ d.name }}</h3>
              @for (c of categoriesOf(d); track c.categoryId) {
                <a [routerLink]="['/products', d.code]" [queryParams]="{ categoryId: c.categoryId }">{{ c.name }}</a>
              }
            </section>
          }
        }
        @if (content().links.length) {
          <section>
            <h3>更多</h3>
            @for (l of content().links; track l.id) {
              @if (l.linkUrl.startsWith('/')) { <a [routerLink]="l.linkUrl">{{ l.title }}</a> }
              @else { <a [href]="l.linkUrl" target="_blank" rel="noopener noreferrer">{{ l.title }}<span class="ext" aria-hidden="true">↗</span></a> }
            }
          </section>
        }
      </aside>
      @if (content().tags.length || content().links.length) {
        <nav class="guide-row" aria-label="選購指南">
          @for (t of content().tags; track t.id) {
            <a [routerLink]="['/products']" [queryParams]="{ tag: t.id }" [class.on]="activeTag() === t.id">{{ t.name }}</a>
          }
          @for (l of content().links; track l.id) {
            @if (l.linkUrl.startsWith('/')) { <a [routerLink]="l.linkUrl">{{ l.title }}</a> }
            @else { <a [href]="l.linkUrl" target="_blank" rel="noopener noreferrer">{{ l.title }} ↗</a> }
          }
        </nav>
      }
    }
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .guide { position: sticky; top: 104px; display: grid; gap: 26px; padding-top: 4px; }
    .eyebrow { margin: 0; color: var(--color-muted, #66736a); font-size: 11px; letter-spacing: .22em; }
    h2 { margin: -18px 0 0; padding-bottom: 14px; border-bottom: 1px solid var(--color-line, #dce2d8); color: var(--color-ink, #2f3b33);
      font-family: var(--font-heading, serif); font-size: 20px; font-weight: 500; letter-spacing: .12em; }
    section { display: grid; }
    h3 { margin: 0 0 6px; color: var(--color-muted, #66736a); font-size: 12px; font-weight: 500; letter-spacing: .16em; }
    .guide a { position: relative; display: block; padding: 9px 0 9px 16px; border-bottom: 1px solid #ebeee7; color: var(--color-text, #45514a);
      font-size: 14px; letter-spacing: .04em; text-decoration: none; transition: color 180ms ease, padding-left 180ms ease; }
    .guide a::before { content: ''; position: absolute; left: 0; top: 50%; width: 8px; height: 1px; background: #c9cfc3; transition: width 180ms ease, background 180ms ease; }
    .guide a:hover { color: var(--color-brand-strong, #304b3b); padding-left: 20px; }
    .guide a:hover::before { width: 12px; background: var(--color-brand, #405e48); }
    .guide a.on { color: var(--color-brand-strong, #304b3b); font-weight: 600; }
    .guide a.on::before { width: 10px; height: 2px; background: var(--color-focus, #b9975b); }
    .ext { margin-left: 6px; color: var(--color-muted, #66736a); font-size: 11px; }
    .guide-row { display: none; gap: 22px; overflow-x: auto; margin: 0 0 20px; padding: 0 0 2px; border-bottom: 1px solid var(--color-line, #dce2d8); scrollbar-width: none; }
    .guide-row a { flex: 0 0 auto; padding: 10px 0; border-bottom: 2px solid transparent; margin-bottom: -1px; color: var(--color-text, #45514a);
      font-size: 14px; letter-spacing: .06em; text-decoration: none; white-space: nowrap; }
    .guide-row a.on, .guide-row a:hover { border-bottom-color: var(--color-brand, #405e48); color: var(--color-brand-strong, #304b3b); }
    @media (max-width: 1199px) { .guide { display: none; } .guide-row { display: flex; } }
    @media (prefers-reduced-motion: reduce) { .guide a, .guide a::before { transition: none; } }
  `],
})
export class QuickCatalog {
  /** The tag the product list is filtered by (highlighted). */
  readonly activeTag = input('');
  readonly content = toSignal(inject(StorefrontContentApi).content$, { initialValue: EMPTY_STOREFRONT });
  readonly divisions = toSignal(inject(CatalogApi).divisions().pipe(map((r) => r.items), catchError(() => of([] as PublicDivision[]))), { initialValue: [] as PublicDivision[] });
  categoriesOf = (d: PublicDivision) => d.groups.flatMap((g) => g.categories);
  readonly hasAny = computed(() => !!(this.content().tags.length || this.content().links.length || this.divisions().some((d) => this.categoriesOf(d).length)));
}
