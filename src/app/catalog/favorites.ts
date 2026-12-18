import { Component, Injectable, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { CartService } from '../services/cart';

const BASE = environment.apiUrl + '/v2/favorites';

/** 收藏清單 (schema 074): the member's saved products, shared by the ♡ buttons, 我的收藏 and the cart. */
@Injectable({ providedIn: 'root' })
export class FavoritesStore {
  private http = inject(HttpClient);
  readonly member = inject(CartService).isMember;
  /** Product (family) ids, newest first. */
  readonly ids = signal<string[]>([]);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly count = computed(() => this.ids().length);
  private loading = false;

  constructor() {
    effect(() => {
      if (!this.member()) { untracked(() => { this.ids.set([]); this.loaded.set(false); }); return; }
      untracked(() => this.load());
    });
  }
  load() {
    if (this.loading) return;
    this.loading = true;
    this.http.get<{ familyIds: string[] }>(BASE, { withCredentials: true }).subscribe({
      next: (r) => { this.loading = false; this.ids.set((r?.familyIds ?? []).map(String)); this.loaded.set(true); },
      error: () => { this.loading = false; this.loaded.set(true); },
    });
  }
  has(familyId: string | null | undefined) { return !!familyId && this.ids().includes(String(familyId)); }
  /** Adds or removes; resolves to whether it is now a favourite (unchanged when the request failed). */
  async set(familyId: string, favorite: boolean): Promise<boolean> {
    const id = String(familyId);
    this.busy.set(true);
    this.error.set('');
    try {
      await firstValueFrom(favorite ? this.http.put(`${BASE}/${id}`, {}, { withCredentials: true }) : this.http.delete(`${BASE}/${id}`, { withCredentials: true }));
      this.ids.update((list) => (favorite ? [id, ...list.filter((x) => x !== id)] : list.filter((x) => x !== id)));
      return favorite;
    } catch (e: unknown) {
      this.error.set((e as { error?: { message?: string } })?.error?.message || '收藏暫時無法處理，請稍後再試');
      return !favorite;
    } finally { this.busy.set(false); }
  }
}

/** ♡ 收藏 on a product: members save it; a guest is sent to sign in first. */
@Component({
  selector: 'app-favorite-button',
  template: `<button type="button" class="fav" [class.on]="on()" [class.square]="square()" [attr.aria-pressed]="on()" [attr.aria-label]="on() ? '取消收藏' : '加入收藏'"
      [title]="on() ? '取消收藏' : '加入收藏'" (click)="toggle()" [disabled]="store.busy()">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5 4.6 13.3a4.8 4.8 0 0 1 0-6.8 4.7 4.7 0 0 1 6.7 0l.7.7.7-.7a4.7 4.7 0 0 1 6.7 0 4.8 4.8 0 0 1 0 6.8Z"/></svg>
      @if (withText()) { <span>{{ on() ? '已收藏' : '收藏' }}</span> }
    </button>`,
  host: { '[class.square-host]': 'square()' },
  styles: `
    :host.square-host { display: flex; flex: none; }
    .fav.square { width: 52px; min-height: 52px; padding: 0; border-radius: 10px; border-color: #c9d3c5; }
    .fav.square svg { width: 22px; height: 22px; }
    .fav { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; min-width: 40px; padding: 0 12px; border: 1px solid #d5dbd0; border-radius: 999px; background: #fff; color: #5d6b60; font: inherit; font-size: 14px; cursor: pointer; justify-content: center; }
    .fav svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; }
    .fav.on { color: #b5475a; border-color: #e7bcc4; }
    .fav.on svg { fill: currentColor; }
    .fav:hover:not(:disabled) { background: #fbf3f4; }
    .fav:disabled { opacity: .6; cursor: default; }
    .fav:focus-visible { outline: 2px solid #456a4f; outline-offset: 2px; }
  `,
})
export class FavoriteButton {
  readonly familyId = input.required<string>();
  readonly withText = input(true);
  /** The 52px square of the product page's buy row (next to the cart icon). */
  readonly square = input(false);
  readonly store = inject(FavoritesStore);
  private router = inject(Router);
  on() { return this.store.has(this.familyId()); }
  toggle() {
    if (!this.store.member()) { void this.router.navigate(['/login'], { queryParams: { returnUrl: this.router.url } }); return; }
    void this.store.set(this.familyId(), !this.on());
  }
}
