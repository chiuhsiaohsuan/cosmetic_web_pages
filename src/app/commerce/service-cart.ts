import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../services/auth';
import { environment } from '../../enviroments/enviroment';
import { CouponChoice, CouponOption } from '../services/coupons';

export interface ServiceCartItem {
  serviceId: string;
  name: string;
  price: number;
  memberPrice: number | null;
  imageUrl: string | null;
  /** 包堂: the plan bought (name already says「（N 堂）」); absent for 單堂. */
  packageId?: string | null;
  sessions?: number;
  /** 優惠券 (087; 療程首次體驗券 單堂 only): what the member chose and what it took off at the last check (whole NT$). */
  coupon?: CouponChoice | null;
  couponName?: string;
  couponDiscount?: number;
}
/** What a treatment quote says about a coupon. */
interface ServiceQuote { quoteToken: string; pricing: { total: string; couponDiscount?: string | null }; coupon: { name: string } | null; couponRejected: { message: string } | null; couponOptions: CouponOption[] }
export interface ServiceContact { name: string; phone: string; email: string }
export interface ServiceCheckoutResult { created: { serviceId: string; name: string; orderId: string | null; storedValue?: { used: number; due: number; paid: boolean } }[]; failed: { serviceId: string; name: string; message: string; unknown: boolean }[] }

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
  readonly total = computed(() => this.items().reduce((sum, i) => sum + this.price(i), 0));
  /** What a treatment costs after its 療程首次體驗券. */
  price(i: ServiceCartItem) { return Math.max(0, (i.memberPrice ?? i.price) - (i.coupon ? i.couponDiscount ?? 0 : 0)); }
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

  private quote(item: ServiceCartItem, coupon: CouponChoice | null) {
    const body = { ...(item.packageId ? { packageId: item.packageId } : {}), ...(coupon ? { coupon } : {}) };
    return firstValueFrom(this.http.post<ServiceQuote>(this.base + '/services/' + encodeURIComponent(item.serviceId) + '/quote', body));
  }
  /** The member's coupons for this treatment (單堂 or 包堂), each with what it takes off, or why not. */
  async trialOptions(serviceId: string): Promise<CouponOption[]> {
    const item = this.items().find((i) => i.serviceId === serviceId);
    if (!item) return [];
    return (await this.quote(item, null)).couponOptions ?? [];
  }
  /** Checks a coupon on a treatment and keeps it with the item; returns why not when it cannot be used. */
  async applyCoupon(serviceId: string, coupon: CouponChoice): Promise<string | null> {
    const item = this.items().find((i) => i.serviceId === serviceId);
    if (!item) return '找不到這項療程';
    const q = await this.quote(item, coupon);
    if (q.couponRejected || !q.coupon) return q.couponRejected?.message || '此優惠券無法使用';
    const couponDiscount = Math.round(Number(q.pricing?.couponDiscount ?? 0));
    this.save(this.items().map((i) => (i.serviceId === serviceId ? { ...i, coupon, couponName: q.coupon!.name, couponDiscount } : i)));
    return null;
  }
  clearCoupon(serviceId: string) {
    this.save(this.items().map((i) => { if (i.serviceId !== serviceId) return i; const { coupon: _c, couponName: _n, couponDiscount: _d, ...rest } = i; return rest; }));
  }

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
  async checkout(contact: ServiceContact, { useStoredValue = false }: { useStoredValue?: boolean } = {}): Promise<ServiceCheckoutResult> {
    const result: ServiceCheckoutResult = { created: [], failed: [] };
    for (const item of [...this.items()]) {
      try {
        const coupon = item.coupon ?? null;
        const quote = await this.quote(item, coupon);
        // The chosen coupon must still apply: never place the order at a price the member did not see.
        if (coupon && (quote.couponRejected || !quote.coupon)) {
          this.clearCoupon(item.serviceId);
          result.failed.push({ serviceId: item.serviceId, name: item.name, unknown: false, message: (quote.couponRejected?.message || '優惠券已無法使用') + '；已取消套用，請確認金額後再送出。' });
          continue;
        }
        const off = coupon ? Math.round(Number(quote.pricing?.couponDiscount ?? 0)) : 0;
        if (coupon && off !== (item.couponDiscount ?? 0)) {
          this.save(this.items().map((i) => (i.serviceId === item.serviceId ? { ...i, couponDiscount: off } : i)));
          result.failed.push({ serviceId: item.serviceId, name: item.name, unknown: false, message: '優惠金額已更新，請確認金額後再送出。' });
          continue;
        }
        const tag = item.serviceId + ':' + (item.packageId ?? '');
        let key = this.keys.get(tag);
        if (!key) { key = crypto.randomUUID(); this.keys.set(tag, key); }
        // 儲值金 (091): each order takes what the balance still has, the first ones first.
        const order = await firstValueFrom(this.http.post<{ orderId?: string | number; order_id?: string | number; storedValue?: { used: number; due: number; paid: boolean } }>(this.base + '/service-orders',
          { quoteToken: quote.quoteToken, name: contact.name, phone: contact.phone, email: contact.email, ...(useStoredValue ? { useStoredValue: true } : {}) }, { headers: { 'Idempotency-Key': key } }));
        this.keys.delete(tag);
        this.remove(item.serviceId);
        const id = order?.orderId ?? order?.order_id ?? null;
        result.created.push({ serviceId: item.serviceId, name: item.name, orderId: id === null ? null : String(id), ...(order?.storedValue?.used ? { storedValue: order.storedValue } : {}) });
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
