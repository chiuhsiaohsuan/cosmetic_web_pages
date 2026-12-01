'use strict';
// Offline SQL doubles only. No database or worker startup.
const test=require('node:test'),assert=require('node:assert/strict'),Q=require('../services/service-resource-qualifications');
const admin={id:9,role:'admin'},now=new Date('2026-11-12T01:00:00.000Z');
function fixture(){const s={version:null,active:0,appointments:0,pending:0,product:true,calls:[]};
 const c={async query(sql,a=[]){assert.equal((sql.match(/\?/g)||[]).length,a.length);s.calls.push({sql,a});const meta=require('./qualification-metadata.cjs')(sql);if(meta)return meta;
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries({service_schedule_resources:['id','name'],service_schedule_slots:['id','resource_id','starts_at','ends_at','capacity','status','version'],service_schedule_rules:['product_id','duration_minutes','buffer_before_minutes','buffer_after_minutes','version'],service_appointments:['slot_id']}).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [[{ENFORCED:'YES'}]];
  if(sql.includes("TABLE_NAME='service_schedule_rules'"))return [[{COLUMN_NAME:'product_id',REFERENCED_TABLE_NAME:'products',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.includes('FROM information_schema.KEY_COLUMN_USAGE'))return [[{TABLE_NAME:'service_schedule_slots',COLUMN_NAME:'resource_id',REFERENCED_TABLE_NAME:'service_schedule_resources',REFERENCED_COLUMN_NAME:'id'},{TABLE_NAME:'service_appointments',COLUMN_NAME:'slot_id',REFERENCED_TABLE_NAME:'service_schedule_slots',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.startsWith('SELECT id FROM service_schedule_resources'))return [[{id:a[0]}]];
  if(sql.startsWith('SELECT p.id FROM products'))return [s.product?[{id:a[0]}]:[]];
  if(sql.startsWith('SELECT CAST(version AS CHAR) AS version FROM service_resource_qualifications'))return [s.version?[{version:s.version}]:[]];
  if(sql.startsWith('SELECT is_active FROM service_resource_qualifications'))return [s.version?[{is_active:s.active}]:[]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM service_appointments'))return [[{n:s.appointments}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM service_booking_requests')){assert.ok(sql.includes("r.status='pending' AND r.expires_at>?"));return [[{n:s.pending}]];}
  if(sql.startsWith('INSERT INTO service_resource_qualifications')){s.version='1';s.active=a[2];return [{}];}
  if(sql.startsWith('UPDATE service_resource_qualifications')){s.version=String(BigInt(s.version)+1n);s.active=a[0];return [{}];}
  if(sql.startsWith('INSERT INTO commerce_admin_audit'))return [{}];
  throw Error('Unexpected offline SQL: '+sql);
 }};return {s,c};}
const body={resourceId:'2',productId:'11',active:true,expectedVersion:null};
test('missing qualification fails closed; only admin may grant an actual service product',async()=>{
 const {c,s}=fixture();assert.equal(await Q.allowed(c,'2','11'),false);await assert.rejects(Q.assertAllowed(c,'2','11'),{code:'RESOURCE_NOT_QUALIFIED'});
 await assert.rejects(Q.save(c,{role:'member'},body),{code:'ADMIN_REQUIRED'});
 s.product=false;await assert.rejects(Q.save(c,admin,body,{now}),{code:'SERVICE_NOT_FOUND'});s.product=true;
 await Q.save(c,admin,body,{now});assert.equal(await Q.allowed(c,'2','11'),true);assert.equal(s.version,'1');assert.ok(s.calls.some(x=>x.sql.includes("f.product_kind='service' FOR SHARE")));
 const lock=s.calls.findIndex(x=>x.sql.includes('service_schedule_resources WHERE id=? FOR UPDATE')),update=s.calls.findIndex(x=>x.sql.startsWith('INSERT INTO service_resource_qualifications'));assert.ok(lock>=0&&lock<update);
});
test('stale versions, malformed booleans and active reservations block revocation without mutations',async()=>{
 const {c,s}=fixture();await Q.save(c,admin,body,{now});await assert.rejects(Q.save(c,admin,body,{now}),{code:'QUALIFICATION_CONFLICT'});
 await assert.rejects(Q.save(c,admin,{...body,active:'false'},{now}),{code:'QUALIFICATION_INVALID'});
 s.appointments=1;await assert.rejects(Q.save(c,admin,{...body,active:false,expectedVersion:'1'},{now,holdsEnabled:true}),{code:'QUALIFICATION_RESERVED'});
 s.appointments=0;s.pending=1;await assert.rejects(Q.save(c,admin,{...body,active:false,expectedVersion:'1'},{now,holdsEnabled:true}),{code:'QUALIFICATION_RESERVED'});assert.equal(s.version,'1');assert.equal(s.active,1);
 s.pending=0;await Q.save(c,admin,{...body,active:false,expectedVersion:'1'},{now,holdsEnabled:true});assert.equal(s.active,0);assert.equal(s.version,'2');
});
test('revocation takes its clock after locking and missing/disabled metadata is rejected',async()=>{
 const {c,s}=fixture();await Q.save(c,admin,body,{now});const later=new Date('2026-11-13T01:00:00.000Z');await Q.save(c,admin,{...body,active:false,expectedVersion:'1'},{now,clock:()=>later});
 assert.equal(s.calls.find(x=>x.sql.startsWith('SELECT COUNT(*) AS n FROM service_appointments')).a[2],'2026-11-13 01:00:00.000');
 await assert.rejects(Q.schema({query:async()=>[[]]}),{code:'QUALIFICATION_SCHEMA_NOT_READY'});
 await assert.rejects(Q.schema({query:async sql=>{const result=require('./qualification-metadata.cjs')(sql);if(sql.includes('TABLE_CONSTRAINTS'))result[0][0].ENFORCED='NO';return result;}}),{code:'QUALIFICATION_SCHEMA_NOT_READY'});
});
