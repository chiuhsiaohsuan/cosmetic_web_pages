import { Injectable, computed, signal } from '@angular/core';
import { DEMO_FIXTURES as F, DEMO_POLICY as P, DEMO_SCENARIOS,Scenario } from './fixtures';
export function expiryFor(effective:string,months:number){const offset=8*3600000,d=new Date(new Date(effective).getTime()+offset),m=d.getUTCMonth()+months,y=d.getUTCFullYear()+Math.floor(m/12),month=m%12,day=Math.min(d.getUTCDate(),new Date(Date.UTC(y,month+1,0)).getUTCDate());return new Date(Date.UTC(y,month,day)-offset).toISOString();}
export interface DemoTxn {id:string;label:string;pending:number;available:number;at:string;}
export interface DemoOrder {id:string;key:string;productId:string;name:string;quantity:number;pointsEach:number;points:number;address:string;shippingFee:0;shippingPaymentStatus:'not_required';status:string;tracking:string|null;}
@Injectable({providedIn:'root'})
export class DemoState {
 readonly policy=P;readonly fixtures=F;scenario=signal<Scenario>('normal');step=signal(0);quantity=signal(1);addressId=signal('1');productId=signal('701');transactions=signal<DemoTxn[]>([]);cashCompleted=signal(false);order=signal<DemoOrder|null>(null);outcome=signal<'none'|'committed'|'unknown'>('none');error=signal('');lookupMessage=signal('');caseId=signal('');reminders=signal<number[]>([]);clock=signal<string>(F.completedAt);drafts=signal<Array<{name:string;status:string;id:string}>>([]);approvalPreview=signal('尚未預覽');itemPreview=signal<Record<string,unknown>|null>(null);
 readonly maturedAt=new Date(new Date(F.completedAt).getTime()+P.maturityDays*86400000).toISOString();readonly expiresAt=expiryFor(this.maturedAt,P.expiryMonths);
 purchaseAmount=computed(()=>this.scenario()==='poor'?F.poorPurchaseAmount:F.purchaseAmount);
 reward=computed(()=>this.purchaseAmount()<P.minAmount?0:Math.floor(this.purchaseAmount()*P.earnPoints/P.perAmount));
 pending=computed(()=>this.transactions().reduce((n,t)=>n+t.pending,0));available=computed(()=>this.transactions().reduce((n,t)=>n+t.available,0));
 product=computed(()=>F.products.find(p=>p.id===this.productId())!);required=computed(()=>this.quantity()*this.product().points);stock=computed(()=> (this.scenario()==='stock'?0:this.product().stock)-(this.order()?.productId===this.productId()?this.order()!.quantity:0));
 valid=computed(()=>Number.isInteger(this.quantity())&&this.quantity()>0&&this.quantity()<=P.perOrderLimit&&F.addresses.some(a=>a.id===this.addressId()));
 remaining=computed(()=>this.available()-this.required());
 complete(){if(this.cashCompleted())return;this.cashCompleted.set(true);this.transactions.update(t=>[...t,{id:'DEMO-T-001',label:'完成合成現金訂單，發點待生效',pending:this.reward(),available:0,at:F.completedAt}]);}
 activate(){this.complete();if(this.transactions().some(t=>t.id==='DEMO-T-002'))return;this.clock.set(this.maturedAt);this.transactions.update(t=>[...t,{id:'DEMO-T-002',label:'展示時鐘前進：等待期結束，點數生效',pending:-this.reward(),available:this.reward(),at:this.maturedAt}]);}
 remind(days:number){this.activate();if(this.reminders().includes(days))return;const at=new Date(new Date(this.expiresAt).getTime()-days*86400000).toISOString();if(new Date(at).getTime()<new Date(this.clock()).getTime()){this.error.set('展示時鐘不倒退；請重新開始以重播較早的提醒。');return;}this.clock.set(at);this.reminders.update(r=>[...r,days]);this.error.set('');}
 go(step:number){this.step.set(Math.max(0,Math.min(9,step)));this.error.set('');if(step>=1)this.complete();if(step>=3)this.activate();if(step===4&&!this.reminders().length)this.remind(30);}
 reset(id:Scenario='normal'){this.scenario.set(id);this.step.set(0);this.quantity.set(1);this.addressId.set('1');this.productId.set('701');this.transactions.set([]);this.cashCompleted.set(false);this.order.set(null);this.outcome.set('none');this.error.set('');this.lookupMessage.set('');this.caseId.set('');this.reminders.set([]);this.clock.set(F.completedAt);this.drafts.set([]);this.approvalPreview.set('尚未預覽');this.itemPreview.set(null);const target=DEMO_SCENARIOS.find(s=>s.id===id)!.step;this.go(target);if(id==='shipping'||id==='refund'){this.submit();this.step.set(8);if(id==='shipping')this.ship();}}
 submit(){this.error.set('');this.lookupMessage.set('');if(!this.valid()){this.error.set('請選擇合成地址，數量須為上限內的正整數。');return false;}
 const prior=this.order();if(prior){if(prior.productId!==this.productId()||prior.quantity!==this.quantity()||prior.address!==F.addresses.find(a=>a.id===this.addressId())!.text){this.error.set('同一模擬請求鍵內容不同，拒絕重複兌換。');return false;}if(this.outcome()==='unknown'){this.error.set('結果仍不明，請查原請求鍵，不可再次提交。');return false;}this.step.set(7);return true;}
 if(this.stock()<this.quantity()){this.error.set('合成庫存不足，未建立訂單也未扣點。');return false;}if(this.available()<this.required()){this.error.set('點數不足，未建立訂單也未扣點。');return false;}
 const o:DemoOrder={id:'DEMO-R-001',key:'demo-request-0001',productId:this.productId(),name:this.product().name,quantity:this.quantity(),pointsEach:this.product().points,points:this.required(),address:F.addresses.find(a=>a.id===this.addressId())!.text,shippingFee:0,shippingPaymentStatus:'not_required',status:'已成立',tracking:null};
 this.transactions.update(t=>[...t,{id:'DEMO-T-003',label:'模擬兌換扣點｜'+o.id,pending:0,available:-o.points,at:this.clock()}]);this.order.set(o);this.outcome.set(this.scenario()==='unknown'?'unknown':'committed');this.step.set(7);return true;
 }
 lookup(key:string){this.error.set('');if(key.toLowerCase()===this.order()?.key){this.outcome.set('committed');this.lookupMessage.set('已依原模擬請求鍵查到已提交的合成訂單。');}else this.lookupMessage.set('查無已提交結果，不能判定失敗；不會自動重送。');}
 ship(){const o=this.order();if(!o||this.outcome()!=='committed')return;this.order.set({...o,status:'已出貨',tracking:'DEMO-TRACK-001'});}
 requestSupport(){this.caseId.set('DEMO-CASE-001');}
 audit(){const mismatch=this.scenario()==='audit';return{ok:!mismatch,ledger:{pending:this.pending(),available:this.available(),debt:0},expiredBacklog:0,issues:mismatch?[{code:'ACCOUNT_LEDGER_MISMATCH',field:'available',account:this.available()+5,ledger:this.available()}]:[]};}
}

