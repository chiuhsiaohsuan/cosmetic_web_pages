import { Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of } from 'rxjs';
import { CatalogSection, EMPTY_STOREFRONT, StorefrontBlock, StorefrontContentApi } from './storefront-content';
import { CatalogApi, PublicDivision } from '../catalog/catalog-api';
import { PromotionEvent, PromotionEventsApi } from './promotion-events';
import { ComboOffer, PromotionCombosApi } from './promotion-combos';

/** One line of the guide: a site path (with query) or an outside https link. */
interface GuideItem { key: string; label: string; path?: (string | number)[] | string; query?: Record<string, string>; href?: string; on?: boolean; }
interface GuideSection { key: string; title: string; startOpen: boolean; items: GuideItem[]; }

/**
 * 選購指南 (後台 › 前台展示 › 快速選購目錄): set like a book's contents page — a column beside the products on wide screens
 * (it follows the scroll), a 「目錄」 drawer plus a row of underlined words on narrow ones. Each section folds open and shut. While the admin
 * has not set the guide by hand (059) it lists 精選 (優惠組合 + 商品標籤), each 事業部's 分類 and 更多 (custom links).
 */
@Component({
  selector: 'app-quick-catalog',
  imports: [RouterLink, NgTemplateOutlet],
  host: { '[class.has-content]': 'hasAny()' },
  template: `
    @if (hasAny()) {
      <aside class="guide" aria-label="選購指南">
        <p class="eyebrow">SHOP GUIDE</p>
        <h2>選購指南</h2>
        <ng-container [ngTemplateOutlet]="list" [ngTemplateOutletContext]="{ $implicit: 'guide-' }" />
      </aside>
      <nav class="guide-row" aria-label="選購指南">
        <button type="button" class="open-drawer" (click)="openDrawer()" aria-haspopup="dialog"><span class="bars" aria-hidden="true"></span>目錄</button>
        @for (i of rowItems(); track i.key) { <ng-container [ngTemplateOutlet]="link" [ngTemplateOutletContext]="{ $implicit: i }" /> }
      </nav>
      <!-- Narrow screens: the whole guide in a drawer; following a link (or a tap outside) closes it. -->
      <dialog #drawer class="drawer" aria-label="選購指南" (click)="drawerClick($event)" (close)="drawerOpen.set(false)">
        <div class="drawer-body">
          <header><h2>選購指南</h2><button type="button" class="close" (click)="closeDrawer()" aria-label="關閉選購指南">×</button></header>
          @if (drawerOpen()) { <ng-container [ngTemplateOutlet]="list" [ngTemplateOutletContext]="{ $implicit: 'drawer-' }" /> }
        </div>
      </dialog>
    }
    <ng-template #list let-prefix>
      @for (s of sections(); track s.key) {
        <section [class.closed]="!isOpen(s)">
          <h3><button type="button" class="fold" (click)="toggle(s)" [attr.aria-expanded]="isOpen(s)" [attr.aria-controls]="prefix + s.key">
            <span>{{ s.title }}</span><span class="count">{{ s.items.length }}</span><span class="chev" aria-hidden="true"></span>
          </button></h3>
          <div class="items" [id]="prefix + s.key" [hidden]="!isOpen(s)">
            @for (i of s.items; track i.key) { <ng-container [ngTemplateOutlet]="link" [ngTemplateOutletContext]="{ $implicit: i }" /> }
          </div>
        </section>
      }
    </ng-template>
    <ng-template #link let-i>
      @if (i.href) { <a [href]="i.href" target="_blank" rel="noopener noreferrer">{{ i.label }}<span class="ext" aria-hidden="true">↗</span></a> }
      @else { <a [routerLink]="i.path" [queryParams]="i.query" [class.on]="i.on" [attr.aria-current]="i.on ? 'page' : null">{{ i.label }}</a> }
    </ng-template>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .guide { position: sticky; top: 104px; display: grid; gap: 18px; max-height: calc(100vh - 128px); overflow-y: auto; padding: 4px 6px 12px 0; scrollbar-width: thin; }
    .eyebrow { margin: 0; color: var(--color-muted, #66736a); font-size: 11px; letter-spacing: .22em; }
    h2 { margin: -10px 0 0; padding-bottom: 14px; border-bottom: 1px solid var(--color-line, #dce2d8); color: var(--color-ink, #2f3b33);
      font-family: var(--font-heading, serif); font-size: 20px; font-weight: 500; letter-spacing: .12em; }
    section { display: grid; }
    h3 { margin: 0; }
    .fold { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 0; border: 0; background: none; color: var(--color-muted, #66736a);
      font: inherit; font-size: 12px; font-weight: 500; letter-spacing: .16em; text-align: left; cursor: pointer; }
    .fold:hover { color: var(--color-ink, #2f3b33); }
    .fold span:first-child { flex: 1; }
    .count { color: #9aa39b; font-size: 11px; letter-spacing: 0; }
    .chev { width: 7px; height: 7px; margin: 0 4px 3px 2px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg); transition: transform 180ms ease; }
    .closed .chev { transform: rotate(-45deg); margin-bottom: 0; }
    .closed .fold { border-bottom: 1px solid #ebeee7; padding-bottom: 10px; }
    .items { display: grid; }
    .items[hidden] { display: none; }
    .guide a, .drawer .items a { position: relative; display: block; padding: 9px 0 9px 16px; border-bottom: 1px solid #ebeee7; color: var(--color-text, #45514a);
      font-size: 14px; letter-spacing: .04em; text-decoration: none; transition: color 180ms ease, padding-left 180ms ease; }
    .guide a::before, .drawer .items a::before { content: ''; position: absolute; left: 0; top: 50%; width: 8px; height: 1px; background: #c9cfc3; transition: width 180ms ease, background 180ms ease; }
    .guide a:hover { color: var(--color-brand-strong, #304b3b); padding-left: 20px; }
    .guide a:hover::before { width: 12px; background: var(--color-brand, #405e48); }
    .guide a.on, .drawer .items a.on { color: var(--color-brand-strong, #304b3b); font-weight: 600; }
    .guide a.on::before, .drawer .items a.on::before { width: 10px; height: 2px; background: var(--color-focus, #b9975b); }
    .fold:focus-visible, .guide a:focus-visible, .guide-row a:focus-visible { outline: 2px solid var(--color-focus, #b9975b); outline-offset: 2px; }
    .ext { margin-left: 6px; color: var(--color-muted, #66736a); font-size: 11px; }
    .guide-row { display: none; gap: 22px; overflow-x: auto; margin: 0 0 20px; padding: 0 0 2px; border-bottom: 1px solid var(--color-line, #dce2d8); scrollbar-width: none; }
    .guide-row a { flex: 0 0 auto; padding: 10px 0; border-bottom: 2px solid transparent; margin-bottom: -1px; color: var(--color-text, #45514a);
      font-size: 14px; letter-spacing: .06em; text-decoration: none; white-space: nowrap; }
    .guide-row a.on, .guide-row a:hover { border-bottom-color: var(--color-brand, #405e48); color: var(--color-brand-strong, #304b3b); }
    .guide-row .ext { margin-left: 4px; }
    .open-drawer { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 8px; padding: 10px 14px 10px 0; border: 0; border-right: 1px solid var(--color-line, #dce2d8);
      background: none; color: var(--color-brand-strong, #304b3b); font: inherit; font-size: 14px; font-weight: 600; letter-spacing: .08em; white-space: nowrap; cursor: pointer; }
    .bars { position: relative; width: 14px; height: 1.5px; background: currentColor; }
    .bars::before, .bars::after { content: ''; position: absolute; left: 0; width: 14px; height: 1.5px; background: currentColor; }
    .bars::before { top: -5px; } .bars::after { top: 5px; }
    .open-drawer:focus-visible, .close:focus-visible { outline: 2px solid var(--color-focus, #b9975b); outline-offset: 2px; }
    .drawer { position: fixed; inset: 0 auto 0 0; width: min(86vw, 340px); max-width: none; height: 100dvh; max-height: none; margin: 0; padding: 0; border: 0;
      background: #fbfaf6; box-shadow: 8px 0 28px rgba(34, 48, 42, .18); }
    .drawer[open] { animation: drawer-in 220ms ease; }
    .drawer::backdrop { background: rgba(34, 48, 42, .38); }
    .drawer-body { display: grid; gap: 16px; padding: 18px 22px 28px; }
    .drawer header { display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--color-line, #dce2d8); }
    .drawer h2 { margin: 0; border: 0; }
    .close { width: 40px; height: 40px; border: 0; background: none; color: var(--color-muted, #66736a); font-size: 26px; line-height: 1; cursor: pointer; }
    @keyframes drawer-in { from { transform: translateX(-100%); } to { transform: none; } }
    @media (max-width: 1199px) { .guide { display: none; } .guide-row { display: flex; } }
    @media (prefers-reduced-motion: reduce) { .guide a, .guide a::before, .chev { transition: none; } .drawer[open] { animation: none; } }
  `],
})
export class QuickCatalog {
  /** The tag the product list is filtered by (highlighted). */
  readonly activeTag = input('');
  readonly content = toSignal(inject(StorefrontContentApi).content$, { initialValue: EMPTY_STOREFRONT });
  readonly divisions = toSignal(inject(CatalogApi).divisions().pipe(map((r) => r.items), catchError(() => of([] as PublicDivision[]))), { initialValue: [] as PublicDivision[] });
  private readonly events = toSignal(inject(PromotionEventsApi).items$, { initialValue: [] as PromotionEvent[] });
  private readonly combos = toSignal(inject(PromotionCombosApi).all$.pipe(catchError(() => of([] as ComboOffer[]))), { initialValue: [] as ComboOffer[] });
  /** The 優惠組合 page lists 組合價 only; 搭配優惠 each get their own entry (065). */
  private readonly hasBundles = computed(() => this.combos().some((c) => c.kind === 'bundle'));
  categoriesOf = (d: PublicDivision) => d.groups.flatMap((g) => g.categories);
  /** Sections the visitor folded or opened (by key); the rest keep the admin's 預設展開. */
  private readonly folded = signal(new Map<string, boolean>());

  private tagItems(): GuideItem[] {
    return this.content().tags.map((t) => ({ key: 'tag-' + t.id, label: t.name, path: ['/products'], query: { tag: t.id }, on: this.activeTag() === t.id }));
  }
  private divisionItems(d: PublicDivision): GuideItem[] {
    return this.categoriesOf(d).map((c) => ({ key: 'cat-' + c.categoryId, label: c.name, path: ['/products', d.code], query: { categoryId: c.categoryId } }));
  }
  /** Custom links; the 優惠組合 page is listed only while a 組合價 runs. */
  private linkItems(links: StorefrontBlock[]): GuideItem[] {
    return links.filter((l) => l.linkUrl !== '/offers' || this.hasBundles())
      .map((l) => (l.linkUrl.startsWith('/') ? { key: 'link-' + l.id, label: l.title, path: l.linkUrl } : { key: 'link-' + l.id, label: l.title, href: l.linkUrl }));
  }
  private readonly offersItem = (): GuideItem[] => (this.hasBundles() ? [{ key: 'offers', label: '優惠組合', path: '/offers' }] : []);
  /** Each running 搭配優惠, to its 選購頁, then 「全部活動」 (活動專區) while any 搭配優惠, 滿額優惠 or 點數贈點 runs. */
  private mixItems(): GuideItem[] {
    const mixes: GuideItem[] = this.combos().filter((c) => c.kind === 'mix_match').map((c) => ({ key: 'mix-' + c.id, label: c.name, path: ['/offers', c.id] }));
    return mixes.length || this.events().length ? [...mixes, { key: 'events', label: '全部活動', path: '/events' }] : [];
  }

  readonly sections = computed<GuideSection[]>(() => {
    const c = this.content();
    const custom = c.catalog;
    let out: GuideSection[];
    if (!custom) {
      out = [
        { key: 'featured', title: '精選', startOpen: true, items: [...this.offersItem(), ...this.tagItems()] },
        { key: 'mixes', title: '搭配優惠', startOpen: true, items: this.mixItems() },
        ...this.divisions().map((d) => ({ key: 'div-' + d.code, title: d.name, startOpen: true, items: this.divisionItems(d) })),
        { key: 'more', title: '更多', startOpen: true, items: this.linkItems(c.links) },
      ];
    } else {
      const placed = new Set(custom.filter((x) => x.source === 'links').map((x) => x.id));
      out = custom.map((x: CatalogSection) => {
        const d = x.source === 'division' ? this.divisions().find((v) => v.divisionId === x.divisionId) : undefined;
        const items = x.source === 'tags' ? this.tagItems() : x.source === 'mixes' ? this.mixItems() : x.source === 'division' ? (d ? this.divisionItems(d) : []) : this.linkItems(c.links.filter((l) => l.sectionId === x.id));
        return { key: 's' + x.id, title: x.title, startOpen: x.startOpen, items };
      });
      // Links of no (shown) section close the guide under 「更多」.
      out.push({ key: 'more', title: '更多', startOpen: true, items: this.linkItems(c.links.filter((l) => !l.sectionId || !placed.has(l.sectionId))) });
    }
    return out.filter((s) => s.items.length);
  });
  /** Narrow screens: 「目錄」 (the whole guide in a drawer), then one row of the 精選 and link entries. */
  readonly rowItems = computed(() => {
    const custom = this.content().catalog;
    const items = custom ? this.sections().filter((s) => !s.key.startsWith('div-') && !this.isDivision(s.key)).flatMap((s) => s.items) : [...this.offersItem(), ...this.tagItems(), ...this.mixItems(), ...this.linkItems(this.content().links)];
    return items.filter((i, n, all) => all.findIndex((x) => x.key === i.key) === n);
  });
  private isDivision(key: string) { return (this.content().catalog ?? []).some((x) => 's' + x.id === key && x.source === 'division'); }
  readonly hasAny = computed(() => this.sections().length > 0);

  // ---------- narrow screens: the guide in a drawer ----------
  private readonly drawer = viewChild<ElementRef<HTMLDialogElement>>('drawer');
  readonly drawerOpen = signal(false);
  openDrawer() { const d = this.drawer()?.nativeElement; if (!d || d.open) return; this.drawerOpen.set(true); d.showModal(); }
  closeDrawer() { this.drawer()?.nativeElement.close(); this.drawerOpen.set(false); }
  /** A tap on the backdrop (the dialog itself) or on a link closes the drawer. */
  drawerClick(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (t === this.drawer()?.nativeElement || t.closest('a')) this.closeDrawer();
  }

  isOpen(s: GuideSection) { return this.folded().get(s.key) ?? s.startOpen; }
  toggle(s: GuideSection) { const m = new Map(this.folded()); m.set(s.key, !this.isOpen(s)); this.folded.set(m); }
}
