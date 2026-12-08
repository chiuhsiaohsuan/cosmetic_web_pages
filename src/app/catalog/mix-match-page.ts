import { Component, DestroyRef, Injector, computed, effect, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { CartService } from '../services/cart';
import { PromotionCombosApi, comboHeadline, comboRange, mixEstimate } from '../shared/promotion-combos';
import { viewerPrice } from '../shared/promotion-price';
import { CatalogApi, PublicFamily, PublicSku } from './catalog-api';
import { SkuCartStore } from './sku-cart';
import { pageMeta } from '../shared/page-meta';
import { ShareButtons } from '../shared/share-buttons';

const PAGE = 24;
const nt = (n: number) => 'NT$ ' + n.toLocaleString('en-US');
interface Pick { family: PublicFamily; sku: PublicSku; quantity: number; }

/**
 * 搭配優惠 選購頁 (/offers/:id): every product the 任選 promotion covers, picked option by option with a quantity; a bar
 * at the bottom counts the items, the sets they make and what they save (an estimate — checkout prices on the server),
 * and puts everything in the cart at once. 特價 options are shown but do not count, as at checkout.
 */
@Component({
  selector: 'app-mix-match-page',
  imports: [RouterLink, DatePipe, ShareButtons],
  template: `
    <section class="mix">
      <a class="back" routerLink="/offers">← 所有優惠組合</a>
      @if (combos() === null) {
        <p class="state" role="status">正在載入優惠…</p>
      } @else if (!combo()) {
        <p class="state">這個優惠已結束或不存在。<a routerLink="/offers">看其他優惠組合 →</a></p>
      } @else {
        @let c = combo()!;
        <header>
          <p class="eyebrow">搭配優惠</p>
          <h1>{{ c.name }}</h1>
          <p class="headline">{{ headline() }}</p>
          <p class="meta">適用：{{ range() }}・活動至 {{ c.endsAt | date: 'yyyy/M/d HH:mm' : '+0800' }}</p>
          @if (c.membersOnly && !isMember()) { <p class="warn">會員限定優惠，<a routerLink="/login">登入</a>後結帳才會折抵。</p> }
          <app-share-buttons [path]="'offers/' + c.id" />
        </header>

        @if (error()) { <p class="state" role="alert">{{ error() }} <button type="button" class="link" (click)="load(1)">重新讀取</button></p> }
        <div class="grid">
          @for (f of products(); track f.familyId) {
            @let s = chosen(f);
            <article class="item" [class.picked]="familyCount(f) > 0">
              <a class="pic" [routerLink]="['/products/family', f.familyId]"><img [src]="catalog.image(s?.imageUrl || f.imageUrl)" [alt]="f.name" loading="lazy" width="240" height="240" /></a>
              <div class="body">
                <h2><a [routerLink]="['/products/family', f.familyId]">{{ f.name }}</a></h2>
                @if (f.skus.length > 1) {
                  <div class="opts" role="group" [attr.aria-label]="f.name + ' 規格'">
                    @for (o of f.skus; track o.skuId) {
                      <button type="button" class="opt" [class.on]="s?.skuId === o.skuId" [disabled]="o.availability !== 'available'" (click)="choose(f, o)"
                        [attr.aria-pressed]="s?.skuId === o.skuId">{{ o.label || '單一規格' }}@if (qty(o)) {<span class="n">×{{ qty(o) }}</span>}</button>
                    }
                  </div>
                }
                @if (s) {
                  @let v = price(s);
                  <p class="price">
                    <strong>{{ nt(v.unit) }}</strong>
                    @if (v.unit < v.regular) { <s>{{ nt(v.regular) }}</s> }
                    @if (v.source === 'member') { <small>會員價</small> }
                  </p>
                  @if (v.source === 'promotion') { <p class="off">特價中，不計入本組合</p> }
                  @if (s.availability === 'available') {
                    <div class="stepper">
                      <button type="button" (click)="step(f, s, -1)" [disabled]="!qty(s)" [attr.aria-label]="'減少 ' + f.name">−</button>
                      <span aria-live="polite">{{ qty(s) }}</span>
                      <button type="button" (click)="step(f, s, 1)" [disabled]="qty(s) >= s.maxQuantity" [attr.aria-label]="'增加 ' + f.name">＋</button>
                    </div>
                  } @else { <p class="off">售完</p> }
                } @else { <p class="off">目前無可選購規格</p> }
              </div>
            </article>
          } @empty {
            @if (!loading() && !error()) { <p class="state">目前沒有可選購的商品。</p> }
          }
        </div>
        @if (loading()) { <p class="state" role="status">正在載入商品…</p> }
        @if (!loading() && products().length < total()) {
          <div class="more"><button type="button" class="ghost" (click)="load(page() + 1)">載入更多商品（{{ products().length }} / {{ total() }}）</button></div>
        }

        <aside class="bar" aria-label="已選商品">
          <div class="progress">
            <div class="dots" aria-hidden="true">
              @for (d of dots(); track $index) { <span [class.on]="d"></span> }
            </div>
            <p class="count" role="status">
              已選 <strong>{{ estimate().count }}</strong> 件@if (estimate().sets) {，可組成 <strong>{{ estimate().sets }}</strong> 組}
              @if (ineligible()) {<small>（另有 {{ ineligible() }} 件特價商品不計入）</small>}
            </p>
            <p class="hint">
              @if (estimate().sets) { 預估可省 <strong>{{ nt(estimate().saving) }}</strong>@if (estimate().missing < c.minQuantity!) {・再選 {{ estimate().missing }} 件可再成一組} }
              @else { 再選 {{ estimate().missing }} 件即享{{ headline() }} }
            </p>
          </div>
          <div class="actions">
            <button type="button" class="add" (click)="addAll()" [disabled]="!pickCount() || cart.busy() || cart.loading()">{{ added() && cart.busy() ? '加入中…' : '加入購物車' }}</button>
            <a routerLink="/cart">前往購物車</a>
          </div>
          @if (failure()) { <p class="err" role="alert">{{ failure() }}</p> }
          @else if (added() && !cart.busy()) {
            @if (cart.error()) { <p class="err" role="alert">{{ cart.error() }}</p> }
            @else { <p class="ok" role="status">已加入購物車，結帳時自動以優惠價計算。</p> }
          }
        </aside>
      }
    </section>
  `,
  styles: `
    .mix { box-sizing: border-box; width: min(1200px, 100%); margin: 0 auto; padding: 32px 24px 180px; }
    .back { display: inline-block; margin-bottom: 18px; color: var(--color-brand-strong, #2f5a3c); font-size: 14px; text-decoration: none; }
    .back:hover { text-decoration: underline; }
    header { display: grid; gap: 6px; margin-bottom: 26px; padding-bottom: 20px; border-bottom: 1px solid #e6e1d4; }
    .eyebrow { justify-self: start; margin: 0; padding: 2px 10px; border-radius: 999px; background: var(--promo-gold-soft, #f8efd9); color: var(--promo-gold-ink, #6b5213); font-size: 12px; letter-spacing: .1em; }
    h1 { margin: 4px 0 0; color: var(--color-ink, #22302a); font-size: 28px; }
    .headline { margin: 0; color: var(--color-brand-strong, #2f5a3c); font-size: 18px; font-weight: 700; }
    .meta, .warn { margin: 0; color: #5f6b5c; font-size: 14px; }
    .warn { color: #8a5a12; }
    .warn a { color: inherit; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 18px; }
    .item { display: grid; grid-template-rows: auto 1fr; overflow: hidden; border: 1px solid #e3e6dd; border-radius: 12px; background: #fff; transition: border-color .15s, box-shadow .15s; }
    .item.picked { border-color: var(--color-brand, #405e48); box-shadow: 0 0 0 1px var(--color-brand, #405e48); }
    .pic { display: block; aspect-ratio: 1; background: #eef2ea; }
    .pic img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .body { display: grid; align-content: start; gap: 8px; padding: 14px 16px 16px; }
    h2 { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.5; }
    h2 a { color: var(--color-ink, #22302a); text-decoration: none; }
    h2 a:hover { text-decoration: underline; }
    .opts { display: flex; flex-wrap: wrap; gap: 6px; }
    .opt { min-height: 32px; padding: 3px 12px; border: 1px solid #d6ddd1; border-radius: 999px; background: #fff; color: #4a5547; font: inherit; font-size: 13px; cursor: pointer; }
    .opt.on { border-color: var(--color-brand, #405e48); background: #eef2ea; color: #2f4a37; font-weight: 600; }
    .opt:disabled { opacity: .45; cursor: default; text-decoration: line-through; }
    .opt .n { margin-left: 4px; color: var(--color-brand-strong, #2f5a3c); }
    .price { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin: 0; }
    .price strong { color: var(--color-ink, #22302a); font-size: 17px; }
    .price s { color: #8a8f86; font-size: 13px; }
    .price small { color: var(--color-brand-strong, #2f5a3c); font-size: 12px; }
    .off { margin: 0; color: #8a5a12; font-size: 13px; }
    .stepper { display: inline-flex; align-items: center; justify-self: start; border: 1px solid #d6ddd1; border-radius: 999px; }
    .stepper button { width: 40px; height: 38px; border: 0; background: none; color: var(--color-brand-strong, #2f5a3c); font-size: 18px; cursor: pointer; }
    .stepper button:disabled { color: #c3c9bf; cursor: default; }
    .stepper span { min-width: 28px; text-align: center; font-weight: 600; }
    .state { padding: 32px 0; text-align: center; color: #5f6b5c; }
    .state a, .link { margin-left: 6px; border: 0; background: none; color: var(--color-brand-strong, #2f5a3c); font: inherit; cursor: pointer; text-decoration: underline; }
    .more { display: flex; justify-content: center; margin-top: 22px; }
    .ghost { min-height: 42px; padding: 0 22px; border: 1px solid var(--color-brand, #405e48); border-radius: 999px; background: #fff; color: var(--color-brand-strong, #2f5a3c); font: inherit; cursor: pointer; }
    .bar { position: fixed; left: 50%; bottom: 16px; z-index: 40; box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 24px;
      width: min(1100px, calc(100% - 24px)); padding: 14px 20px; border: 1px solid #dfe4da; border-radius: 16px; background: rgba(255, 254, 250, .97);
      box-shadow: 0 10px 32px rgba(40, 60, 45, .16); transform: translateX(-50%); }
    .progress { display: grid; gap: 4px; min-width: 0; }
    .dots { display: flex; gap: 6px; }
    .dots span { width: 12px; height: 12px; border: 1.5px solid var(--color-brand, #405e48); border-radius: 50%; }
    .dots span.on { background: var(--color-brand, #405e48); }
    .count, .hint { margin: 0; color: #4a5547; font-size: 14px; }
    .count strong { color: var(--color-ink, #22302a); font-size: 16px; }
    .count small { margin-left: 4px; color: #8a5a12; font-size: 12px; }
    .hint strong { color: var(--color-brand-strong, #2f5a3c); }
    .actions { display: flex; align-items: center; gap: 14px; }
    .actions a { color: var(--color-brand-strong, #2f5a3c); font-size: 14px; }
    .add { min-height: 44px; padding: 0 26px; border: 0; border-radius: 999px; background: var(--color-brand-strong, #2f5a3c); color: #fff; font: inherit; font-size: 15px; cursor: pointer; }
    .add:disabled { opacity: .5; cursor: default; }
    .ok, .err { flex-basis: 100%; margin: 0; font-size: 14px; }
    .ok { color: var(--color-brand-strong, #2f5a3c); }
    .err { color: #9e2f26; }
    button:focus-visible, a:focus-visible { outline: 2px solid var(--color-focus, #b9975b); outline-offset: 2px; }
    @media (max-width: 600px) {
      .mix { padding: 24px 14px 220px; }
      h1 { font-size: 22px; }
      .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .body { padding: 10px 10px 12px; }
      .bar { bottom: 8px; padding: 12px 14px; }
      .actions { width: 100%; justify-content: space-between; }
      .add { flex: 1; }
    }
  `,
})
export class MixMatchPage {
  readonly catalog = inject(CatalogApi);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  readonly isMember = inject(CartService).isMember;
  get cart() { return this.injector.get(SkuCartStore); }
  readonly nt = nt;

  private readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
  readonly combos = toSignal(inject(PromotionCombosApi).all$, { initialValue: null });
  readonly combo = computed(() => this.combos()?.find((c) => c.id === this.id() && c.kind === 'mix_match') ?? null);
  readonly headline = computed(() => (this.combo() ? comboHeadline(this.combo()!) : ''));
  readonly range = computed(() => (this.combo() ? comboRange(this.combo()!) : ''));

  readonly products = signal<PublicFamily[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly loading = signal(false);
  readonly error = signal('');
  /** Picked options (by sku id) and the option shown for each product. */
  readonly picks = signal(new Map<string, Pick>());
  private readonly shown = signal(new Map<string, string>());
  readonly added = signal(false);
  readonly failure = signal('');

  /** The cart reads its settings once per page, like the product page. */
  ngOnInit() { this.cart.init(); }
  private readonly setMeta = pageMeta();
  constructor() {
    // 頁面標題與分享描述 follow the promotion; the first product's picture is the share image.
    effect(() => {
      const c = this.combo(), first = this.products()[0];
      if (!c) return;
      const image = first?.imageUrl && /^\/api\/v2\/catalog\/assets\/[1-9]\d{0,19}$/.test(first.imageUrl) ? this.catalog.image(first.imageUrl) : undefined;
      this.setMeta({ title: c.name, path: '/offers/' + c.id, image,
        description: `${comboHeadline(c)}（${comboRange(c)}）。挑選符合的商品，每 ${c.minQuantity} 件自動成一組，結帳時折抵。` });
    });
    // A new promotion id (or the first) starts over.
    inject(ActivatedRoute).paramMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(() => {
      this.products.set([]); this.picks.set(new Map()); this.shown.set(new Map()); this.added.set(false);
      queueMicrotask(() => this.load(1));
    });
  }

  load(page: number) {
    const id = this.id();
    if (!/^[1-9]\d{0,18}$/.test(id)) return;
    this.loading.set(true); this.error.set('');
    this.catalog.list({ combo: id, limit: String(PAGE), page: String(page) }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (r) => {
        this.products.update((list) => (page === 1 ? r.items : [...list, ...r.items.filter((x) => !list.some((y) => y.familyId === x.familyId))]));
        this.total.set(Number(r.total)); this.page.set(page); this.loading.set(false);
      },
      error: () => { this.loading.set(false); this.error.set('商品載入失敗，請稍後再試。'); },
    });
  }

  /** The option shown on a product: the one picked last, else the first on sale. */
  chosen(f: PublicFamily): PublicSku | null {
    const id = this.shown().get(f.familyId);
    return f.skus.find((s) => s.skuId === id) ?? f.skus.find((s) => s.availability === 'available') ?? f.skus[0] ?? null;
  }
  choose(f: PublicFamily, s: PublicSku) { this.shown.update((m) => new Map(m).set(f.familyId, s.skuId)); }
  price(s: PublicSku) { return viewerPrice(s, this.isMember()); }
  qty(s: PublicSku) { return this.picks().get(s.skuId)?.quantity ?? 0; }
  familyCount(f: PublicFamily) { return f.skus.reduce((n, s) => n + this.qty(s), 0); }
  step(f: PublicFamily, s: PublicSku, by: 1 | -1) {
    const n = Math.max(0, Math.min(s.maxQuantity, this.qty(s) + by));
    this.picks.update((m) => { const next = new Map(m); if (n) next.set(s.skuId, { family: f, sku: s, quantity: n }); else next.delete(s.skuId); return next; });
    this.added.set(false); this.failure.set('');
  }

  readonly pickCount = computed(() => [...this.picks().values()].reduce((n, p) => n + p.quantity, 0));
  /** Unit prices of the picked items that count (特價 items do not). */
  private readonly units = computed(() => [...this.picks().values()].flatMap((p) => {
    const v = this.price(p.sku);
    return v.source === 'promotion' ? [] : Array<number>(p.quantity).fill(v.unit);
  }));
  readonly ineligible = computed(() => this.pickCount() - this.units().length);
  readonly estimate = computed(() => (this.combo() ? mixEstimate(this.combo()!, this.units()) : { count: 0, sets: 0, missing: 0, saving: 0 }));
  /** One dot per item of the set being filled (all filled when the picks make whole sets). */
  readonly dots = computed(() => {
    const n = this.combo()?.minQuantity ?? 0, e = this.estimate();
    const inSet = e.count && e.count % n === 0 ? n : e.count % n;
    return Array.from({ length: n }, (_, i) => i < inSet);
  });

  addAll() {
    const parts = [...this.picks().values()];
    if (!parts.length) return;
    // Guests are added at once; members after the cart is saved (the bar shows the result either way).
    const ok = this.cart.addSet(parts);
    this.added.set(ok);
    this.failure.set(ok ? '' : this.cart.error() || '購物車正在更新，請稍候再試');
    if (ok) this.picks.set(new Map());
  }
}
