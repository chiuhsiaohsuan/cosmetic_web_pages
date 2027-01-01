import { HELP, HelpTip } from '../shared/help-tip';
import { contactOf } from '../shared/member-contact';
import { sumMoney, multiplyMoney, subtractMoney } from '../shared/money';
import { toSignal } from '@angular/core/rxjs-interop';
import { PromotionAnnouncement, PromotionAnnouncementsApi, thresholdProgress } from '../shared/promotion-announcements';
import { ComboOffer, PromotionCombosApi, comboHints } from '../shared/promotion-combos';
import { CartOffers, CartOffersApi, AddonOffer, addonRows, giftProgress } from '../shared/cart-offers';
import { CartService } from '../services/cart';
import { ChangeDetectorRef, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { focusFirstInvalid } from '../shared/form-guard';
import { ServiceCartStore, ServiceCheckoutResult } from '../commerce/service-cart';
import { AuthService } from '../services/auth';
import { GuestCheckoutService, guestError } from '../services/guest-checkout';
import { ActivatedRoute, Router } from '@angular/router';
import { EcpayService, PickedStore, STORE_SERVICES, StoreDraft, decodePickedStore, logisticsNameOk, logisticsPhoneOk, mapUrl, saveDraft, takeDraft } from './ecpay-store';
import { firstValueFrom, forkJoin } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { MallCartStore } from '../points-mall/mall-cart';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { PointsService } from '../services/points';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Cart } from '../cart/cart';
import { CatalogApi } from './catalog-api';
import { SkuCartStore } from './sku-cart';
import { AddressFields, emptyAddress, addressErrors, phoneValid } from '../member/address-fields';
import { CartPreview, DeliveryOption, QuoteRecipient } from './sku-cart';
import { MemberApi, RecipientAddress, StoreAddress } from '../member/member-api';
const emptyStore = () => ({ recipientName: '', phone: '', storeId: '', storeName: '', storeAddress: '' });
import { SkuOrderPreview } from './sku-order-preview';
import { Checkout } from '../checkout/checkout';
import { ConfirmRemove } from '../shared/confirm-remove';
import { FavoritesStore } from './favorites';
import { RecentlyViewedStrip } from './product-strip';
import { CouponChoice, CouponOption, CouponsApi, WalletCoupon, couponTerms, openEnded } from '../services/coupons';
import { EcpayPaymentApi, ECPAY_ACTION, isEcpayMethod } from '../services/ecpay-payment';
import { StoredValueApi } from '../services/stored-value';
@Component({
  selector: 'app-sku-cart-page',
  imports: [HelpTip, DatePipe, DecimalPipe, RouterLink, FormsModule, AddressFields, SkuOrderPreview, ConfirmRemove, RecentlyViewedStrip],
  templateUrl: './sku-cart-page.html',
  styleUrl: './sku-cart-page.css',
})
export class SkuCartPage {
  readonly help = HELP;
  checkout = input(false);
  store = inject(SkuCartStore);
  api = inject(CatalogApi);
  // Points-mall items in the same cart (members only).
  mall = inject(MallCartStore);
  mallApi = inject(PointsMallCheckoutApi);
  // Treatments: same cart page, their own checkout (one treatment order each; no shipping).
  services = inject(ServiceCartStore);
  /** The line waiting for 移除商品 to be confirmed (trash icon on the line, or − at quantity 1). */
  readonly removing = signal<{ kind: 'sku' | 'mall' | 'service'; id: string; name: string; familyId?: string | null } | null>(null);
  askRemove(kind: 'sku' | 'mall' | 'service', id: string, name: string, familyId: string | null = null) { this.removing.set({ kind, id, name, familyId }); }
  readonly favorites = inject(FavoritesStore);
  /** 移入收藏 is offered for a member's product line (one that belongs to a product page). */
  removingCanFavorite() { const r = this.removing(); return !!r && r.kind === 'sku' && !!r.familyId && this.favorites.member(); }
  /** 移入收藏: saved to 我的收藏 first; the line leaves the cart only once that worked. */
  async moveToFavorites() {
    const r = this.removing();
    this.removing.set(null);
    if (!r?.familyId) return;
    if (await this.favorites.set(r.familyId, true)) this.store.set(r.id, 0);
  }
  confirmRemove() {
    const r = this.removing();
    this.removing.set(null);
    if (r?.kind === 'sku') this.store.set(r.id, 0);
    else if (r?.kind === 'mall') this.mall.set(r.id, 0);
    else if (r) this.services.remove(r.id);
  }
  private auth = inject(AuthService);
  readonly guest = inject(GuestCheckoutService);
  readonly guestBusy = signal(false);
  readonly guestError = signal('');
  /** 訪客結帳: become a guest buyer (the cart moves along) and continue to the checkout form. */
  async startGuest() {
    if (this.guestBusy()) return;
    this.guestBusy.set(true);
    this.guestError.set('');
    try {
      await this.guest.start();
      void this.router.navigate(['/checkout']);
    } catch (e) {
      this.guestError.set(guestError(e, '訪客結帳暫時無法使用，請稍後再試或登入會員'));
    } finally {
      this.guestBusy.set(false);
    }
  }
  serviceContact = contactOf(this.auth.getUser());
  readonly serviceBusy = signal(false);
  readonly serviceResult = signal<ServiceCheckoutResult | null>(null);
  /** 綠界金流 for the treatments ('bank_transfer' or 'ecpay:Credit' …); several treatments are paid together (合併付款). */
  readonly ecpay = inject(EcpayPaymentApi);
  readonly ecpayAction = ECPAY_ACTION;
  servicePay = 'bank_transfer';
  // 銀行轉帳 switched off (後台 › 付款方式): start both selects on the first online method instead.
  private readonly payDefault = effect(() => {
    const first = this.ecpay.methods()[0];
    if (this.ecpay.bankTransfer() || !first) return;
    if (this.servicePay === 'bank_transfer') this.servicePay = 'ecpay:' + first.code;
    if (this.mallPay === 'bank_transfer') this.mallPay = 'ecpay:' + first.code;
  });
  serviceOnline() { return this.onlineCode(this.servicePay); }
  // 儲值金 (091): treatments-only checkout may pay with the member's balance first.
  private storedValue = inject(StoredValueApi);
  readonly svBalance = signal<number | null>(null);
  useSv = true;
  loadStoredValue() {
    if (this.auth.getUser()?.role !== 'member') { this.svBalance.set(null); return; }
    this.storedValue.view().then((v) => this.svBalance.set(v.available && (v.total ?? 0) > 0 ? v.total! : null)).catch(() => this.svBalance.set(null));
  }
  /** What the balance takes off the treatments, and what is left to pay. */
  svCovers() { const b = this.useSv ? this.svBalance() ?? 0 : 0, t = this.services.total(); return { used: Math.min(b, t), due: Math.max(0, t - b) }; }
  /** Points-only checkout: how a shipping fee (and treatments in the cart) is paid. */
  mallPay = 'bank_transfer';
  mallOnline() { return this.mallQuote()?.shippingFee !== '0.00' || this.services.items().length ? this.onlineCode(this.mallPay) : null; }
  private onlineCode(choice: string) { const m = choice.startsWith('ecpay:') ? choice.slice(6) : ''; return isEcpayMethod(m) && this.ecpay.methods().some((x) => x.code === m) ? m : null; }
  // 療程的優惠券 (087): the member's usable ones for this treatment (療程、商品與療程、療程首次體驗券 on 單堂), or a typed 優惠代碼.
  readonly trialFor = signal<string | null>(null);
  readonly trialOptions = signal<CouponOption[] | null>(null);
  readonly trialError = signal('');
  readonly trialBusy = signal(false);
  trialCode = '';
  async openTrial(serviceId: string) {
    if (this.trialFor() === serviceId) { this.trialFor.set(null); return; }
    this.trialFor.set(serviceId); this.trialOptions.set(null); this.trialError.set(''); this.trialCode = '';
    try { this.trialOptions.set((await this.services.trialOptions(serviceId)).filter((o) => o.usable)); }
    catch { this.trialOptions.set([]); }
  }
  async useTrial(serviceId: string, choice: CouponChoice) {
    if (this.trialBusy()) return;
    this.trialBusy.set(true); this.trialError.set('');
    try {
      const why = await this.services.applyCoupon(serviceId, choice);
      if (why) this.trialError.set(why); else this.trialFor.set(null);
    } catch (e) { this.trialError.set((e as HttpErrorResponse)?.error?.message || '優惠券暫時無法確認，請稍後再試'); }
    finally { this.trialBusy.set(false); }
  }
  useTrialCode(serviceId: string) {
    const code = this.trialCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,20}$/.test(code)) { this.trialError.set('優惠代碼為 4～20 個英文字母或數字'); return; }
    void this.useTrial(serviceId, { code });
  }
  async checkoutServices() {
    if (this.serviceBusy() || !this.services.items().length) return;
    this.serviceBusy.set(true); this.serviceResult.set(null);
    try {
      const useSv = this.useSv && !!this.svBalance();
      const r = await this.services.checkout({ name: this.serviceContact.name.trim(), phone: this.serviceContact.phone.trim(), email: this.serviceContact.email.trim() }, { useStoredValue: useSv });
      const all = r.created.map((c) => c.orderId).filter((x): x is string => !!x);
      // 儲值金 (091): orders the balance paid in full need no payment; one it paid in part is paid on its own.
      const unpaid = r.created.filter((c) => c.orderId && !c.storedValue?.paid);
      const ids = unpaid.filter((c) => !c.storedValue).map((c) => c.orderId as string);
      let groupId: string | null = null;
      // Two or more treatments: one payment for all of them (合併付款).
      if (ids.length > 1) {
        try { groupId = (await this.services.createGroup(ids)).groupId; }
        catch { r.failed.push({ serviceId: '', name: '合併匯款', unknown: false, message: '訂單已成立，但未能設定合併匯款，請到「我的訂單」分別匯款或聯絡客服。' }); }
      }
      this.serviceResult.set(r);
      if (useSv) this.loadStoredValue();
      const first = unpaid[0]?.orderId ?? all[0];
      const pay = unpaid.length && (unpaid.length === 1 || (groupId && unpaid.length === ids.length)) ? this.serviceOnline() : null;
      if (all.length && !r.failed.length) void this.router.navigate(['/orders'], { queryParams: { orderId: first, created: '1', ...(groupId ? { group: groupId } : {}), ...(pay ? { pay } : {}) } });
    }
    finally { this.serviceBusy.set(false); }
  }
  private points = inject(PointsService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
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
  private memberApi = inject(MemberApi);
  private cd = inject(ChangeDetectorRef);
  /** The member's 常用收件地址, offered (and the default one filled in) on the checkout form. */
  readonly savedAddresses = signal<RecipientAddress[]>([]);
  /** 常用超商門市 saved in 會員中心 (schema 073); offered for store pickup of the same chain. */
  readonly savedStores = signal<StoreAddress[]>([]);
  savedStoreId = '';
  storesForMethod() { const s = this.ecpayService(); return this.savedStores().filter((x) => x.service === s); }
  useSavedStore(id: string) {
    this.savedStoreId = id;
    const s = this.savedStores().find((x) => x.id === id);
    if (!s) return;
    this.storePickup = { recipientName: s.recipientName, phone: s.phone, storeId: s.storeId, storeName: s.storeName, storeAddress: s.storeAddress };
    this.pickedService = s.service;
    this.storeNotice.set('');
    this.store.invalidateQuote();
    this.addressError = '';
  }
  /** A store-pickup method chosen with no store on the form yet: start from the first saved store of that chain. */
  private offerSavedStore() {
    if (!this.ecpayStore() || this.storePickup.storeId) return;
    const first = this.storesForMethod()[0];
    if (first?.id) this.useSavedStore(first.id);
  }
  savedAddressId = '';
  // Methods mode: the chosen admin-managed shipping method and, for store pickup, the store details.
  deliveryCode = '';
  storePickup = emptyStore();
  methodsMode() { return this.store.deliveryMode() === 'methods'; }
  selectedDelivery(): DeliveryOption | null {
    return this.deliveryList().find((o) => o.code === this.deliveryCode) ?? null;
  }
  isStorePickup() { return (this.methodsMode() || this.mallOnly()) && this.selectedDelivery()?.destination === 'store'; }
  // ---------- 綠界物流 ----------
  /**
   * 綠界物流 rules, shown only once what was typed cannot be valid (a phone still being typed is not an error until
   * it can no longer become 09 + 8 digits, or checkout was attempted). '' when fine.
   */
  logisticsInputHint(name: string, phone: string): string {
    const msgs: string[] = [];
    if (name.trim() && !logisticsNameOk(name)) msgs.push('姓名須為 2～5 個中文字或 4～10 個英文字母，不可含數字或符號');
    const digits = phone.replace(/[\s-]/g, '');
    if (digits && !logisticsPhoneOk(phone) && (this.attempted || !/^0?$|^09\d{0,7}$/.test(digits))) msgs.push('手機須為 09 開頭的 10 碼');
    return msgs.length ? msgs.join('；') + '。' : '';
  }
  /** The chosen method's 綠界物流 service, if the shop linked one. */
  ecpayService(): EcpayService | null { return this.selectedDelivery()?.ecpay ?? null; }
  /** Store pickup through ECPay: the store comes from ECPay's map, not typed in. */
  ecpayStore() { const s = this.ecpayService(); return !!s && this.isStorePickup() && STORE_SERVICES.includes(s); }
  /** Which service the store on the form was picked for ('' = typed or none). */
  pickedService = '';
  readonly storeNotice = signal('');
  private pickUrlCleared = false;
  private pendingPick: { store: PickedStore | null; draft: StoreDraft | null; error: boolean } | null = null;
  /** 選擇門市: keep what was typed, then open ECPay's store map (it sends the shopper back to /checkout). */
  pickStore() {
    const service = this.ecpayService();
    if (!service || !STORE_SERVICES.includes(service)) return;
    saveDraft({ deliveryCode: this.deliveryCode, recipientName: this.storePickup.recipientName, phone: this.storePickup.phone });
    const mobile = typeof matchMedia === 'function' && matchMedia('(max-width: 768px)').matches;
    this.leave(mapUrl(service, mobile));
  }
  /** Leaves the site (a seam for tests). */
  leave(url: string) { location.assign(url); }
  /** Back from the map: restore the form and put the picked store on it (again after a sign-in reset of the form). */
  private applyPick() {
    const p = this.pendingPick;
    if (!p) return;
    if (p.draft) {
      this.deliveryCode = p.draft.deliveryCode;
      this.storePickup = { ...this.storePickup, recipientName: p.draft.recipientName || this.storePickup.recipientName, phone: p.draft.phone || this.storePickup.phone };
    }
    if (p.store) {
      this.storePickup = { ...this.storePickup, storeId: p.store.id, storeName: p.store.name, storeAddress: p.store.address };
      this.pickedService = p.store.service;
      // The store card above shows the pick; only a failed pick needs a message.
      this.storeNotice.set('');
    } else if (p.error) this.storeNotice.set('門市沒有選取成功，請再按一次「選擇門市」。');
    if (this.pickUrlCleared) return;
    this.pickUrlCleared = true;
    void this.router.navigate([], { relativeTo: this.route, queryParams: { cvs: null, cvsError: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  selectDelivery(code: string) {
    if (code === this.deliveryCode) return;
    this.pendingPick = null;
    this.storeNotice.set('');
    this.deliveryCode = code;
    this.store.invalidateQuote();
    this.mallQuote.set(null);
    this.addressError = '';
    this.savedStoreId = '';
    this.offerSavedStore();
  }
  updateStore(field: keyof ReturnType<typeof emptyStore>, value: string) {
    this.storePickup = { ...this.storePickup, [field]: value };
    if (field === 'storeId' || field === 'storeName' || field === 'storeAddress') this.pickedService = '';
    this.store.invalidateQuote();
    this.addressError = '';
  }
  private storeErrors(): string[] {
    const s = this.storePickup, errors: string[] = [];
    if (!s.recipientName.trim() || s.recipientName.trim().length > 50) errors.push('請輸入取件人姓名。');
    if (!phoneValid(s.phone)) errors.push('請輸入有效的台灣手機或市話。');
    if (this.ecpayStore()) {
      if (s.recipientName.trim() && !logisticsNameOk(s.recipientName)) errors.push('取件人姓名須為 2～5 個中文字或 4～10 個英文字母。');
      if (phoneValid(s.phone) && !logisticsPhoneOk(s.phone)) errors.push('超商取貨須填寫 09 開頭的手機號碼。');
      if (!s.storeId.trim()) errors.push('請按「選擇門市」選取取貨門市。');
      else if (this.pickedService !== this.ecpayService()) errors.push('門市與配送方式不符，請重新選擇門市。');
      return errors;
    }
    if (!s.storeId.trim() || s.storeId.trim().length > 32) errors.push('請輸入門市代碼。');
    if (!s.storeName.trim() || s.storeName.trim().length > 100) errors.push('請輸入門市名稱。');
    if (s.storeAddress.trim().length < 3 || s.storeAddress.trim().length > 200) errors.push('請輸入門市地址。');
    return errors;
  }
  subtotal() { return sumMoney(this.store.lines().map(line => line.subtotal ?? '0.00')); }
  private announcements = toSignal(inject(PromotionAnnouncementsApi).items$, { initialValue: [] as PromotionAnnouncement[] });
  private viewerIsMember = inject(CartService).isMember;
  private viewerTier = inject(CartService).memberTier;
  /**
   * 滿額優惠 hint under the cart: how much more for the next threshold, or that one is reached (checkout applies it).
   * Only promotions this buyer may get (會員限定 for members). Display only: checkout decides on the server.
   */
  readonly thresholdHint = computed(() => {
    if (!this.store.lines().length) return null;
    return thresholdProgress(this.announcements(), Number(this.subtotal()), this.viewerIsMember(), this.viewerTier());
  });
  private combos = toSignal(inject(PromotionCombosApi).all$, { initialValue: [] as ComboOffer[] });
  /** The 優惠組合 page lists 組合價 only: link it only while one runs. */
  readonly hasBundles = computed(() => this.combos().some((c) => c.kind === 'bundle'));
  /** 優惠組合 hint under the cart (display only; the order summary shows what checkout applies). */
  readonly comboHint = computed(() => {
    const lines = this.store.lines();
    if (!lines.length || !this.combos().length) return null;
    const h = comboHints(this.combos(), lines.map((l) => ({ skuId: l.skuId, familyId: l.familyId ?? '', quantity: l.quantity, name: l.name, onPromotion: !!l.promotion })), this.viewerIsMember());
    return h.reached.length || h.next ? h : null;
  });
  /** 一鍵補齊: adds what the closest 組合價 set still lacks (the hint names those options). */
  readonly filling = signal(false);
  readonly fillError = signal('');
  async fillCombo() {
    const a = this.comboHint()?.action;
    if (!a || a.kind !== 'bundle' || this.filling()) return;
    this.filling.set(true); this.fillError.set('');
    try {
      const ids = [...new Set(a.items.map((i) => i.familyId))];
      const families = await firstValueFrom(forkJoin(ids.map((id) => this.api.family(id))));
      const parts = a.items.map((i) => {
        const family = families.find((f) => f.familyId === i.familyId), sku = family?.skus.find((s) => s.skuId === i.skuId);
        return family && sku ? { family, sku, quantity: i.quantity } : null;
      });
      if (parts.some((p) => !p)) { this.fillError.set('組合中有商品目前無法購買'); return; }
      if (!this.store.addSet(parts as NonNullable<(typeof parts)[number]>[])) this.fillError.set(this.store.error() || '目前無法加入購物車，請稍後再試');
    } catch {
      this.fillError.set('組合商品資料載入失敗，請稍後再試');
    } finally { this.filling.set(false); }
  }
  // ---------- 滿額贈 / 加價購 (075): display only, checkout decides on the server ----------
  private cartOffers = toSignal(inject(CartOffersApi).offers$, { initialValue: { gifts: [], addons: [] } as CartOffers });
  readonly giftHint = computed(() => (this.store.lines().length ? giftProgress(this.cartOffers().gifts, Number(this.subtotal()), this.viewerIsMember(), this.viewerTier()) : null));
  readonly addons = computed(() => this.store.lines().length
    ? addonRows(this.cartOffers().addons, this.store.lines().map((l) => ({ skuId: l.skuId, quantity: l.quantity, subtotal: Number(l.subtotal ?? 0) })), this.viewerIsMember(), this.viewerTier())
    : []);
  readonly addingAddon = signal<string | null>(null);
  readonly addonError = signal('');
  async addAddon(a: AddonOffer) {
    if (this.addingAddon()) return;
    this.addingAddon.set(a.id); this.addonError.set('');
    try {
      const family = await firstValueFrom(this.api.family(a.sku.familyId)), sku = family.skus.find((s) => s.skuId === a.sku.skuId);
      if (!sku) { this.addonError.set('加購商品目前無法購買'); return; }
      this.store.add(family, sku, 1);
      if (this.store.error()) this.addonError.set(this.store.error());
    } catch {
      this.addonError.set('加購商品資料載入失敗，請稍後再試');
    } finally { this.addingAddon.set(null); }
  }
  comboLabel(kind: string) { return kind === 'bundle' ? '組合價' : kind === 'addon' ? '加價購' : '搭配優惠'; }
  regularSubtotal() { return sumMoney(this.store.lines().map(line => multiplyMoney(line.regularPrice ?? '0.00', line.quantity))); }
  discount() { return subtractMoney(this.regularSubtotal(), this.subtotal()); }
  /** Member and price-promotion savings: everything off the regular prices except 優惠組合 and 滿額 (shown on their own lines). */
  quoteDiscount(regular: string, subtotal: string, promotionDiscount?: string, comboDiscount?: string, couponDiscount?: string) {
    return subtractMoney(regular, sumMoney([subtotal, promotionDiscount ?? '0.00', comboDiscount ?? '0.00', couponDiscount ?? '0.00']));
  }
  // ---------- 優惠券 (063): one per order, a typed 優惠代碼 or one of the member's own coupons ----------
  private couponsApi = inject(CouponsApi);
  readonly couponTerms = couponTerms;
  readonly openEnded = openEnded;
  /** The member's usable coupons for the picker (none for guests, or before 063 is applied). */
  readonly myCoupons = signal<WalletCoupon[]>([]);
  couponCode = '';
  couponPick = '';
  private couponsLoaded = false;
  loadMyCoupons() {
    if (this.couponsLoaded || !this.viewerIsMember()) return;
    this.couponsLoaded = true;
    this.couponsApi.wallet().subscribe({ next: (w) => this.myCoupons.set(w.available), error: () => this.myCoupons.set([]) });
  }
  readonly couponInputError = signal('');
  /** 結帳頁, before its first quote: the coupon check from the cart preview (the quote's own list replaces it). */
  private readonly checkoutOptions = signal<CouponOption[] | null>(null);
  /** 我的優惠券 as a list to pick from: checked against this order when known (usable first), else the wallet as is. */
  readonly couponList = computed<CouponOption[]>(() => {
    const checked = (this.checkout() ? this.store.quote()?.couponOptions ?? this.checkoutOptions() : this.preview()?.couponOptions) ?? null;
    if (checked) return [...checked.filter((o) => o.usable), ...checked.filter((o) => !o.usable)];
    return this.myCoupons().map((c) => ({ memberCouponId: c.id, name: c.name, validUntil: c.validUntil, discountType: c.discountType, amountOff: c.amountOff,
      percentOff: c.percentOff, maxDiscount: c.maxDiscount, minAmount: c.minAmount }));
  });
  couponBusy() { return this.previewBusy() || this.store.busy(); }
  toNumber(v: string | undefined) { return Number(v ?? 0); }
  // ---------- 購物車頁: 優惠券與優惠碼 and 小計明細 (the checkout page quotes with the recipient instead) ----------
  readonly preview = signal<CartPreview | null>(null);
  readonly previewBusy = signal(false);
  private previewSerial = 0;
  refreshPreview() {
    if (this.checkout() && this.viewerIsMember() && this.store.lines().length) {
      this.store.previewCart(null).subscribe({ next: (v) => this.checkoutOptions.set(v.couponOptions ?? null), error: () => this.checkoutOptions.set(null) });
    }
    if (this.checkout() || !this.store.logged() || !this.store.lines().length) { this.preview.set(null); return; }
    const n = ++this.previewSerial;
    this.previewBusy.set(true);
    this.store.previewCart(this.store.coupon()).subscribe({
      next: (v) => { if (n !== this.previewSerial) return; this.previewBusy.set(false); this.preview.set(v); },
      error: () => { if (n !== this.previewSerial) return; this.previewBusy.set(false); this.preview.set(null); },
    });
  }
  /** 小計: goods after the preview's discounts (or the lines' own prices before it arrives), plus treatments. */
  cartTotal(): number {
    const goods = this.store.lines().length ? Number(this.preview()?.subtotal ?? this.subtotal()) : 0;
    return goods + (this.services.items().length ? this.services.total() : 0);
  }
  private couponChanged() { if (this.checkout()) this.quote(); else this.refreshPreview(); }
  applyCode() {
    const code = this.couponCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,20}$/.test(code)) { this.couponInputError.set('優惠代碼為 4～20 個英文字母或數字'); return; }
    this.couponInputError.set('');
    this.couponPick = '';
    this.store.coupon.set({ code });
    this.couponChanged();
  }
  pickCoupon(id: string) {
    this.couponPick = id;
    this.couponInputError.set('');
    if (!id) { this.removeCoupon(); return; }
    this.couponCode = '';
    this.store.coupon.set({ memberCouponId: id });
    this.couponChanged();
  }
  removeCoupon() {
    this.couponCode = '';
    this.couponPick = '';
    this.store.coupon.set(null);
    if (this.checkout()) { if (this.store.quote()) this.quote(); } else this.refreshPreview();
  }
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
  /** True after a failed 確認 click: wrong values are then marked on their fields. */
  attempted = false;
  storePhoneOk() { return phoneValid(this.storePickup.phone); }
  /** Marks the failure and takes the shopper to the first field to fix. */
  private showFieldErrors() {
    this.attempted = true;
    void focusFirstInvalid(this.host.nativeElement, true);
  }
  private recipientErrors() { return this.isStorePickup() ? this.storeErrors() : this.addressAndLogisticsErrors(); }
  /** Address delivery through 黑貓 / 郵局 (綠界物流) also needs ECPay's name and mobile rules. */
  private addressAndLogisticsErrors() {
    const errors = addressErrors(this.address);
    if (!errors.length && this.ecpayService()) {
      if (!logisticsNameOk(this.address.recipientName)) errors.push('收件人姓名須為 2～5 個中文字或 4～10 個英文字母。');
      if (!logisticsPhoneOk(this.address.phone)) errors.push('宅配須填寫 09 開頭的手機號碼。');
    }
    return errors;
  }
  /** Points-only checkout: quote points and shipping. */
  async mallQuoteNow() {
    if (!this.selectedDelivery()) { this.addressError = '請先選擇配送方式。'; this.showFieldErrors(); return; }
    const errors = this.recipientErrors();
    this.addressError = errors.join(' ');
    if (errors.length) { this.showFieldErrors(); return; }
    if (this.mallBusy()) return;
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
      const pay = this.mallOnline();
      if (!this.services.items().length) { void this.router.navigate(['/member/points/mall/orders', r.orderId], { queryParams: pay ? { pay } : {} }); return; }
      // Treatments in the same cart: create them now and pay them with the redemption's shipping fee in ONE transfer.
      const dest = this.mallDestination() as { recipientName?: string; phone?: string };
      const s = await this.services.checkout({ name: String(dest.recipientName ?? '').trim(), phone: String(dest.phone ?? '').trim(),
        email: String(this.auth.getUser()?.email ?? '') });
      const serviceIds = s.created.map((c) => c.orderId).filter((x): x is string => !!x);
      const shippingDue = this.mallQuote()?.shippingFee !== '0.00';
      const ids = [...(shippingDue ? [String(r.orderId)] : []), ...serviceIds];
      let groupId: string | null = null;
      if (serviceIds.length && ids.length > 1) {
        try { groupId = (await this.services.createGroup(ids)).groupId; }
        catch { this.mallError.set('訂單都已成立，但未能設定合併匯款，請到「我的訂單」與「我的兌換訂單」分別匯款，或聯絡客服協助合併。'); return; }
      }
      if (s.failed.length) { this.mallError.set('兌換單已成立；以下療程未能一起建立：' + s.failed.map((x) => x.name + '（' + x.message + '）').join('、')); return; }
      void this.router.navigate(['/orders'], { queryParams: { orderId: serviceIds[0], created: '1', ...(groupId ? { group: groupId } : {}), ...(pay ? { pay } : {}) } });
    } catch (e) { this.mallError.set(this.mallMessage(e)); }
    finally { this.mallBusy.set(false); }
  }
  mallMessage(e: unknown) {
    const code = (e as { error?: { code?: string } })?.error?.code || '';
    const map: Record<string, string> = { POINTS_INSUFFICIENT: '點數不足。', OUT_OF_STOCK: '兌換商品庫存不足。', REDEMPTION_LIMIT: '超過每筆兌換上限。',
      POINTS_OFFER_UNAVAILABLE: '有兌換商品已下架。', POINTS_OFFER_CHANGED: '兌換條件已變更，請重新確認。', MEMBER_LIMIT: '已達此商品的兌換上限。',
      LOGISTICS_RECIPIENT_INVALID: '收件人不符物流規定：姓名須為 2～5 個中文字或 4～10 個英文字母，手機須為 09 開頭的 10 碼。',
      LOGISTICS_STORE_REQUIRED: '請用「選擇門市」從超商地圖選取取貨門市。' };
    return map[code] || (code.startsWith('POINTS_HOLD') ? '點數不足或暫時無法保留，請確認可用點數。' : '兌換未完成，請稍後再試。');
  }
  constructor() {
    // 「購物車已更新」 and the like are a moment's confirmation: they go away after a few seconds.
    effect((onCleanup) => {
      const shown = this.store.message();
      if (!shown) return;
      const timer = setTimeout(() => untracked(() => { if (this.store.message() === shown) this.store.message.set(''); }), 3500);
      onCleanup(() => clearTimeout(timer));
    });
    const q = this.route.snapshot.queryParamMap;
    if (q.has('cvs') || q.has('cvsError'))
      this.pendingPick = { store: decodePickedStore(q.get('cvs')), draft: takeDraft(), error: q.has('cvsError') || !decodePickedStore(q.get('cvs')) };
    this.mall.sync();
    this.services.sync();
    if (this.services.items().length) this.loadStoredValue();
    void this.ecpay.load();
    if (this.mall.items().length) {
      this.points.summary().subscribe({ next: (s) => this.available.set(s.available), error: () => this.available.set(null) });
      this.mallApi.capabilities().subscribe({ next: (c) => this.mallDelivery.set(c.enabled ? c.delivery as DeliveryOption[] : []), error: () => this.mallDelivery.set([]) });
    }
    effect(() => {
      const epoch = this.store.identityEpoch();
      this.address = emptyAddress();
      this.addressError = '';
      this.deliveryCode = '';
      this.storePickup = emptyStore();
      this.pickedService = '';
      untracked(() => { this.prefill(epoch); this.applyPick(); });
    });
    // 我的優惠券 for the cart hint and the checkout picker, once the viewer is known to be a member.
    effect(() => { if (this.viewerIsMember()) untracked(() => this.loadMyCoupons()); });
    // 結帳列 at the bottom of /cart: floating tabs on phones move above it (promotion-announcements).
    effect(() => document.body.classList.toggle('has-checkout-bar', !this.checkout()));
    inject(DestroyRef).onDestroy(() => document.body.classList.remove('has-checkout-bar'));
    // The cart changed (quantity, lines, sign-in): price it again for 小計明細.
    effect(() => { this.store.revision(); this.store.logged(); this.store.lines(); untracked(() => this.refreshPreview()); });
    // The coupon chosen earlier stays chosen: show it in the picker / code box.
    const chosen = this.store.coupon();
    if (chosen && 'memberCouponId' in chosen) this.couponPick = chosen.memberCouponId;
    else if (chosen && 'code' in chosen) this.couponCode = chosen.code;
  }
  /** Signed-in member's own name and phone (not for guest buyers or admins). */
  memberContact(): { name: string; phone: string } | null {
    const u = this.auth.getUser();
    if (!u || u.role === 'guest' || u.role === 'admin') return null;
    const name = String(u.name ?? '').trim(), phone = String(u.phone ?? '').trim();
    return name || phone ? { name, phone } : null;
  }
  /** Start the form from what the member already has: default saved address, and their name / phone for store pickup. */
  private prefill(epoch: number) {
    this.savedAddresses.set([]);
    this.savedAddressId = '';
    this.savedStores.set([]);
    this.savedStoreId = '';
    const me = this.memberContact();
    if (!me) return;
    this.storePickup = { ...this.storePickup, recipientName: me.name, phone: me.phone };
    if (!this.memberApi.features.addresses) return;
    this.memberApi.storeAddresses().subscribe({
      next: (list) => {
        if (epoch !== this.store.identityEpoch()) return;
        this.savedStores.set(list);
        this.offerSavedStore();
        this.cd.markForCheck();
      },
      error: () => this.savedStores.set([]),
    });
    this.memberApi.addresses().subscribe({
      next: (list) => {
        if (epoch !== this.store.identityEpoch()) return;
        this.savedAddresses.set(list);
        const pick = list.find((a) => a.isDefault) ?? list[0];
        const blank = !this.address.recipientName && !this.address.phone && !this.address.county && !this.address.detail;
        if (pick && blank) this.useSavedAddress(String(pick.id));
        this.cd.markForCheck();
      },
      error: () => this.savedAddresses.set([]),
    });
  }
  useSavedAddress(id: string) {
    this.savedAddressId = id;
    const a = this.savedAddresses().find((x) => String(x.id) === id);
    if (!a) return;
    this.updateAddress({ ...emptyAddress(), recipientName: a.recipientName, phone: a.phone, county: a.county,
      district: a.district, postalCode: a.postalCode, detail: a.detail });
  }
  /** 同會員資料: recipient name and phone from the member profile. */
  useMemberContact() {
    const me = this.memberContact();
    if (!me) return;
    if (this.isStorePickup()) {
      this.updateStore('recipientName', me.name);
      this.updateStore('phone', me.phone);
    } else this.updateAddress({ ...this.address, recipientName: me.name, phone: me.phone });
  }
  quote(confirm = false) {
    if (this.methodsMode() && !this.selectedDelivery()) {
      this.addressError = '請先選擇配送方式。';
      this.showFieldErrors();
      return;
    }
    const errors = this.recipientErrors();
    this.addressError = errors.join(' ');
    if (errors.length) { this.showFieldErrors(); return; }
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
