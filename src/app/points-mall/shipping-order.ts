import { MoneyPipe } from '../shared/money.pipe';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { timeout } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PointsService } from '../services/points';
import { PointsMallShippingApi,ShippingCapabilities,ShippingOrder,ShippingCancellationReceipt } from '../services/points-mall-shipping';
import { OrderNoPipe } from '../shared/order-no';
@Component({selector:'app-points-shipping-order',imports: [OrderNoPipe, MoneyPipe, DatePipe,DecimalPipe,FormsModule,RouterLink],styleUrl:'./redemption.css',template:`
 <main class="redeem"><a routerLink="/points-mall">← 回點數商城</a><h1>兌換訂單與取消</h1>
 @if(error()){<p role="alert">{{error()}}</p>}
 @if(order()?.shipment;as shipment){<section aria-label="配送資訊"><h2>配送資訊</h2><p>物流代碼：{{shipment.carrierCode}}</p><p>託運單號：{{shipment.trackingNumber}}</p><p>出貨時間：{{shipment.shippedAt|date:'yyyy/MM/dd HH:mm':'GMT+8'}}（台北）</p></section>}
 @if(unknown()){<p role="alert">取消結果尚未確認，請保留原請求鍵 {{pendingKey}}，不要重送。</p><button [disabled]="busy()||identityChanged()" (click)="lookup()">查詢原取消結果</button>}
 @if(result();as r){<p role="status">取消已確認：恢復可用 {{r.restoredPoints|number}} 點；原批次已到期 {{r.expiredPoints|number}} 點，不恢復可用額，不延長效期。</p>@if(r.refundReviewRequired){<p>已收運費仍待人工核定退款，不代表已退款。</p>}}
 @if(order();as o){<section><h2>訂單 {{ o | orderNo }}</h2><p>{{o.pointsSpent|number}} 點；運費 {{o.shippingFee | money}} 元，{{o.shippingPaymentStatus==='paid'?'已核款':'尚未核款'}}。</p><p>狀態：{{o.fulfillmentStatus==='cancelled'?'已取消':o.fulfillmentStatus==='shipped'?'已出貨':'待出貨'}}</p>
 <p>{{o.destination.recipientName}} · {{o.destination.phone}}</p>
 @if(o.cancellation;as c){<p>取消原因：{{c.reason}}；台北 {{c.cancelledAt|date:'yyyy/MM/dd HH:mm:ss':'+0800'}}。</p><p>恢復 {{c.restoredPoints|number}} 點；到期不恢復 {{c.expiredPoints|number}} 點。</p>}
 @if(o.refundReviewRequired){<p>運費退款待人工處理，付款紀錄不因取消而變成已退款。</p>}
 @if(o.fulfillmentStatus==='pending'&&!result()){
 <fieldset [disabled]="busy()||unknown()||identityChanged()"><legend>取消未出貨兌換單</legend><p>取消會退回原點數批次並回補庫存；已過期部分不恢復可用，不給寬限。已收運費須另行人工核定退款。</p>
 <label>取消原因<input maxlength="200" [(ngModel)]="reason" /></label><label><input type="checkbox" [(ngModel)]="confirmed" />我已確認取消及原效期退點規則</label>
 <button [disabled]="!canCancel()||!confirmed||!reason.trim()" (click)="cancel()">確認取消此訂單</button></fieldset>}
 </section>}
 <button [disabled]="busy()||unknown()||identityChanged()" (click)="load()">讀取最新訂單</button>
 </main>`})
export class PointsShippingOrder {
 private api=inject(PointsMallShippingApi);private points=inject(PointsService);private destroy=inject(DestroyRef);
 readonly id=inject(ActivatedRoute).snapshot.paramMap.get('orderId')||'';
 order=signal<ShippingOrder|null>(null);capabilities=signal<ShippingCapabilities|null>(null);busy=signal(false);unknown=signal(false);error=signal('');identityChanged=signal(false);result=signal<ShippingCancellationReceipt|null>(null);
 reason='';confirmed=false;pendingKey:string|null=null;private original:ShippingOrder|null=null;
 constructor(){this.points.watchIdentity(()=>{if(this.pendingKey)this.unknown.set(true);this.identityChanged.set(true);this.order.set(null);this.result.set(null);this.original=null;this.capabilities.set(null);this.reason='';this.confirmed=false;this.busy.set(false);this.error.set('登入身分已變更，請重新進入本人訂單。');},this.destroy);}
 ngOnInit(){this.load();}
 canCancel(){return this.api.writes===true&&this.capabilities()?.submissionEnabled===true&&this.capabilities()?.lookupEnabled===true&&!this.busy()&&!this.unknown()&&!this.identityChanged()&&this.order()?.fulfillmentStatus==='pending'&&!this.result();}
 load(){if(this.busy()||this.unknown()||this.identityChanged())return;if(!/^[1-9]\d{0,9}$/.test(this.id)||BigInt(this.id)>2147483647n){this.error.set('訂單編號不正確。');return;}
  this.busy.set(true);this.error.set('');this.order.set(null);this.reason='';this.confirmed=false;
  this.api.capabilities().pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({next:cap=>{this.capabilities.set(cap);if(!cap.readEnabled){this.busy.set(false);this.error.set('兌換訂單尚未開放讀取。');return;}
   this.api.memberOrder(this.id).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({next:o=>{this.order.set(o);this.busy.set(false);},error:()=>this.readFailed()});
  },error:()=>this.readFailed()});
 }
 private readFailed(){this.busy.set(false);this.error.set('無法確認本人訂單，請重新讀取；沒有送出取消。');}
 cancel(){if(!this.canCancel()||!this.confirmed||!this.reason.trim()||this.reason.length>200)return;
  this.original=structuredClone(this.order()!);this.pendingKey=crypto.randomUUID();this.busy.set(true);this.error.set('');
  this.api.cancel(this.original,this.reason.trim(),this.pendingKey).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({next:r=>this.accept(r),error:e=>{this.busy.set(false);this.unknown.set(e.status==null||e.status===0||e.status>=500||e.error?.outcome==='unknown');this.error.set(this.unknown()?'取消結果不明，請查詢原結果，不要重送。':'取消未完成，請重新讀取訂單，必要時聯繫客服。');if(!this.unknown()){this.pendingKey=null;this.original=null;this.order.set(null);}}});
 }
 private accept(r:ShippingCancellationReceipt){this.busy.set(false);if(this.identityChanged())return;this.result.set(r);this.pendingKey=null;this.original=null;this.unknown.set(false);this.order.set(null);this.reason='';this.confirmed=false;this.error.set('');}
 lookup(){if(this.busy()||!this.unknown()||this.identityChanged()||!this.pendingKey||!this.original||!this.capabilities()?.lookupEnabled)return;
  this.busy.set(true);this.api.cancellationLookup(this.pendingKey,this.original).pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({next:r=>{if(r.status==='committed')this.accept(r.result!);else{this.busy.set(false);this.error.set('尚無可確認的取消紀錄，不代表回滾；不要重送，請保留現場。');}},error:()=>{this.busy.set(false);this.error.set('無法確認原取消結果，請保留原鍵，不要重送。');}});
 }
}
