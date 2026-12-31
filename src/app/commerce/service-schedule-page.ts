import { Component, computed, inject, signal } from '@angular/core';
import { dialogs } from '../shared/dialog';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../enviroments/enviroment';
import { taipeiInputToUtc } from './commerce-page';
import { OrderNoPipe, orderRef } from '../shared/order-no';
@Component({
 selector:'app-service-schedule',imports: [OrderNoPipe, FormsModule,DatePipe],styleUrls:['../admin/commerce/commerce-admin.css','./service-schedule-page.css'],
 template:`<section class="admin-workspace schedule-page">
 <header class="page-header"><div><h1>療程時段與預約</h1><p class="sub">時間皆為台北時間。</p></div>
  <button type="button" class="refresh-btn secondary admin-action-refresh" [disabled]="busy()||unknown()" (click)="load()" aria-label="重新整理" title="重新整理">↻</button></header>
 @if(error()){<p class="admin-notice error" role="alert">{{error()}}</p>}
 @if(notice()){<p class="admin-notice success" role="status">{{notice()}}</p>}
 @if(unknown()){<p class="admin-notice error" role="alert">無法確認上一個操作是否完成，已暫停所有修改。請重新整理頁面確認結果，不要重複送出。（請求編號：{{pendingKey}}）</p>}
 @if(refreshRequired()){<p class="admin-notice error" role="alert">資料尚未更新，已暫停修改。請按「↻」重新整理。</p>}
 @if(!enabled()){<p class="admin-notice">時段管理尚未啟用。</p>}
 @if(enabled()){
 <nav class="segmented" aria-label="療程時段分頁">
  @if(requestsEnabled()){<button type="button" [class.on]="tab()==='requests'" [attr.aria-pressed]="tab()==='requests'" (click)="tab.set('requests')">會員預約申請 @if(pendingRequests().length){<span class="count">{{pendingRequests().length}}</span>}</button>}
  <button type="button" [class.on]="tab()==='orders'" [attr.aria-pressed]="tab()==='orders'" (click)="tab.set('orders')">療程訂單 @if(unscheduledCount()){<span class="count">{{unscheduledCount()}}</span>}</button>
  <button type="button" [class.on]="tab()==='slots'" [attr.aria-pressed]="tab()==='slots'" (click)="tab.set('slots')">時段排班</button>
  <button type="button" [class.on]="tab()==='setup'" [attr.aria-pressed]="tab()==='setup'" (click)="tab.set('setup')">初始設定 @if(setupMissing()){<span class="count warn">!</span>}</button>
 </nav>
 @if(setupMissing() && tab()!=='setup'){<p class="admin-notice">尚未完成初始設定（服務人員、療程時長或可承接人員），會員還無法預約。<button type="button" class="link" (click)="tab.set('setup')">前往設定</button></p>}

 <fieldset class="plain-fieldset" [disabled]="busy()||unknown()||refreshRequired()">
 <!-- ===== Bookings ===== -->
 @if(tab()==='requests' && requestsEnabled()){
   <section class="admin-form-card">
    <h2>會員預約申請</h2>
    @for(r of pendingRequests();track r.id){
     <article class="item">
      <div class="item-main"><strong>訂單 {{ r | orderNo }}@if(r.reschedule_from){<span class="reschedule-tag">改期</span>}</strong>@if(r.reschedule_from){<small>原預約 {{when(r.reschedule_from,true)}}，核准後改到下列時間</small>}<span>{{when(r.starts_at,true)}} – {{r.ends_at | date:'HH:mm':'+0800'}}</span><small>保留至 {{r.expires_at | date:'MM/dd HH:mm':'+0800'}}，逾時自動釋放</small></div>
      <div class="item-actions">
       <button type="button" (click)="decide(r,true)">核准</button>
       <input [(ngModel)]="r.draftReason" maxlength="300" placeholder="拒絕原因（會員看得到）" aria-label="拒絕原因">
       <button type="button" class="danger-outline" (click)="decide(r,false)">拒絕</button>
      </div>
     </article>
    } @empty {<p class="empty">目前沒有待處理的預約申請。</p>}
   </section>
 }
 @if(tab()==='orders'){
  <section class="admin-form-card">
   <div class="card-head"><h2>已付款的療程訂單</h2><span class="muted">共 {{filteredOrders().length}} 筆</span></div>
   <div class="order-tools">
    <nav class="chips" aria-label="預約狀態篩選">
     <button type="button" class="chip" [class.active]="orderFilter()==='unscheduled'" [attr.aria-pressed]="orderFilter()==='unscheduled'" (click)="setOrderFilter('unscheduled')">尚未預約 <span class="n">{{unscheduledCount()}}</span></button>
     <button type="button" class="chip" [class.active]="orderFilter()==='scheduled'" [attr.aria-pressed]="orderFilter()==='scheduled'" (click)="setOrderFilter('scheduled')">已預約 <span class="n">{{orders().length - unscheduledCount()}}</span></button>
     <button type="button" class="chip" [class.active]="orderFilter()==='all'" [attr.aria-pressed]="orderFilter()==='all'" (click)="setOrderFilter('all')">全部 <span class="n">{{orders().length}}</span></button>
    </nav>
    <input type="search" class="order-search" [ngModel]="orderSearch()" (ngModelChange)="orderSearch.set($event);orderLimit.set(PAGE)" placeholder="搜尋訂單編號或姓名" aria-label="搜尋療程訂單">
   </div>
   @for(o of visibleOrders();track o.id){
    <article class="item">
     <div class="item-main"><strong>{{ o | orderNo }} {{o.receiver_name}}</strong><span>{{serviceName(o.service_product_id)}}@if(sessionText(o)){・{{sessionText(o)}}}</span>
      @if(o.sessions?.giftNote){<span class="pill" [class.on]="!!o.sessions.giftGivenAt">加贈贈品：{{o.sessions.giftNote}}・{{o.sessions.giftGivenAt?'已交付':'未交付'}}</span>}
      @if(o.appointment_status==='scheduled'){<span class="pill on">已預約 {{when(o.starts_at)}}</span>}@else{<span class="pill">尚未預約</span>}</div>
     <div class="item-actions">
      <button type="button" [class.secondary]="o.appointment_status==='scheduled'" (click)="pickOrder(o)">{{o.appointment_status==='scheduled'?'改期':'安排時段'}}</button>
      @if(o.appointment_status==='scheduled'){
       <button type="button" class="secondary" (click)="orderId=o.id;cancel()">取消預約</button>
       <button type="button" (click)="completeService(o)">療程已完成</button>
       @if(started(o)){<button type="button" class="danger-outline" (click)="openNoShow(o)">未到</button>}
      }
      @if(o.sessions?.giftNote&&!o.sessions.giftGivenAt){<button type="button" class="secondary" (click)="giftGiven(o)">贈品已交付</button>}
     </div>
     @if(noShowId()===o.id){
      <div class="picker no-show" role="group" [attr.aria-label]="'標示未到 '+orderRefOf(o)">
       <strong>標示未到：{{ o | orderNo }} {{o.receiver_name}}・{{when(o.starts_at)}}</strong>
       <label class="deduct"><input type="checkbox" [(ngModel)]="noShowDeduct"><span>扣掉這一堂{{sessionText(o)?'（'+sessionText(o)+'）':''}}</span></label>
       <small>{{noShowDeduct?noShowDeductText(o):'不扣堂：取消這次預約，會員可重新預約這一堂。'}}</small>
       <div class="row center"><button type="button" class="danger-outline" (click)="markNoShow(o)">確認未到</button><button type="button" class="secondary" (click)="noShowId.set('')">取消</button></div>
      </div>
     }
     @if(orderId===o.id){
      <div class="picker">
       <label>選擇時段<select [(ngModel)]="slotId"><option value="">請選擇</option>@for(s of eligibleSlots();track s.id){<option [value]="s.id">{{when(s.starts_at)}} · {{resourceLabel(s.resource_id)}}（已約 {{s.reserved}} / {{s.capacity}}）</option>}</select></label>
       @if(!eligibleSlots().length){<small>沒有可承接此療程的開放時段。請到「時段排班」開放時段，或在「初始設定」勾選可承接人員。</small>}
       @if(appointmentPreview();as p){<small>療程時間：{{p.startsAt | date:'MM/dd HH:mm':'+0800'}} – {{p.endsAt | date:'HH:mm':'+0800'}}</small>}
       <div class="row center"><button type="button" (click)="assign()">確認預約</button><button type="button" class="secondary" (click)="orderId='';slotId=''">取消</button></div>
      </div>
     }
    </article>
   } @empty {<p class="empty">{{orders().length ? '沒有符合條件的療程訂單。' : '目前沒有待安排或進行中的療程訂單。'}}</p>}
   @if(filteredOrders().length > visibleOrders().length){<button type="button" class="secondary more" (click)="orderLimit.set(orderLimit()+PAGE)">顯示更多（尚有 {{filteredOrders().length - visibleOrders().length}} 筆）</button>}
  </section>
 }

 <!-- ===== Slots ===== -->
 @if(tab()==='slots'){
  <section class="admin-form-card">
   <h2>每週排班</h2>
   <div class="form-grid three">
    <label>服務人員<select [(ngModel)]="resourceId"><option value="">請選擇</option>@for(r of activeResources();track r.id){<option [value]="r.id">{{r.name}}</option>}</select></label>
    <label>每時段可約人數<input type="number" [(ngModel)]="capacity" min="1" max="20" step="1"></label>
    <label>每個時段（分鐘）<input type="number" min="5" max="480" step="1" [(ngModel)]="slotMinutes"></label>
   </div>
   <div class="form-grid">
    <label>起始日期<input type="date" [(ngModel)]="fromDate"></label>
    <label>結束日期<input type="date" [(ngModel)]="toDate"></label>
    <label>每日開始<input type="time" [(ngModel)]="opensAt"></label>
    <label>每日結束<input type="time" [(ngModel)]="closesAt"></label>
   </div>
   <div class="field-row">
    <span class="field-label">每週開放</span>
    <div class="weekdays" role="group" aria-label="星期">@for(label of weekdayLabels;track $index){<label class="chip" [class.on]="weekdays[$index]"><input type="checkbox" [(ngModel)]="weekdays[$index]">{{label}}</label>}</div>
   </div>
   <label class="field-block">休假日<small>選填，一行一天，例如 2027-01-01</small><textarea rows="2" [(ngModel)]="excludeDates"></textarea></label>
   <div class="form-actions-row">
    <span class="hint">一次最多 42 天、60 個時段；與既有時段重疊時整批不建立。</span>
    <button type="button" (click)="previewWeekly()">預覽時段</button>
   </div>
   @if(weeklyPreview();as preview){
    <div class="preview">
     <h3>將建立 {{preview.count}} 個時段（{{resourceLabel(preview.slots[0]?.resourceId)}}）</h3>
     <ul class="slot-chips">@for(s of preview.slots;track s.startsAt){<li>{{when(s.startsAt)}}</li>}</ul>
     <p class="hint">修改上方設定後請重新預覽。</p>
     <div class="row center"><button type="button" (click)="applyWeekly()">確認建立</button></div>
    </div>
   }
   <details class="single">
    <summary>只新增一個時段</summary>
    <div class="form-grid">
     <label>開始<input type="datetime-local" [(ngModel)]="start"></label>
     <label>結束<input type="datetime-local" [(ngModel)]="end"></label>
    </div>
    <p class="hint">使用上方選擇的服務人員與可約人數。</p>
    <div class="row center"><button type="button" (click)="addSlot()">新增時段</button></div>
   </details>
  </section>
  <section class="admin-form-card">
   <h2>已開放的時段</h2>
   <p class="hint">時段建立後不能改時間；如需調整請關閉後重新開放新時段。關閉只停止新預約，不會取消已有預約。</p>
   @if(slotDays().length){<div class="slot-cols" aria-hidden="true"><span>時間</span><span>服務人員</span><span>名額 / 已約</span><span></span></div>}
   @for(day of slotDays();track day.date){
    <h3 class="day">{{dayLabel(day.date)}}</h3>
    <ul class="slot-list">
     @for(s of day.slots;track s.id){
      <li [class.closed]="s.status!=='open'">
       <span class="time">{{s.starts_at | date:'HH:mm':'+0800'}}–{{s.ends_at | date:'HH:mm':'+0800'}}</span>
       <span>{{resourceLabel(s.resource_id)}}</span>
       <span class="cap-cell"><input class="cap" type="number" min="1" max="20" step="1" [(ngModel)]="s.draftCapacity" aria-label="可約人數"> 人<small>已約 {{s.reserved}}</small>@if(s.draftCapacity!==s.capacity){<button type="button" class="link" (click)="resize(s)">儲存</button>}</span>
       <button type="button" class="secondary small" (click)="toggle(s)">{{s.status==='open'?'關閉':'重新開放'}}</button>
      </li>
     }
    </ul>
   } @empty {<p class="empty">尚未開放任何時段。</p>}
  </section>
 }

 <!-- ===== Setup ===== -->
 @if(tab()==='setup'){
  @if(requestsEnabled() && changeSettings(); as cs){
  <section class="admin-form-card member-change">
   <h2>會員線上改期與取消</h2>
   @if(!cs.available){<p class="hint">資料庫尚未套用 090（會員線上改期與取消），會員目前需聯繫服務人員改期或取消。</p>}@else{
   <p class="hint">已確認的預約，在開始前多少小時以前，會員可以在「我的療程」自行取消，或選新時段送出改期申請（改期仍由這裡的「會員預約申請」確認）。設為 0 表示不開放，會員需聯繫服務人員。</p>
   <div class="row add-row"><label>開始前<input type="number" min="0" max="168" step="1" [(ngModel)]="changeHoursDraft" aria-label="可線上改期或取消的時限（小時）">小時以前</label><button type="button" (click)="saveChangeHours()" [disabled]="busy()">儲存</button></div>
   <small class="muted">目前：{{cs.hours ? '開始前 '+cs.hours+' 小時以前可線上改期或取消' : '不開放線上改期與取消'}}</small>
   }
  </section>
  }
  <section class="admin-form-card">
   <h2>服務人員</h2>
   <ul class="tags">@for(r of activeResources();track r.id){<li>{{r.name}}<button type="button" class="tag-remove" (click)="removeResource(r)" [disabled]="busy()" [attr.aria-label]="'移除 '+r.name" title="移除">×</button></li>} @empty {<li class="empty-tag">尚未新增</li>}</ul>
   <div class="row add-row"><input [(ngModel)]="resourceName" maxlength="100" placeholder="姓名或房間名稱" aria-label="新增服務人員"><button type="button" (click)="addResource()">新增人員</button></div>
  </section>
  <section class="admin-form-card">
   <h2>療程設定</h2>
   <p class="hint">設定每個療程的時長、前後準備時間，並勾選哪些人員可以承接。</p>
   @if(!services().length){<p class="empty">尚無療程，請先到「商品管理 › 療程」新增。</p>}@else{
   <div class="table-scroll"><table class="matrix">
    <thead><tr><th>療程</th><th>時長</th>@for(r of activeResources();track r.id){<th>{{r.name}}</th>}</tr></thead>
    <tbody>@for(p of services();track p.id){<tr>
     <td>{{p.name}}</td>
     <td>@if(ruleFor(p.id);as r){<span>{{r.duration_minutes}} 分</span>@if(r.buffer_before_minutes||r.buffer_after_minutes){<small>（前 {{r.buffer_before_minutes}} / 後 {{r.buffer_after_minutes}}）</small>}}@else{<span class="missing">未設定</span>} <button type="button" class="link" (click)="ruleProductId=p.id;loadRule()">設定</button></td>
     @for(r of activeResources();track r.id){<td class="check"><input type="checkbox" [checked]="qualified(r.id,p.id)" (change)="setQualified(r.id,p.id,$any($event.target).checked)" [attr.aria-label]="r.name+' 可承接 '+p.name"></td>}
    </tr>}</tbody>
   </table></div>
   }
   @if(ruleProductId){
    <div class="preview">
     <h3>{{serviceName(ruleProductId)}}：時長設定</h3>
     <div class="form-grid three">
      <label>療程時長（分鐘）<input type="number" min="5" max="480" step="1" [(ngModel)]="durationMinutes"></label>
      <label>開始前準備（分鐘）<input type="number" min="0" max="120" step="1" [(ngModel)]="beforeMinutes"></label>
      <label>結束後整理（分鐘）<input type="number" min="0" max="120" step="1" [(ngModel)]="afterMinutes"></label>
     </div>
     <p class="hint">準備與整理時間會占用同一時段；已有的預約維持原時間。</p>
     <div class="row center"><button type="button" (click)="saveRule()">儲存</button><button type="button" class="secondary" (click)="ruleProductId=''">取消</button></div>
    </div>
   }
  </section>
 }
 </fieldset>
 }
</section>`,
})
export class ServiceSchedulePage {
  private readonly dialog = dialogs;
 private http=inject(HttpClient);private base=environment.apiUrl+'/commerce';
 enabled=signal(false);busy=signal(false);unknown=signal(false);error=signal('');notice=signal('');
 refreshRequired=signal(false);
 resources=signal<any[]>([]);slots=signal<any[]>([]);orders=signal<any[]>([]);
 rules=signal<any[]>([]);services=signal<any[]>([]);weeklyPreview=signal<any>(null);private previewBody:any=null;
 requests=signal<any[]>([]);requestsEnabled=signal(false);
 /** 會員線上改期 / 取消 (090). */
 changeSettings=signal<{available:boolean;hours:number;version:string|null}|null>(null);changeHoursDraft=24;
 async saveChangeHours(){const cs=this.changeSettings();if(!cs?.available||this.busy())return;const hours=Number(this.changeHoursDraft);if(!Number.isInteger(hours)||hours<0||hours>168){this.error.set('請輸入 0 到 168 之間的整數小時');return;}
  this.busy.set(true);this.error.set('');try{const r=await firstValueFrom(this.http.put<any>(this.base+'/booking/member-change-settings',{hours,expectedVersion:cs.version}));this.changeSettings.set(r);this.changeHoursDraft=r.hours;this.notice.set('已儲存會員線上改期與取消的時限。');}catch(e){this.feedback(e);}finally{this.busy.set(false);}}
 qualifications=signal<any[]>([]);qualificationResourceId='';qualificationProductId='';qualificationActive=false;
 ruleProductId='';durationMinutes=60;beforeMinutes=0;afterMinutes=0;
 readonly weekdayLabels=['週日','週一','週二','週三','週四','週五','週六'];weekdays=[false,true,true,true,true,true,false];fromDate='';toDate='';opensAt='09:00';closesAt='18:00';slotMinutes=60;excludeDates='';
 resourceName='';resourceId='';start='';end='';capacity=1;orderId='';slotId='';pendingKey:string|null=null;
 private static readonly WEEK='日一二三四五六';
 /** Taipei time as "MM/DD（一）HH:mm" (or with the year). */
 when(iso:string,year=false){const d=new Date(Date.parse(iso)+8*3600000);if(!Number.isFinite(d.getTime()))return '';const p=(n:number)=>String(n).padStart(2,'0');return (year?d.getUTCFullYear()+'/':'')+p(d.getUTCMonth()+1)+'/'+p(d.getUTCDate())+'（'+ServiceSchedulePage.WEEK[d.getUTCDay()]+'）'+p(d.getUTCHours())+':'+p(d.getUTCMinutes());}
 dayLabel(iso:string){return this.when(iso,true).slice(0,-5);}
 // ---- layout helpers (tabs, grouping, setup matrix) ----
 tab=signal<'requests'|'orders'|'slots'|'setup'>('requests');
 // Paid treatment orders: filter by booking state and search; shown 10 at a time so long lists stay short.
 readonly PAGE=10;
 orderFilter=signal<'unscheduled'|'scheduled'|'all'>('unscheduled');orderSearch=signal('');orderLimit=signal(10);
 unscheduledCount(){return this.orders().filter(o=>o.appointment_status!=='scheduled').length;}
 setOrderFilter(v:'unscheduled'|'scheduled'|'all'){this.orderFilter.set(v);this.orderLimit.set(this.PAGE);}
 filteredOrders(){const q=this.orderSearch().trim().replace(/^#/,'').toLowerCase(),f=this.orderFilter();
  return this.orders().filter(o=>(f==='all'||(f==='scheduled')===(o.appointment_status==='scheduled'))&&(!q||String(o.id)===q||String(o.order_no||'').toLowerCase().includes(q)||String(o.receiver_name||'').toLowerCase().includes(q)));}
 visibleOrders(){return this.filteredOrders().slice(0,this.orderLimit());}
 pendingRequests(){return this.requests().filter(r=>r.status==='pending');}
 serviceName(id:string){return this.services().find(p=>String(p.id)===String(id))?.name||'療程';}
 ruleFor(productId:string){return this.rules().find(r=>String(r.product_id)===String(productId))||null;}
 qualified(resourceId:string,productId:string){return this.qualifications().some(q=>String(q.resource_id)===String(resourceId)&&String(q.product_id)===String(productId)&&Number(q.is_active)===1);}
 /** Setup is incomplete while a treatment has no duration or nobody may perform it. */
 setupMissing(){const services=this.services().filter(p=>p.status==='active');return !this.activeResources().length||services.some(p=>!this.ruleFor(p.id)||!this.activeResources().some(r=>this.qualified(r.id,p.id)));}
 setQualified(resourceId:string,productId:string,active:boolean){this.qualificationResourceId=String(resourceId);this.qualificationProductId=String(productId);this.qualificationActive=active;return this.saveQualification();}
 pickOrder(o:any){this.orderId=String(o.id);this.slotId='';}
 /** 包堂 progress of an order, e.g. 第 2 / 5 堂; '' for 單堂. */
 sessionText(o:any){const s=o?.sessions;return s&&s.total>1?'第 '+Math.min(s.used+1,s.total)+' / '+s.total+' 堂':'';}
 private completeText(o:any){const s=o?.sessions;
  if(!s||s.total<=1)return '確認訂單 '+orderRef(o)+' 的療程已完成？完成後無法再預約或退款。';
  const n=Math.min(s.used+1,s.total);
  return n>=s.total?'確認訂單 '+orderRef(o)+' 的第 '+n+' / '+s.total+' 堂（最後一堂）已完成？完成後訂單結案，無法再預約或退款。'
   :'確認訂單 '+orderRef(o)+' 的第 '+n+' / '+s.total+' 堂已完成？完成後會員可預約第 '+(n+1)+' 堂。';}
 /** 包堂加贈 (087): the plan's gift was handed over (recorded once). */
 async giftGiven(o:any){if(!(await this.dialog.confirm('確認訂單 '+orderRef(o)+' 的加贈贈品「'+o.sessions.giftNote+'」已交付給會員？',{title:'贈品已交付',okText:'確認已交付'})))return;return this.mutate('/admin/orders/'+o.id+'/gift-given',{},'POST','');}
 /** 療程未到 (093): once the appointment has started. */
 started(o:any){return o?.appointment_status==='scheduled'&&!!o.starts_at&&Date.parse(o.starts_at)<=Date.now();}
 noShowId=signal('');noShowDeduct=false;
 orderRefOf(o:any){return orderRef(o);}
 openNoShow(o:any){this.orderId='';this.noShowDeduct=false;this.noShowId.set(String(o.id));}
 noShowDeductText(o:any){const s=o?.sessions;if(!s||s.total<=1)return '扣堂：這次療程視同已使用，訂單完成，無法再預約或退款。';const n=Math.min(s.used+1,s.total);return n>=s.total?'扣堂：第 '+n+' / '+s.total+' 堂（最後一堂）視同已使用，訂單完成。':'扣堂：第 '+n+' / '+s.total+' 堂視同已使用，會員可預約第 '+(n+1)+' 堂。';}
 async markNoShow(o:any){const deduct=this.noShowDeduct;await this.mutate('/admin/orders/'+o.id+'/no-show',{deduct},'POST','');if(!this.error())this.noShowId.set('');}
 async completeService(o:any){if(!(await this.dialog.confirm(this.completeText(o),{title:'療程完成',okText:'確認完成'})))return;return this.mutate('/admin/orders/'+o.id+'/complete-service',{},'POST','');}
 /** Slots grouped by Taipei calendar day, in time order. */
 slotDays(){const days=new Map<string,any[]>();for(const s of [...this.slots()].sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at))){const key=new Date(Date.parse(s.starts_at)+8*3600000).toISOString().slice(0,10);if(!days.has(key))days.set(key,[]);days.get(key)!.push(s);}return [...days].map(([date,slots])=>({date:date+'T00:00:00+08:00',slots}));}
 ngOnInit(){void this.load();}
 resourceLabel(id:string){const r=this.resources().find(x=>x.id===id);return r?r.name+(r.removed?'（已移除）':''):id;}
 /** 服務人員 still working here; a removed one (079) stays only as the name on past slots. */
 readonly activeResources=computed(()=>this.resources().filter(r=>!r.removed));
 async removeResource(r:any){if(!(await this.dialog.confirm('確定移除服務人員「'+r.name+'」？此人員未來沒有預約的時段會一併關閉，過去的時段與預約紀錄會保留。之後再新增同名人員即可恢復。',{title:'移除服務人員',okText:'移除人員'})))return;return this.mutate('/resources/'+r.id+'/remove',{});}
 private async refresh(){const cap=await firstValueFrom(this.http.get<any>(this.base+'/booking/capabilities'));this.enabled.set(cap.enabled===true);this.requestsEnabled.set(cap.requestsEnabled===true);if(!this.requestsEnabled()&&this.tab()==='requests')this.tab.set('orders');if(!this.enabled())return;
 const data=await firstValueFrom(this.http.get<any>(this.base+'/booking'));this.resources.set(data.resources);this.slots.set(data.slots.map((s:any)=>({...s,draftCapacity:s.capacity})));this.rules.set(data.rules||[]);this.qualifications.set(data.qualifications||[]);
 const services=await firstValueFrom(this.http.get<any>(this.base+'/admin/services'));this.services.set(services.items);
 const orders=await firstValueFrom(this.http.get<any>(this.base+'/booking/orders'));this.orders.set(orders.items);
 if(this.requestsEnabled()){const requests=await firstValueFrom(this.http.get<any>(this.base+'/booking/requests'));this.requests.set(requests.items);
  try{const cs=await firstValueFrom(this.http.get<any>(this.base+'/booking/member-change-settings'));this.changeSettings.set(cs);this.changeHoursDraft=cs.hours;}catch{this.changeSettings.set(null);}}else this.requests.set([]);}
 async load(){if(this.busy()||this.unknown())return;this.busy.set(true);this.error.set('');try{await this.refresh();this.refreshRequired.set(false);}catch(e){this.refreshRequired.set(true);this.feedback(e);}finally{this.busy.set(false);}}
 async mutate(path:string,body:unknown,method='POST',prefix='/booking'){if(this.busy()||this.unknown()||this.refreshRequired())return;this.busy.set(true);this.error.set('');this.notice.set('');this.pendingKey=crypto.randomUUID();let committed=false;
 try{const result=await firstValueFrom(this.http.request<any>(method,this.base+prefix+path,{body,headers:{'Idempotency-Key':this.pendingKey}}));committed=true;this.pendingKey=null;this.weeklyPreview.set(null);this.previewBody=null;this.notice.set(result?.status==='expired'?'申請已到期，未建立預約，暫占已釋放。':'操作已完成。');await this.refresh();}
 catch(e){if(!committed&&(!(e instanceof HttpErrorResponse)||e.status===0||e.status>=500||e.error?.outcome==='unknown'))this.unknown.set(true);this.feedback(e);if(committed){this.refreshRequired.set(true);this.notice.set('操作已完成，但重新載入失敗；請勿重複提交。');}}finally{this.busy.set(false);}}
 private feedback(e:any){this.error.set(e?.error?.message||e?.message||'操作失敗，請停止並確認狀態。');}
 addResource(){if(!this.resourceName.trim()){this.error.set('請輸入資源名稱。');return;}return this.mutate('/resources',{name:this.resourceName});}
 addSlot(){try{if(!this.resourceId||!Number.isInteger(this.capacity)||this.capacity<1||this.capacity>20)throw Error('請選擇資源並填入 1–20 的整數容量。');const startsAt=taipeiInputToUtc(this.start),endsAt=taipeiInputToUtc(this.end);if(Date.parse(startsAt)<=Date.now()||Date.parse(endsAt)<=Date.parse(startsAt)||Date.parse(endsAt)-Date.parse(startsAt)>86400000)throw Error('時段須在未來且不超過一天。');return this.mutate('/slots',{resourceId:this.resourceId,startsAt,endsAt,capacity:this.capacity});}catch(e){this.feedback(e);return;}}
 toggle(s:any){return this.mutate('/slots/'+s.id,{expectedVersion:s.version,capacity:s.capacity,status:s.status==='open'?'closed':'open'},'PATCH');}
 resize(s:any){if(!Number.isInteger(s.draftCapacity)||s.draftCapacity<1||s.draftCapacity>20){this.error.set('容量須為 1–20 的整數。');return;}return this.mutate('/slots/'+s.id,{expectedVersion:s.version,capacity:s.draftCapacity,status:s.status},'PATCH');}
 eligibleSlots(){const o=this.orders().find(x=>String(x.id)===this.orderId);return o?this.slots().filter(s=>s.status==='open'&&this.qualifications().some(q=>String(q.resource_id)===String(s.resource_id)&&String(q.product_id)===String(o.service_product_id)&&Number(q.is_active)===1)):[];}
 appointmentPreview(){const o=this.orders().find(x=>String(x.id)===this.orderId),s=this.eligibleSlots().find(x=>String(x.id)===this.slotId),r=this.rules().find(x=>String(x.product_id)===String(o?.service_product_id));if(!o||!s||!r)return null;const open=Date.parse(s.starts_at),close=Date.parse(s.ends_at),d=Number(r.duration_minutes),b=Number(r.buffer_before_minutes),a=Number(r.buffer_after_minutes);if(![open,close,d,b,a].every(Number.isFinite)||!Number.isInteger(d)||d<5||d>480||![b,a].every(x=>Number.isInteger(x)&&x>=0&&x<=120))return null;const start=open+b*60000,end=start+d*60000;if(end+a*60000>close)return null;return {startsAt:new Date(start).toISOString(),endsAt:new Date(end).toISOString()};}
 assign(){const o=this.orders().find(x=>String(x.id)===this.orderId),p=this.appointmentPreview();if(!o||!p){this.error.set('請選擇訂單與可容納療程及緩衝的時段，並先設定療程時間。');return;}return this.mutate('/orders/'+o.id+'/appointment',{slotId:this.slotId,...p,expectedVersion:o.appointment_version??null,cancel:false});}
 loadRule(){const r=this.rules().find(x=>String(x.product_id)===this.ruleProductId);this.durationMinutes=r?.duration_minutes??60;this.beforeMinutes=r?.buffer_before_minutes??0;this.afterMinutes=r?.buffer_after_minutes??0;}
 saveRule(){if(!this.ruleProductId||!Number.isInteger(this.durationMinutes)||this.durationMinutes<5||this.durationMinutes>480||![this.beforeMinutes,this.afterMinutes].every(x=>Number.isInteger(x)&&x>=0&&x<=120)){this.error.set('請選擇療程並填入有效的整數分鐘。');return;}const r=this.rules().find(x=>String(x.product_id)===this.ruleProductId);return this.mutate('/rules',{productId:this.ruleProductId,durationMinutes:this.durationMinutes,bufferBeforeMinutes:this.beforeMinutes,bufferAfterMinutes:this.afterMinutes,expectedVersion:r?.version??null});}
 async previewWeekly(){if(this.busy()||this.unknown()||this.refreshRequired())return;this.busy.set(true);this.error.set('');this.weeklyPreview.set(null);this.previewBody=null;const body={resourceId:this.resourceId,capacity:this.capacity,fromDate:this.fromDate,toDate:this.toDate,weekdays:this.weekdays.flatMap((yes,i)=>yes?[i]:[]),opensAt:this.opensAt,closesAt:this.closesAt,slotMinutes:this.slotMinutes,excludeDates:this.excludeDates.split(/[\n,，]/).map(s=>s.trim()).filter(Boolean)};try{const preview=await firstValueFrom(this.http.post<any>(this.base+'/booking/weekly/preview',body));this.previewBody=structuredClone(body);this.weeklyPreview.set(preview);}catch(e){this.feedback(e);}finally{this.busy.set(false);}}
 applyWeekly(){const p=this.weeklyPreview();if(!p||!this.previewBody){this.error.set('請先預覽。');return;}return this.mutate('/weekly/apply',{...this.previewBody,previewHash:p.previewHash});}
 requestStatus(status:string){return ({pending:'待確認',approved:'已核准',rejected:'已拒絕',cancelled:'會員已取消',expired:'暫占已到期'} as Record<string,string>)[status]||status;}
 decide(r:any,approved:boolean){if(!approved&&!r.draftReason?.trim()){this.error.set('請填寫拒絕原因。');return;}return this.mutate('/requests/'+r.id+'/decision',{expectedVersion:r.version,approved,...(!approved?{reason:r.draftReason}:{})});}
 loadQualification(){const row=this.qualifications().find(q=>String(q.resource_id)===this.qualificationResourceId&&String(q.product_id)===this.qualificationProductId);this.qualificationActive=Number(row?.is_active)===1;}
 saveQualification(){if(!this.qualificationResourceId||!this.qualificationProductId){this.error.set('請選擇資源及療程。');return;}const row=this.qualifications().find(q=>String(q.resource_id)===this.qualificationResourceId&&String(q.product_id)===this.qualificationProductId);return this.mutate('/qualifications',{resourceId:this.qualificationResourceId,productId:this.qualificationProductId,active:this.qualificationActive,expectedVersion:row?.version??null});}
 cancel(){const o=this.orders().find(x=>String(x.id)===this.orderId);if(!o||o.appointment_status!=='scheduled'){this.error.set('請選擇已有預約的訂單。');return;}return this.mutate('/orders/'+o.id+'/appointment',{expectedVersion:o.appointment_version,cancel:true});}
}
