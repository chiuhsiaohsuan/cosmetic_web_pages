import { Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, firstValueFrom, forkJoin, of } from 'rxjs';
import { SkuCartStore } from '../catalog/sku-cart';
import { CatalogApi, PublicFamily } from '../catalog/catalog-api';

/** An order line as either order page gives it: the product option it recorded (sku_snapshot or product_snapshot). */
export interface BuyAgainLine { quantity: number | string; product_name?: string; product_name_snapshot?: string; sku_snapshot?: any; product_snapshot?: any; }
interface Wanted { skuId: string; familyId: string; name: string; quantity: number; }

/** The options of an order's lines (lines without a recorded option, e.g. older orders, are left out). */
export function buyAgainLines(items: BuyAgainLine[]): Wanted[] {
  const wanted = new Map<string, Wanted>();
  for (const i of items || []) {
    let s = i.sku_snapshot ?? i.product_snapshot;
    if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = null; } }
    if (!s?.skuId || !s?.familyId) continue;
    const base = i.product_name ?? i.product_name_snapshot ?? '商品';
    const prior = wanted.get(String(s.skuId));
    wanted.set(String(s.skuId), { skuId: String(s.skuId), familyId: String(s.familyId), name: s.label ? `${base}（${s.label}）` : base,
      quantity: (prior?.quantity ?? 0) + Number(i.quantity) });
  }
  return [...wanted.values()];
}

/**
 * 再買一次: the order's options go back into the cart at the same quantities (added to what is there, up to what can
 * be bought). Options no longer on sale or sold out are left out and named; then the cart page opens.
 */
@Component({
  selector: 'app-buy-again',
  template: `
    @if (lines().length && skuCart.enabled()) {
      <div class="buy-again">
        <button type="button" class="buy-again-btn member-plain" (click)="run()" [disabled]="busy()">{{ busy() ? '加入中…' : '再買一次' }}</button>
        @if (note()) { <p class="buy-again-note" role="alert">{{ note() }}</p> }
      </div>
    }
  `,
  styles: `
    .buy-again { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; margin: 10px 0 4px; }
    .buy-again-btn { min-height: 40px; padding: 8px 20px; border: 1px solid #34563f; border-radius: 8px; background: #fff; color: #34563f; font: inherit; cursor: pointer; }
    .buy-again-btn:hover:not(:disabled) { background: #eff3eb; }
    .buy-again-btn:disabled { opacity: .6; cursor: not-allowed; }
    .buy-again-note { margin: 0; color: #8b3d35; font-size: 14px; }
  `,
})
export class BuyAgain {
  items = input<BuyAgainLine[]>([]);
  readonly skuCart = inject(SkuCartStore);
  private catalog = inject(CatalogApi);
  private router = inject(Router);
  lines = computed(() => buyAgainLines(this.items()));
  busy = signal(false);
  note = signal('');
  async run() {
    if (this.busy()) return;
    this.busy.set(true);
    this.note.set('');
    try {
      const wanted = this.lines();
      const ids = [...new Set(wanted.map((w) => w.familyId))];
      const families = await firstValueFrom(forkJoin(ids.map((id) => this.catalog.family(id).pipe(catchError(() => of(null as PublicFamily | null))))));
      const byId = new Map(ids.map((id, n) => [id, families[n]]));
      const inCart = new Map(this.skuCart.lines().map((l) => [l.skuId, l.quantity]));
      const items: { skuId: string; quantity: number }[] = [], skipped: string[] = [];
      for (const w of wanted) {
        const f = byId.get(w.familyId), sku = f?.productKind === 'fixed_physical' ? f.skus.find((x) => x.skuId === w.skuId) : undefined;
        const have = inCart.get(w.skuId) ?? 0, total = sku ? Math.min(have + w.quantity, sku.maxQuantity) : 0;
        if (!sku || sku.availability !== 'available' || total <= have) skipped.push(w.name);
        else items.push({ skuId: w.skuId, quantity: total });
      }
      if (!items.length) { this.note.set('這張訂單的商品目前都無法購買（已下架、售完或購物車內已達可購買數量）。'); return; }
      if (!(await this.skuCart.setMany(items))) { this.note.set(this.skuCart.error() || '加入購物車失敗，請稍後再試。'); return; }
      if (skipped.length) this.skuCart.message.set(`已加入購物車；以下商品目前無法購買，未加入：${skipped.join('、')}`);
      void this.router.navigate(['/cart']);
    } finally { this.busy.set(false); }
  }
}
