import { Component, HostListener, ViewChild, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { AuthService } from '../app/services/auth';
import { CartService } from '../app/services/cart';
import { NotificationStore } from '../app/member/notifications';
import { RedemptionCheckout } from '../app/points-mall/redemption';
import { Payment } from '../app/payment/payment';
import { AdminPoints } from '../app/admin/points/points';
import { DemoAdmin } from './pages';
import { DemoState } from './state';
import { DEMO_SCENARIOS, Scenario } from './fixtures';
import { WebsiteDemoStore } from './website-backend';
import { DemoSkuPoints } from './sku-points-demo';
import { DemoSkuOrders } from './sku-orders-demo';
import { SkuCartStore } from '../app/catalog/sku-cart';

@Component({selector:'app-root',imports:[RouterOutlet,RouterLink,FormsModule],template:`
 <aside class="website-demo-bar" aria-label="展示工具列">
  <strong>主管功能展示 / 模擬資料 / 非真實交易</strong>
  <details><summary>展示控制</summary><div class="website-demo-controls">
   <p>直接使用原官網選單自由操作。所有資料只存在本分頁，重新整理會重置。</p>
   <nav><a routerLink="/">官網首頁</a><a routerLink="/product">商品</a><a routerLink="/cart">購物車</a><a routerLink="/member/points">我的點數</a><a routerLink="/points-mall">點數商城</a><a routerLink="/orders">我的訂單</a><a routerLink="/demo/questionnaire">主管問卷</a></nav>
   <label>展示身分<select aria-label="展示身分" [ngModel]="w.role()" (ngModelChange)="identity($event)"><option value="member">合成會員</option><option value="admin">合成管理員</option><option value="anonymous">未登入訪客</option></select></label>
   <label>展示情境<select aria-label="展示情境" [ngModel]="s.scenario()" (ngModelChange)="scenario($event)">@for(c of scenarios;track c.id){<option [value]="c.id">{{c.name}}</option>}</select></label>
   <p>可用 {{s.available()}} 點 / 待生效 {{s.pending()}} 點 · 展示建議不是核准政策</p>
   <button (click)="mature()">模擬等待期結束</button><button (click)="finishCash()">模擬最新現金訂單完成</button><button (click)="reset()">重新開始</button>
   <button (click)="catalogPreview()">{{w.catalogV2()?'返回既有商品展示':'D2-B 唯讀 SKU 目錄'}}</button>
   <button (click)="pointsPreview()">D2-E 精確 SKU 點數商城</button>
   @if(w.pointsV2()){<label>SKU 兌換情境<select aria-label="SKU 兌換情境" [ngModel]="w.skuPoints.scenario" (ngModelChange)="pointsScenario($event)"><option value="normal">正常兌換</option><option value="poor">點數不足</option><option value="stock">缺貨</option><option value="paused">規格停用</option><option value="expired">期間結束</option><option value="changed">Offer 變更</option><option value="unknown">提交結果不明</option></select></label>}
   <button (click)="cartPreview()">D2-C SKU 購物車與報價</button>
   <button (click)="orderPreview()">D2-D SKU 訂單交易展示</button>
   @if(w.orderV2()){<label>SKU 訂單情境<select aria-label="SKU 訂單情境" [ngModel]="w.skuOrders?.scenario||'normal'" (ngModelChange)="orderScenario($event)"><option value="normal">正常訂單（合成）</option><option value="stock">提交時缺貨</option><option value="price">提交時改價</option><option value="unknown">成單提交結果不明</option><option value="cancel_unknown">取消結果不明</option></select></label>}
   @if(w.cartV2()){
    <label>SKU 購物車情境<select aria-label="SKU 購物車情境" [ngModel]="w.skuCart.scenario" (ngModelChange)="w.skuCart.scenario=$event"><option value="normal">正常合成報價</option><option value="price">會員價調高 100 元（合成）</option><option value="stock">庫存不足（合成）</option><option value="inactive">商品下架（合成）</option><option value="unknown">更新結果不明（合成）</option></select></label>
    <label>合成會員帳號<select aria-label="合成會員帳號" [ngModel]="w.user.id" (ngModelChange)="switchBuyer($event)"><option [ngValue]="1000">合成會員 A</option><option [ngValue]="1001">合成會員 B</option></select></label>
    <small>免運、120 秒報價與每規格上限 9 件皆為 Demo 假設，未獲營運核准。</small>
   }
   @if(w.catalogV2()){<label>目錄展示情境<select aria-label="目錄展示情境" [ngModel]="w.catalogV2Scenario()" (ngModelChange)="catalogScenario($event)"><option value="complete">完整合成目錄</option><option value="empty">空資料</option><option value="error">載入錯誤</option><option value="loading">載入中</option></select></label>}
   @if(w.role()==='admin'){<a routerLink="/admin/products">原商品後台</a> · <a routerLink="/admin/orders">原訂單後台</a> · <a routerLink="/admin/points">原點數後台</a>}
   <p role="status">{{message()}}</p><small>取消退款只交客服，不提供返點或真實付款；LINE / Email / 物流連線均阻擋。</small>
  </div></details>
 </aside><router-outlet />`})
export class WebsiteDemoRoot {
 skuStore=inject(SkuCartStore);
 pointsPreview(){this.w.pointsV2.set(true);this.refresh(this.w.role()==='admin'?'/admin/points-mall':'/points-mall');}
 pointsScenario(value:string){this.w.skuPoints=new DemoSkuPoints();this.w.skuPoints.scenario=value;this.pointsPreview();}
 orderPreview(){this.w.orderV2.set(true);this.cartPreview();}
 orderScenario(value:string){if(!this.w.skuOrders)this.w.skuOrders=new DemoSkuOrders(this.w.skuCart,this.w.cashOrders);this.w.skuOrders.scenario=value;}
 cartPreview(){this.w.cartV2.set(true);this.w.catalogV2.set(true);this.refresh('/products/beauty');}
 switchBuyer(id:number){this.w.user={...this.w.user,id};this.auth.restoreSession().subscribe(()=>this.refresh('/cart'));}
 catalogPreview(){this.w.catalogV2.set(!this.w.catalogV2());this.w.catalogV2Scenario.set('complete');this.refresh('/products/beauty');}
 catalogScenario(value:string){if(!['complete','empty','error','loading'].includes(value))return;this.w.catalogV2Scenario.set(value);this.refresh('/products/beauty');}
 s=inject(DemoState);w=inject(WebsiteDemoStore);auth=inject(AuthService);router=inject(Router);cart=inject(CartService);notifications=inject(NotificationStore);scenarios=DEMO_SCENARIOS;message=signal('');
 constructor(){this.auth.checkLogin();}
 identity(role:'member'|'admin'|'anonymous'){try{sessionStorage.setItem('chengyi.demo.role',role);}catch{}this.w.role.set(role);this.cart.clearCart();this.auth.restoreSession().subscribe({next:()=>this.router.navigateByUrl(role==='admin'?'/admin/points':'/member/points'),error:()=>this.router.navigateByUrl('/login')});}
 scenario(id:Scenario){if(!DEMO_SCENARIOS.some(c=>c.id===id))return;this.w.reset(id);this.cart.resetAll();this.skuStore.resetLocal();this.notifications.refresh();this.message.set('已切換合成情境，先前模擬交易已重置。');this.refresh(id==='audit'&&this.w.role()==='admin'?'/admin/points':id==='shipping'||id==='refund'?'/orders':id==='stock'||id==='redeem'||id==='unknown'||id==='poor'?'/points-mall':'/member/points');}
 refresh(target:string){this.router.navigateByUrl('/',{skipLocationChange:true}).then(()=>this.router.navigateByUrl(target));}
 mature(){this.w.mature();this.message.set('已模擬等待期結束；沒有啟動 Worker。');this.refresh('/member/points');}
 finishCash(){const o=this.w.cashOrders[0];if(!o){this.message.set('請先在原商品頁加入購物車並完成合成結帳。');return;}this.w.completeOrder(o.id);this.message.set('合成訂單 #'+o.id+' 已完成，回饋點數列為待生效。');this.refresh('/member/points');}
 reset(){this.w.reset();this.cart.resetAll();this.skuStore.resetLocal();this.notifications.refresh();this.message.set('已重置；問卷回答仍保留於本分頁記憶體。');this.refresh('/');}
 @HostListener('document:click',['$event']) external(event:MouseEvent){const a=(event.target as HTMLElement)?.closest?.('a');if(!a||!a.href)return;const url=new URL(a.href,location.href);if(url.origin!==location.origin){event.preventDefault();this.message.set('展示不開啟外部連結、真實付款或社群服務。');}}
}

// Compose the existing confirmation page; no production submit handler is added.
@Component({selector:'app-website-demo-checkout',imports:[RedemptionCheckout,RouterLink],template:`
 <app-redemption-checkout />
 <section class="website-demo-action" aria-label="展示兌換操作"><strong>僅 Demo 可用 · 非真實交易</strong>
 <p>上方是目前官網的確認頁；正式提交仍未開放。下方只模擬本分頁的點數與訂單，不呼叫兌換寫入 API。</p>
 @if(s.outcome()==='unknown'){<p role="status">兌換結果不明，請保留原請求鍵 {{s.order()?.key}}。不會自動重送。</p><a routerLink="/member/points/redemptions/result" [queryParams]="{requestKey:s.order()?.key}">依原請求鍵查詢模擬結果</a>}
 @else {<button type="button" (click)="submit()" [disabled]="!checkout?.quote() || checkout?.quote()?.blockers?.length">模擬確認兌換（非真實交易）</button>}
 @if(s.error()){<p role="alert">{{s.error()}}</p>}
 </section>`})
export class WebsiteDemoCheckout {
 @ViewChild(RedemptionCheckout) checkout?:RedemptionCheckout;
 s=inject(DemoState);w=inject(WebsiteDemoStore);router=inject(Router);
 private requestKey=crypto.randomUUID();
 submit(){const q=this.checkout?.quote();if(!q||q.blockers.length)return;const id=this.w.redeem(q.productId,q.quantity,String(q.address.id),this.requestKey);if(id&&this.s.outcome()==='committed')this.router.navigate(['/member/points/redemptions/result'],{queryParams:{orderId:id}});}
}

@Component({selector:'app-website-demo-admin',imports:[AdminPoints,DemoAdmin],template:`
 <app-admin-points />
 <details class="website-demo-action"><summary>規劃功能操作預覽（Mock，尚未正式實作）</summary><app-demo-admin /></details>`})
export class WebsiteDemoAdmin {}

// Same payment component logic and styling; display synthetic bank instructions only.
@Component({selector:'app-website-demo-payment',imports:[FormsModule,RouterLink],templateUrl:'./payment.html',styleUrl:'../app/payment/payment.css'})
export class WebsiteDemoPayment extends Payment {}
