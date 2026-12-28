import { defaultAddress } from '../shared/member-contact';
import { MoneyPipe } from '../shared/money.pipe';
import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { PointsService, MallDetail, RedemptionQuote, RedemptionHistory } from '../services/points';
import { RecipientAddress } from '../member/member-api';
import { POINTS_MALL_SHIPPING_UI } from '../services/points-mall-shipping';
import { Order, OrderService } from '../services/order';

import { OrderNoPipe } from '../shared/order-no';
const REASONS: Record<string, string> = {
  POINTS_CATALOG_SEPARATION_REQUIRED:'此商品尚未完成獨立商城庫存設定，目前無法兌換。',
  FULFILLMENT_POLICY_UNRESOLVED:'此兌換品的發券或體驗履約方式尚待確認，目前僅供展示。',
  OUT_OF_STOCK: '商品庫存不足，請減少數量或稍後再試。', POINTS_INSUFFICIENT: '可使用點數不足，待生效點數不能用於兌換。',
  POINTS_DEBT: '帳戶有待處理的點數負債，請聯絡客服。', SHIPPING_RESTRICTED: '此商品有特殊配送限制，目前無法兌換。',
  SHIPPING_CONFIG_INVALID: '商品配送設定不完整，目前無法兌換。', SHIPPING_POLICY_UNDECIDED: '運費付款規則尚未確定，目前無法兌換。',
  REDEMPTION_ADDRESS_NOT_FOUND: '所選地址已不存在或不屬於您，請重新選擇。',
  REDEMPTION_ITEM_UNAVAILABLE: '商品已下架或暫停兌換，請返回商城。', REDEMPTION_PERIOD_CLOSED: '目前不在兌換期間。', POINTS_TIER_REQUIRED: '此商品限定會員等級兌換，您目前的等級尚無法兌換。',
  REDEMPTION_LIMIT: '超過商品每單兌換上限。', POINTS_DISABLED: '點數功能尚未開放。',
};
const failure = (e: any) => REASONS[e?.error?.code] || (e?.status === 401 ? '登入已逾時，請重新登入。' : '暫時無法核對兌換資料，請稍後重查；尚未建立訂單。');
const addressText = (a: RecipientAddress) => `${a.postalCode} ${a.county}${a.district}${a.detail}`;

@Component({
  selector: 'app-redemption-checkout', imports: [RouterLink, FormsModule, DecimalPipe], styleUrl: './redemption.css',
  template: `<main class="redeem">
    <a routerLink="/points-mall">← 回點數商城</a><h1>點數兌換確認</h1>
    <p class="notice" role="status">兌換尚未開放。您可以核對商品、數量與收件地址；目前不會扣點、扣庫存或建立訂單。</p>
    @if (loadError()) { <p role="alert">{{ loadError() }}</p> }
    @if (detail(); as d) {
      <section><h2>{{ d.item.name }}</h2><p>{{ d.item.pointsCost | number }} 點 / 件 · 每單最多 {{ d.item.perOrderLimit }} 件</p>
        <label>兌換數量 <input type="number" min="1" [max]="d.item.perOrderLimit" [ngModel]="quantity()" (ngModelChange)="changeQuantity($event)" /></label>
        <dl class="totals"><div><dt>目前可使用</dt><dd>{{ d.member.status === 'ok' ? (d.member.available | number) : '暫時無法確認' }} 點</dd></div>
          <div><dt>所需點數</dt><dd>{{ quantityValid() ? (required() | number) : '請檢查數量' }}</dd></div>
          <div><dt>兌換後預估剩餘</dt><dd>{{ d.member.status === 'ok' && quantityValid() ? (remaining() | number) : '暫時無法確認' }}</dd></div></dl>
        <p class="meta">負數表示點數不足，無法完成兌換。預估不會保留點數或庫存；真正開放後仍須於交易中重新核對。</p>
        @if (!quantityValid()) { <p role="alert">請輸入上限內的正整數數量。</p> }
        @if (!d.item.inStock) { <p role="alert">商品庫存不足，目前無法兌換。</p> }
        @if (insufficient()) { <p role="alert">可使用點數不足，待生效點數不能用於兌換。</p> }
        @if (d.item.shipping.mode !== 'free') { <p class="notice">運費付款或特殊配送規則尚未確定，目前無法兌換；不會視為免運或已付款。</p> }
      </section>
      <section><h2>選擇收件地址</h2>
        @if (addressError()) { <p role="alert">{{ addressError() }}</p> }
        @if (addresses().length) { <label>常用收件地址 <select [ngModel]="addressId()" (ngModelChange)="changeAddress($event)"><option value="">請選擇地址</option>@for (a of addresses(); track a.id) { <option [value]="a.id">{{ a.recipientName }} · {{ format(a) }}</option> }</select></label> }
        @else if (!addressError()) { <p>正在讀取收件地址…</p> }
        <a routerLink="/member/profile">前往會員地址簿管理</a>
        <button type="button" (click)="review()" [disabled]="!canReview() || busy()">{{ busy() ? '核對中…' : '核對兌換內容' }}</button>
      </section>
    } @else if (!loadError()) { <p role="status">正在載入商品…</p> }
    @if (reviewError()) { <p role="alert">{{ reviewError() }}</p> }
    @if (quote(); as q) {
      <section aria-label="兌換確認內容"><h2>請確認兌換內容</h2><h3>{{ q.productName }}</h3>
        <p>{{ q.pointsEach | number }} 點 × {{ q.quantity }} 件 = <strong>{{ q.pointsRequired | number }} 點</strong></p>
        <p>目前 {{ q.available | number }} 點 · 預估剩餘 {{ q.estimatedRemaining | number }} 點</p>
        <p>收件人：{{ q.address.recipientName }} · {{ q.address.phone }}</p><p>{{ format(q.address) }}</p>
        <p>{{ q.shipping.mode === 'free' && q.shipping.paymentStatus === 'not_required' ? '運費：免運，無須現金付款' : '運費與付款：尚無可執行的配送政策' }}</p>
        @for (code of q.blockers; track code) { <p role="alert">{{ reason(code) }}</p> }
        <p class="notice">兌換尚未開放，此確認內容不是訂單，尚未扣點。</p>
        <button type="button" disabled>確認兌換（尚未開放）</button>
      </section>
    }
    <p><a routerLink="/member/points/redemptions">查看兌換歷史與結果</a></p>
  </main>`,
})
export class RedemptionCheckout implements OnInit {
  constructor() { this.api.watchIdentity(() => { this.generation++;this.detail.set(null);this.addresses.set([]);this.addressId.set('');this.quote.set(null);this.busy.set(false);this.loadError.set('登入身分已變更，請返回商城重新載入。');this.addressError.set('');this.reviewError.set(''); }, inject(DestroyRef)); }
  private api = inject(PointsService); private route = inject(ActivatedRoute); private generation = 0;
  detail = signal<MallDetail | null>(null); addresses = signal<RecipientAddress[]>([]); quantity = signal(1); addressId = signal('');
  quote = signal<RedemptionQuote | null>(null); busy = signal(false); loadError = signal(''); addressError = signal(''); reviewError = signal('');
  format = addressText; reason = (code: string) => REASONS[code] || '目前無法兌換，請聯絡客服。';
  quantityValid = computed(() => Number.isSafeInteger(this.quantity()) && this.quantity() > 0 && this.quantity() <= (this.detail()?.item.perOrderLimit ?? 0));
  required = computed(() => (this.detail()?.item.pointsCost ?? 0) * this.quantity());
  remaining = computed(() => (this.detail()?.member.available ?? 0) - this.required());
  insufficient = computed(() => this.detail()?.member.status === 'ok' && (this.detail()?.member.available ?? 0) < this.required());
  canReview = computed(() => this.quantityValid() && !!this.addressId() && !!this.detail());
  ngOnInit() {
    const id = this.route.snapshot.paramMap.get('productId') ?? '';
    if (!/^[1-9]\d{0,9}$/.test(id)) { this.loadError.set('找不到此兌換商品。'); return; }
    this.api.mallItem(id).subscribe({ next: r => this.detail.set(r), error: e => this.loadError.set(failure(e)) });
    this.api.redemptionAddresses().subscribe({ next: r => { this.addresses.set(r); if (!r.length) this.addressError.set('您尚未儲存收件地址，請先前往會員地址簿。'); const start = defaultAddress(r); if (start && !this.addressId()) this.addressId.set(String(start.id)); }, error: () => this.addressError.set('地址簿尚未開放或暫時無法讀取，不能以空白地址建立訂單。') });
  }
  private invalidate() { this.generation++; this.quote.set(null); this.reviewError.set(''); this.busy.set(false); }
  changeQuantity(n: number) { this.quantity.set(n); this.invalidate(); }
  changeAddress(id: string) { this.addressId.set(String(id)); this.invalidate(); }
  review() {
    if (!this.canReview() || this.busy()) return;
    const generation = ++this.generation; this.quote.set(null); this.reviewError.set(''); this.busy.set(true);
    this.api.redemptionQuote({ productId: this.detail()!.item.productId, quantity: this.quantity(), addressId: this.addressId() }).subscribe({
      next: q => { if (generation === this.generation) { this.quote.set(q); this.busy.set(false); } },
      error: e => { if (generation === this.generation) { this.reviewError.set(failure(e)); this.busy.set(false); } },
    });
  }
}

@Component({
  selector: 'app-redemption-history', imports: [OrderNoPipe, MoneyPipe, RouterLink, DecimalPipe], styleUrl: './redemption.css',
  template: `<main class="redeem"><a routerLink="/member/points">← 我的點數</a><h1>點數兌換歷史</h1>
    <p>只列出已提交的點數兌換訂單；確認頁不會產生紀錄。</p><p><a routerLink="/member/points/redemptions/result">依請求鍵查詢兌換結果</a></p>
    @if (error()) { <p role="alert">{{ error() }}</p><button (click)="load()" [disabled]="busy()" class="refresh-btn" aria-label="重新讀取" title="重新讀取">↻</button> }
    @if (!page() && busy()) { <p role="status">正在載入兌換紀錄…</p> }
    @if (page(); as p) { @for (r of p.items; track r.orderId) { <section><h2>訂單 {{ r | orderNo }} · {{ r.orderStatus }}</h2><h3>{{ r.productName || '商品名稱請查看原始訂單' }}</h3><p>{{ r.quantity }} 件 · {{ r.pointsSpent | number }} 點</p><p>運費 {{ r.shippingFee | money }} 元 · {{ r.shippingPaymentStatus === 'not_required' ? '無須現金付款' : r.shippingPaymentStatus }}</p>@if(shippingUI && r.fulfillmentFlow === 'shipping_bank_v1'){<a [routerLink]="['/member/points/mall/orders', r.orderId]">查看配送、核款與取消</a>} @else {<a routerLink="/member/points/redemptions/result" [queryParams]="{orderId: r.orderId}">查看兌換訂單詳情</a>}</section> } @empty { <p>目前沒有已提交的兌換訂單。</p> }
      @if (p.nextCursor) { <button (click)="load(true)" [disabled]="busy()">載入更多兌換紀錄</button> }
    }<a routerLink="/points-mall">前往點數商城</a></main>`,
})
export class RedemptionHistoryPage implements OnInit {
  readonly shippingUI = inject(POINTS_MALL_SHIPPING_UI);
  constructor() { this.api.watchIdentity(() => { this.page.set(null);this.busy.set(false);this.error.set('登入身分已變更，請重新讀取兌換紀錄。'); }, inject(DestroyRef)); }
  private api = inject(PointsService); page = signal<RedemptionHistory | null>(null); error = signal(''); busy = signal(false);
  ngOnInit() { this.load(); }
  load(more = false) { if (this.busy()) return; this.busy.set(true); this.error.set('');
    this.api.redemptionHistory(more ? this.page()?.nextCursor : null).subscribe({ next: p => { const old = more ? this.page()?.items ?? [] : []; const ids = new Set(old.map(x => x.orderId)); this.page.set({ ...p, items: [...old, ...p.items.filter(x => !ids.has(x.orderId))] }); this.busy.set(false); }, error: () => { this.error.set('兌換歷史暫時無法讀取，這不代表沒有訂單。'); this.busy.set(false); } });
  }
}

@Component({
  selector: 'app-redemption-result', imports: [OrderNoPipe, MoneyPipe, RouterLink, FormsModule, DecimalPipe], styleUrl: './redemption.css',
  template: `<main class="redeem"><a routerLink="/member/points/redemptions">← 兌換歷史</a><h1>兌換結果查詢</h1>
    <p>操作結果不明時，請先查詢原請求鍵；系統不會自動重試兌換。</p>
    <label>原兌換請求鍵 <input [ngModel]="key()" (ngModelChange)="changeKey($event)" [disabled]="busy()" maxlength="100" /></label><button (click)="resolve()" [disabled]="busy()">查詢原請求結果</button>
    @if (busy()) { <p role="status">正在查詢已提交資料…</p> }
    @if (message()) { <p role="status">{{ message() }}</p> }
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (order(); as o) { @if (o.redemption; as r) { <section aria-label="已提交兌換訂單"><h2>已查得兌換訂單 {{ o | orderNo }}</h2><p>目前狀態：{{ o.order_status }}</p><h3>{{ r.product_name_snapshot }}</h3><p>{{ r.points_each | number }} 點 × {{ r.quantity }} 件 = {{ r.points_spent | number }} 點</p><p>扣點交易 #{{ r.debit_txn_id }}</p><p>運費 {{ r.shipping_fee | money }} 元 · {{ r.shipping_payment_status === 'not_required' ? '免運，無須現金付款' : r.shipping_payment_status }}</p><h3>收件與配送</h3><p>{{ o.receiver_name }} · {{ o.receiver_phone }}</p><p>{{ o.receiver_address }}</p>@for (s of o.shipments || []; track s.id) { <p>{{ s.carrier_name }} · {{ s.tracking_number }} · {{ s.logistics_status }}</p> } @empty { <p>尚無配送資料。</p> }<p>取消、返點與退款政策尚未開放，請聯絡客服。</p><a routerLink="/orders">前往我的訂單</a></section> } }
  </main>`,
})
export class RedemptionResultPage implements OnInit {
  constructor() { this.api.watchIdentity(() => { this.order.set(null);this.key.set('');this.busy.set(false);this.message.set('');this.error.set('登入身分已變更，請以目前帳號重新查詢。'); }, inject(DestroyRef)); }
  private api = inject(PointsService); private orders = inject(OrderService); private route = inject(ActivatedRoute);
  key = signal(''); order = signal<Order | null>(null); busy = signal(false); message = signal(''); error = signal('');
  changeKey(value: string) { if (this.busy()) return; this.key.set(value); this.order.set(null); this.message.set(''); this.error.set(''); }
  ngOnInit() { const key = this.route.snapshot.queryParamMap.get('requestKey'); const orderId = this.route.snapshot.queryParamMap.get('orderId');
    if (key) { this.key.set(key); this.resolve(); } else if (orderId && /^[1-9]\d{0,9}$/.test(orderId)) { this.busy.set(true); this.readOrder(Number(orderId)); }
  }
  resolve() {
    if (this.busy()) return; this.order.set(null); this.error.set(''); this.message.set('');
    if (!/^[a-zA-Z0-9-]{16,100}$/.test(this.key())) { this.error.set('請輸入原始兌換請求鍵（16–100 字元）。'); return; }
    this.busy.set(true); this.api.redemptionResult(this.key()).subscribe({ next: r => {
      if (r.status === 'committed' && r.result) this.readOrder(r.result.orderId);
      else { this.message.set('目前查無已提交結果，仍不可判定原操作一定失敗。請稍後再查或聯絡客服；不會自動再次兌換。'); this.busy.set(false); }
    }, error: () => { this.error.set('兌換結果仍未確認，請保留原請求鍵並稍後重查；不會自動再次兌換。'); this.busy.set(false); } });
  }
  private readOrder(id: number) { this.api.scoped(this.orders.getOrder(id)).subscribe({ next: o => { if (o.payment_method === 'points' && o.redemption) this.order.set(o); else this.error.set('找不到此會員的點數兌換訂單。'); this.busy.set(false); }, error: () => { this.error.set('無法讀取兌換訂單詳情，請稍後重查；不會自動再次兌換。'); this.busy.set(false); } }); }
}
