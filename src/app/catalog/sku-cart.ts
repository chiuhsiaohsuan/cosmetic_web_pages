import { isCanonicalMoney, multiplyMoney, parseMoneyToCents } from '../shared/money';
import { Injectable, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, of, throwError } from 'rxjs';
import { AuthService } from '../services/auth';
import { CartService } from '../services/cart';
import { environment } from '../../enviroments/enviroment';
import { PublicFamily, PublicSku } from './catalog-api';
import { viewerPrice } from '../shared/promotion-price';
import { AppliedCoupon, CouponChoice, CouponOption } from '../services/coupons';
import { ServiceCartStore } from '../commerce/service-cart';
import { MallCartStore } from '../points-mall/mall-cart';
const GUEST_CART_KEY = 'cosmetic.sku-guest-cart.v1';
function readGuestCart(): SkuCartLine[] {
  try {
    const rows = JSON.parse(localStorage.getItem(GUEST_CART_KEY) || '[]');
    return Array.isArray(rows)
      ? rows.filter((x) => x && typeof x.skuId === 'string' && Number.isInteger(x.quantity) && x.quantity > 0).slice(0, 50)
      : [];
  } catch {
    return [];
  }
}
function writeGuestCart(rows: SkuCartLine[]) {
  try {
    if (rows.length) localStorage.setItem(GUEST_CART_KEY, JSON.stringify(rows));
    else localStorage.removeItem(GUEST_CART_KEY);
  } catch {
    /* Storage may be unavailable (private mode); the cart then lasts for this page only. */
  }
}
export interface SkuCartLine {
  cartItemId: string | null;
  skuId: string;
  familyId: string | null;
  name: string;
  label: string;
  quantity: number;
  maxQuantity: number;
  regularPrice: string | null;
  memberPrice: string | null;
  unitPrice: string | null;
  /** 行銷活動 that set unitPrice (null: regular or member price). */
  promotion?: { promotionId: string; name: string; badgeText: string; percentOff: number } | null;
  subtotal: string | null;
  imageUrl: string | null;
  productKind: string | null;
  fulfillmentKind: string | null;
  status: string;
  blocker: string | null;
}
export interface SkuCartDto {
  ownerId: string;
  revision: string;
  items: SkuCartLine[];
  checkoutAllowed: false;
  stockReserved: false;
}
export interface SkuQuote {
  pricing?: { version: string; discountBps: number; itemsSubtotal: string; subtotal: string; shippingFee: string; total: string; discountAmount: string; roundingAdjustment: string; exactDiscountedCentsNumerator: string; exactDiscountedCentsDenominator: string; comboDiscount?: string; promotionDiscount?: string; couponDiscount?: string };
  /** 優惠券 the quote applied (063), or why the chosen one could not be used (the quote is then without it). */
  coupon?: AppliedCoupon;
  couponRejected?: { message: string };
  /** 可使用的優惠券 (members): each coupon checked against this order. */
  couponOptions?: CouponOption[];
  /** 優惠組合 (組合價 / 搭配優惠) applied to this order, and each line's share (same order as lines). */
  combos?: { promotionId: string; name: string; kind: 'bundle' | 'mix_match' | 'addon'; sets: number; discount: string }[];
  /** 滿額贈 (075): the gift packed with this order. */
  gift?: { promotionId: string; name: string; giftName: string; quantity: number; minAmount: string };
  comboLines?: string[];
  /** 滿額優惠 applied to this order (行銷活動). */
  threshold?: { promotionId: string; name: string; membersOnly: boolean; tier?: 'blue' | 'red' | null; minAmount: string; discount: string; freeShipping: boolean; waivedShippingFee: string };
  /** 等級免運 (084): the buyer's 藍鑽 / 紅鑽 free-shipping amount was reached. */
  tierShipping?: { tier: 'blue' | 'red'; name: string; minAmount: string; waivedShippingFee: string };
  /** 點數贈點 preview (members): points this order would earn with the bonus. Display only. */
  bonus?: { promotionId: string; name: string; estimatedPoints: number };
  /** Members: points the whole order would earn (goods paid, shipping not counted; bonus included). Display only. */
  points?: { estimated: number };
  lines: SkuCartLine[];
  regularSubtotal: string;
  subtotal: string;
  shippingFee: string;
  total: string;
  delivery?: { code: string; label: string; destination: 'address' | 'store' };
  quoteToken: string | null;
  requiresConfirmation: boolean;
  priceOrPolicyChanged: boolean;
  blockers: { skuId: string; code: string }[];
  checkoutAllowed: false;
  stockReserved: false;
  expiresInSeconds: number;
  purpose: 'quote_only';
}
export interface AddressRecipient {
  name: string;
  phone: string;
  city: string;
  district: string;
  postalCode: string;
  address: string;
}
// Store pickup: who collects the parcel and the convenience store the member entered.
export interface StoreRecipient {
  name: string;
  phone: string;
  storeId: string;
  storeName: string;
  storeAddress: string;
}
export type QuoteRecipient = AddressRecipient | StoreRecipient;
// Admin-managed shipping method offered for general products (fee is a canonical money string).
export interface DeliveryOption {
  code: string;
  label: string;
  fee: string;
  destination: 'address' | 'store';
  /** 綠界物流 service when the shop has linked one (store pickup then picks the store on ECPay's map). */
  ecpay?: 'UNIMARTC2C' | 'FAMIC2C' | 'HILIFEC2C' | 'TCAT' | 'POST';
}
export function validateReleasePricing(q: SkuQuote): void {
  const p=q.pricing;if(!p)return;
  // v2 = same single-ceiling math under the 8-day completion policy; v1 kept for quotes issued before it.
  if(!['integer-ceiling-v1','integer-ceiling-v2'].includes(p.version)||!Number.isSafeInteger(p.discountBps)||p.discountBps<0||p.discountBps>10000||p.exactDiscountedCentsDenominator!=='10000')throw Error('報價政策無法驗證');
  const fields=[p.itemsSubtotal,p.subtotal,p.shippingFee,p.total,p.discountAmount,p.roundingAdjustment,...(p.promotionDiscount!==undefined?[p.promotionDiscount]:[]),...(p.comboDiscount!==undefined?[p.comboDiscount]:[]),...(p.couponDiscount!==undefined?[p.couponDiscount]:[])];
  if(!fields.every(isCanonicalMoney))throw Error('報價金額無法驗證');
  // 滿額優惠: whole NT$, taken off after the ceiling; the quote names it, and only then.
  const promo=p.promotionDiscount===undefined?0n:parseMoneyToCents(p.promotionDiscount);
  const expectedPromo=q.threshold?parseMoneyToCents(q.threshold.discount):0n;
  if(promo<0n||promo%100n!==0n||promo!==expectedPromo)throw Error('滿額優惠無法驗證');
  // 優惠組合: whole NT$; the combos, the line shares and the pricing all name the same amount.
  const combo=p.comboDiscount===undefined?0n:parseMoneyToCents(p.comboDiscount);
  const named=(q.combos??[]).reduce((n,c)=>n+(isCanonicalMoney(c.discount)?parseMoneyToCents(c.discount):-1n),0n),shares=(q.comboLines??[]).reduce((n,x)=>n+(isCanonicalMoney(x)?parseMoneyToCents(x):-1n),0n);
  if(combo<0n||combo%100n!==0n||named!==combo||shares!==combo)throw Error('組合優惠無法驗證');
  // 優惠券: whole NT$ after 滿額; the pricing and the applied coupon name the same amount.
  const coupon=p.couponDiscount===undefined?0n:parseMoneyToCents(p.couponDiscount);
  if(coupon<0n||coupon%100n!==0n||coupon!==(q.coupon&&isCanonicalMoney(q.coupon.discount)?parseMoneyToCents(q.coupon.discount):0n))throw Error('優惠券金額無法驗證');
  const original=q.lines.reduce((sum,line)=>sum+parseMoneyToCents(line.subtotal??'0.00'),0n),numerator=original*BigInt(10000-p.discountBps),rounded=((numerator+999999n)/1000000n)*100n;
  if(q.lines.some(line=>[line.regularPrice,line.memberPrice,line.unitPrice].some(price=>price!==null&&parseMoneyToCents(price)%100n!==0n))||parseMoneyToCents(p.shippingFee)%100n!==0n||parseMoneyToCents(p.itemsSubtotal)!==original||p.exactDiscountedCentsNumerator!==String(numerator)||parseMoneyToCents(p.subtotal)!==rounded-combo-promo-coupon||parseMoneyToCents(p.total)!==rounded-combo-promo-coupon+parseMoneyToCents(p.shippingFee)||parseMoneyToCents(p.discountAmount)!==original-numerator/10000n||parseMoneyToCents(p.roundingAdjustment)!==rounded-numerator/10000n||q.subtotal!==p.subtotal||q.total!==p.total||q.shippingFee!==p.shippingFee)throw Error('報價進位結果無法驗證');
}
export function validateCart(r: SkuCartDto, owner: string): SkuCartDto {
  if (
    !r ||
    r.ownerId !== owner ||
    r.checkoutAllowed !== false ||
    r.stockReserved !== false ||
    !/^[a-f0-9]{64}$/.test(r.revision) ||
    !Array.isArray(r.items) ||
    r.items.length > 100
  )
    throw Error('購物車資料無法驗證');
  const seen = new Set();
  for (const l of r.items) {
    if (
      typeof l.skuId !== 'string' ||
      !/^[1-9]\d{0,9}$/.test(l.skuId) ||
      Number(l.skuId) > 2147483647 ||
      seen.has(l.skuId) ||
      !Number.isSafeInteger(l.quantity) ||
      l.quantity < 1 ||
      !Number.isSafeInteger(l.maxQuantity) ||
      l.maxQuantity < 0 ||
      l.maxQuantity > 100 ||
      !['available', 'sold_out', 'insufficient_stock', 'unavailable'].includes(l.status) ||
      (l.status === 'available' &&
        (l.productKind !== 'fixed_physical' || l.fulfillmentKind !== 'shipping'))
    )
      throw Error('購物車規格資料無法驗證');
    for (const p of [l.regularPrice, l.memberPrice, l.unitPrice, l.subtotal])
      if (p !== null && !isCanonicalMoney(p))
        throw Error('購物車價格無法驗證');
    seen.add(l.skuId);
  }
  return r;
}
/** The coupon chosen on the cart page stays chosen for this browser tab (a reload, 前往結帳), for the same buyer only. */
const COUPON_KEY = 'cosmetic.cart.coupon';
function savedCoupon(owner: string | null): CouponChoice | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(COUPON_KEY) || 'null');
    if (!v || !owner || v.owner !== owner) return null;
    const c = v.coupon;
    if (c && typeof c.code === 'string' && /^[A-Z0-9]{4,20}$/.test(c.code)) return { code: c.code };
    if (c && typeof c.memberCouponId === 'string' && /^[1-9]\d{0,18}$/.test(c.memberCouponId)) return { memberCouponId: c.memberCouponId };
  } catch { /* storage unavailable or not JSON */ }
  return null;
}
function saveCoupon(owner: string | null, coupon: CouponChoice | null) {
  try { if (owner && coupon) sessionStorage.setItem(COUPON_KEY, JSON.stringify({ owner, coupon })); else sessionStorage.removeItem(COUPON_KEY); } catch { /* ignore */ }
}
/** POST /v2/cart/preview: the cart's goods after 會員價 / 行銷活動 and the coupon; shipping is decided at checkout. */
export interface CartPreview {
  member: boolean;
  regularSubtotal: string;
  promotionDiscount: string;
  threshold?: { name: string; discount: string; freeShipping: boolean };
  /** 等級免運 (084), at the lowest listed shipping fee. */
  tierShipping?: { name: string; minAmount: string };
  gift?: { giftName: string; quantity: number };
  coupon?: { name: string; code: string | null; discountType: string; discount: string; freeShipping: boolean };
  couponRejected?: { message: string };
  couponOptions?: CouponOption[];
  subtotal: string;
  blocked: boolean;
}
@Injectable({ providedIn: 'root' })
export class SkuCartStore {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private destroy = inject(DestroyRef);
  private base = environment.apiUrl + '/v2';
  private epoch = 0;
  private owner: string | null = null;
  // The cart before sign-in (or before a guest checkout) survives a page reload in this browser.
  private guestRows: SkuCartLine[] = readGuestCart();
  private get guests() {
    return this.guestRows;
  }
  private set guests(rows: SkuCartLine[]) {
    this.guestRows = rows;
    writeGuestCart(rows);
  }
  private serial = 0;
  enabled = signal(false);
  capabilityReady = signal(false);
  loading = signal(false);
  busy = signal(false);
  error = signal('');
  message = signal('');
  identityEpoch = signal(0);
  orderPending = signal(false);
  orderMemory: any = null;
  unknownRequest = signal<string | null>(null);
  private unknownMerge = false;
  lines = signal<SkuCartLine[]>([]);
  /** 優惠券 chosen at checkout (063); sent with every quote until removed or the order is placed. */
  coupon = signal<CouponChoice | null>(null);
  /** 購物車頁的金額預覽 (會員價, 行銷活動 and the chosen coupon; no recipient, nothing reserved). */
  previewCart(coupon: CouponChoice | null) {
    return this.http.post<CartPreview>(this.base + '/cart/preview', coupon ? { coupon } : {});
  }
  revision = signal('');
  quote = signal<SkuQuote | null>(null);
  // 'methods': the member chooses an admin-managed shipping method; 'fixed': one approved fee, no choice.
  deliveryMode = signal<'methods' | 'fixed'>('fixed');
  deliveryOptions = signal<DeliveryOption[]>([]);
  deliveryError = signal('');
  pendingMerge = signal(false);
  logged = signal(false);
  private legacy = inject(CartService);
  /** Items in the cart, for the cart icon badges: the SKU cart once it is switched on, else the old product cart. */
  readonly count = computed(() =>
    !this.capabilityReady() ? 0 : this.enabled() ? this.lines().reduce((n, l) => n + l.quantity, 0) : this.legacy.totalQuantity(),
  );
  private services = inject(ServiceCartStore);
  private mall = inject(MallCartStore);
  /** The cart icon number: goods plus the treatments and points items the cart (and mini cart) also lists. */
  readonly badgeCount = computed(() => this.count() + this.services.count() + this.mall.count());
  constructor() {
    effect(() => { const c = this.coupon(); untracked(() => { if (this.owner) saveCoupon(this.owner, c); }); });
    this.auth.loginStatus$.pipe(takeUntilDestroyed(this.destroy)).subscribe(() => {
      const next = this.auth.getUser()?.id == null ? null : String(this.auth.getUser().id);
      if (next === this.owner) return;
      if (this.owner !== null) this.guests = [];
      this.owner = next;
      queueMicrotask(() => { this.services.sync(); this.mall.sync(); });
      this.epoch++;
      this.identityEpoch.set(this.epoch);
      this.orderPending.set(false);
      this.orderMemory = null;
      this.unknownRequest.set(null);
      this.unknownMerge = false;
      this.serial++;
      this.busy.set(false);
      this.loading.set(false);
      this.quote.set(null);
      this.revision.set('');
      this.message.set('');
      this.error.set('');
      this.logged.set(next !== null);
      this.coupon.set(savedCoupon(next));
      this.pendingMerge.set(!!next && this.guests.length > 0);
      this.lines.set(next ? [] : [...this.guests]);
      if (this.enabled() && next) this.load();
    });
  }
  init() {
    this.services.sync();
    this.mall.sync();
    this.http
      .get<{ cartEnabled: boolean; checkoutAllowed: false; deliveryMode?: string }>(this.base + '/cart/capabilities')
      .pipe(
        catchError((e) =>
          e.status === 404
            ? of({ cartEnabled: false, checkoutAllowed: false })
            : throwError(() => e),
        ),
      )
      .subscribe({
        next: (c) => {
          this.capabilityReady.set(true);
          this.enabled.set(c.cartEnabled === true && c.checkoutAllowed === false);
          this.deliveryMode.set((c as { deliveryMode?: string }).deliveryMode === 'methods' ? 'methods' : 'fixed');
          if (this.enabled()) this.load();
          if (this.enabled() && this.deliveryMode() === 'methods') this.loadDeliveryOptions();
        },
        error: () => {
          this.enabled.set(false);
          this.capabilityReady.set(true);
          this.error.set('購物車服務暫時無法確認');
        },
      });
  }
  private current(owner: string | null, e: number) {
    return owner === this.owner && e === this.epoch;
  }
  load() {
    if (this.orderPending()) return;
    if (!this.enabled()) return;
    // A cart write (e.g. the automatic merge) is in flight; its response carries the current cart.
    if (this.owner && this.busy()) return;
    this.quote.set(null);
    if (!this.owner) {
      this.lines.set([...this.guests]);
      return;
    }
    const owner = this.owner,
      e = this.epoch,
      read = ++this.serial;
    this.loading.set(true);
    this.error.set('');
    this.http.get<SkuCartDto>(this.base + '/cart').subscribe({
      next: (r) => {
        if (!this.current(owner, e) || read !== this.serial) return;
        this.loading.set(false);
        try {
          validateCart(r, owner);
          this.lines.set(r.items);
          this.revision.set(r.revision);
          // Items added before signing in (or before a guest checkout) join the cart without an extra step.
          if (this.pendingMerge() && this.guests.length) this.merge();
        } catch {
          this.lines.set([]);
          this.revision.set('');
          this.error.set('購物車資料無法驗證，請重新讀取');
        }
      },
      error: (e2) => {
        if (this.current(owner, e) && read === this.serial) {
          this.loading.set(false);
          this.error.set(e2.error?.message || '購物車載入失敗');
        }
      },
    });
  }
  add(f: PublicFamily, s: PublicSku, q: number) {
    if (this.orderPending()) return;
    if (
      !this.enabled() ||
      this.busy() ||
      this.loading() ||
      f.productKind !== 'fixed_physical' ||
      !f.skus.some((x) => x.skuId === s.skuId) ||
      s.availability !== 'available' ||
      !Number.isInteger(q) ||
      q < 1 ||
      q > s.maxQuantity
    )
      return;
    this.quote.set(null);
    this.message.set('');
    if (!this.owner) {
      const prior = this.guests.find((x) => x.skuId === s.skuId);
      const n = (prior?.quantity || 0) + q;
      if (n > s.maxQuantity) {
        this.error.set('數量超出目前可供應量');
        return;
      }
      // Display only: checkout prices on the server. A guest gets promotions for everyone, never 會員限定 ones.
      const v = viewerPrice(s, false), unit = `${v.unit}.00`;
      const line: SkuCartLine = {
        cartItemId: null,
        skuId: s.skuId,
        familyId: f.familyId,
        name: f.name,
        label: s.label,
        quantity: n,
        maxQuantity: s.maxQuantity,
        regularPrice: s.regularPrice,
        memberPrice: s.memberPrice,
        unitPrice: unit,
        promotion: v.offer ? { promotionId: v.offer.promotionId, name: v.offer.name, badgeText: v.offer.badgeText, percentOff: v.offer.percentOff } : null,
        subtotal: multiplyMoney(unit, n),
        imageUrl: s.imageUrl || f.imageUrl,
        productKind: f.productKind,
        fulfillmentKind: 'shipping',
        status: 'available',
        blocker: null,
      };
      this.guests = [...this.guests.filter((x) => x.skuId !== s.skuId), line];
      this.lines.set([...this.guests]);
      this.message.set('已加入購物車');
      return;
    }
    if (!this.revision() || this.pendingMerge()) {
      this.error.set('請先讀取購物車並處理訪客合併');
      return;
    }
    this.set(s.skuId, (this.lines().find((x) => x.skuId === s.skuId)?.quantity || 0) + q);
  }
  /**
   * 組合價 「整組加入購物車」: every option of the set in one step (members: one cart request, so the set is all or nothing).
   * Returns false when nothing was added (the reason is in error()).
   */
  addSet(parts: { family: PublicFamily; sku: PublicSku; quantity: number }[]): boolean {
    if (this.orderPending() || !this.enabled() || this.busy() || this.loading() || !parts.length) return false;
    if (parts.some((p) => p.family.productKind !== 'fixed_physical' || p.sku.availability !== 'available' || !p.family.skus.some((x) => x.skuId === p.sku.skuId))) {
      this.error.set('組合中有商品目前無法購買');
      return false;
    }
    const have = (skuId: string) => (this.owner ? this.lines() : this.guests).find((x) => x.skuId === skuId)?.quantity || 0;
    if (parts.some((p) => !Number.isInteger(p.quantity) || p.quantity < 1 || have(p.sku.skuId) + p.quantity > p.sku.maxQuantity)) {
      this.error.set('組合中有商品數量超出目前可供應量');
      return false;
    }
    this.error.set('');
    if (!this.owner) {
      for (const p of parts) this.add(p.family, p.sku, p.quantity);
      this.message.set('已將整組加入購物車');
      return true;
    }
    if (!this.revision() || this.pendingMerge()) {
      this.error.set('請先讀取購物車並處理訪客合併');
      return false;
    }
    this.write('/cart/merge', { items: parts.map((p) => ({ skuId: p.sku.skuId, quantity: have(p.sku.skuId) + p.quantity })), expectedRevision: this.revision() });
    return true;
  }
  set(skuId: string, quantity: number) {
    if (this.orderPending()) return;
    if (!Number.isSafeInteger(quantity) || quantity < 0 || this.busy() || !this.enabled()) return;
    this.quote.set(null);
    if (!this.owner) {
      const line = this.guests.find((x) => x.skuId === skuId);
      if (!line) return;
      if (quantity > line.maxQuantity) {
        this.error.set('數量超出目前可供應量');
        return;
      }
      this.guests = this.guests.flatMap((x) =>
        x.skuId !== skuId
          ? [x]
          : quantity
            ? [{ ...x, quantity, subtotal: multiplyMoney(x.unitPrice, quantity) }]
            : [],
      );
      this.lines.set([...this.guests]);
      return;
    }
    this.write('/cart/items/' + skuId, { quantity, expectedRevision: this.revision() });
  }
  merge() {
    if (this.orderPending()) return;
    if (!this.owner || !this.pendingMerge() || !this.revision() || this.busy()) return;
    const targets = new Map(this.lines().map((x) => [x.skuId, x.quantity]));
    for (const g of this.guests)
      targets.set(g.skuId, Math.max(targets.get(g.skuId) || 0, g.quantity));
    this.write(
      '/cart/merge',
      {
        items: [...targets].map(([skuId, quantity]) => ({ skuId, quantity })),
        expectedRevision: this.revision(),
      },
      true,
    );
  }
  discardGuest() {
    this.guests = [];
    this.pendingMerge.set(false);
    this.message.set('已略過訪客清單');
  }
  /** 再買一次: several SKUs at once; each quantity is the new total for that SKU. Resolves true once saved. */
  setMany(items: { skuId: string; quantity: number }[]): Promise<boolean> {
    if (this.orderPending() || this.busy() || !this.enabled() || !this.owner || !items.length) return Promise.resolve(false);
    this.quote.set(null);
    return this.write('/cart/merge', { items, expectedRevision: this.revision() });
  }
  private write(path: string, body: object, merge = false): Promise<boolean> {
    const owner = this.owner,
      e = this.epoch;
    if (!owner || !this.revision() || this.unknownRequest()) return Promise.resolve(false);
    return new Promise<boolean>((done) => {
    this.busy.set(true);
    this.error.set('');
    this.quote.set(null);
    const requestKey = crypto.randomUUID();
    this.http
      .put<SkuCartDto>(this.base + path, body, {
        headers: { 'Idempotency-Key': requestKey },
      })
      .subscribe({
        next: (r) => {
          if (!this.current(owner, e)) { done(false); return; }
          this.busy.set(false);
          try {
            validateCart(r, owner);
            this.lines.set(r.items);
            this.revision.set(r.revision);
            if (merge) {
              this.guests = [];
              this.pendingMerge.set(false);
            }
            this.message.set(merge ? '已將先前加入的商品併入購物車' : '購物車已更新');
            done(true);
          } catch {
            this.unknownRequest.set(requestKey);
            this.unknownMerge = merge;
            this.error.set('更新結果無法驗證，請重新讀取');
            done(false);
          }
        },
        error: (err) => {
          done(false);
          if (this.current(owner, e)) {
            this.busy.set(false);
            if (err.status === 0 || err.error?.outcome === 'unknown') {
              this.unknownRequest.set(requestKey);
              this.unknownMerge = merge;
            }
            this.error.set(
              err.status === 0 || err.error?.outcome === 'unknown'
                ? '更新結果不明，請重新讀取；不會自動重送'
                : err.error?.message || '更新失敗，請重新讀取',
            );
          }
        },
      });
    });
  }
  lookupUnknown() {
    const key = this.unknownRequest(),
      owner = this.owner,
      e = this.epoch;
    if (!key || !owner || this.busy()) return;
    this.busy.set(true);
    this.http
      .get<{ status: string; result?: SkuCartDto; retryAllowed: false }>(
        this.base + '/cart/requests/' + key,
      )
      .subscribe({
        next: (r) => {
          if (!this.current(owner, e)) return;
          this.busy.set(false);
          if (r.status === 'committed' && r.result) {
            try {
              validateCart(r.result, owner);
            } catch {
              this.error.set('原請求結果無法驗證，請交由客服查核');
              return;
            }
            if (this.unknownMerge) {
              this.guests = [];
              this.pendingMerge.set(false);
            }
            this.unknownRequest.set(null);
            this.error.set('');
            this.message.set('原請求已確認提交，重新讀取目前清單');
            this.load();
          } else this.error.set('原請求尚無可確認的結果，請交由客服查核；不會自動重送');
        },
        error: () => {
          if (this.current(owner, e)) {
            this.busy.set(false);
            this.error.set('原請求結果查詢失敗，請保留請求鍵交客服查核');
          }
        },
      });
  }
  loadDeliveryOptions() {
    this.deliveryError.set('');
    this.http
      .get<{ items: DeliveryOption[] }>(environment.apiUrl + '/shipping-methods', { params: { channel: 'general' } })
      .subscribe({
        next: (r) => {
          const valid = (r?.items ?? []).filter(
            (o) => typeof o?.code === 'string' && typeof o.label === 'string' &&
              isCanonicalMoney(o.fee) && ['address', 'store'].includes(o.destination),
          );
          this.deliveryOptions.set(valid);
          if (!valid.length) this.deliveryError.set('目前沒有可用的配送方式，請聯繫客服');
        },
        error: () => {
          this.deliveryOptions.set([]);
          this.deliveryError.set('配送方式暫時無法載入，請稍後再試');
        },
      });
  }
  requestQuote(recipient: QuoteRecipient, confirm = false, deliveryCode: string | null = null) {
    if (this.orderPending()) return;
    if (
      !this.owner ||
      this.busy() ||
      this.pendingMerge() ||
      this.unknownRequest() ||
      !this.enabled()
    )
      return;
    const owner = this.owner,
      e = this.epoch,
      prior = this.quote();
    this.busy.set(true);
    this.error.set('');
    this.http
      .post<SkuQuote>(this.base + '/checkout/quote', {
        recipient,
        ...(this.deliveryMode() === 'methods' && deliveryCode ? { deliveryCode } : {}),
        ...(confirm && prior?.quoteToken ? { previousQuoteToken: prior.quoteToken } : {}),
        ...(this.coupon() ? { coupon: this.coupon() } : {}),
      })
      .subscribe({
        next: (q) => {
          if (!this.current(owner, e)) return;
          this.busy.set(false);
          this.receiveQuote(q);
        },
        error: (err: HttpErrorResponse) => {
          if (!this.current(owner, e)) return;
          this.busy.set(false);
          if (err.status === 409 && err.error?.priceOrPolicyChanged === true)
            this.receiveQuote(err.error);
          else {
            this.quote.set(null);
            this.error.set(err.error?.message || '報價失敗，請重新確認商品與收件資料');
          }
        },
      });
  }
  private receiveQuote(q: SkuQuote) {
    try {
      if (
        !q ||
        q.checkoutAllowed !== false ||
        q.stockReserved !== false ||
        q.purpose !== 'quote_only' ||
        !Array.isArray(q.blockers) ||
        !Array.isArray(q.lines) ||
        ![q.regularSubtotal, q.subtotal, q.shippingFee, q.total].every(
          (x) => isCanonicalMoney(x),
        ) ||
        !Number.isInteger(q.expiresInSeconds) ||
        q.expiresInSeconds < 1 ||
        q.expiresInSeconds > 3600
      )
        throw Error();
      validateCart(
        {
          ownerId: this.owner!,
          revision: this.revision(),
          items: q.lines,
          checkoutAllowed: false,
          stockReserved: false,
        },
        this.owner!,
      );
      validateReleasePricing(q);
      this.lines.set(q.lines);
      this.quote.set(q);
    } catch {
      this.quote.set(null);
      this.error.set('報價資料無法驗證');
    }
  }
  invalidateQuote() {
    if (this.orderPending()) return;
    this.quote.set(null);
  }
  resetLocal() {
    this.guests = [];
    this.pendingMerge.set(false);
    this.unknownRequest.set(null);
    this.orderPending.set(false);
    this.orderMemory = null;
    this.epoch++;
    this.identityEpoch.set(this.epoch);
    this.serial++;
    this.lines.set([]);
    this.quote.set(null);
    this.coupon.set(null);
    this.revision.set('');
    this.error.set('');
    this.busy.set(false);
    this.loading.set(false);
    this.enabled.set(false);
    this.capabilityReady.set(false);
  }
}
