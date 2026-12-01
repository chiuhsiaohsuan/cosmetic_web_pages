'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Review=require('./p4d-audit-review.cjs'),Ready=require('./p4d-readiness.cjs'),Store=require('../../backend/services/commerce-store');
function fake({identity={},rows,warnings=[]}={}){
 const calls=[];
 const defaults=['UPDATE','DELETE'].map(EVENT_MANIPULATION=>({TRIGGER_SCHEMA:Ready.TARGET.schema,TRIGGER_NAME:'commerce_audit_no_'+EVENT_MANIPULATION.toLowerCase(),EVENT_MANIPULATION,ACTION_TIMING:'BEFORE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY,DEFINER:Ready.TARGET.account}));
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{version:Ready.TARGET.version,uuid:Ready.TARGET.serverUuid,port:Ready.TARGET.port,host:Ready.TARGET.host,db:Ready.TARGET.schema,account:Ready.TARGET.account,activeRole:'NONE',readOnly:1,...identity}]];
  if(sql.includes('information_schema.TRIGGERS'))return [rows||defaults];
  if(sql==='SHOW WARNINGS')return [warnings];
  throw Error('unexpected query');
 }};
}
test('accepts only local read-only owner metadata with the exact audit trigger definitions',async()=>{
 const c=fake(),r=await Review.verify(c);assert.equal(r.liveDdlMonitoring,false);assert.ok(c.calls.every(sql=>/^(SELECT|SHOW) /i.test(sql)));
 for(const identity of [{account:'root@localhost'},{uuid:'wrong'},{db:'other'},{readOnly:0}])
  await assert.rejects(Review.verify(fake({identity})),{code:'P4D_AUDIT_IDENTITY_MISMATCH'});
 await assert.rejects(Review.verify(fake({rows:[]})),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
 await assert.rejects(Review.verify(fake({warnings:[{Code:1}]})),{code:'P4D_AUDIT_REVIEW_WARNING'});
});
test('wrong trigger definer is rejected',async()=>{
 const rows=['UPDATE','DELETE'].map(EVENT_MANIPULATION=>({TRIGGER_SCHEMA:Ready.TARGET.schema,TRIGGER_NAME:'commerce_audit_no_'+EVENT_MANIPULATION.toLowerCase(),EVENT_MANIPULATION,ACTION_TIMING:'BEFORE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY,DEFINER:'root@localhost'}));
 await assert.rejects(Review.verify(fake({rows})),{code:'P4D_AUDIT_REVIEW_WRONG_DEFINER'});
});
