'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createWorker,createLineSender}=require('../services/commerce-worker'),S=require('../services/commerce-store'),P=require('../services/commerce-policy');
const at=new Date('2026-11-09T07:00:00.000Z');
function fixture({mode='mock',version='1',currentVersion='1',refunds=0,throwSend=false,rejected=false,stale=false,friend=true,failCommit=false,failFinalStatus=false}={}){
 const state={event:{event_key:'appointment:91:1:24',user_id:1,id:'9007199254741999',kind:'appointment_reminder',payload:JSON.stringify({text:'Synthetic reminder'}),appointment_id:'91',appointment_version:version,provider_key:'11111111-1111-4111-8111-111111111111',status:'pending'},appointment:{id:'91',order_id:30,status:'scheduled',version:currentVersion,starts_at:'2026-11-10T07:00:00.000Z'},refunds,sends:0,commits:0,destroys:0,checks:0,queries:[]};
 const c={async query(sql,a=[]){assert.equal((sql.match(/\?/g)||[]).length,a.length,sql);state.queries.push(sql);
  if(sql.startsWith('INSERT INTO member_notifications')){state.inApp=(state.inApp||0)+1;return [{affectedRows:1}];}
  if(sql.startsWith('SET '))return [[]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[{TRIGGER_NAME:'commerce_audit_no_update',ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:'UPDATE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"},{TRIGGER_NAME:'commerce_audit_no_delete',ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:'DELETE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}]];
  if(sql.includes('SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.startsWith("UPDATE commerce_notifications SET status='unknown'")){if(stale){state.event.status='unknown';return [{affectedRows:1}];}return [{affectedRows:0}];}
  if(sql.startsWith('SELECT n.*,CAST(n.id'))return [state.event.status==='pending'?[{...state.event}]:[]];
  if(sql.startsWith('SELECT status,is_deleted FROM users'))return [[{status:'active',is_deleted:0}]];
  if(sql.includes('FROM service_appointments a WHERE id='))return [[{...state.appointment}]];
  if(sql.startsWith('SELECT * FROM orders'))return [[{id:30,user_id:1,payment_status:'已付款',order_status:'已成立'}]];
  if(sql.includes('FROM commerce_order_terms t'))return [[{order_id:30,policy_version:P.VERSION,refund_state:'none'}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM commerce_refunds'))return [[{n:state.refunds}]];
  if(sql.startsWith('SELECT line_user_id'))return [[{line_user_id:'U'+'a'.repeat(32),notifications_enabled:1,consent_at:'yes',blocked:0,friendship_confirmed_at:friend?'yes':null}]];
  if(sql.startsWith("UPDATE commerce_notifications SET status='processing'")){state.event.status='processing';return [{affectedRows:1}];}
  if(sql.startsWith("UPDATE commerce_notifications SET status='suppressed'")){state.event.status='suppressed';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_notifications SET not_before')){state.deferred=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_notifications SET status=?')){if(failFinalStatus)throw Error('Injected final status failure');state.event.status=a[0];return [{affectedRows:1}];}
  throw Error('Unexpected notification SQL: '+sql);
 },async beginTransaction(){},async commit(){state.commits++;if(failCommit)throw Error('Lost ACK');},async rollback(){},release(){},destroy(){state.destroys++;}};
 const options={pool:{getConnection:async()=>c},verifyTarget:async()=>{state.checks++;},env:{COMMERCE_RELEASE_ENABLED:'true',COMMERCE_LINE_SEND_APPROVED:'true'},now:()=>at,sender:{mode,async send(){state.sends++;if(throwSend)throw Object.assign(Error('uncertain'),{definitelyRejected:rejected});}}};
 return {state,options,worker:createWorker(options)};
}
test('mock notification is explicitly mock_sent, idempotent and rechecks every transaction connection',async()=>{
 const f=fixture();const first=await f.worker.dispatchOne();assert.equal(first.status,'mock_sent');assert.equal(first.id,'9007199254741999');assert.equal(f.state.sends,1);assert.equal(f.state.inApp,1);assert.equal(f.state.checks,2);assert.equal((await f.worker.dispatchOne()).status,'idle');assert.equal(f.state.sends,1);
});
test('changed or cancelled appointment suppresses queued reminders without sending',async()=>{
 const f=fixture({currentVersion:'2'});assert.equal((await f.worker.dispatchOne()).status,'suppressed');assert.equal(f.state.sends,0);
 const cancelled=fixture();cancelled.state.appointment.status='cancelled';assert.equal((await cancelled.worker.dispatchOne()).status,'suppressed');assert.equal(cancelled.state.sends,0);
});
test('refund-in-progress defers the reminder instead of discarding it or calling LINE',async()=>{
 const f=fixture({refunds:1});assert.equal((await f.worker.dispatchOne()).status,'held_refund');assert.equal(f.state.sends,0);assert.equal(f.state.event.status,'pending');assert.equal(f.state.deferred,'2026-11-09 07:05:00.000');
});
test('LINE requires friendship and opt-in; missing friendship never invokes the sender',async()=>{
 const f=fixture({mode:'line',friend:false});assert.equal((await f.worker.dispatchOne()).reason,'line_not_consented_or_not_friend');assert.equal(f.state.sends,0);
});
test('kinds outside COMMERCE_LINE_KINDS stay in-app only: LINE is not called and the binding is not read',async()=>{
 const f=fixture({mode:'line'});Object.assign(f.state.event,{kind:'shipment_updated',appointment_id:null,appointment_version:null});
 const r=await f.worker.dispatchOne();assert.equal(r.status,'suppressed');assert.equal(r.reason,'line_kind_off');assert.equal(f.state.sends,0);
 assert.ok(!f.state.queries.some(q=>q.startsWith('SELECT line_user_id')));
 const all=fixture({mode:'line'});all.options.env.COMMERCE_LINE_KINDS='all';Object.assign(all.state.event,{kind:'shipment_updated',appointment_id:null,appointment_version:null});
 assert.equal((await createWorker(all.options).dispatchOne()).status,'sent');
});
test('network uncertainty and stale processing become UNKNOWN without automatic resend',async()=>{
 const f=fixture({throwSend:true});assert.equal((await f.worker.dispatchOne()).status,'unknown');assert.equal((await f.worker.dispatchOne()).status,'halted');assert.equal(f.state.sends,1);
 const stale=fixture({stale:true});assert.equal((await stale.worker.dispatchOne()).status,'unknown');assert.equal(stale.state.sends,0);
});
test('claim COMMIT failure cannot call external sender; wrong identity stops before any SQL',async()=>{
 const f=fixture({failCommit:true});await assert.rejects(f.worker.dispatchOne(),{code:'COMMERCE_COMMIT_UNKNOWN'});assert.equal(f.state.sends,0);assert.equal(f.state.destroys,1);
 const wrong=fixture();wrong.options.verifyTarget=async()=>{throw Error('wrong target');};const worker=createWorker(wrong.options);await assert.rejects(worker.dispatchOne(),/wrong target/);assert.equal(wrong.state.queries.length,0);assert.equal(wrong.state.sends,0);
});
test('LINE adapter has one fixed API endpoint, no redirects, bounded timeout and persisted retry key (fetch Mock)',async()=>{
 let calls=0;const sender=createLineSender({token:'synthetic-token',approved:true,siteUrl:'https://example.invalid/',fetchImpl:async(url,options)=>{calls++;assert.equal(url,'https://api.line.me/v2/bot/message/push');assert.equal(options.redirect,'error');assert.equal(options.headers['X-Line-Retry-Key'],'11111111-1111-4111-8111-111111111111');assert.ok(options.signal instanceof AbortSignal);assert.match(JSON.parse(options.body).messages[0].text,/https:\/\/example.invalid\/orders/);return {ok:true};}});
 await sender.send({to:'U'+'a'.repeat(32),event:{provider_key:'11111111-1111-4111-8111-111111111111'},payload:{text:'Synthetic'}});assert.equal(calls,1);
 assert.throws(()=>createLineSender({token:'x',siteUrl:'https://example.invalid/',approved:false}));
});
test('LINE 429 (monthly quota) is a definite rejection; 408/409/5xx stay uncertain',async()=>{
 for(const [status,rejected] of [[429,true],[400,true],[408,false],[409,false],[500,false]]){
  const sender=createLineSender({token:'synthetic-token',approved:true,siteUrl:'https://example.invalid/',fetchImpl:async()=>({ok:false,status})});
  await assert.rejects(sender.send({to:'U'+'a'.repeat(32),event:{provider_key:'11111111-1111-4111-8111-111111111111'},payload:{text:'Synthetic'}}),e=>e.definitelyRejected===rejected);
 }
});
test('appointment and booking notifications link to booking progress, not payment or catalogues',async()=>{
 for(const kind of ['appointment_confirmed','appointment_reminder','appointment_cancelled','booking_request_received']){
  const sender=createLineSender({token:'synthetic-token',approved:true,siteUrl:'https://example.invalid/',fetchImpl:async(_,options)=>{assert.ok(JSON.parse(options.body).messages[0].text.endsWith('https://example.invalid/member/booking'));return {ok:true};}});
  await sender.send({to:'U'+'a'.repeat(32),event:{kind,provider_key:'11111111-1111-4111-8111-111111111111'},payload:{text:'Synthetic'}});
 }
});
test('delivery ACK followed by status-persistence failure halts even after a known database rollback',async()=>{
 const f=fixture({failFinalStatus:true});await assert.rejects(f.worker.dispatchOne(),{outcome:'unknown'});assert.equal(f.state.sends,1);assert.equal((await f.worker.dispatchOne()).status,'halted');assert.equal(f.state.sends,1);
});
test('an unconfirmed claim cannot invoke the sender',async()=>{
 const f=fixture(),c=await f.options.pool.getConnection(),query=c.query;
 c.query=async(sql,args)=>sql.startsWith("UPDATE commerce_notifications SET status='processing'")?[{affectedRows:0}]:query(sql,args);
 await assert.rejects(f.worker.dispatchOne(),{code:'NOTICE_CLAIM_UNCONFIRMED'});
 assert.equal(f.state.sends,0);
});
test('delivery ACK without one persisted result becomes UNKNOWN and stops later sends',async()=>{
 const f=fixture(),c=await f.options.pool.getConnection(),query=c.query;
 c.query=async(sql,args)=>sql.startsWith('UPDATE commerce_notifications SET status=?')?[{affectedRows:0}]:query(sql,args);
 await assert.rejects(f.worker.dispatchOne(),{code:'NOTICE_RESULT_UNCONFIRMED',outcome:'unknown',retryAllowed:false});
 assert.equal(f.state.sends,1);assert.equal((await f.worker.dispatchOne()).status,'halted');assert.equal(f.state.sends,1);
});
test('a scoped worker binds both claim and stale-job writes to synthetic member IDs',async()=>{
 const f=fixture(),c=await f.options.pool.getConnection(),query=c.query;
 c.query=async(sql,args)=>{if(sql.startsWith("UPDATE commerce_notifications SET status='unknown'")||sql.startsWith('SELECT n.*,CAST(n.id')){assert.match(sql,/user_id IN \(\?\)/);assert.equal(args.at(-1),'1');}return query(sql,args);};
 const worker=createWorker({...f.options,userIds:['1']});assert.equal((await worker.dispatchOne()).status,'mock_sent');assert.equal(f.state.sends,1);
});
test('scope mismatch returned by a query cannot call the sender',async()=>{
 const f=fixture(),worker=createWorker({...f.options,userIds:['2']});await assert.rejects(worker.dispatchOne(),/Worker scope mismatch/);assert.equal(f.state.sends,0);
 for(const userIds of [[],['0'],['1 OR 1=1'],['1','2','3','4']])assert.throws(()=>createWorker({...f.options,userIds}));
});
test('maintenance candidates for orders and point lots are scoped before any mutations',async()=>{
 const f=fixture(),c=await f.options.pool.getConnection(),query=c.query;let candidates=0;
 c.query=async(sql,args)=>{
  if(sql.startsWith('SELECT t.order_id')||sql.startsWith('SELECT CAST(t.order_id AS CHAR) AS orderId')||sql.startsWith('SELECT CAST(l.id AS CHAR) AS lotId')){
   candidates++;assert.match(sql,/(o|l)\.user_id IN \(\?\) ORDER BY/);assert.equal(args.at(-1),'1');assert.equal((sql.match(/\?/g)||[]).length,args.length);return [[]];
  }
  return query(sql,args);
 };
 const worker=createWorker({...f.options,userIds:['1'],env:{...f.options.env,POINTS_ENABLED:'true'}});
 assert.equal((await worker.maintenance()).status,'processed');assert.equal(candidates,4);assert.equal(f.state.sends,0);
});
test('single-notification scope is applied to claim and stale updates',async()=>{
 const f=fixture(),c=await f.options.pool.getConnection(),query=c.query,id=f.state.event.id;
 c.query=async(sql,args)=>{if(sql.startsWith("UPDATE commerce_notifications SET status='unknown'")||sql.startsWith('SELECT n.*,CAST(n.id')){assert.match(sql,/(?:n\.)?id IN \(\?\)/);assert.deepEqual(args.slice(-2),['1',id]);}return query(sql,args);};
 assert.equal((await createWorker({...f.options,userIds:['1'],notificationIds:[id]}).dispatchOne()).status,'mock_sent');
 const wrong=fixture();await assert.rejects(createWorker({...wrong.options,userIds:['1'],notificationIds:['5']}).dispatchOne(),/scope mismatch/);assert.equal(wrong.state.sends,0);
 assert.throws(()=>createWorker({...f.options,notificationIds:['5']}));assert.throws(()=>createWorker({...f.options,userIds:['1'],notificationIds:['5','6']}));
});
