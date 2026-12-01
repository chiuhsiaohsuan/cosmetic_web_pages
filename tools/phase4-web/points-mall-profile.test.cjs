'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('./points-mall-profile.cjs'),I=require('./interactive-pool.cjs');
const snapshot=()=>Object.fromEntries(P.tables.map(t=>[t,[]]));
test('post-033 mall snapshot covers all 64 tables and every writable table exists',()=>{
 assert.equal(P.tables.length,64);assert.equal(new Set(P.tables).size,64);
 assert.ok(P.tables.includes('commerce_refund_items'));
 for(const table of Object.keys(P.limits))assert.ok(P.tables.includes(table),table);
 assert.equal(P.limits.users,2);assert.equal(P.limits.products,1);assert.equal(P.limits.orders,3);
 for(const table of ['commerce_refund_items','commerce_notifications','service_appointments','service_booking_requests','payments'])assert.equal(P.limits[table],undefined);
});
test('old S4 and WEB facts, ledger and composite cancellation rows remain immutable',()=>{
 for(const table of ['users','products','orders','commerce_refund_items','points_lots','points_transactions','points_allocations','points_mall_cancellation_lots']){
  const before=snapshot();before[table]=[{id:1,tag:'S4-existing',value:4}];
  const changed=structuredClone(before);changed[table][0].value=5;
  assert.throws(()=>I.verifySnapshot(before,changed,P.limits),{code:'EXISTING_DATA_PROTECTED'});
  changed[table]=[];assert.throws(()=>I.verifySnapshot(before,changed,P.limits),{code:'EXISTING_DATA_PROTECTED'});
 }
});
test('every proposed ceiling is enforced; notification and worker writes have zero allowance',()=>{
 for(const table of P.tables){
  const before=snapshot(),after=snapshot(),limit=P.limits[table]||0;
  after[table]=Array.from({length:limit},(_,id)=>({id}));I.verifySnapshot(before,after,P.limits);
  after[table].push({id:limit});assert.throws(()=>I.verifySnapshot(before,after,P.limits),{code:'LOCAL_ROW_LIMIT'});
 }
});
test('only exact adapter session settings are allowed',()=>{
 for(const sql of ["SET SESSION time_zone='+00:00'",'SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE','SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'])assert.equal(P.sessionStatement(sql),true);
 for(const sql of ['SET GLOBAL time_zone=DEFAULT','SET foreign_key_checks=0',"SET SESSION time_zone='+08:00'",'SET check_constraint_checks=0',"SET SESSION time_zone='+00:00'; DROP TABLE users"])assert.equal(P.sessionStatement(sql),false);
});
test('mall profile cannot combine with legacy continuation or booking modes',async()=>{
 const raw={getConnection(){assert.fail('must reject before acquiring any connection');}};
 for(const options of [{mall:true},{mall:true,release:true,resume:{}},{mall:true,release:true,utcSmoke:true},{mall:true,release:true,booking:true}])await assert.rejects(I.createInteractivePool(raw,options),{code:'MALL_PROFILE_REQUIRED'});
});
