import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../services/auth';
import { PointsMallCheckoutApi, PublicMallItem } from '../services/points-mall-checkout';

export interface MallCartItem {
  skuId: string; name: string; label: string; imageId: string | null; pointsEach: number; perOrderLimit: number; quantity: number;
}
type Destination = Record<string, unknown>;

/**
 * Points-mall items in the shopping cart. Kept in this browser per member (points are only redeemable
 * when signed in); points and stock are checked again by the server at checkout.
 */
@Injectable({ providedIn: 'root' })
export class MallCartStore {
  private readonly auth = inject(AuthService);
  private readonly api = inject(PointsMallCheckoutApi);
  private owner = '';
  readonly items = signal<MallCartItem[]>([]);
  readonly totalPoints = computed(() => this.items().reduce((sum, i) => sum + i.pointsEach * i.quantity, 0));
  readonly count = computed(() => this.items().reduce((sum, i) => sum + i.quantity, 0));

  private key() { return 'mall-cart:' + this.owner; }
  /** Loads the signed-in member's list (guests have none). */
  sync() {
    const user = this.auth.getUser();
    const owner = user?.role === 'member' ? String(user.id) : '';
    if (owner === this.owner && (owner || !this.items().length)) return;
    this.owner = owner;
    if (!owner) { this.items.set([]); return; }
    try { this.items.set(JSON.parse(localStorage.getItem(this.key()) || '[]').filter((i: MallCartItem) => i && typeof i.skuId === 'string')); }
    catch { this.items.set([]); }
  }
  private save(items: MallCartItem[]) {
    this.items.set(items);
    try { if (this.owner) localStorage.setItem(this.key(), JSON.stringify(items)); } catch { /* storage unavailable: keep in memory */ }
  }
  add(item: PublicMallItem, quantity: number) {
    this.sync();
    if (!this.owner) return false;
    const existing = this.items().find((i) => i.skuId === item.skuId);
    const next = Math.min(item.perOrderLimit, (existing?.quantity ?? 0) + quantity);
    const row: MallCartItem = { skuId: item.skuId, name: item.name, label: item.label, imageId: item.imageId,
      pointsEach: item.pointsEach, perOrderLimit: item.perOrderLimit, quantity: next };
    this.save(existing ? this.items().map((i) => (i.skuId === item.skuId ? row : i)) : [...this.items(), row]);
    return true;
  }
  set(skuId: string, quantity: number) {
    this.save(quantity <= 0 ? this.items().filter((i) => i.skuId !== skuId)
      : this.items().map((i) => (i.skuId === skuId ? { ...i, quantity: Math.min(quantity, i.perOrderLimit) } : i)));
  }
  clear() { this.save([]); }

  /**
   * Redeems the cart. With linkedOrderId the redemption ships with that general order: no separate
   * shipping fee, and points are only deducted once the general order is paid.
   */
  async redeem(deliveryCode: string, destination: Destination, linkedOrderId: string | null = null) {
    const quote = await firstValueFrom(this.api.quote({ items: this.items().map((i) => ({ skuId: i.skuId, quantity: i.quantity })), deliveryCode, destination }));
    const request = { ...quote.request, ...(linkedOrderId ? { linkedOrderId, expectedShippingFee: '0.00' } : {}) };
    const result = await firstValueFrom(this.api.write(false, 'redeem', request, crypto.randomUUID()));
    this.clear();
    return result as { orderId: string; paymentState: string; shippingFee?: string };
  }
}
