'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createLinePushWorker,eligible}=require('../services/line-push-worker');
const {digest}=require('../services/line-push-approval');
const {schemaReply}=require('./line-schema-fixture.cjs');
const recipient='U'+'b'.repeat(32),bindingVersion='version-a',retryKey='123e4567-e89b-42d3-a456-426614174001';
function fixture(overrides={}){
  const state={outbox:{id:41,event_key:'shipment:61:dispatched:v1',order_id:51,user_id:1,recipient_id:recipient,binding_version:bindingVersion,payload:{type:'text',text:'Synthetic #51 shipped. Carrier Synthetic; tracking TEST-51'},sender_mode:'line',status:'pending',retry_key:retryKey,attempts:0,first_attempt_at:null},order:{id:51,user_id:1,order_status:'已出貨'},user:{id:1,status:'active',is_deleted:0},binding:{line_user_id:recipient,binding_version:bindingVersion,notifications_enabled:1,consent_at:'2026-10-19 00:00:00',blocked:0},shipment:{id:61,order_id:51,carrier_name:'Synthetic',tracking_number:'TEST-51',shipped_at:'2026-10-19 00:00:00'},attempts:[],updates:[]};
  Object.assign(state.outbox,overrides.outbox||{});Object.assign(state.order,overrides.order||{});Object.assign(state.user,overrides.user||{});Object.assign(state.binding,overrides.binding||{});Object.assign(state.shipment,overrides.shipment||{});
  const queries=[];const c={async query(sql,values=[]){queries.push(sql);const schema=schemaReply(sql);if(schema)return schema;if(sql.startsWith('SELECT COUNT(*) n FROM information_schema.columns'))return [[{n:3}]];if(sql.startsWith('SELECT COUNT(*) n FROM information_schema.tables'))return [[{n:1}]];if(sql.startsWith('SELECT id,order_id,user_id FROM notification_outbox'))return [[{id:state.outbox.id,order_id:state.outbox.order_id,user_id:state.outbox.user_id}]];if(sql.startsWith('SELECT id,user_id,order_status FROM orders'))return [[state.order]];if(sql.startsWith('SELECT id,status,is_deleted FROM users'))return [[state.user]];if(sql.startsWith('SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked FROM line_bindings'))return [[state.binding]];if(sql.startsWith('SELECT id,order_id,carrier_name,tracking_number,shipped_at FROM shipments'))return [[state.shipment]];if(sql.startsWith('SELECT * FROM notification_outbox'))return [[state.outbox]];if(sql.startsWith('UPDATE notification_outbox SET status=\'cancelled\'')){state.outbox.status='cancelled';state.outbox.last_result=values[0];return [{affectedRows:1}];}if(sql.startsWith("UPDATE notification_outbox SET status='uncertain'")){state.outbox.status='uncertain';state.outbox.last_result='retry_budget_or_window_exhausted';return [{affectedRows:1}];}if(sql.startsWith("UPDATE notification_outbox SET status='processing'")){state.outbox.status='processing';state.outbox.sender_mode='line';state.outbox.attempts=values[0];state.outbox.lease_token=values[1];state.outbox.lease_until='future';state.outbox.first_attempt_at=state.outbox.first_attempt_at||new Date().toISOString();return [{affectedRows:1}];}if(sql.startsWith('INSERT INTO notification_send_reservations'))return [{affectedRows:1}];if(sql.startsWith("INSERT INTO notification_attempts")){state.attempts.push({lease:values[1],outcome:'started',phase:'claimed'});return [{affectedRows:1}];}if(sql.startsWith('UPDATE notification_attempts SET phase=')){state.attempts.find(x=>x.lease===values[1]).phase=values[0];return [{affectedRows:1}];}if(sql.startsWith('UPDATE notification_attempts SET outcome=')){const a=state.attempts.find(x=>x.lease===values[5]);Object.assign(a,{outcome:values[0],phase:values[1],http_status:values[2],request_id:values[3]});return [{affectedRows:1}];}if(sql.startsWith("UPDATE notification_outbox SET status=?,last_result=")){Object.assign(state.outbox,{status:values[0],last_result:values[1],lease_token:null});return [{affectedRows:1}];}throw Error('Unexpected SQL '+sql);}};
  return {state,queries,transaction:fn=>fn(c)};
}
const workerFor=(f,send)=>createLinePushWorker({transaction:f.transaction,sender:{mode:'line',send}});
test('eligibility rejects unlink, opt-out, blocked, binding-version and order-owner mismatch',()=>{
  const base=fixture().state;const row=base.outbox;
  for(const patch of [{binding:{line_user_id:null}},{binding:{notifications_enabled:0}},{binding:{blocked:1}},{binding:{binding_version:'changed'}},{order:{user_id:2}},{order:{order_status:'已取消'}},{shipment:{shipped_at:null}},{user:{status:'disabled'}}]){
    const x=fixture(patch).state;assert.ok(eligible({outbox:x.outbox,order:x.order,user:x.user,binding:x.binding,shipment:x.shipment}));
  }
  assert.equal(eligible({outbox:row,order:base.order,user:base.user,binding:base.binding,shipment:base.shipment}),null);
});
test('dispatch processes one explicit outbox and records accepted as platform acceptance',async()=>{
  const f=fixture(),phases=[];let calls=0;const w=createLinePushWorker({transaction:f.transaction,sender:{mode:'line',send:async req=>{calls++;assert.equal(req.headers['X-Line-Retry-Key'],retryKey);assert.equal(req.body.to,recipient);assert.equal(req.body.messages[0].text.includes('address'),false);return {kind:'accepted',status:200,requestId:'1234567890123456'};}}});
  const result=await w.dispatchOne(41,{onDiagnostic:event=>phases.push(event)});assert.deepEqual(result,{status:'accepted',sent:true,httpStatus:200,requestIdMasked:'1234****3456'});assert.equal(calls,1);assert.equal(f.state.outbox.status,'accepted');assert.equal(f.state.attempts[0].outcome,'accepted_by_line');assert.deepEqual(phases.map(x=>x.phase),['preflight_passed','claim_committed','attempt_persisted']);assert.ok(f.queries.filter(q=>q.includes('notification_outbox')&&!q.includes('information_schema')).every(q=>/WHERE id=\?/.test(q)),'every outbox query must target the selected ID');
});
test('unlinked or opted-out member is cancelled without calling sender',async()=>{
  for(const patch of [{binding:{line_user_id:null}},{binding:{notifications_enabled:0}},{binding:{blocked:1}}]){
    const f=fixture(patch);let calls=0;const w=workerFor(f,async()=>{calls++;return {kind:'accepted',status:200};});
    const result=await w.dispatchOne(41);assert.equal(result.status,'cancelled');assert.equal(calls,0);assert.equal(f.state.outbox.status,'cancelled');assert.equal(f.state.attempts.length,0);
  }
});
test('409 means retry-key request already accepted; no second message classification',async()=>{
  const f=fixture();const w=workerFor(f,async()=>({kind:'already_accepted',status:409,requestId:'retry-id',acceptedRequestId:'accepted-id'}));
  const r=await w.dispatchOne(41);assert.equal(r.status,'accepted');assert.equal(f.state.attempts[0].request_id,'accepted-id');
});
test('4xx/429 become terminal manual-review states; 5xx/timeout stay uncertain and are never re-queued',async()=>{
  for(const response of [{kind:'permanent_failure',status:401},{kind:'rate_limited',status:429}]){const f=fixture(),w=workerFor(f,async()=>response),r=await w.dispatchOne(41);assert.equal(r.status,'dead');}
  for(const response of [{kind:'uncertain',status:503,retryable:true,reason:'server_error'},{kind:'uncertain',status:0,retryable:true,reason:'timeout'}]){const f=fixture(),w=workerFor(f,async()=>response),r=await w.dispatchOne(41);assert.equal(r.status,'uncertain');assert.equal(f.state.outbox.retry_key,retryKey);assert.equal(f.state.attempts.length,1);}
});
test('retry stops before LINE retry-key 24-hour expiry window',async()=>{
  const start=Date.now()-24*60*60*1000,f=fixture({outbox:{first_attempt_at:new Date(start).toISOString(),attempts:1}});let calls=0;
  const w=createLinePushWorker({transaction:f.transaction,sender:{mode:'line',send:async()=>{calls++;return {kind:'uncertain',status:503,retryable:true,reason:'server_error'};}},now:()=>Date.now()});
  const r=await w.dispatchOne(41);assert.equal(r.status,'uncertain');assert.equal(calls,0);assert.equal(f.state.outbox.last_result,'retry_budget_or_window_exhausted');
});
test('single-send mode marks uncertain terminal and a second dispatch cannot resend',async()=>{
  const f=fixture();let calls=0;const w=workerFor(f,async()=>{calls++;return {kind:'uncertain',status:0,retryable:true,reason:'timeout'};});
  const r=await w.dispatchOne(41,{retryTransient:false});assert.equal(r.status,'uncertain');const second=await w.dispatchOne(41,{retryTransient:false});assert.equal(second.status,'outbox_not_sendable');assert.equal(calls,1);
});
test('before-request failure is recorded as not sent and never calls transport',async()=>{
  const f=fixture();let transportCalls=0;const w=workerFor(f,async(request,options)=>{try{await options.onRequestStart();}catch{return {kind:'not_sent',status:0,retryable:false,reason:'request_reservation_failed'};}transportCalls++;return {kind:'accepted',status:200};});
  const result=await w.dispatchOne(41,{retryTransient:false,beforeRequest:async()=>{throw Error('disk reservation failed');}});assert.equal(result.status,'dead');assert.equal(transportCalls,0);assert.equal(f.state.attempts[0].outcome,'not_sent_pre_request');assert.equal(f.state.outbox.status,'dead');
});
test('one-shot dispatch requires the exact approved recipient/content snapshot',async()=>{
  const old=process.env.DB_NAME;process.env.DB_NAME='cosmetic_test_push_approval';
  try{
    const f=fixture(),fields={database:process.env.DB_NAME,memberId:1,orderId:51,shipmentId:61,outboxId:41,eventKey:'shipment:61:dispatched:v1',retryKey,bindingVersion,payload:f.state.outbox.payload,recipientId:recipient};
    const approval=digest(fields);let calls=0;const w=workerFor(f,async()=>{calls++;return {kind:'accepted',status:200};});
    const denied=await w.dispatchOne(41,{expectedApprovalDigest:'0'.repeat(64)});assert.equal(denied.status,'approval_mismatch');assert.equal(calls,0);
    const accepted=await w.dispatchOne(41,{expectedApprovalDigest:approval});assert.equal(accepted.status,'accepted');assert.equal(calls,1);
  }finally{if(old===undefined)delete process.env.DB_NAME;else process.env.DB_NAME=old;}
});
test('unsupported sender mode is rejected without selecting queue items',()=>{
  assert.throws(()=>createLinePushWorker({transaction:async f=>f(),sender:{mode:'mock',send:async()=>({})}}),/explicit LINE sender/);
});
