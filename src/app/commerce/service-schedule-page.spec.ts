import { TestBed } from '@angular/core/testing';
import { dialogs } from '../shared/dialog';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ServiceSchedulePage } from './service-schedule-page';
import { environment } from '../../enviroments/enviroment';
describe('admin schedule UI (offline HTTP mocks)',()=>{
 let page:ServiceSchedulePage,http:HttpTestingController;
 const base=environment.apiUrl+'/commerce';
 beforeEach(()=>{TestBed.configureTestingModule({providers:[provideHttpClient(),provideHttpClientTesting()]});page=TestBed.runInInjectionContext(()=>new ServiceSchedulePage());http=TestBed.inject(HttpTestingController);});
 afterEach(()=>http.verify());
 it('disabled capability does not query resources or orders',async()=>{const pending=page.load();http.expectOne(base+'/booking/capabilities').flush({enabled:false});await pending;expect(page.enabled()).toBe(false);http.expectNone(base+'/booking');});
 it('converts Taipei input to explicit UTC and retains the mutation request key',async()=>{
  page.resourceId='1';page.start='2099-01-02T09:00';page.end='2099-01-02T10:00';page.capacity=2;
  const pending=page.addSlot();const req=http.expectOne(base+'/booking/slots');expect(req.request.body).toEqual({resourceId:'1',startsAt:'2099-01-02T01:00:00.000Z',endsAt:'2099-01-02T02:00:00.000Z',capacity:2});expect(req.request.headers.get('Idempotency-Key')).toBeTruthy();
  req.flush({message:'resource conflict'},{status:409,statusText:'Conflict'});await pending;expect(page.error()).toBe('resource conflict');expect(page.unknown()).toBe(false);
 });
 it('unknown response stops all further mutations and keeps original key',async()=>{
  const pending=page.mutate('/resources',{name:'Synthetic'});const req=http.expectOne(base+'/booking/resources'),key=req.request.headers.get('Idempotency-Key');req.flush({outcome:'unknown'},{status:503,statusText:'Unknown'});await pending;
  expect(page.unknown()).toBe(true);expect(page.pendingKey).toBe(key);await page.mutate('/resources',{name:'Again'});await page.load();http.expectNone(base+'/booking/resources');http.expectNone(base+'/booking/capabilities');
 });
 it('locks stale actions after an acknowledged write until a complete refresh succeeds',async()=>{
  const pending=page.mutate('/resources',{name:'Synthetic'});
  http.expectOne(base+'/booking/resources').flush({id:'1',replayed:false});await Promise.resolve();
  http.expectOne(base+'/booking/capabilities').flush({}, {status:503,statusText:'Unavailable'});await pending;
  expect(page.unknown()).toBe(false);expect(page.refreshRequired()).toBe(true);expect(page.pendingKey).toBeNull();expect(page.notice()).toContain('操作已完成');
  await page.mutate('/resources',{name:'Duplicate'});http.expectNone(base+'/booking/resources');
  const retry=page.load();http.expectOne(base+'/booking/capabilities').flush({enabled:true});await Promise.resolve();
  http.expectOne(base+'/booking').flush({resources:[],slots:[],rules:[],qualifications:[]});await Promise.resolve();
  http.expectOne(base+'/admin/services').flush({items:[]});await Promise.resolve();
  http.expectOne(base+'/booking/orders').flush({items:[]});await retry;
  expect(page.refreshRequired()).toBe(false);expect(page.resources()).toEqual([]);
 });
 it('a failed initial read locks writes but permits another read',async()=>{
  const pending=page.load();http.expectOne(base+'/booking/capabilities').flush({}, {status:503,statusText:'Unavailable'});await pending;
  expect(page.refreshRequired()).toBe(true);await page.mutate('/resources',{name:'Blocked'});http.expectNone(base+'/booking/resources');
  const retry=page.load();http.expectOne(base+'/booking/capabilities').flush({enabled:false});await retry;expect(page.refreshRequired()).toBe(false);
 });
 it('rejects malformed times and capacity without issuing HTTP',()=>{page.resourceId='1';page.start='invalid';page.end='invalid';page.addSlot();expect(page.error()).toBeTruthy();http.expectNone(base+'/booking/slots');});
 it('confirmation carries exact slot times and existing appointment version',async()=>{
  page.orderId='30';page.slotId='2';page.orders.set([{id:'30',appointment_version:'8',service_product_id:'11'}]);page.qualifications.set([{resource_id:'1',product_id:'11',is_active:1}]);page.rules.set([{product_id:'11',duration_minutes:60,buffer_before_minutes:0,buffer_after_minutes:0}]);page.slots.set([{id:'2',resource_id:'1',status:'open',starts_at:'2099-01-02T01:00:00.000Z',ends_at:'2099-01-02T02:00:00.000Z'}]);
  const pending=page.assign(),req=http.expectOne(base+'/booking/orders/30/appointment');expect(req.request.body).toEqual({slotId:'2',startsAt:'2099-01-02T01:00:00.000Z',endsAt:'2099-01-02T02:00:00.000Z',expectedVersion:'8',cancel:false});req.flush({message:'full'},{status:409,statusText:'Conflict'});await pending;expect(page.error()).toBe('full');
 });
 it('renders disabled state without creating resources or appointments',async()=>{
  const fixture=TestBed.createComponent(ServiceSchedulePage);fixture.detectChanges();http.expectOne(base+'/booking/capabilities').flush({enabled:false});await fixture.whenStable();fixture.detectChanges();expect(fixture.nativeElement.textContent).toContain('時段管理尚未啟用');
 });
 it('preview does not apply automatically and apply uses the reviewed snapshot despite input edits',async()=>{
  page.resourceId='1';page.fromDate='2099-01-05';page.toDate='2099-01-05';page.capacity=2;
  const preview=page.previewWeekly(),req=http.expectOne(base+'/booking/weekly/preview'),reviewed=req.request.body;
  req.flush({count:1,previewHash:'review-hash',slots:[{resourceId:'1',startsAt:'2099-01-05T01:00:00.000Z',endsAt:'2099-01-05T02:00:00.000Z',capacity:2}]});await preview;
  http.expectNone(base+'/booking/weekly/apply');page.resourceId='other';page.capacity=9;
  const apply=page.applyWeekly(),write=http.expectOne(base+'/booking/weekly/apply');expect(write.request.body).toEqual({...reviewed,previewHash:'review-hash'});write.flush({message:'conflict'},{status:409,statusText:'Conflict'});await apply;expect(page.error()).toBe('conflict');
 });
 it('appointment preview and request exclude both resource buffers from service duration',async()=>{
  page.orderId='30';page.slotId='2';page.orders.set([{id:'30',service_product_id:'11',appointment_version:null}]);page.qualifications.set([{resource_id:'1',product_id:'11',is_active:1}]);page.rules.set([{product_id:'11',duration_minutes:60,buffer_before_minutes:15,buffer_after_minutes:15}]);page.slots.set([{id:'2',resource_id:'1',status:'open',starts_at:'2099-01-02T01:00:00.000Z',ends_at:'2099-01-02T02:30:00.000Z'}]);
  expect(page.appointmentPreview()).toEqual({startsAt:'2099-01-02T01:15:00.000Z',endsAt:'2099-01-02T02:15:00.000Z'});
  const pending=page.assign(),req=http.expectOne(base+'/booking/orders/30/appointment');expect(req.request.body.startsAt).toBe('2099-01-02T01:15:00.000Z');req.flush({message:'changed'},{status:409,statusText:'Conflict'});await pending;
  page.slots.set([{id:'2',resource_id:'1',status:'open',starts_at:'2099-01-02T01:00:00.000Z',ends_at:'2099-01-02T02:00:00.000Z'}]);expect(page.appointmentPreview()).toBeNull();page.assign();http.expectNone(base+'/booking/orders/30/appointment');
 });
 it('admin decisions carry request version, and rejection requires a reason',async()=>{
  const r={id:'501',version:'8',draftReason:''};page.decide(r,false);http.expectNone(base+'/booking/requests/501/decision');expect(page.error()).toContain('拒絕原因');
  const pending=page.decide(r,true),req=http.expectOne(base+'/booking/requests/501/decision');expect(req.request.body).toEqual({expectedVersion:'8',approved:true});req.flush({message:'expired'},{status:409,statusText:'Conflict'});await pending;expect(page.error()).toBe('expired');
 });
 it('unconfigured qualifications default off and saving carries the loaded version',async()=>{
  page.qualificationResourceId='1';page.qualificationProductId='11';page.loadQualification();expect(page.qualificationActive).toBe(false);
  page.qualifications.set([{resource_id:'1',product_id:'11',is_active:1,version:'9'}]);page.loadQualification();expect(page.qualificationActive).toBe(true);page.qualificationActive=false;
  const pending=page.saveQualification(),req=http.expectOne(base+'/booking/qualifications');expect(req.request.body).toEqual({resourceId:'1',productId:'11',active:false,expectedVersion:'9'});req.flush({message:'reserved'},{status:409,statusText:'Conflict'});await pending;expect(page.error()).toBe('reserved');
 });
 it('slot picker excludes unqualified resources and blocks a forged slot selection',()=>{
  page.orderId='30';page.slotId='2';page.orders.set([{id:'30',service_product_id:'11'}]);page.slots.set([{id:'2',resource_id:'1',status:'open',starts_at:'2099-01-02T01:00:00.000Z',ends_at:'2099-01-02T02:00:00.000Z'}]);page.rules.set([{product_id:'11',duration_minutes:60,buffer_before_minutes:0,buffer_after_minutes:0}]);expect(page.eligibleSlots()).toEqual([]);page.assign();http.expectNone(base+'/booking/orders/30/appointment');
  page.qualifications.set([{resource_id:'1',product_id:'11',is_active:1}]);expect(page.eligibleSlots().length).toBe(1);page.qualifications.set([{resource_id:'1',product_id:'11',is_active:0}]);expect(page.appointmentPreview()).toBeNull();
 });
 it('groups slots by Taipei day and labels weekdays in Chinese',()=>{
  page.slots.set([{id:'2',starts_at:'2099-01-02T17:00:00.000Z'},{id:'1',starts_at:'2099-01-02T01:00:00.000Z'}]);
  const days=page.slotDays();expect(days.map(d=>d.slots.map((x:any)=>x.id))).toEqual([['1'],['2']]);
  expect(page.when('2099-01-02T01:00:00.000Z')).toBe('01/02（五）09:00');expect(page.dayLabel(days[1].date)).toBe('2099/01/03（六）');
 });
 it('setup matrix saves one resource/treatment pair, and completing a treatment calls the commerce endpoint',async()=>{
  page.qualifications.set([{resource_id:'1',product_id:'11',is_active:0,version:'4'}]);
  const saving=page.setQualified('1','11',true),q=http.expectOne(base+'/booking/qualifications');
  expect(q.request.body).toEqual({resourceId:'1',productId:'11',active:true,expectedVersion:'4'});q.flush({message:'x'},{status:409,statusText:'Conflict'});await saving;
  vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
  const done=page.completeService({id:'30'});await new Promise(r=>setTimeout(r,0));const c=http.expectOne(base+'/admin/orders/30/complete-service');c.flush({message:'not yet'},{status:409,statusText:'Conflict'});await done;expect(page.error()).toBe('not yet');
 });
 it('移除服務人員: confirms, posts the remove, and keeps a removed one only as a past slot label',async()=>{
  page.resources.set([{id:'1',name:'小美',removed:false},{id:'2',name:'阿華',removed:true}]);
  expect(page.activeResources().map(r=>r.name)).toEqual(['小美']);
  expect(page.resourceLabel('2')).toBe('阿華（已移除）');expect(page.resourceLabel('1')).toBe('小美');
  const ask=vi.spyOn(dialogs, 'confirm').mockResolvedValueOnce(false);
  await page.removeResource({id:'1',name:'小美'});http.expectNone(base+'/booking/resources/1/remove');
  expect(ask.mock.calls.at(-1)?.[0]).toContain('小美');
  ask.mockResolvedValueOnce(true);
  const done=page.removeResource({id:'1',name:'小美'});await new Promise(r=>setTimeout(r,0));
  const req=http.expectOne(base+'/booking/resources/1/remove');expect(req.request.method).toBe('POST');expect(req.request.headers.get('Idempotency-Key')).toBeTruthy();
  req.flush({message:'此服務人員還有 1 個未來時段已有預約或待確認的申請，請先改期或取消後再移除'},{status:409,statusText:'Conflict'});await done;
  expect(page.error()).toContain('1 個未來時段');expect(page.unknown()).toBe(false);
 });
 it('090: reads and saves the member change hours, and marks a 改期申請 with its original time',async()=>{
  const fixture=TestBed.createComponent(ServiceSchedulePage),c=fixture.componentInstance;fixture.detectChanges();
  http.expectOne(base+'/booking/capabilities').flush({enabled:true,requestsEnabled:true});await Promise.resolve();
  http.expectOne(base+'/booking').flush({resources:[],slots:[],rules:[],qualifications:[]});await Promise.resolve();
  http.expectOne(base+'/admin/services').flush({items:[]});await Promise.resolve();
  http.expectOne(base+'/booking/orders').flush({items:[]});await Promise.resolve();
  http.expectOne(base+'/booking/requests').flush({items:[{id:'4',order_id:'16',order_no:'261230ABCDEF',status:'pending',starts_at:'2099-01-03T02:00:00.000Z',ends_at:'2099-01-03T03:00:00.000Z',expires_at:'2099-01-02T02:00:00.000Z',reschedule_from:'2099-01-02T02:00:00.000Z'}]});await Promise.resolve();
  http.expectOne(base+'/booking/member-change-settings').flush({available:true,hours:24,version:'1'});
  await fixture.whenStable();fixture.detectChanges();
  const el=fixture.nativeElement as HTMLElement;
  expect(el.querySelector('.reschedule-tag')!.textContent).toBe('改期');expect(el.textContent).toContain('原預約 ');
  expect(c.changeHoursDraft).toBe(24);
  c.tab.set('setup');fixture.detectChanges();expect(el.querySelector('.member-change h2')!.textContent).toBe('會員線上改期與取消');
  c.changeHoursDraft=200;await c.saveChangeHours();expect(c.error()).toBe('請輸入 0 到 168 之間的整數小時');http.expectNone(base+'/booking/member-change-settings');
  c.changeHoursDraft=12;const saving=c.saveChangeHours();const put=http.expectOne(base+'/booking/member-change-settings');
  expect(put.request.method).toBe('PUT');expect(put.request.body).toEqual({hours:12,expectedVersion:'1'});
  put.flush({available:true,hours:12,version:'2'});await saving;expect(c.changeSettings()!.hours).toBe(12);expect(c.notice()).toContain('已儲存');
 });
});
