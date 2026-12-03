import { ChangeDetectionStrategy, Component, inject, signal, ViewChild } from '@angular/core';
import { DecimalPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpBackend, HttpRequest, HttpEvent, HttpResponse, HttpErrorResponse } from '@angular/common/http';
import { Observable, of, throwError, BehaviorSubject } from 'rxjs';
import { Injectable } from '@angular/core';
import { DemoState } from './state';
import { DEMO_STEPS, DEMO_SCENARIOS,Scenario } from './fixtures';
import { POLICY_QUESTIONS,AnswerValue,Question,visible,exportAnswers,markdownAnswers } from './questions';
import { AdminPoints } from '../app/admin/points/points';

@Injectable()
export class DemoBackend implements HttpBackend {
 private state=inject(DemoState);
 handle(req:HttpRequest<unknown>):Observable<HttpEvent<unknown>> {
  // Terminal backend: there is deliberately no XHR/fetch/delegate transport.
  const path=new URL(req.url,'http://demo.invalid').pathname,s=this.state,p=s.policy;
  let body:unknown;
  if(req.method!=='GET')return throwError(()=>new HttpErrorResponse({status:503,error:{code:'DEMO_TRANSPORT_BLOCKED'}}));
  if(path==='/api/admin/points/rules')body={items:[{id:'demo-rule',name:'展示制度（非核准政策）',status:'draft',earnPoints:p.earnPoints,perAmount:p.perAmount,minOrderAmount:p.minAmount,grantEvent:p.event,maturityDays:p.maturityDays},...s.drafts().map(r=>({...r,earnPoints:p.earnPoints,perAmount:p.perAmount,minOrderAmount:p.minAmount,grantEvent:p.event,maturityDays:p.maturityDays}))]};
  else if(path==='/api/admin/points/items')body={items:s.fixtures.products.map(i=>({productId:i.id,name:i.name,stock:(s.scenario()==='stock'?0:i.stock)-(s.order()?.productId===i.id?s.order()!.quantity:0),productStatus:'active',pointsCost:i.points,status:'draft',perOrderLimit:p.perOrderLimit,shippingMode:'free',shippingFee:null,freeShippingMinPoints:null}))};
  else if(path==='/api/admin/points/members/1000/reconciliation')body=s.audit();
  else return throwError(()=>new HttpErrorResponse({status:404,error:{code:'DEMO_FIXTURE_NOT_FOUND'}}));
  return of(new HttpResponse({status:200,body}));
 }
}
export const DEMO_AUTH={loginStatus$:new BehaviorSubject(false),getUser:()=>null};

@Component({selector:'app-demo-experience',imports:[FormsModule,RouterLink,DecimalPipe,DatePipe],templateUrl:'./experience.html'})
export class DemoExperience {
 s=inject(DemoState);steps=DEMO_STEPS;scenarios=DEMO_SCENARIOS;lookupKey='demo-request-0001';
 scenario(id:string){if(this.scenarios.some(s=>s.id===id)){this.s.reset(id as Scenario);this.lookupKey='demo-request-0001';}}
}

@Component({selector:'app-demo-admin',imports:[AdminPoints,FormsModule,RouterLink],template:`
 <div class="hero"><p class="eyebrow">MANAGEMENT PREVIEW</p><h1>管理員操作展示</h1><p>下方沿用目前 /admin/points 唯讀畫面。新增操作只在 Demo 記憶體演出，皆為規劃功能。</p><a routerLink="/demo">← 返回展示導覽</a></div><nav class="steps" aria-label="後台展示分頁">@for(t of tabs;track $index){<button [class.current]="tab()===$index" (click)="tab.set($index)">{{t}}</button>}</nav>@if(tab()===0){
 <section class="panel"><span class="pill">規劃功能 · Mock 操作</span><h2>規則草稿與審核流程</h2><p>展示制度：訂單完成、每 NT$ {{s.policy.perAmount}} 回饋 {{s.policy.earnPoints}} 點、等待 {{s.policy.maturityDays}} 天。尚非核准政策。</p><label>模擬草稿名稱<input [(ngModel)]="draftName" maxlength="60" /></label><button (click)="createDraft()">在 Mock 建立草稿</button><button class="secondary" (click)="s.approvalPreview.set('設計預覽：提出 → 內容核對 → 具名審核 → 啟用 / 退役；正式服務尚未實作')">預覽核准及啟用設計</button><p role="status">{{s.approvalPreview()}}</p><p>建立草稿不會變更這段展示的有效制度，也不會發點。</p></section>
 }@if(tab()===1){<section class="panel"><span class="pill">規劃功能 · 設定保存僅為 Mock</span><h2>選擇既有合成商品</h2><label>示範商品<select [(ngModel)]="product">@for(p of s.fixtures.products;track p.id){<option [value]="p.id">{{p.name}}</option>}</select></label><div class="field-grid"><label>點數價格<input type="number" min="1" [(ngModel)]="cost" /></label><label>每單上限<input type="number" min="1" max="99" [(ngModel)]="limit" /></label><label>開始日期<input type="date" [(ngModel)]="start" /></label><label>結束日期<input type="date" [(ngModel)]="end" /></label></div><p>配送：免運（展示用）。不提供收款、退款或返點。</p><button (click)="saveItem()">儲存模擬設定預覽</button><p role="status">{{message()}}</p>@if(s.itemPreview();as p){<p>已保留設定草稿預覽：{{p['name']}} · {{p['points']}} 點 · 每單 {{p['limit']}} 件 · {{p['start']}} ～ {{p['end']}} · 免運</p>}<p>這是待發布草稿，不改已成立訂單快照，也不會自動套用至會員展示制度。</p></section>
 }@if(tab()===2){<section class="panel"><h2>模擬點數訂單</h2>@if(s.order();as o){<p>{{o.id}} · {{o.name}} × {{o.quantity}} · {{o.points}} 點 · {{o.status}}</p><a routerLink="/demo" (click)="s.go(8)">查看合成訂單詳情</a>}@else{<p>目前沒有合成兌換單；請先完成會員模擬流程。</p>}<p>查詢展示會員編號：1000。只有此合成會員可查。</p></section>
 }@if(tab()===3){<p>沿用已完成的唯讀頁面，僅改接 Demo 終端資料源。查詢編號：1000。</p><button class="secondary" (click)="auditScenario()">切換對帳差異情境</button><section class="panel existing-admin" aria-label="沿用的後台唯讀畫面"><app-admin-points /></section>}`})
export class DemoAdmin {
 s=inject(DemoState);tab=signal(0);tabs=['規則預覽','商品預覽','訂單預覽','唯讀畫面'];@ViewChild(AdminPoints) view?:AdminPoints;
 draftName='主管討論草稿';product:string=this.s.fixtures.products[0].id;cost:number=this.s.fixtures.products[0].points;limit:number=this.s.policy.perOrderLimit;start:string=this.s.fixtures.catalogStarts;end:string=this.s.fixtures.catalogEnds;message=signal('');
 createDraft(){if(!this.draftName.trim())return;this.s.drafts.update(r=>[...r,{id:'DEMO-DRAFT-'+(r.length+1),name:this.draftName.trim(),status:'draft'}]);this.view?.load();this.s.approvalPreview.set('已建立 Mock 草稿，尚未核准或啟用。');}
 saveItem(){if(!Number.isSafeInteger(this.cost)||this.cost<=0||!Number.isSafeInteger(this.limit)||this.limit<1||this.limit>99||!this.start||!this.end||this.end<=this.start){this.message.set('請檢查點數、件數及起訖日期；尚未保存。');return;}const name=this.s.fixtures.products.find(p=>p.id===this.product)!.name;this.s.itemPreview.set({name,productId:this.product,points:this.cost,limit:this.limit,start:this.start,end:this.end,shipping:'free',status:'draft'});this.message.set('模擬設定已存於本頁記憶體，非正式保存或生效。');}
 auditScenario(){this.s.reset('audit');this.view?.load();this.view?.changeMember('1000');this.view?.reconcile();}
}

@Component({selector:'app-demo-orders',imports:[RouterLink],template:`<section class="panel"><h1>後台模擬點數訂單</h1><p>只顯示目前 Demo 分頁產生的合成訂單，不接正式訂單 API。</p>@if(s.order();as o){<h2>{{o.id}} · {{o.status}}</h2><p>{{o.name}} × {{o.quantity}} · {{o.points}} 點 · 免運</p><p>{{o.address}}</p><a routerLink="/demo" (click)="s.go(8)">查看合成詳情及配送</a>}@else{<p>尚無合成兌換單。</p>}<p><a routerLink="/admin/points">回 Demo 點數後台</a></p></section>`})
export class DemoOrders {s=inject(DemoState);}

@Component({selector:'app-demo-product-preview',imports:[RouterLink],template:`<section class="panel"><h1>既有商品 / 訂單導覽預覽</h1><p>此展示環境沒有一般商品管理或正常購物的真實操作。請返回展示導覽查看合成商品與點數訂單。</p><a routerLink="/demo">回展示導覽</a> · <a routerLink="/admin/points">回 Demo 後台</a></section>`})
export class DemoProductPreview {}

@Injectable({providedIn:'root'})
export class QuestionnaireState {answers:Record<string,AnswerValue>={};notes:Record<string,string>={};owner='';date='';memo='';group=0;}
@Component({selector:'app-demo-questionnaire',changeDetection:ChangeDetectionStrategy.Default,imports:[FormsModule,RouterLink],templateUrl:'./questionnaire.html',styleUrl:'./demo.css'})
export class DemoQuestionnaire {
 f=inject(QuestionnaireState);groups=POLICY_QUESTIONS;exported=signal('');
 active(q:Question){return visible(q,this.f.answers);}
 toggle(id:string,value:string,checked:boolean){const old=this.f.answers[id];let values=Array.isArray(old)?[...old]:[];if(checked){values=value==='未決'?['未決']:[...values.filter(v=>v!=='未決'),value];}else values=values.filter(v=>v!==value);this.f.answers[id]=[...new Set(values)];}
 checked(id:string,value:string){return Array.isArray(this.f.answers[id])&&(this.f.answers[id] as string[]).includes(value);}
 summary(){return exportAnswers(this.f.answers,this.f.notes,this.f.owner,this.f.date,this.f.memo);}
 markdown(){return markdownAnswers(this.summary());}
 download(format:'json'|'md'){const content=format==='json'?JSON.stringify(this.summary(),null,2):this.markdown();const url=URL.createObjectURL(new Blob([content],{type:format==='json'?'application/json;charset=utf-8':'text/markdown;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='承檍點數政策討論草稿.'+format;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);this.exported.set('已匯出本機討論草稿；未傳送或核准政策。');}
 print(){window.print();}
}


