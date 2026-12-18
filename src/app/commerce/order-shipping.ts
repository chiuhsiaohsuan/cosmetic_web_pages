import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import { environment } from '../../enviroments/enviroment';
import { OrderLogistics } from '../services/order';
import { StoreRepick } from '../catalog/ecpay-store-repick';

export interface OrderShippingInfo {
  orderId: string; receiverName: string; receiverPhone: string; receiverAddress: string; delivery: string; shipments: any[];
  /** 綠界物流: the carrier's latest status (到店、已取貨…), when the shop ships through ECPay. */
  logistics: { status: string; statusAt: string | null; statusKind: string | null } | null;
  /** The whole 綠界 record (a closed pickup store is re-picked from it). */
  ecpay: OrderLogistics | null;
}

/** 訂單明細 › 配送資訊 (members): recipient, chosen delivery, 綠界 parcel progress and the shipments the shop recorded. */
@Component({
  selector: 'app-order-shipping',
  imports: [DatePipe, StoreRepick],
  template: `
    <h3 class="detail-title">配送資訊</h3>
    @if (shipping(); as sh) {
      <dl class="detail-summary shipping">
        @if (sh.delivery) { <div><dt>配送方式</dt><dd>{{ sh.delivery }}</dd></div> }
        @if (sh.receiverName) { <div>
          <dt>收件人</dt>
          <dd>{{ sh.receiverName }}{{ sh.receiverPhone ? '・' + sh.receiverPhone : '' }}</dd>
        </div> }
        @if (sh.receiverAddress) { <div class="wide"><dt>收件地址</dt><dd>{{ sh.receiverAddress }}</dd></div> }
      </dl>
      @if (sh.ecpay?.needsNewStore) { <app-store-repick [ref]="'o' + sh.orderId" [logistics]="sh.ecpay" /> }
      @if (parcelSteps(); as st) {
        <ol class="parcel-steps" aria-label="配送進度">
          @for (step of st; track step.label) {
            <li [class.done]="step.done" [class.current]="step.current" [attr.aria-current]="step.current ? 'step' : null">{{ step.label }}</li>
          }
        </ol>
        @if (sh.ecpay?.store; as store) { <p class="parcel-store">取件門市：<strong>{{ store.name }}</strong>
          @if (store.address) {<span>{{ store.address }}</span>}
        </p> }
      }
      @for (x of sh.shipments; track x.id) {
        <div class="shipment-card">
          <p class="shipment-status">
            <strong>{{ x.logistics_status || '處理中' }}</strong>
            @if (x.shipped_at) {<span>出貨 {{ x.shipped_at | date:'yyyy/MM/dd HH:mm':'+0800' }}</span>}
            @if (x.delivered_at) {<span>送達 {{ x.delivered_at | date:'yyyy/MM/dd HH:mm':'+0800' }}</span>}
          </p>
          <p>{{ x.carrier_name || '物流業者' }}@if (x.tracking_number) {・單號 <span class="tracking">{{ x.tracking_number }}</span>}</p>
          @if (sh.logistics; as lg) { <p class="shipment-progress">物流進度：{{ lg.status }}@if (lg.statusAt) {
            <span>（{{ lg.statusAt | date:'MM/dd HH:mm':'+0800' }}）</span>}
          </p> }
          @if (x.tracking_url) { <a [href]="x.tracking_url" target="_blank" rel="noopener noreferrer">查詢物流進度 ↗</a> }
        </div>
      } @empty { <p class="hint">尚未出貨；出貨後會在這裡顯示物流業者與單號。</p> }
    } @else { <p class="hint">正在讀取配送資訊…</p> }
  `,
  styleUrls: ['./order-parts.css'],
  styles: `
    .shipment-card{margin:10px 0;padding:14px 18px;border:1px solid #dfe5da;border-radius:12px;background:#fff}
    :host .shipment-card p{margin:2px 0}
    .shipment-status{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px}
    .shipment-status strong{color:#2f5a3c}.shipment-status span{font-size:13px;color:#6b7769}
    .shipment-card .tracking{font-family:ui-monospace,Consolas,monospace;letter-spacing:.03em}
    .shipment-card a{display:block;width:fit-content;margin:6px 0 0 auto;color:#2f5a3c}
    .parcel-steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:12px 0 8px;padding:0;list-style:none}
    .parcel-steps li{padding:8px 4px;border-radius:8px;background:#f0f2ee;color:#859083;font-size:13px;text-align:center}
    .parcel-steps li.done{background:#e3eee4;color:#2f6b43}.parcel-steps li.done::before{content:'✓ '}
    .parcel-steps li.current{background:#2f5a3c;color:#fff;font-weight:600}
    :host .parcel-store{margin:0 0 8px;font-size:14px}.parcel-store span{display:block;color:#6b7769;font-size:13px}
    @media (max-width:520px){.parcel-steps{grid-template-columns:1fr 1fr}}
  `,
})
export class OrderShipping {
  readonly orderId = input.required<string>();
  private http = inject(HttpClient);
  readonly shipping = signal<OrderShippingInfo | null>(null);
  /**
   * 綠界 parcel progress for the member: 準備出貨 → 已出貨 → 已到店 / 配送中 → 已取件 / 已送達. null for other orders, a
   * closed pickup store (the re-pick box explains it) or a parcel problem (the status line says what happened).
   */
  readonly parcelSteps = computed(() => {
    const sh = this.shipping(), e = sh?.ecpay;
    if (!sh || !e || e.needsNewStore || e.statusKind === 'problem' || e.statusKind === 'returned') return null;
    const shipped = sh.shipments.some((x) => !!x?.shipped_at);
    const delivered = e.statusKind === 'delivered' || sh.shipments.some((x) => x?.logistics_status === '已送達');
    const at = delivered ? 4 : shipped && e.statusKind === 'arriving' ? 2 : shipped ? 1 : 0;
    const labels = ['準備出貨', '已出貨', e.storePickup ? '已到店' : '配送中', e.storePickup ? '已取件' : '已送達'];
    return labels.map((label, i) => ({ label, done: i < at, current: i === at }));
  });
  constructor() {
    effect(() => { const id = String(this.orderId()); untracked(() => this.load(id)); });
  }
  private load(id: string) {
    this.shipping.set(null);
    this.http.get<any>(environment.apiUrl + '/orders/' + encodeURIComponent(id)).subscribe({
      next: (o) => { if (String(this.orderId()) !== id) return;
        this.shipping.set({ orderId: id, receiverName: o.receiver_name || '', receiverPhone: o.receiver_phone || '', receiverAddress: o.receiver_address || '',
          delivery: o.delivery?.label || '', shipments: Array.isArray(o.shipments) ? o.shipments : [],
          logistics: o.logistics?.booked && o.logistics.status ? { status: String(o.logistics.status), statusAt: o.logistics.statusAt ?? null, statusKind: o.logistics.statusKind ?? null } : null,
          ecpay: o.logistics ?? null }); },
      error: () => { if (String(this.orderId()) === id) this.shipping.set(null); },
    });
  }
}
