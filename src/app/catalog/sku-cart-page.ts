import { sumMoney, multiplyMoney, subtractMoney } from '../shared/money';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { MallCartStore } from '../points-mall/mall-cart';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { PointsService } from '../services/points';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Cart } from '../cart/cart';
import { CatalogApi } from './catalog-api';
import { SkuCartStore } from './sku-cart';
import { AddressFields, emptyAddress, addressErrors, phoneValid } from '../member/address-fields';
import { DeliveryOption, QuoteRecipient } from './sku-cart';
const emptyStore = () => ({ recipientName: '', phone: '', storeId: '', storeName: '', storeAddress: '' });
import { SkuOrderPreview } from './sku-order-preview';
import { Checkout } from '../checkout/checkout';
@Component({
  selector: 'app-sku-cart-page',
  imports: [DecimalPipe, RouterLink, FormsModule, AddressFields, SkuOrderPreview],
  templateUrl: './sku-cart-page.html',
  styleUrl: './sku-cart-page.css',
})
export class SkuCartPage {
  checkout = input(false);
  store = inject(SkuCartStore);
  api = inject(CatalogApi);
  // Points-mall items in the same cart (members only).
  mall = inject(MallCartStore);
  mallApi = inject(PointsMallCheckoutApi);
  private points = inject(PointsService);
  private router = inject(Router);
  readonly available = signal<number | null>(null);
  readonly mallDelivery = signal<DeliveryOption[]>([]);
  readonly mallBusy = signal(false);
  readonly mallError = signal('');
  readonly mallQuote = signal<{ totalPoints: number; shippingFee: string } | null>(null);
  hasGeneral() { return this.store.lines().length > 0; }
  hasMall() { return this.mall.items().length > 0; }
  /** Only points items: they are redeemed (and shipped) on their own. */
  mallOnly() { return !this.hasGeneral() && this.hasMall(); }
  /** Delivery choices: points-only uses the mall's options; mixed carts only offer methods both can use. */
  readonly deliveryList = computed<DeliveryOption[]>(() => {
    const general = this.store.deliveryOptions(), mall = this.mallDelivery();
    if (!this.mall.items().length) return general;
    if (!this.store.lines().length) return mall;
    return general.filter((g) => mall.some((m) => m.code === g.code));
  });
  pointsShort() { const a = this.available(); return a !== null && a < this.mall.totalPoints(); }
  address = emptyAddress();
  addressError = '';
  // Methods mode: the chosen admin-managed shipping method and, for store pickup, the store details.
  deliveryCode = '';
  storePickup = emptyStore();
  methodsMode() { return this.store.deliveryMode() === 'methods'; }
  selectedDelivery(): DeliveryOption | null {
    return this.deliveryList().find((o) => o.code === this.deliveryCode) ?? null;
  }
  isStorePickup() { return (this.methodsMode() || this.mallOnly()) && this.selectedDelivery()?.destination === 'store'; }
  selectDelivery(code: string) {
    if (code === this.deliveryCode) return;
    this.deliveryCode = code;
    this.store.invalidateQuote();
    this.mallQuote.set(null);
    this.addressError = '';
  }
  updateStore(field: keyof ReturnType<typeof emptyStore>, value: string) {
    this.storePickup = { ...this.storePickup, [field]: value };
    this.store.invalidateQuote();
    this.addressError = '';
  }
  private storeErrors(): string[] {
    const s = this.storePickup, errors: string[] = [];
    if (!s.recipientName.trim() || s.recipientName.trim().length > 50) errors.push('請輸入取件人姓名。');
    if (!phoneValid(s.phone)) errors.push('請輸入有效的台灣手機或市話。');
    if (!s.storeId.trim() || s.storeId.trim().length > 32) errors.push('請輸入門市代碼。');
    if (!s.storeName.trim() || s.storeName.trim().length > 100) errors.push('請輸入門市名稱。');
    if (s.storeAddress.trim().length < 3 || s.storeAddress.trim().length > 200) errors.push('請輸入門市地址。');
    return errors;
  }
  subtotal() { return sumMoney(this.store.lines().map(line => line.subtotal ?? '0.00')); }
  regularSubtotal() { return sumMoney(this.store.lines().map(line => multiplyMoney(line.regularPrice ?? '0.00', line.quantity))); }
  discount() { return subtractMoney(this.regularSubtotal(), this.subtotal()); }
  quoteDiscount(regular: string, subtotal: string) { return subtractMoney(regular, subtotal); }
  recipient(): QuoteRecipient {
    if (this.isStorePickup()) {
      const s = this.storePickup;
      return { name: s.recipientName.trim(), phone: s.phone.trim(), storeId: s.storeId.trim(),
        storeName: s.storeName.trim(), storeAddress: s.storeAddress.trim() };
    }
    return {
      name: this.address.recipientName,
      phone: this.address.phone,
      city: this.address.county,
      district: this.address.district,
      postalCode: this.address.postalCode,
      address: this.address.detail,
    };
  }
  /** Recipient in the points-mall format (same person and place as the general order). */
  mallDestination(): Record<string, unknown> {
    if (this.isStorePickup()) {
      const s = this.storePickup;
      return { recipientName: s.recipientName.trim(), phone: s.phone.trim(), storeId: s.storeId.trim(), storeName: s.storeName.trim(), storeAddress: s.storeAddress.trim() };
    }
    return { ...this.address };
  }
  private recipientErrors() { return this.isStorePickup() ? this.storeErrors() : addressErrors(this.address); }
  /** Points-only checkout: quote points and shipping. */
  async mallQuoteNow() {
    if (!this.selectedDelivery()) { this.addressError = '請先選擇配送方式。'; return; }
    const errors = this.recipientErrors();
    this.addressError = errors.join(' ');
    if (errors.length || this.mallBusy()) return;
    this.mallBusy.set(true); this.mallError.set('');
    try {
      const q = await firstValueFrom(this.mallApi.quote({ items: this.mall.items().map((i) => ({ skuId: i.skuId, quantity: i.quantity })), deliveryCode: this.deliveryCode, destination: this.mallDestination() }));
      this.mallQuote.set({ totalPoints: q.totalPoints, shippingFee: q.shippingFee });
    } catch (e) { this.mallError.set(this.mallMessage(e)); }
    finally { this.mallBusy.set(false); }
  }
  async mallRedeem() {
    if (this.mallBusy() || !this.mallQuote()) return;
    this.mallBusy.set(true); this.mallError.set('');
    try {
      const r = await this.mall.redeem(this.deliveryCode, this.mallDestination());
      void this.router.navigate(['/member/points/mall/orders', r.orderId]);
    } catch (e) { this.mallError.set(this.mallMessage(e)); }
    finally { this.mallBusy.set(false); }
  }
  mallMessage(e: unknown) {
    const code = (e as { error?: { code?: string } })?.error?.code || '';
    const map: Record<string, string> = { POINTS_INSUFFICIENT: '點數不足。', OUT_OF_STOCK: '兌換商品庫存不足。', REDEMPTION_LIMIT: '超過每筆兌換上限。',
      POINTS_OFFER_UNAVAILABLE: '有兌換商品已下架。', POINTS_OFFER_CHANGED: '兌換條件已變更，請重新確認。', MEMBER_LIMIT: '已達此商品的兌換上限。' };
    return map[code] || (code.startsWith('POINTS_HOLD') ? '點數不足或暫時無法保留，請確認可用點數。' : '兌換未完成，請稍後再試。');
  }
  constructor() {
    this.mall.sync();
    if (this.mall.items().length) {
      this.points.summary().subscribe({ next: (s) => this.available.set(s.available), error: () => this.available.set(null) });
      this.mallApi.capabilities().subscribe({ next: (c) => this.mallDelivery.set(c.enabled ? c.delivery as DeliveryOption[] : []), error: () => this.mallDelivery.set([]) });
    }
    effect(() => {
      this.store.identityEpoch();
      this.address = emptyAddress();
      this.addressError = '';
      this.deliveryCode = '';
      this.storePickup = emptyStore();
    });
  }
  quote(confirm = false) {
    if (this.methodsMode() && !this.selectedDelivery()) {
      this.addressError = '請先選擇配送方式。';
      return;
    }
    const errors = this.isStorePickup() ? this.storeErrors() : addressErrors(this.address);
    this.addressError = errors.join(' ');
    if (errors.length) return;
    this.store.requestQuote(this.recipient(), confirm, this.methodsMode() ? this.deliveryCode : null);
  }
  updateAddress(a: typeof this.address) {
    this.address = a;
    this.store.invalidateQuote();
    this.addressError = '';
  }
}
@Component({
  selector: 'app-sku-cart-entry',
  imports: [Cart, SkuCartPage],
  template: `@if (store.capabilityReady()) {
      @if (store.enabled()) {
        <app-sku-cart-page />
      } @else if (store.error()) {
        <p role="alert">{{ store.error() }}</p>
      } @else {
        <app-cart />
      }
    } @else {
      <p role="status">正在確認購物車…</p>
    }`,
})
export class SkuCartEntry {
  store = inject(SkuCartStore);
  constructor() {
    this.store.init();
  }
}

@Component({
  selector: 'app-sku-checkout-entry',
  imports: [Checkout, SkuCartPage],
  template: `@if (store.capabilityReady()) {
    @if (store.enabled()) { <app-sku-cart-page [checkout]="true" /> }
    @else if (store.error()) { <p role="alert">{{ store.error() }}</p> }
    @else { <app-checkout /> }
  } @else { <p role="status">正在確認結帳功能…</p> }`,
})
export class SkuCheckoutEntry {
  store = inject(SkuCartStore);
  constructor() { this.store.init(); }
}
