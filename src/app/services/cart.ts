import { Injectable, signal, computed, inject, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient } from '@angular/common/http';
import { of } from 'rxjs';
import { AuthService } from './auth';
import { environment } from '../../enviroments/enviroment';
import { productPrices, productPriceStrings } from '../shared/product-pricing';
import { sumMoney, multiplyMoney, subtractMoney } from '../shared/money';
import { Tier, tierOf } from '../shared/member-tier';
@Injectable({ providedIn: 'root' })
export class CartService {
  cartItems = signal<any[]>([]);
  isMember = signal(false);
  /** 會員等級 (084) of the signed-in member, for tier-only offer hints ('white' for guests). */
  memberTier = signal<Tier>('white');
  loading = signal(false);
  busy = signal(false);
  error = signal('');
  message = signal('');
  canRetryMerge = signal(false);
  private guests: any[] = [];
  private owner: string | null = null;
  private generation = 0;
  private readSerial = 0;
  private pending: { owner: string; items: { product_id: number; quantity: number }[] } | null =
    null;
  private apiUrl = `${environment.apiUrl}/cart`;
  private destroy = inject(DestroyRef);
  totalQuantity = computed(() => this.cartItems().reduce((n, item) => n + item.quantity, 0));
  regularTotal = computed(() =>
    Number(sumMoney(this.cartItems().map(item => multiplyMoney(productPriceStrings(item).regular, item.quantity)))),
  );
  memberTotal = computed(() =>
    Number(sumMoney(this.cartItems().map(item => multiplyMoney(productPriceStrings(item).member, item.quantity)))),
  );
  totalPrice = computed(() => (this.isMember() ? this.memberTotal() : this.regularTotal()));
  memberDiscount = computed(() => (this.isMember() ? Number(subtractMoney(this.regularTotal(), this.totalPrice())) : 0));
  potentialSavings = computed(() => Number(subtractMoney(this.regularTotal(), this.memberTotal())));
  constructor(
    private http: HttpClient,
    private authService: AuthService,
  ) {
    this.authService.loginStatus$?.pipe(takeUntilDestroyed(this.destroy)).subscribe((logged) => {
      if (!logged) this.useGuestCart();
      else { this.isMember.set(this.authService.getUser?.()?.role !== 'guest'); this.memberTier.set(tierOf(this.authService.getUser?.())); }
    });
  }
  unitPrice(item: any) {
    const p = productPrices(item);
    return this.isMember() ? p.member : p.regular;
  }
  lineTotal(item: any) { return multiplyMoney(this.unitPrice(item), item.quantity); }
  lineDiscount(item: any) { return multiplyMoney(subtractMoney(this.regularPrice(item), this.unitPrice(item)), item.quantity); }
  regularPrice(item: any) {
    return productPrices(item).regular;
  }
  useGuestCart() {
    if (this.owner !== null) {
      this.guests = [];
      this.pending = null;
    }
    this.owner = null;
    this.generation++;
    this.isMember.set(false);
    this.memberTier.set('white');
    this.loading.set(false);
    this.busy.set(false);
    this.error.set('');
    this.canRetryMerge.set(false);
    this.cartItems.set([...this.guests]);
  }
  private current(userId: string, epoch: number) {
    return (
      this.owner === userId &&
      this.generation === epoch &&
      String(this.authService.getUser()?.id) === userId
    );
  }
  loadCart(user_id: number) {
    const user = this.authService.getUser();
    if (!user || String(user.id) !== String(user_id)) return;
    const key = String(user_id);
    if (this.owner === key && (this.loading() || this.busy())) return;
    if (this.owner !== key) {
      if (this.owner !== null) {
        this.guests = [];
        this.pending = null;
      }
      this.owner = key;
      this.generation++;
      this.busy.set(false); this.canRetryMerge.set(false); this.message.set('');
      this.cartItems.set([]);
    }
    this.isMember.set(true);
    this.memberTier.set(tierOf(user));
    this.loading.set(true);
    this.error.set('');
    const epoch = this.generation;
    const read = ++this.readSerial;
    this.http.get<any[]>(`${this.apiUrl}/${user_id}`).subscribe({
      next: (rows) => {
        if (read !== this.readSerial || !this.current(key, epoch)) return;
        this.loading.set(false);
        if (this.pending) {
          if (
            this.pending.owner === key &&
            this.pending.items.every((p) =>
              rows.some((r) => Number(r.product_id) === p.product_id && r.quantity === p.quantity),
            )
          ) {
            this.guests = [];
            this.pending = null;
            this.canRetryMerge.set(false);
            this.cartItems.set(rows);
          } else {
            this.cartItems.set(rows);
            this.canRetryMerge.set(true);
            this.error.set('訪客商品尚未完成合併，請確認後再次合併。');
          }
          return;
        }
        if (this.guests.length) {
          this.pending = {
            owner: key,
            items: this.guests.map((g) => ({
              product_id: Number(g.id),
              quantity:
                g.quantity +
                rows
                  .filter((r) => Number(r.product_id) === Number(g.id))
                  .reduce((n, r) => n + r.quantity, 0),
            })),
          };
          this.mergeGuest();
        } else this.cartItems.set(rows);
      },
      error: () => {
        if (read === this.readSerial && this.current(key, epoch)) {
          this.loading.set(false);
          this.error.set('購物車讀取失敗，請重新讀取；目前畫面不代表沒有商品。');
        }
      },
    });
  }
  mergeGuest() {
    const pending = this.pending;
    if (!pending || this.busy() || String(this.authService.getUser()?.id) !== pending.owner) return;
    const epoch = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.canRetryMerge.set(false);
    this.http.put(`${this.apiUrl}/set-items`, { items: pending.items }).subscribe({
      next: () => {
        if (!this.current(pending.owner, epoch)) return;
        this.busy.set(false);
        this.pending = null;
        this.guests = [];
        this.message.set('訪客商品已合併，已套用會員價');
        this.loadCart(Number(pending.owner));
      },
      error: (e) => {
        if (this.current(pending.owner, epoch)) {
          this.busy.set(false);
          this.error.set(
            e.status === 0
              ? '合併結果不明，請先重新讀取確認，不會自動重送。'
              : e.error?.message || '合併失敗，請重新讀取確認。',
          );
        }
      },
    });
  }
  hasGuestMerge() {
    return this.pending !== null;
  }
  discardGuest() {
    if (this.busy() || !this.pending) return;
    this.guests = [];
    this.pending = null;
    this.canRetryMerge.set(false);
    this.error.set('');
    const user = this.authService.getUser();
    if (user) this.loadCart(user.id);
  }
  addToCart(product: any) {
    const q = Number(product.quantity ?? 1);
    if (!Number.isSafeInteger(q) || q < 1) return;
    const user = this.authService.getUser();
    this.message.set('');
    this.error.set('');
    if (!user) {
      const prior = this.guests.find((x) => String(x.id) === String(product.id));
      if (
        Number.isFinite(Number(product.stock)) &&
        (prior?.quantity || 0) + q > Number(product.stock)
      ) {
        this.error.set('商品庫存不足');
        return;
      }
      this.guests = prior
        ? this.guests.map((x) => (x === prior ? { ...x, quantity: x.quantity + q } : x))
        : [...this.guests, { ...product, quantity: q }];
      this.cartItems.set([...this.guests]);
      this.isMember.set(false);
      this.message.set('商品已加入購物車');
      return;
    }
    if (this.busy() || this.loading() || this.pending) return;
    const key = String(user.id),
      epoch = this.generation;
    this.busy.set(true);
    this.http.post(`${this.apiUrl}/add`, { product_id: product.id, quantity: q }).subscribe({
      next: () => {
        if (String(this.authService.getUser()?.id) === key && epoch === this.generation) {
          this.busy.set(false);
          this.message.set('商品已加入購物車');
          this.loadCart(user.id);
        }
      },
      error: (e) => {
        if (String(this.authService.getUser()?.id) === key && epoch === this.generation) {
          this.busy.set(false);
          this.error.set(e.error?.message || '加入失敗，請重新讀取確認');
        }
      },
    });
  }
  private quantity(id: number, delta: number) {
    if (this.busy() || this.loading() || this.pending) return;
    const item = this.cartItems().find((x) => x.id === id);
    if (!item) return;
    const next = item.quantity + delta;
    this.error.set('');
    if (!this.authService.getUser()) {
      if (next > Number(item.stock ?? Infinity)) { this.error.set('庫存不足，請減少數量'); return; }
      this.guests =
        next > 0
          ? this.guests.map((x) => (x.id === id ? { ...x, quantity: next } : x))
          : this.guests.filter((x) => x.id !== id);
      this.cartItems.set([...this.guests]);
      return;
    }
    const key = this.owner,
      epoch = this.generation;
    this.busy.set(true);
    (next > 0 ? this.updateQuantity(id, next) : this.removeItem(id)).subscribe({
      next: () => {
        if (key && this.current(key, epoch)) {
          this.busy.set(false);
          this.loadCart(Number(key));
        }
      },
      error: (e) => {
        if (key && this.current(key, epoch)) {
          this.busy.set(false);
          this.error.set(e.error?.message || '更新失敗，請重新讀取');
        }
      },
    });
  }
  increaseQuantity(id: number) {
    this.quantity(id, 1);
  }
  decreaseQuantity(id: number) {
    this.quantity(id, -1);
  }
  getCartItems() {
    return this.cartItems();
  }
  removeItem(id: number) {
    if (!this.authService.getUser()) {
      this.guests = this.guests.filter((x) => x.id !== id);
      this.cartItems.set([...this.guests]);
      return of({});
    }
    return this.http.delete(`${this.apiUrl}/${id}`);
  }
  clearCart() {
    this.cartItems.set([]);
  }
  resetAll() {
    this.guests = [];
    this.pending = null;
    this.owner = null;
    this.generation++;
    this.cartItems.set([]);
    this.error.set('');
    this.message.set('');
    this.busy.set(false);
    this.loading.set(false);
    this.canRetryMerge.set(false);
  }
  removeFromCart(id: number) {
    if (this.busy() || this.loading() || this.pending) return;
    this.error.set('');
    const user = this.authService.getUser(),
      epoch = this.generation;
    this.busy.set(true);
    this.removeItem(id).subscribe({
      next: () => {
        if (epoch !== this.generation) return;
        this.busy.set(false);
        if (user) this.loadCart(user.id);
      },
      error: (e) => {
        if (epoch !== this.generation) return;
        this.busy.set(false);
        this.error.set(e.error?.message || '移除失敗，請重新讀取');
      },
    });
  }
  updateQuantity(id: number, quantity: number) {
    return this.http.put(`${this.apiUrl}/update/${id}`, { quantity });
  }
}
