import { AuthService } from '../services/auth';
import { contactOf, defaultAddress } from '../shared/member-contact';
import { MoneyPipe } from '../shared/money.pipe';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout } from 'rxjs';
import { PointsService } from '../services/points';
import { RecipientAddress } from '../member/member-api';
import { DeliveryCode, PointsMallShippingApi, ShippingCapabilities, ShippingQuote, ShippingRequest, StoreRecipient,ShippingRedemptionReceipt } from '../services/points-mall-shipping';

import { OrderNoPipe } from '../shared/order-no';
@Component({
  selector: 'app-points-shipping-checkout', imports: [OrderNoPipe, MoneyPipe, FormsModule, RouterLink, DecimalPipe], styleUrl: './redemption.css',
  template: `<main class="redeem"><a routerLink="/points-mall">← 回點數商城</a><h1>點數兌換與配送確認</h1>
    @if(!canSubmitMode()){<p class="notice" role="status">兌換尚未開放，目前只核對點數與配送費，不扣點、不保留庫存或建立訂單。</p>}
    @if(unknown()){<p role="alert">提交結果尚未確認，請保留請求鍵 {{pendingKey}}，不要重送。</p><button [disabled]="busy()||identityChanged()" (click)="lookup()">查詢原請求結果</button>}
    @if(receipt();as r){<p role="status">兌換訂單 {{ r | orderNo }} 已建立，使用 {{r.pointsSpent}} 點；運費 {{r.shippingFee | money}} 元尚待匯款核對。請勿再次提交。</p><a [routerLink]="['/member/points/mall/orders',r.orderId]">查看最新訂單 / 取消規則</a>}
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (capabilities()?.readEnabled && !identityChanged()) {
      <fieldset [disabled]="busy()||unknown()||!!receipt()"><legend>兌換資料</legend>
      <section><h2>配送方式</h2><p>商品以全點數兌換，僅運費另行匯款；商品與運費均不累點。</p>
        <label>兌換數量<input type="number" min="1" max="99" [ngModel]="quantity()" (ngModelChange)="changeQuantity($event)" /></label>
        <label>配送方式<select [ngModel]="deliveryCode()" (ngModelChange)="changeDelivery($event)"><option value="">請選擇配送方式</option>
          @for (d of capabilities()!.delivery; track d.code) { <option [value]="d.code">{{ d.label }} · 運費 {{ d.fee | money }} 元</option> }</select></label>
        @if (selected()?.destination === 'address') {
          <label>收件地址<select [ngModel]="addressId()" (ngModelChange)="changeAddress($event)"><option value="">請選擇地址</option>
            @for (a of addresses(); track a.id) { <option [value]="a.id">{{ a.recipientName }} · {{ a.county }}{{ a.district }}{{ a.detail }}</option> }</select></label>
          @if (addressError()) { <p role="alert">{{ addressError() }}</p> }
          <a routerLink="/member/profile">管理會員地址</a>
        }
        @if (selected()?.destination === 'store') {
          <label>收件人<input maxlength="50" autocomplete="name" [ngModel]="store().recipientName" (ngModelChange)="changeStore('recipientName',$event)" /></label>
          <label>收件電話<input maxlength="24" autocomplete="tel" [ngModel]="store().phone" (ngModelChange)="changeStore('phone',$event)" /></label>
          <label>門市代碼<input maxlength="32" [ngModel]="store().storeId" (ngModelChange)="changeStore('storeId',$event)" /></label>
          <label>門市名稱<input maxlength="100" [ngModel]="store().storeName" (ngModelChange)="changeStore('storeName',$event)" /></label>
          <label>門市地址<input maxlength="200" [ngModel]="store().storeAddress" (ngModelChange)="changeStore('storeAddress',$event)" /></label>
          <p class="meta">請確認門市資訊；輸入資料不代表已確認該門市提供取件服務。</p>
        }
        <button type="button" [disabled]="!canReview() || busy()" (click)="review()">{{ busy() ? '核對中…' : '核對點數與運費' }}</button>
      </section>
      </fieldset>
    }
    @if (quote(); as q) {
      <section aria-label="配送確認內容"><h2>兌換確認</h2><p>{{ q.pointsEach | number }} 點 × {{ q.quantity }} 件 = {{ q.requiredPoints | number }} 點</p>
        <p>運費 {{ q.cashTotal | money }} 元，另以銀行匯款支付；商品現金金額 0 元。</p>
        @if (q.sufficientPoints) { <p>預估剩餘 {{ q.remainingPoints | number }} 點</p> } @else { <p role="alert">可使用點數不足，不能以現金補足商品點數。</p> }
        <p>收件人：{{ q.destination.recipientName }} · {{ q.destination.phone }}</p>
        @if (q.destination.kind === 'store') { <p>{{ q.destination.storeId }} · {{ q.destination.storeName }} · {{ q.destination.storeAddress }}</p> }
        @else { <p>{{ q.destination.postalCode }} {{ q.destination.county }}{{ q.destination.district }}{{ q.destination.detail }}</p> }
        <p class="meta">此內容不是訂單；提交時仍須重新核對版本、點數與庫存。修改資料後請重新核對。</p>
        <button type="button" [disabled]="!canSubmitMode()||!q.sufficientPoints||busy()||unknown()||!!receipt()" (click)="submit()">{{canSubmitMode()?'確認兌換並建立運費待付款訂單':'確認兌換（尚未開放）'}}</button>
      </section>
    }
  </main>`,
})
export class PointsShippingCheckout {
  private api = inject(PointsMallShippingApi); private points = inject(PointsService);
  private destroy = inject(DestroyRef); private route = inject(ActivatedRoute); private generation = 0;
  private reviewedRequest:ShippingRequest|null=null;private submittedQuote:ShippingQuote|null=null;
  pendingKey:string|null=null;unknown=signal(false);receipt=signal<ShippingRedemptionReceipt|null>(null);
  canSubmitMode=computed(()=>this.api.writes===true&&this.capabilities()?.submissionEnabled===true&&this.capabilities()?.lookupEnabled===true&&!this.identityChanged());
  capabilities = signal<ShippingCapabilities | null>(null); quote = signal<ShippingQuote | null>(null);
  quantity = signal(1); deliveryCode = signal<DeliveryCode | ''>(''); addressId = signal('');
  addresses = signal<RecipientAddress[]>([]); busy = signal(false); error = signal(''); addressError = signal(''); identityChanged = signal(false);
  store = signal<StoreRecipient>({ recipientName: '', phone: '', storeId: '', storeName: '', storeAddress: '' });
  selected = computed(() => this.capabilities()?.delivery.find(d => d.code === this.deliveryCode()));
  canReview = computed(() => !!this.capabilities()?.readEnabled && !this.identityChanged() &&
    Number.isSafeInteger(this.quantity()) && this.quantity() > 0 && this.quantity() <= 99 &&
    (this.selected()?.destination === 'store' ? Object.values(this.store()).every(v => !!v.trim()) :
      this.selected()?.destination === 'address' && this.addresses().some(a => String(a.id) === this.addressId() && Number.isSafeInteger(a.version) && a.version! > 0)));
  constructor() {
    this.points.watchIdentity(() => { if(this.pendingKey)this.unknown.set(true);this.receipt.set(null);this.submittedQuote=null;this.invalidate(); this.addresses.set([]); this.addressId.set('');
      this.store.set({ recipientName: '', phone: '', storeId: '', storeName: '', storeAddress: '' });
      this.identityChanged.set(true); this.error.set('登入身分已變更，請返回商城重新載入。'); }, this.destroy);
  }
  private auth = inject(AuthService);
  ngOnInit() {
    const me = contactOf(this.auth.getUser());
    this.store.update((s) => ({ ...s, recipientName: s.recipientName || me.name, phone: s.phone || me.phone }));
    const id = this.route.snapshot.paramMap.get('productId') ?? '';
    if (!/^[1-9]\d{0,9}$/.test(id) || BigInt(id) > 2147483647n) { this.error.set('找不到此兌換商品。'); return; }
    this.api.capabilities().pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: value => {
      if (this.identityChanged()) return;
      this.capabilities.set(value);
      if (!value.readEnabled) { this.error.set('配送報價尚未開放。'); return; }
      this.points.redemptionAddresses().pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: addresses => {
        if (!this.identityChanged()) { this.addresses.set(addresses); if (!addresses.length) this.addressError.set('尚未儲存收件地址。');
          const start = defaultAddress(addresses); if (start && !this.addressId()) this.addressId.set(String(start.id)); }
      }, error: () => this.addressError.set('地址暫時無法讀取，請稍後再試。') });
    }, error: () => this.error.set('暫時無法核對配送政策，請稍後再試。') });
  }
  private invalidate() { this.generation++; this.quote.set(null);this.reviewedRequest=null; this.busy.set(false); this.error.set(''); }
  changeQuantity(value: number) { this.quantity.set(value); this.invalidate(); }
  changeDelivery(value: DeliveryCode | '') { this.deliveryCode.set(value); this.invalidate(); }
  changeAddress(value: string) { this.addressId.set(String(value)); this.invalidate(); }
  changeStore(field: keyof StoreRecipient, value: string) { this.store.update(s => ({ ...s, [field]: value })); this.invalidate(); }
  review() {
    if (!this.canReview() || this.busy()||this.unknown()||this.receipt()) return;
    const selected = this.selected()!, base = { skuId: this.route.snapshot.paramMap.get('productId')!, quantity: this.quantity(), deliveryCode: selected.code };
    const address = this.addresses().find(a => String(a.id) === this.addressId());
    const request: ShippingRequest = selected.destination === 'store' ? { ...base, destination: { ...this.store() } } :
      { ...base, addressId: this.addressId(), addressVersion: String(address!.version) };
    this.invalidate(); const generation = this.generation; this.busy.set(true);
    this.api.quote(request).pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: value => {
      if (generation === this.generation) { this.quote.set(value);this.reviewedRequest=structuredClone(request); this.busy.set(false); }
    }, error: () => { if (generation === this.generation) { this.busy.set(false); this.error.set('無法核對兌換內容，請確認收件資料、數量或稍後重查；尚未建立訂單。'); } } });
  }
  submit(){
    const quote=this.quote(),request=this.reviewedRequest;
    if(!this.canSubmitMode()||this.busy()||this.unknown()||this.receipt()||!quote?.sufficientPoints||!request)return;
    this.pendingKey=crypto.randomUUID();this.submittedQuote=structuredClone(quote);this.busy.set(true);this.error.set('');
    this.api.redeem(structuredClone(request),quote,this.pendingKey).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({
      next:r=>{this.busy.set(false);if(this.identityChanged())return;this.receipt.set(r);this.pendingKey=null;this.quote.set(null);this.reviewedRequest=null;},
      error:e=>{this.busy.set(false);this.unknown.set(e.status==null||e.status===0||e.status>=500||e.error?.outcome==='unknown');
        this.error.set(this.unknown()?'提交結果不明，請查詢原請求，不要重送。':'兌換未完成，請重新核對報價。');
        if(!this.unknown()){this.pendingKey=null;this.quote.set(null);this.reviewedRequest=null;}
      }
    });
  }
  lookup(){if(this.busy()||this.identityChanged()||!this.unknown()||!this.pendingKey||!this.submittedQuote||!this.capabilities()?.lookupEnabled)return;
    this.busy.set(true);this.api.redemptionLookup(this.pendingKey,this.submittedQuote).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({
      next:r=>{this.busy.set(false);if(r.status==='committed'){this.receipt.set(r.result!);this.pendingKey=null;this.unknown.set(false);this.quote.set(null);this.error.set('');}else this.error.set('尚無可確認的提交紀錄，不代表已回滾；停止重送並保留現場。');},
      error:()=>{this.busy.set(false);this.error.set('原請求結果查詢失敗，請保留現場，不要重送。');}
    });
  }
}
