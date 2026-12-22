'use strict';
// SQL doubles only. These tests never load db.js or connect to MySQL.
const test=require('node:test'),assert=require('node:assert/strict'),B=require('../services/service-schedule');
const admin={id:9,role:'admin'},now=new Date('2026-11-12T00:00:00.000Z');
const body={resourceId:'1',startsAt:'2026-11-13T01:00:00.000Z',endsAt:'2026-11-13T02:00:00.000Z',capacity:1};
function fixture(){const state={calls:[],occupied:0,overlap:false,slot:{id:'2',resource_id:'1',starts_at:body.startsAt,ends_at:body.endsAt,capacity:1,status:'open',version:'1'},check:'YES'};
 const c={async query(sql,a=[]){assert.equal((sql.match(/\?/g)||[]).length,a.length,sql);state.calls.push({sql,a});
  const qualifications=require('./qualification-metadata.cjs')(sql);if(qualifications)return qualifications;
  if(sql.startsWith('SELECT is_active FROM service_resource_qualifications'))return [[{is_active:1}]];
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries({service_schedule_rules:['product_id','duration_minutes','buffer_before_minutes','buffer_after_minutes','version'],service_schedule_resources:['id','name',...(state.removable?['removed_at']:[])],service_schedule_slots:['id','resource_id','starts_at','ends_at','capacity','status','version'],service_appointments:['slot_id']}).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [[{CONSTRAINT_NAME:'chk_service_slot_values',ENFORCED:state.check}]];
  if(sql.includes("TABLE_NAME='service_schedule_rules'"))return [[{COLUMN_NAME:'product_id',REFERENCED_TABLE_NAME:'products',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.includes('FROM information_schema.KEY_COLUMN_USAGE'))return [[{TABLE_NAME:'service_schedule_slots',COLUMN_NAME:'resource_id',REFERENCED_TABLE_NAME:'service_schedule_resources',REFERENCED_COLUMN_NAME:'id'},{TABLE_NAME:'service_appointments',COLUMN_NAME:'slot_id',REFERENCED_TABLE_NAME:'service_schedule_slots',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.startsWith('SELECT duration_minutes'))return [[{duration_minutes:60,buffer_before_minutes:0,buffer_after_minutes:0}]];
  if(sql.startsWith('SELECT p.id FROM products'))return [[{id:a[0]}]];
  if(sql.startsWith('SELECT CAST(version AS CHAR) AS version FROM service_schedule_rules'))return [state.ruleVersion?[{version:state.ruleVersion}]:[]];
  if(sql.startsWith('INSERT INTO service_schedule_rules')){state.ruleVersion='1';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE service_schedule_rules')){state.ruleVersion=String(BigInt(state.ruleVersion)+1n);return [{affectedRows:1}];}
  if(sql.startsWith('SELECT id FROM service_schedule_resources'))return [[{id:a[0]}]];
  if(sql.startsWith('SELECT removed_at FROM service_schedule_resources'))return [[{removed_at:state.removedAt||null}]];
  if(sql.startsWith('SELECT CAST(id AS CHAR) AS id,removed_at FROM service_schedule_resources WHERE name=?'))return [state.sameName?[state.sameName]:[]];
  if(sql.startsWith('UPDATE service_schedule_resources SET removed_at=NULL')){state.restored=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE service_schedule_resources SET removed_at=?')){state.removedAt=a[0];return [{affectedRows:1}];}
  if(sql.startsWith("UPDATE service_schedule_slots SET status='closed'")){state.closedFor=a;return [{affectedRows:3}];}
  if(sql.startsWith('UPDATE service_resource_qualifications SET is_active=0')){state.qualificationsOff=a[0];return [{affectedRows:2}];}
  if(sql.includes('FROM service_schedule_slots s WHERE'))return [[{...state.slot}]];
  if(sql.startsWith('SELECT id FROM service_schedule_slots'))return [state.overlap?[{id:2}]:[]];
  if(sql.startsWith('SELECT COUNT(*)')){assert.ok(sql.includes("status='scheduled'"));assert.ok(sql.includes('slot_id IS NULL AND starts_at<? AND ends_at>?'));return [[{n:state.occupied}]];}
  if(sql.startsWith('INSERT INTO service_schedule_slots'))return [{insertId:3}];
  if(sql.startsWith('INSERT INTO service_schedule_resources'))return [{insertId:1}];
  if(sql.startsWith('INSERT INTO commerce_admin_audit'))return [{}];
  if(sql.startsWith('UPDATE service_schedule_slots')){state.slot.status=a[0];state.slot.capacity=a[1];state.slot.version=String(BigInt(state.slot.version)+1n);return [{affectedRows:1}];}
  throw Error('Unexpected offline SQL: '+sql);
 }};return {state,c};}
test('admin and strict future UTC intervals are mandatory',async()=>{
 const {c,state}=fixture();await assert.rejects(B.createSlot(c,{role:'member'},body,now),{code:'ADMIN_REQUIRED'});assert.equal(state.calls.length,0);
 for(const capacity of [0,21,1.5,'1'])assert.throws(()=>B.capacity(capacity));
 for(const dates of [{startsAt:'2026-11-13T09:00',endsAt:body.endsAt},{startsAt:body.startsAt,endsAt:body.startsAt},{startsAt:now.toISOString(),endsAt:body.endsAt}])assert.throws(()=>B.interval(dates,now));
});
test('create uses resource locking before overlap check and audits the result',async()=>{
 const {c,state}=fixture();assert.equal((await B.createSlot(c,admin,body,now)).id,'3');
 const lock=state.calls.findIndex(x=>x.sql.includes('FOR UPDATE')),overlap=state.calls.findIndex(x=>x.sql.startsWith('SELECT id FROM service_schedule_slots'));assert.ok(lock>=0&&lock<overlap);assert.ok(state.calls.some(x=>x.sql.startsWith('INSERT INTO commerce_admin_audit')));
 state.overlap=true;await assert.rejects(B.createSlot(c,admin,body,now),{code:'SLOT_OVERLAP'});
});
test('version conflicts, reserved capacity and disabled CHECK fail closed',async()=>{
 const {c,state}=fixture();await assert.rejects(B.changeSlot(c,admin,'2',{expectedVersion:'0',capacity:1,status:'closed'}),{code:'SLOT_VERSION_CONFLICT'});
 state.occupied=2;await assert.rejects(B.changeSlot(c,admin,'2',{expectedVersion:'1',capacity:1,status:'closed'}),{code:'SLOT_CAPACITY_RESERVED'});
 await B.changeSlot(c,admin,'2',{expectedVersion:'1',capacity:2,status:'closed'});assert.equal(state.slot.status,'closed');assert.equal(state.slot.version,'2');
 state.check='NO';await assert.rejects(B.schema(c),{code:'SCHEDULE_SCHEMA_NOT_READY'});
});
test('reservation rejects full/closed/mismatched slots and excludes itself on reschedule',async()=>{
 const {c,state}=fixture(),args={now,productId:'11',body:{slotId:'2'},start:new Date(body.startsAt),end:new Date(body.endsAt),old:null,cancel:false};
 assert.equal(await B.reserve(c,args),'2');state.occupied=1;await assert.rejects(B.reserve(c,args),{code:'SLOT_FULL'});
 state.occupied=0;state.slot.status='closed';await assert.rejects(B.reserve(c,args),{code:'SLOT_NOT_AVAILABLE'});state.slot.status='open';
 await assert.rejects(B.reserve(c,{...args,end:new Date('2026-11-13T03:00:00.000Z')}),{code:'SLOT_NOT_AVAILABLE'});
 await B.reserve(c,{...args,old:{id:'100',slot_id:'2'}});assert.equal(state.calls.filter(x=>x.sql.startsWith('SELECT COUNT(*)')).at(-1).a[0],'100');
 assert.equal(await B.reserve(c,{old:{id:'100',slot_id:'2'},body:{},cancel:true}),'2');
});
test('two simulated transactions share resource mutex; only one capacity-one reservation succeeds (SQL double)',async()=>{
 const {c,state}=fixture();let tail=Promise.resolve();
 function connection(){let release;return {async query(sql,args){if(sql.startsWith('SELECT id FROM service_schedule_resources')){const previous=tail;tail=new Promise(r=>release=r);await previous;}return c.query(sql,args);},commit(){state.occupied++;release();},rollback(){release?.();}};}
 const args={now,productId:'11',body:{slotId:'2'},start:new Date(body.startsAt),end:new Date(body.endsAt),old:null,cancel:false};
 const a=connection(),b=connection();const first=B.reserve(a,args).then(()=>a.commit());const second=B.reserve(b,args).then(()=>b.commit(),e=>{b.rollback();throw e;});
 await first;await assert.rejects(second,{code:'SLOT_FULL'});assert.equal(state.occupied,1);
});
test('weekly preview is read-only; matching apply checks every candidate before bounded inserts',async()=>{
 const {c,state}=fixture(),weekly={resourceId:'1',fromDate:'2026-11-16',toDate:'2026-11-16',weekdays:[1],opensAt:'09:00',closesAt:'12:00',slotMinutes:90,capacity:1,excludeDates:[]};
 const preview=await B.weekly(c,admin,weekly,now);assert.equal(preview.count,2);assert.equal(state.calls.filter(x=>/^(INSERT|UPDATE|DELETE)/.test(x.sql)).length,0);
 await assert.rejects(B.weekly(c,admin,weekly,now,true),{code:'WEEKLY_PREVIEW_REQUIRED'});
 await B.weekly(c,admin,{...weekly,previewHash:preview.previewHash},now,true);assert.equal(state.calls.filter(x=>x.sql.startsWith('INSERT INTO service_schedule_slots')).length,2);
 const checks=state.calls.map((x,i)=>x.sql.startsWith('SELECT id FROM service_schedule_slots')?i:-1),insert=state.calls.findIndex(x=>x.sql.startsWith('INSERT INTO service_schedule_slots'));assert.ok(Math.max(...checks)<insert);
 const before=state.calls.filter(x=>x.sql.startsWith('INSERT INTO service_schedule_slots')).length;state.overlap=true;await assert.rejects(B.weekly(c,admin,{...weekly,previewHash:preview.previewHash},now,true),{code:'SLOT_OVERLAP'});assert.equal(state.calls.filter(x=>x.sql.startsWith('INSERT INTO service_schedule_slots')).length,before);
});
test('unconfigured service duration fails closed instead of treating the whole slot as a treatment',async()=>{
 const {c}=fixture(),original=c.query;c.query=async(sql,a)=>sql.startsWith('SELECT duration_minutes')?[[]]:original(sql,a);
 await assert.rejects(B.reserve(c,{now,productId:'11',old:null,body:{slotId:'2'},start:new Date(body.startsAt),end:new Date(body.endsAt),cancel:false}),{code:'SERVICE_DURATION_REQUIRED'});
});
test('duration settings lock the actual service product, audit changes and reject stale edits',async()=>{
 const {c,state}=fixture(),input={productId:'11',durationMinutes:60,bufferBeforeMinutes:15,bufferAfterMinutes:15,expectedVersion:null};
 await B.saveRule(c,admin,input);assert.equal(state.ruleVersion,'1');
 const lock=state.calls.find(x=>x.sql.startsWith('SELECT p.id FROM products'));assert.ok(lock.sql.includes("f.product_kind='service' FOR UPDATE"));
 await assert.rejects(B.saveRule(c,admin,input),{code:'SERVICE_RULE_CONFLICT'});
 await B.saveRule(c,admin,{...input,expectedVersion:'1',durationMinutes:75});assert.equal(state.ruleVersion,'2');
 const update=state.calls.find(x=>x.sql.startsWith('UPDATE service_schedule_rules'));assert.deepEqual(update.a,[75,15,15,'11']);
 assert.equal(state.calls.filter(x=>x.sql.startsWith('INSERT INTO commerce_admin_audit')).length,2);
});
test('manual scheduling rechecks time after resource locking instead of booking an already-started slot',async()=>{
 const {c,state}=fixture();await assert.rejects(B.reserve(c,{now,clock:()=>new Date(body.startsAt),productId:'11',body:{slotId:'2'},start:new Date(body.startsAt),end:new Date(body.endsAt),cancel:false}),{code:'SLOT_STARTED'});assert.equal(state.calls.filter(x=>/^(INSERT|UPDATE|DELETE)/.test(x.sql)).length,0);
});
test('移除服務人員: refused before 079 and while a future slot is booked; otherwise closes future slots, switches off 可承接療程 and keeps the row',async()=>{
 const {c,state}=fixture();
 await assert.rejects(B.removeResource(c,{role:'member'},'1',{now}),{code:'ADMIN_REQUIRED'});
 await assert.rejects(B.removeResource(c,admin,'1',{now}),{code:'RESOURCE_REMOVAL_NOT_READY',status:409});
 state.removable=true;state.occupied=1;
 await assert.rejects(B.removeResource(c,admin,'1',{now}),e=>e.code==='RESOURCE_HAS_BOOKINGS'&&e.status===409&&/1 個未來時段/.test(e.message));
 assert.equal(state.removedAt,undefined);assert.equal(state.closedFor,undefined);
 state.occupied=0;
 assert.deepEqual(await B.removeResource(c,admin,'1',{now}),{id:'1',closedSlots:3});
 assert.equal(state.closedFor[0],'1');assert.equal(state.qualificationsOff,'1');assert.ok(state.removedAt);
 assert.ok(state.calls.some(x=>x.sql.startsWith('INSERT INTO commerce_admin_audit')&&x.a.some(v=>String(v).includes('remove_booking_resource'))));
 await assert.rejects(B.removeResource(c,admin,'1',{now}),{code:'RESOURCE_REMOVED'});
});
test('a removed 服務人員 gets no new slots; adding the same name again restores them, an active duplicate is refused',async()=>{
 const {c,state}=fixture();state.removable=true;state.removedAt='2026-11-11 00:00:00.000';
 await assert.rejects(B.createSlot(c,admin,body,now),{code:'RESOURCE_REMOVED'});
 await assert.rejects(B.changeSlot(c,admin,'2',{expectedVersion:'1',capacity:1,status:'open'}),{code:'RESOURCE_REMOVED'});
 await B.changeSlot(c,admin,'2',{expectedVersion:'1',capacity:1,status:'closed'});
 state.sameName={id:'1',removed_at:state.removedAt};
 assert.deepEqual(await B.createResource(c,admin,{name:'小美'}),{id:'1',restored:true});assert.equal(state.restored,'1');
 state.sameName={id:'1',removed_at:null};
 await assert.rejects(B.createResource(c,admin,{name:'小美'}),{code:'RESOURCE_NAME_TAKEN'});
 state.sameName=null;assert.equal((await B.createResource(c,admin,{name:'小華'})).id,'1');
});
test('079 adds removed_at and seeds the default 常見問題 only into an empty chat_faqs, without grants',()=>{
 const sql=require('node:fs').readFileSync(require('node:path').join(__dirname,'../schema/cosmetic_v2/079-staff-removal-faq-defaults.sql'),'utf8');
 assert.match(sql,/ADD COLUMN `removed_at` datetime\(3\) DEFAULT NULL/);
 assert.match(sql,/WHERE NOT EXISTS \(SELECT 1 FROM `cosmetic_v2`\.`chat_faqs`\)/);
 assert.doesNotMatch(sql,/^\s*GRANT/m);assert.doesNotMatch(sql,/綠界/);
 const rows=[...sql.matchAll(/SELECT '([^']+)'(?: AS question)?,\s*'([^']+)'/g)];
 assert.equal(rows.length,6);for(const [,q,a] of rows){assert.ok([...q].length<=30,q);assert.ok([...a].length<=1000);}
});
