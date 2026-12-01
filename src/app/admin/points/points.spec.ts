import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AdminPoints } from './points';
import { AuthService } from '../../services/auth';
describe('points operations separated from mall settings',()=>{
 let http:HttpTestingController;
 beforeEach(()=>{TestBed.configureTestingModule({imports:[AdminPoints],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([])]});http=TestBed.inject(HttpTestingController);});
 afterEach(()=>http.verify());
 function page(){const f=TestBed.createComponent(AdminPoints);f.detectChanges();return f;}
 function setup(){http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[{id:'1',name:'營運草稿',status:'draft',earnPoints:1,perAmount:100,minOrderAmount:0,grantEvent:'order_completed',maturityDays:7}]});}
 it('keeps operations readonly and links to the independent mall without loading its settings',()=>{const f=page();setup();f.detectChanges();expect(f.nativeElement.textContent).toContain('草稿');expect(f.nativeElement.textContent).toContain('全零不代表帳號存在');expect(f.nativeElement.querySelector('a[href="/admin/points-mall"]')).toBeTruthy();http.expectNone(r=>r.url.endsWith('/items'));http.expectNone(r=>r.method!=='GET');});
 it('has no duplicate mall editing controls',()=>{const f=page();setup();f.detectChanges();expect(f.nativeElement.querySelectorAll('form').length).toBe(0);expect(f.nativeElement.textContent).not.toContain('每單最多');});
 it('feature off remains an error rather than empty settings',()=>{const f=page();http.expectOne(r=>r.url.endsWith('/rules')).flush({enabled:false},{status:503,statusText:'off'});f.detectChanges();expect(f.nativeElement.textContent).toContain('點數功能尚未開放');expect(f.nativeElement.textContent).not.toContain('尚無規則版本');});
 it('ignores a stale member reconciliation response',()=>{const f=page();setup();const c=f.componentInstance;c.changeMember('1');c.reconcile();const old=http.expectOne(r=>r.url.includes('/members/1/'));c.changeMember('2');c.reconcile();http.expectOne(r=>r.url.includes('/members/2/')).flush({ok:false,ledger:{pending:1,available:2,debt:0},expiredBacklog:1,issues:[{code:'ACCOUNT_LEDGER_MISMATCH'}]});old.flush({ok:true,ledger:{pending:99,available:99,debt:0},expiredBacklog:0,issues:[]});expect(c.queriedId()).toBe('2');expect(c.result()?.ok).toBe(false);});
 it('rejects invalid IDs and clears private state on account switch',()=>{const f=page();setup();f.componentInstance.changeMember('1 OR 1');f.componentInstance.reconcile();http.expectNone(r=>r.url.includes('/members/'));TestBed.inject(AuthService).setUser({id:2,role:'member'});expect(f.componentInstance.rules()).toBeNull();});
 it('only offers approved drafts and confirms replacement of the active rule',()=>{
  const f=page(),c=f.componentInstance;
  const active={id:'1',name:'Active',status:'active',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8};
  const draft={...active,id:'2',name:'Draft',status:'draft'};
  http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[active,draft,{...draft,id:'3',maturityDays:7}],activationEnabled:true});
  expect(c.canSelectRule(draft)).toBe(true);expect(c.canSelectRule({...draft,maturityDays:7})).toBe(false);
  c.rules.set([{...active,maturityDays:7},draft]);expect(c.canSelectRule(draft)).toBe(false);
  c.rules.set([active,draft]);
  c.selectedRule.set('2');c.activateRule();
  const post=http.expectOne(r=>r.url.endsWith('/rules/2/activate'));
  expect(post.request.body).toEqual({expectedActiveId:'1'});expect(post.request.headers.get('Idempotency-Key')).toBeTruthy();
  post.flush({activeRuleId:'2',retiredRuleId:'1',replayed:false});
  http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[{...draft,status:'active'},{...active,status:'retired'}],activationEnabled:true});
  expect(c.ruleNotice()).toContain('已啟用');expect(c.pendingRule).toBeNull();
 });
 it('preserves the original request key and blocks resubmission when activation outcome is unknown',()=>{
  const f=page(),c=f.componentInstance;
  const rule={name:'Approved',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8};
  http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[{...rule,id:'1',status:'active'},{...rule,id:'2',status:'draft'}],activationEnabled:true});
  c.selectedRule.set('2');c.activateRule();const post=http.expectOne(r=>r.url.endsWith('/rules/2/activate'));const key=c.pendingRule!.key;
  post.flush({}, {status:503,statusText:'Unknown'});expect(c.ruleUnknown()).toBe(true);c.activateRule();http.expectNone(r=>r.method==='POST');
  c.lookupActivation();http.expectOne(r=>r.url.endsWith('/rules/activation-requests/'+key)).flush({status:'not_found',retryAllowed:false});
  expect(c.ruleUnknown()).toBe(true);expect(c.pendingRule?.key).toBe(key);
  c.lookupActivation();http.expectOne(r=>r.url.endsWith('/rules/activation-requests/'+key)).flush({status:'committed',result:{activeRuleId:'2',retiredRuleId:'1'}});
  http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[],activationEnabled:true});expect(c.ruleUnknown()).toBe(false);
 });
 it('creates only the fixed approved draft and reconciles an unknown result without retrying',()=>{
  const f=page(),c=f.componentInstance;
  http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[],activationEnabled:true});
  c.draftName=' 營運規則 ';c.createApprovedDraft();
  const post=http.expectOne(r=>r.url.endsWith('/rules/approved-drafts'));expect(post.request.body).toEqual({name:'營運規則'});
  const key=c.pendingRule!.key;post.flush({}, {status:503,statusText:'Unknown'});
  c.createApprovedDraft();http.expectNone(r=>r.method==='POST');
  c.lookupActivation();http.expectOne(r=>r.url.endsWith('/rules/draft-requests/'+key)).flush({status:'committed',result:{ruleId:'3',status:'draft'}});
  http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[],activationEnabled:true});
  expect(c.ruleNotice()).toContain('尚未啟用');expect(c.pendingRule).toBeNull();
 });
 it('does not query an in-flight request after the login identity changes',()=>{
  const f=page(),c=f.componentInstance;http.expectOne(r=>r.url.endsWith('/rules')).flush({items:[],activationEnabled:true});
  c.draftName='Approved';c.createApprovedDraft();const post=http.expectOne(r=>r.url.endsWith('/rules/approved-drafts'));const key=c.pendingRule!.key;
  TestBed.inject(AuthService).setUser({id:2,role:'member'});
  expect(c.ruleUnknown()).toBe(true);expect(c.pendingRule?.key).toBe(key);expect(post.cancelled).toBe(true);
  c.lookupActivation();http.expectNone(r=>r.url.includes('/draft-requests/'));
 });
});
