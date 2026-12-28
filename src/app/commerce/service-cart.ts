import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../services/auth';
import { environment } from '../../enviroments/enviroment';

export interface ServiceCartItem {
  serviceId: string;
  name: string;
  price: number;
  memberPrice: number | null;
  imageUrl: string | null;
  /** 包堂: the plan bought (name already says「（N 堂）」); absent for 單堂. */
  packageId?: string | null;
  sessions?: number;
}
export interface ServiceContact { name: string; phone: string; email: string }
export interface ServiceCheckoutResult { created: { serviceId: string; name: string; orderId: string | null }[]; failed: { serviceId: string; name: string; message: string; unknown: boolean }[] }

/**
 * Treatments in the shopping cart. A treatment is bought as its own order (no shipping, booked after payment),
 * so the cart checks treatments out separately from goods: one treatment order per treatment.
 * The list is kept in this browser per member; price and availability are confirmed again at checkout.
 */
@Injectable({ providedIn: 'root' })
export class ServiceCartStore {
  private readonly auth = inject(AuthService);
  constructor() {
    // Keep the list in step with who is signed in (a template may only read it).
    this.auth.loginStatus$?.subscribe(() => queueMicrotask(() => this.sync()));
  }
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiUrl + '/commerce';
  private owner = '';
  readonly items = signal<ServiceCartItem[]>([]);
  readonly count = computed(() => this.items().length);
  readonly total = computed(() => this.items().reduce((sum, i) => sum + (i.memberPrice ?? i.price), 0));
  /** Idempotency keys survive a retry of the same treatment so an unclear result is never doubled. */
  private keys = new Map<string, string>();

  private key() { return 'service-cart:' + this.owner; }
  sync() {
    const user = this.auth.getUser();
    const owner = user?.role === 'member' ? String(user.id) : '';
    if (owner === this.owner && (owner || !this.items().length)) return;
    this.owner = owner;
    if (!owner) { this.items.set([]); return; }
    try {
      const rows = JSON.parse(localStorage.getItem(this.key()) || '[]');
      this.items.set(Array.isArray(rows) ? rows.filter((i: ServiceCartItem) => i && /^[1-9][0-9]*$/.test(String(i.serviceId))) : []);
    } catch { this.items.set([]); }
  }
  private save(items: ServiceCartItem[]) {
    this.items.set(items);
    try { if (this.owner) localStorage.setItem(this.key(), JSON.stringify(items)); } catch { /* storage unavailable: keep in memory */ }
  }
  /** Adds a treatment once; choosing another plan (單堂 / 包堂) of a treatment already in the cart replaces it. Returns false for guests/admins. */
  add(item: ServiceCartItem) {
    this.sync();
    if (!this.owner) return false;
    const at = this.items().findIndex((i) => i.serviceId === item.serviceId);
    if (at < 0) this.save([...this.items(), item]);
    else if ((this.items()[at].packageId ?? null) !== (item.packageId ?? null)) this.save(this.items().map((i, n) => (n === at ? item : i)));
    return true;
  }
  /** Read-only (templates call it while rendering, where writing a signal is not allowed); the list follows the sign-in via the constructor. */
  has(serviceId: string) { return this.items().some((i) => i.serviceId === String(serviceId)); }
  /** The treatment is in the cart with this plan (null = 單堂). */
  hasPlan(serviceId: string, packageId: string | null) { return this.items().some((i) => i.serviceId === String(serviceId) && (i.packageId ?? null) === packageId); }
  remove(serviceId: string) { this.save(this.items().filter((i) => i.serviceId !== serviceId)); }

  /**
   * 合併匯款: ties the orders of this checkout to ONE bank transfer (2-10 orders, all just created, unpaid).
   * The key is reused for a retry of the same set so an unclear result is never doubled.
   */
  private groupKeys = new Map<string, string>();
  async createGroup(orderIds: string[]): Promise<{ groupId: string; orderIds: string[]; total: string }> {
    const ids = [...orderIds].sort((a, b) => Number(a) - Number(b));
    const tag = ids.join(',');
    let key = this.groupKeys.get(tag);
    if (!key) { key = crypto.randomUUID(); this.groupKeys.set(tag, key); }
    const r = await firstValueFrom(this.http.post<{ groupId: string; orderIds: string[]; total: string }>(this.base + '/payment-groups', { orderIds: ids }, { headers: { 'Idempotency-Key': key } }));
    this.groupKeys.delete(tag);
    return r;
  }

  /** Creates one treatment order per treatment (fresh 5-minute quote each); successful ones leave the cart. */
  async checkout(contact: ServiceContact): Promise<ServiceCheckoutResult> {
    const result: ServiceCheckoutResult = { created: [], failed: [] };
    for (const item of [...this.items()]) {
      try {
        const quote = await firstValueFrom(this.http.post<{ quoteToken: string }>(this.base + '/services/' + encodeURIComponent(item.serviceId) + '/quote', item.packageId ? { packageId: item.packageId } : {}));
        const tag = item.serviceId + ':' + (item.packageId ?? '');
        let key = this.keys.get(tag);
        if (!key) { key = crypto.randomUUID(); this.keys.set(tag, key); }
        const order = await firstValueFrom(this.http.post<{ orderId?: string | number; order_id?: string | number }>(this.base + '/service-orders',
          { quoteToken: quote.quoteToken, name: contact.name, phone: contact.phone, email: contact.email }, { headers: { 'Idempotency-Key': key } }));
        this.keys.delete(tag);
        this.remove(item.serviceId);
        const id = order?.orderId ?? order?.order_id ?? null;
        result.created.push({ serviceId: item.serviceId, name: item.name, orderId: id === null ? null : String(id) });
      } catch (e) {
        const err = e as HttpErrorResponse;
        const unknown = !(err instanceof HttpErrorResponse) || err.status === 0 || err.status >= 500 || err.error?.outcome === 'unknown';
        if (!unknown) this.keys.delete(item.serviceId + ':' + (item.packageId ?? ''));
        result.failed.push({ serviceId: item.serviceId, name: item.name, unknown,
          message: unknown ? '結果尚未確認，請先到「我的訂單」查看，確認沒有成立再重新送出。' : (err.error?.message || '此療程目前無法購買，請移除後重新選擇。') });
      }
    }
    return result;
  }
}
