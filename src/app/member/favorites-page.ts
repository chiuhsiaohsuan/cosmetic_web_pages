import { Component, effect, inject, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, of } from 'rxjs';
import { CatalogApi, PublicFamily } from '../catalog/catalog-api';
import { FavoritesStore } from '../catalog/favorites';

/** 我的收藏 (schema 074): the member's saved products, newest first; one no longer on sale says so and can be removed. */
@Component({
  selector: 'app-favorites-page',
  imports: [DecimalPipe, RouterLink],
  template: `<section class="fav-page" aria-labelledby="fav-title">
    <h2 id="fav-title">我的收藏 @if (store.count()) { <span class="count">（{{ store.count() }}）</span> }</h2>
    @if (store.error()) { <p class="error" role="alert">{{ store.error() }}</p> }
    @if (!store.loaded() || loading()) {
      <p role="status">正在讀取收藏…</p>
    } @else if (!store.count()) {
      <div class="empty">
        <p>還沒有收藏的商品。在商品頁按 ♡ 即可加入收藏。</p>
        <a class="browse" routerLink="/products">去逛逛</a>
      </div>
    } @else {
      <ul class="grid">
        @for (row of rows(); track row.id) {
          <li class="card" [class.gone]="!row.family">
            @if (row.family; as f) {
              <a class="thumb" [routerLink]="['/products/family', f.familyId]"><img [src]="api.image(f.imageUrl)" [alt]="f.name" loading="lazy" decoding="async" /></a>
              <div class="body">
                <a class="name" [routerLink]="['/products/family', f.familyId]">{{ f.name }}</a>
                @if (price(f); as p) { <p class="price">{{ p.label }} NT$ {{ p.value | number: '1.0-0' }}{{ p.from ? ' 起' : '' }}</p> }
                @if (f.availability === 'sold_out') { <p class="out">目前售完</p> }
              </div>
            } @else {
              <div class="thumb blank" aria-hidden="true"></div>
              <div class="body"><p class="name">此商品已下架</p></div>
            }
            <div class="ops">
              @if (row.family) { <a class="view" [routerLink]="['/products/family', row.id]">查看商品</a> }
              <button type="button" class="member-plain drop" (click)="remove(row.id)" [disabled]="store.busy()" [attr.aria-label]="'取消收藏 ' + (row.family?.name || '此商品')">取消收藏</button>
            </div>
          </li>
        }
      </ul>
    }
  </section>`,
  styles: `
    .fav-page h2 { margin: 0 0 16px; }
    .count { font-size: 15px; color: #5d6b60; }
    .empty { text-align: center; padding: 32px 0; }
    .browse { display: inline-flex; margin-top: 8px; }
    .grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 16px; }
    @media (max-width: 600px) { .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; } }
    .card { display: flex; flex-direction: column; border: 1px solid #dce2d8; border-radius: 12px; background: #fff; overflow: hidden; }
    .thumb { display: block; aspect-ratio: 1; background: #f3f5ef; }
    .thumb img { width: 100%; height: 100%; object-fit: contain; }
    .body { padding: 12px 14px 4px; flex: 1; }
    .body p { margin: 4px 0 0; }
    .name { font-weight: 600; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
    a.name:hover { text-decoration: underline; }
    .price { color: #34563f; }
    .out { color: #8b3d35; font-size: 13px; }
    .gone .name { color: #8a8f86; }
    .ops { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 14px 14px; }
    .view { font-size: 14px; }
    .drop { min-height: 36px; padding: 0 10px; border: 1px solid #d5dbd0; border-radius: 7px; background: #fff; color: #5d6b60; font: inherit; font-size: 13px; cursor: pointer; }
    .drop:hover:not(:disabled) { background: #fbf3f4; color: #8b3d35; }
    .error { color: #8b3d35; }
  `,
})
export class FavoritesPage {
  readonly store = inject(FavoritesStore);
  readonly api = inject(CatalogApi);
  readonly rows = signal<{ id: string; family: PublicFamily | null }[]>([]);
  readonly loading = signal(false);
  private shown = '';

  constructor() {
    if (this.store.member() && !this.store.loaded()) this.store.load();
    // Read the products whenever the list itself changes (a removal just drops its row).
    effect(() => {
      const ids = this.store.ids();
      if (!this.store.loaded()) return;
      untracked(() => this.read(ids));
    });
  }
  private read(ids: string[]) {
    const known = new Map(this.rows().map((r) => [r.id, r.family]));
    const missing = ids.filter((id) => !known.has(id));
    if (!missing.length) { this.rows.set(ids.map((id) => ({ id, family: known.get(id) ?? null }))); return; }
    const key = ids.join(',');
    if (key === this.shown) return;
    this.shown = key;
    this.loading.set(true);
    forkJoin(missing.map((id) => this.api.family(id).pipe(catchError(() => of(null))))).subscribe((found) => {
      missing.forEach((id, i) => known.set(id, found[i]));
      this.rows.set(this.store.ids().map((id) => ({ id, family: known.get(id) ?? null })));
      this.loading.set(false);
    });
  }
  /** Member price when there is one, else the regular price (the lowest, with 起 for several options). */
  price(f: PublicFamily): { label: string; value: string; from: boolean } | null {
    const p = f.priceSummary;
    if (p.member) return { label: '會員價', value: p.member.min, from: p.member.from || p.member.min !== p.member.max };
    if (p.regular) return { label: '', value: p.regular.min, from: p.regular.from || p.regular.min !== p.regular.max };
    return null;
  }
  remove(id: string) { void this.store.set(id, false); }
}
