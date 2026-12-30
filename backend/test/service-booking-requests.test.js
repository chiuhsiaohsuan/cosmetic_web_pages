'use strict';
// Offline SQL double, not MySQL. No db.js, pool, listener or credentials.
const test=require('node:test'),assert=require('node:assert/strict'),R=require('../services/service-booking-requests'),P=require('../services/commerce-policy');
const now=new Date('2026-11-12T01:00:00.000Z'),member={id:1000,role:'member'},other={id:2000,role:'member'},admin={id:9,role:'admin'};
function fixture(){const s={requests:[],apps:[],notices:[],audit:[],calls:[],last:500,refunding:0,paid:true,entitlements:new Map([['30','available'],['31','available']]),slot:{id:'2',resource_id:'1',starts_at:'2026-11-14T01:00:00.000Z',ends_at:'2026-11-14T02:00:00.000Z',capacity:1,status:'open',version:'1'}};
 const c={async query(sql,a=[]){assert.equal((sql.match(/\?/g)||[]).length,a.length,sql);s.calls.push(sql);
  const qualifications=require('./qualification-metadata.cjs')(sql);if(qualifications)return qualifications;
  if(sql.startsWith('SELECT is_active FROM service_resource_qualifications'))return [[{is_active:s.qualificationActive??1}]];
  if(sql.includes('FROM information_schema.COLUMNS')){const columns=sql.includes("TABLE_NAME='service_booking_requests'")?{service_booking_requests:['id','order_id','user_id','slot_id','starts_at','ends_at','status','expires_at','created_at','updated_at','version','expected_appointment_version','appointment_id','active_order_id','decision_reason']}:{service_schedule_rules:['product_id','duration_minutes','buffer_before_minutes','buffer_after_minutes','version'],service_schedule_resources:['id','name'],service_schedule_slots:['id','resource_id','starts_at','ends_at','capacity','status','version'],service_appointments:['slot_id']};return [Object.entries(columns).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];}
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [sql.includes('chk_booking_request_time')?[{CONSTRAINT_NAME:'chk_booking_request_time',ENFORCED:'YES'},{CONSTRAINT_NAME:'chk_booking_request_approved',ENFORCED:'YES'}]:[{ENFORCED:'YES'}]];
  if(sql.includes('FROM information_schema.STATISTICS'))return [[{COLUMN_NAME:'active_order_id',NON_UNIQUE:0}]];
  if(sql.includes("TABLE_NAME='service_schedule_rules'"))return [[{COLUMN_NAME:'product_id',REFERENCED_TABLE_NAME:'products',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.includes('FROM information_schema.KEY_COLUMN_USAGE'))return [[{TABLE_NAME:'service_schedule_slots',COLUMN_NAME:'resource_id',REFERENCED_TABLE_NAME:'service_schedule_resources',REFERENCED_COLUMN_NAME:'id'},{TABLE_NAME:'service_appointments',COLUMN_NAME:'slot_id',REFERENCED_TABLE_NAME:'service_schedule_slots',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.startsWith('SELECT * FROM orders'))return [[{id:a[0],user_id:a[0]==='31'?2000:1000,payment_status:s.paid?'已付款':'未付款',order_status:'已成立'}]];
  if(sql.includes('FROM commerce_order_terms t'))return [[{policy_version:P.VERSION,kind:'service',refund_state:'none'}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM commerce_refunds'))return [[{n:s.refunding}]];
  if(sql.startsWith('SELECT status,product_id'))return [[{status:s.entitlements.get(String(a[0])),product_id:'11'}]];
  if(sql.startsWith('SELECT CAST(version AS CHAR) AS version,status'))return [s.apps.filter(r=>r.order_id===String(a[0]))];
  if(sql.startsWith('SELECT slot_id FROM service_appointments'))return [s.apps.filter(r=>r.order_id===String(a[0])).map(r=>({slot_id:r.slot_id}))];
  if(sql.includes('FROM service_appointments a WHERE order_id='))return [s.apps.filter(r=>r.order_id===String(a[0])).map(r=>({...r}))];
  if(sql.startsWith('SELECT order_id,user_id FROM service_booking_requests'))return [s.requests.filter(r=>r.id===a[0]).map(({order_id,user_id})=>({order_id,user_id}))];
  if(sql.includes('FROM service_booking_requests r WHERE order_id='))return [s.requests.filter(r=>r.order_id===a[0]&&r.status==='pending').map(r=>({...r}))];
  if(sql.includes('FROM service_booking_requests r WHERE id='))return [s.requests.filter(r=>r.id===a[0]).map(r=>({...r}))];
  if(sql.includes('FROM service_schedule_slots s WHERE'))return [[{...s.slot}]];
  if(sql.startsWith('SELECT id FROM service_schedule_resources'))return [[{id:a[0]}]];
  if(sql.startsWith('SELECT duration_minutes'))return [[{duration_minutes:60,buffer_before_minutes:0,buffer_after_minutes:0}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM service_appointments'))return [[{n:s.apps.filter(r=>r.status==='scheduled'&&r.id!==a[0]&&r.slot_id===a[2]).length}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM service_booking_requests'))return [[{n:s.requests.filter(r=>r.slot_id===a[0]&&r.status==='pending'&&Date.parse(P.fromSql(r.expires_at))>Date.parse(P.fromSql(a[1]))&&r.id!==a[2]).length}]];
  if(sql.startsWith('INSERT INTO service_booking_requests')){const id=String(++s.last);s.requests.push({id,order_id:a[0],user_id:a[1],slot_id:a[2],starts_at:a[3],ends_at:a[4],expected_appointment_version:a[5],expires_at:a[6],created_at:a[7],updated_at:a[8],status:'pending',version:'1',appointment_id:null});return [{insertId:id}];}
  if(sql.includes('LAST_INSERT_ID()'))return [[{id:String(s.last)}]];
  if(sql.startsWith("UPDATE service_booking_requests SET status='expired'")){const r=s.requests.find(x=>x.id===a[1]);r.status='expired';r.version=String(BigInt(r.version)+1n);return [{}];}
  if(sql.startsWith('UPDATE service_booking_requests SET status=')){const r=s.requests.find(x=>x.id===a[4]);Object.assign(r,{status:a[0],decision_reason:a[1],appointment_id:a[2],updated_at:a[3],version:String(BigInt(r.version)+1n)});return [{}];}
  if(sql.startsWith('INSERT INTO service_appointments')){const id=String(++s.last);s.apps.push({id,order_id:a[0],user_id:a[1],starts_at:a[2],ends_at:a[3],slot_id:a[6],status:'scheduled',version:'1'});return [{insertId:id}];}
  if(sql.startsWith('UPDATE service_entitlements')){s.entitlements.set(String(a[1]),a[0]);return [{}];}
  if(sql.startsWith('INSERT INTO commerce_notifications')){s.notices.push({kind:a[2],event:a[1],appointmentId:a[5]});return [{}];}
  if(sql.startsWith('INSERT INTO member_notifications'))return [{}];
  if(sql.startsWith('INSERT INTO commerce_admin_audit')){s.audit.push({action:a[2]});return [{}];}
  // 會員線上改期 / 取消 (090).
  if(sql.startsWith('SELECT id FROM service_booking_requests WHERE order_id=? AND status=\'pending\''))return [s.requests.filter(r=>r.order_id===String(a[0])&&r.status==='pending').map(r=>({id:r.id}))];
  if(sql.startsWith('SELECT CAST(MAX(id) AS CHAR) AS id FROM service_booking_requests')){const ids=s.requests.filter(r=>r.order_id===String(a[0])&&r.status==='approved').map(r=>Number(r.id));return [[{id:ids.length?String(Math.max(...ids)):null}]];}
  if(sql.startsWith('UPDATE service_booking_requests SET ended=?')){const r=s.requests.find(x=>x.id===a[1]);if(r&&!r.ended)r.ended=a[0];return [{}];}
  if(sql.startsWith('SELECT member_change_hours')){if(s.no090)throw Object.assign(Error('no table'),{code:'ER_NO_SUCH_TABLE'});return [[{hours:s.hours??24,version:'1'}]];}
  if(sql.startsWith('SELECT CAST(id AS CHAR) AS id,CAST(version AS CHAR) AS version,status,DATE_FORMAT(starts_at'))return [s.apps.filter(r=>r.order_id===String(a[0])).map(r=>({...r}))];
  if(sql.startsWith("UPDATE service_booking_requests SET version=version+1,status='cancelled'")){for(const r of s.requests)if(r.order_id===String(a[1])&&r.status==='pending'){r.status='cancelled';r.version=String(BigInt(r.version)+1n);}return [{}];}
  if(sql.startsWith('UPDATE service_appointments SET starts_at=?')){const r=s.apps.find(x=>x.id===a[a.length-1]);Object.assign(r,{starts_at:a[0],ends_at:a[1],status:a[2],slot_id:a[4],version:String(BigInt(r.version)+1n)});return [{}];}
  throw Error('Unexpected booking SQL: '+sql);
 }};return {s,c};}
test('hold expires at 24 hours or earlier slot start, and expires exactly at the boundary',()=>{
 assert.equal(R.expiry(now,'2026-11-14T01:00:00.000Z').toISOString(),'2026-11-13T01:00:00.000Z');assert.equal(R.expiry(now,'2026-11-12T03:00:00.000Z').toISOString(),'2026-11-12T03:00:00.000Z');
 assert.equal(R.effectiveStatus({status:'pending',expires_at:now.toISOString()},now),'expired');assert.throws(()=>R.expiry(now,now.toISOString()),{code:'SLOT_STARTED'});
});
test('paid owner can submit; a pending request occupies capacity, rejection releases it',async()=>{
 const {c,s}=fixture(),first=await R.submit(c,member,{orderId:'30',slotId:'2'},now);assert.equal(first.status,'pending');assert.equal(s.apps.length,0);
 await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2'},now),{code:'BOOKING_ALREADY_PENDING'});
 await assert.rejects(R.submit(c,other,{orderId:'31',slotId:'2'},now),{code:'SLOT_FULL'});
 await R.decide(c,admin,first.id,{expectedVersion:'1',approved:false,reason:'時段需調整'},now);
 assert.equal(s.requests[0].status,'rejected');assert.equal((await R.submit(c,other,{orderId:'31',slotId:'2'},now)).status,'pending');
});
test('approval consumes its own hold, reuses actual appointment service and emits existing reminders (SQL double)',async()=>{
 const {c,s}=fixture(),r=await R.submit(c,member,{orderId:'30',slotId:'2'},now);
 const result=await R.decide(c,admin,r.id,{expectedVersion:'1',approved:true},now);assert.equal(result.status,'approved');assert.equal(s.apps.length,1);assert.equal(s.requests[0].appointment_id,s.apps[0].id);assert.equal(s.entitlements.get('30'),'booked');assert.equal(s.notices.filter(n=>n.kind==='appointment_reminder').length,2);
 await assert.rejects(R.decide(c,admin,r.id,{expectedVersion:'2',approved:true},now),{code:'BOOKING_REQUEST_DECIDED'});assert.equal(s.apps.length,1);
});
test('expired hold frees capacity without worker and can never become an appointment',async()=>{
 const {c,s}=fixture(),r=await R.submit(c,member,{orderId:'30',slotId:'2'},now),later=new Date('2026-11-13T01:00:00.000Z');
 const second=await R.submit(c,other,{orderId:'31',slotId:'2'},later);assert.equal(second.status,'pending');
 assert.equal((await R.decide(c,admin,r.id,{expectedVersion:'1',approved:true},later)).status,'expired');assert.equal(s.apps.length,0);
});
test('wrong owner, unpaid/refunding orders, stale versions and cross-member cancellation fail',async()=>{
 const {c,s}=fixture();await assert.rejects(R.submit(c,other,{orderId:'30',slotId:'2'},now),{code:'ORDER_NOT_FOUND'});
 s.paid=false;await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2'},now),{code:'BOOKING_NOT_ALLOWED'});s.paid=true;s.refunding=1;await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2'},now),{code:'BOOKING_NOT_ALLOWED'});s.refunding=0;
 const r=await R.submit(c,member,{orderId:'30',slotId:'2'},now);await assert.rejects(R.decide(c,other,r.id,{expectedVersion:'1'},now,{cancel:true}),{code:'BOOKING_REQUEST_NOT_FOUND'});
 await assert.rejects(R.decide(c,admin,r.id,{expectedVersion:'0',approved:true},now),{code:'BOOKING_REQUEST_CONFLICT'});
 assert.equal((await R.decide(c,member,r.id,{expectedVersion:'1'},now,{cancel:true})).status,'cancelled');assert.equal(s.apps.length,0);
});
test('approval notification failure rolls back appointment, entitlement and request together through the real transaction wrapper (SQL double)',async()=>{
 const {c,s}=fixture(),r=await R.submit(c,member,{orderId:'30',slotId:'2'},now),Store=require('../services/commerce-store'),original=c.query;let backup,rolledBack=0;
 c.query=async(sql,a=[])=>{
  if(sql.startsWith('SET TRANSACTION'))return [[]];
  if(sql.includes('FROM information_schema.COLUMNS')&&sql.includes("'commerce_order_terms'"))return [Object.entries(Store.CONTRACT).flatMap(([TABLE_NAME,columns])=>columns.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...Store.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [['UPDATE','DELETE'].map(EVENT_MANIPULATION=>({TRIGGER_NAME:'commerce_audit_no_'+EVENT_MANIPULATION.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY}))];
  if(sql.startsWith('INSERT INTO commerce_notifications')&&a[2]==='appointment_confirmed')throw Error('synthetic appointment notice failure');
  return original(sql,a);
 };
 c.beginTransaction=async()=>{backup=structuredClone(s);};c.commit=async()=>{};c.rollback=async()=>{for(const key of Object.keys(s))s[key]=backup[key];rolledBack++;};c.release=()=>{};
 await assert.rejects(Store.transaction({getConnection:async()=>c},conn=>R.decide(conn,admin,r.id,{expectedVersion:'1',approved:true},now)),/synthetic appointment notice failure/);
 assert.equal(rolledBack,1);assert.equal(s.apps.length,0);assert.equal(s.requests[0].status,'pending');assert.equal(s.requests[0].version,'1');assert.equal(s.entitlements.get('30'),'available');assert.equal(s.notices.length,1);
});
test('waiting for resources past the hold deadline expires the request and never creates an appointment',async()=>{
 const {c,s}=fixture(),r=await R.submit(c,member,{orderId:'30',slotId:'2'},now);
 const result=await R.decide(c,admin,r.id,{expectedVersion:'1',approved:true},now,{clock:()=>new Date('2026-11-13T01:00:00.000Z')});
 assert.equal(result.status,'expired');assert.equal(s.apps.length,0);assert.equal(s.requests[0].status,'expired');
});
test('submission that waits until the resource starts fails without creating a hold',async()=>{
 const {c,s}=fixture();await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2'},now,{clock:()=>new Date(s.slot.starts_at)}),{code:'SLOT_STARTED'});assert.equal(s.requests.length,0);
});
test('old and new appointment resources are collected before numeric ordered locking',async()=>{
 const {c,s}=fixture(),original=c.query,locks=[];s.slot.resource_id='10';s.apps.push({id:'400',order_id:'30',slot_id:'99',status:'cancelled',version:'2'});
 c.query=async(sql,a=[])=>{if(sql.includes('FROM service_schedule_slots s WHERE')&&a[0]==='99')return [[{...s.slot,id:'99',resource_id:'2'}]];if(sql.startsWith('SELECT id FROM service_schedule_resources'))locks.push(a[0]);return original(sql,a);};
 const r=await R.submit(c,member,{orderId:'30',slotId:'2'},now);locks.length=0;await R.decide(c,admin,r.id,{expectedVersion:'1',approved:false,reason:'Synthetic'},now);assert.deepEqual(locks,['2','10']);
});
test('unqualified resources disappear from choices and cannot accept a forged request or approval',async()=>{
 const {c,s}=fixture();s.qualificationActive=0;assert.equal((await R.choices(c,member,'30',now)).items.length,0);
 await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2'},now),{code:'RESOURCE_NOT_QUALIFIED'});assert.equal(s.requests.length,0);
 s.qualificationActive=1;const r=await R.submit(c,member,{orderId:'30',slotId:'2'},now);s.qualificationActive=0;
 await assert.rejects(R.decide(c,admin,r.id,{expectedVersion:'1',approved:true},now),{code:'RESOURCE_NOT_QUALIFIED'});assert.equal(s.apps.length,0);assert.equal(s.requests[0].status,'pending');
 assert.equal((await R.decide(c,member,r.id,{expectedVersion:'1'},now,{cancel:true})).status,'cancelled');
});

// ---------- 會員線上改期 / 取消 (090) ----------
const M=require('../services/service-booking-member-changes');
async function booked(){const fx=fixture(),r=await R.submit(fx.c,member,{orderId:'30',slotId:'2'},now);await R.decide(fx.c,admin,r.id,{expectedVersion:'1',approved:true},now);return fx;}
const later=(s)=>{s.slot={...s.slot,id:'3',starts_at:'2026-11-15T01:00:00.000Z',ends_at:'2026-11-15T02:00:00.000Z'};};
test('090: a member asks to move a confirmed appointment; it stays until the 後台 approves, then moves',async()=>{
 const {c,s}=await booked();assert.equal(s.apps[0].status,'scheduled');
 await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2'},now),{code:'BOOKING_NOT_ALLOWED'});
 await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'2',reschedule:true},now),{code:'BOOKING_SAME_SLOT'});
 later(s);const r=await R.submit(c,member,{orderId:'30',slotId:'3',reschedule:true},now);assert.equal(r.status,'pending');
 assert.equal(s.apps[0].status,'scheduled');assert.equal(P.fromSql(s.apps[0].starts_at),'2026-11-14T01:00:00.000Z');
 const d=await R.decide(c,admin,r.id,{expectedVersion:'1',approved:true},now);assert.equal(d.status,'approved');
 assert.equal(s.apps.length,1);assert.equal(P.fromSql(s.apps[0].starts_at),'2026-11-15T01:00:00.000Z');assert.equal(s.requests[0].ended,'moved');assert.equal(s.requests[1].ended,undefined);assert.equal(s.requests[1].status,'approved');assert.equal(s.apps[0].slot_id,'3');assert.equal(s.entitlements.get('30'),'booked');
});
test('090: no 改期 inside the hours, when switched off, before 090, or without a confirmed appointment',async()=>{
 const {c,s}=await booked();later(s);const close=new Date('2026-11-13T02:00:00.000Z');
 await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'3',reschedule:true},close),{code:'APPOINTMENT_CHANGE_CLOSED',message:/24 小時/});
 s.hours=0;await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'3',reschedule:true},now),{code:'APPOINTMENT_CHANGE_CLOSED'});
 s.hours=undefined;s.no090=true;await assert.rejects(R.submit(c,member,{orderId:'30',slotId:'3',reschedule:true},now),{code:'APPOINTMENT_CHANGE_CLOSED'});
 const fresh=fixture();await assert.rejects(R.submit(fresh.c,member,{orderId:'30',slotId:'2',reschedule:true},now),{code:'APPOINTMENT_NOT_SCHEDULED'});
});
test('090: a member cancels a confirmed appointment; the session can be booked again and a waiting 改期申請 is withdrawn',async()=>{
 const {c,s}=await booked();later(s);await R.submit(c,member,{orderId:'30',slotId:'3',reschedule:true},now);
 await assert.rejects(M.memberCancel(c,other,'30',{expectedVersion:'1'},now),{code:'ORDER_NOT_FOUND'});
 await assert.rejects(M.memberCancel(c,member,'30',{expectedVersion:'9'},now),{code:'APPOINTMENT_VERSION_CONFLICT'});
 await assert.rejects(M.memberCancel(c,member,'30',{expectedVersion:'1'},new Date('2026-11-13T12:00:00.000Z')),{code:'APPOINTMENT_CHANGE_CLOSED'});
 const out=await M.memberCancel(c,member,'30',{expectedVersion:'1'},now);assert.equal(out.status,'cancelled');assert.equal(out.startsAt,'2026-11-14T01:00:00.000Z');
 assert.equal(s.apps[0].status,'cancelled');assert.equal(s.entitlements.get('30'),'available');assert.equal(s.requests[0].ended,'cancelled');assert.ok(s.requests.every(r=>r.status!=='pending'));
 assert.ok(s.notices.some(n=>n.kind==='appointment_cancelled'));assert.ok(s.audit.some(x=>x.action==='member_cancel_appointment'));
 await assert.rejects(M.memberCancel(c,member,'30',{expectedVersion:'2'},now),{code:'APPOINTMENT_NOT_SCHEDULED'});
 // Only through memberCancel: a member can never move an appointment with the 後台 call.
 await assert.rejects(require('../services/commerce-services').appointment(c,member,'30',{expectedVersion:'2',cancel:true},now,{slotsEnabled:true,holdsEnabled:true}),{code:'ADMIN_REQUIRED'});
 await assert.rejects(require('../services/commerce-services').appointment(c,member,'30',{expectedVersion:'2',cancel:false,slotId:'3'},now,{slotsEnabled:true,holdsEnabled:true,byMember:true}),{code:'ADMIN_REQUIRED'});
});
test('090: settings, the change window, the member notice and the 後台 e-mail',async()=>{
 const {c,s}=fixture();const upd=[];const q=c.query;c.query=async(sql,a)=>{if(sql.startsWith('UPDATE service_booking_settings')){upd.push(a);s.hours=a[0];return [{}];}return q(sql,a);};
 assert.deepEqual(await M.settings(c),{available:true,hours:24,version:'1'});
 await assert.rejects(M.saveSettings(c,member,{hours:12,expectedVersion:'1'}),{code:'ADMIN_REQUIRED'});
 for(const hours of [-1,169,1.5,null,'12'])await assert.rejects(M.saveSettings(c,admin,{hours,expectedVersion:'1'}),{code:'BOOKING_CHANGE_HOURS_INVALID'});
 await assert.rejects(M.saveSettings(c,admin,{hours:12,expectedVersion:'0'}),{code:'BOOKING_SETTINGS_CONFLICT'});
 assert.equal((await M.saveSettings(c,admin,{hours:0,expectedVersion:'1'})).hours,0);assert.equal(upd[0][0],0);
 s.no090=true;assert.deepEqual(await M.settings(c),{available:false,hours:0,version:null});await assert.rejects(M.saveSettings(c,admin,{hours:1,expectedVersion:'1'}),{code:'BOOKING_SETTINGS_SCHEMA_MISSING'});
 const at=new Date('2026-11-14T01:00:00.000Z');
 assert.equal(M.open(24,at,new Date('2026-11-13T01:00:00.000Z')),true);assert.equal(M.open(24,at,new Date('2026-11-13T01:00:00.001Z')),false);assert.equal(M.open(0,at,now),false);
 assert.match(require('../services/commerce-notifications').notificationText('appointment_cancelled',{byMember:true}),/若需要重新預約，請至會員中心「我的療程」選擇時段/);
 assert.match(require('../services/commerce-notifications').notificationText('appointment_cancelled',{}),/LINE/);
 const mail=M.cancelMail({memberNo:'CY260006',productName:'水光',startsAt:'2026-11-14T01:00:00.000Z',orderNo:'261114ABCDEF'});
 assert.equal(mail.subject,'【網站通知】會員取消了療程預約');assert.match(mail.text,/原預約時間：2026\/11\/14 09:00（台灣時間）/);
});
