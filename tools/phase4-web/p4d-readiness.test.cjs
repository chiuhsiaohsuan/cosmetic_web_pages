'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Ready=require('./p4d-readiness.cjs'),Safe=require('../phase4-p4d/safety.cjs'),Runner=require('../phase4-p4d/runner.cjs'),Release=require('./release-checks.cjs');

function fake({wrong=false,missingCheck=false}={}){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{version:Ready.TARGET.version,uuid:Ready.TARGET.serverUuid,port:Ready.TARGET.port,host:Ready.TARGET.host,db:wrong?'other':Ready.TARGET.schema,account:Ready.TARGET.account,activeRole:'NONE',fk:1,mode:'STRICT_TRANS_TABLES'}]];
  if(sql.startsWith('SELECT CONSTRAINT_NAME,ENFORCED'))return [Release.expectedChecks({booking:true,mall:true}).slice(missingCheck?1:0).map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'}))];
  if(sql.startsWith('SELECT t.TABLE_NAME'))return [Release.TIME_CHECKS.map(([TABLE_NAME,CONSTRAINT_NAME,field])=>({TABLE_NAME,CONSTRAINT_NAME,ENFORCED:'YES',CHECK_CLAUSE:`${field}_basis IS NULL OR (${field}_basis='UTC' AND ${field} IS NOT NULL)`}))];
  if(sql.startsWith('SELECT (SELECT COUNT(*)'))return [[{beauty:0,active_rules:0}]];
  throw Error('unexpected query');
 }};
}
test('default plan is offline and the query facade rejects database mutations',async()=>{
 assert.equal((await Ready.main([])).databaseConnected,false);
 const c=fake(),ro=Ready.readOnly(c);
 for(const sql of ['UPDATE users SET name=?','SELECT * FROM users FOR UPDATE','SELECT 1; DELETE FROM users','SET SESSION sql_mode=?','SELECT SLEEP(1)'])
  assert.throws(()=>ro.query(sql),{code:'P4D_READ_ONLY_SQL_REQUIRED'});
 assert.equal(c.calls.length,0);
});
test('readiness verifies exact target and current named CHECK profile before reporting empty seeds',async()=>{
 const original={inspect:Runner.inspect,post:Safe.validatePostStep,fingerprint:Safe.fingerprint};
 const stages=[];
 try{
  Runner.inspect=async()=>({metadata:{}});
  Safe.validatePostStep=(_metadata,name)=>stages.push(name);
  Safe.fingerprint=()=> 'fingerprint';
  const validators={shipment:async()=>stages.push('shipment'),booking:async()=>stages.push('booking'),mall:async(_c,options)=>{assert.equal(options.write,true);stages.push('mall');return {schemaVersion:'test',storeAddressNullable:true};}};
  const c=fake();
  const result=await Ready.inspect(c,{afterFingerprint:'fingerprint'},validators);
  assert.deepEqual(stages,[...Safe.TABLES,'shipment','booking','mall']);
  assert.equal(result.checks,75);assert.equal(result.beautyDivisions,0);assert.equal(result.activePointsRules,0);assert.equal(result.databaseWrites,false);
  assert.ok(c.calls.every(sql=>/^(SELECT|SHOW) /i.test(sql)));
  await assert.rejects(Ready.inspect(fake({wrong:true}),{afterFingerprint:'fingerprint'},validators),{code:'P4D_READINESS_IDENTITY_MISMATCH'});
  await assert.rejects(Ready.inspect(fake({missingCheck:true}),{afterFingerprint:'fingerprint'},validators),{code:'P4D_READINESS_CHECKS_MISMATCH'});
  await assert.rejects(Ready.inspect(fake(),{afterFingerprint:'different'},validators),{code:'P4D_READINESS_SCHEMA_CHANGED'});
 }finally{Runner.inspect=original.inspect;Safe.validatePostStep=original.post;Safe.fingerprint=original.fingerprint;}
});
