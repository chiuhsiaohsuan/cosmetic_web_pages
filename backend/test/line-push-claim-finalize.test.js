'use strict';
// Claim -> Send -> Finalize and reconciler tests. Synthetic data, in-memory DB, loopback Mock LINE server only.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {createLinePushSender}=require('../services/line-push-sender');
const {createLinePushWorker}=require('../services/line-push-worker');
const {createLineReconciler}=require('../services/line-push-reconciler');
const {schemaReply}=require('./line-schema-fixture.cjs');
const {service:bindingService}=require('../services/line');
const recipient='U'+'c'.repeat(32),retryKey='123e4567-e89b-42d3-a456-426614174002',TOKEN='SYNTH-token_abc';

function makeDb(over={}){
  const s={ob:{id:41,event_key:'shipment:61:dispatched:v1',order_id:51,user_id:1,recipient_id:recipient,binding_version:'v1',payload:{type:'text',text:'Synthetic shipped'},sender_mode:'line',status:'pending',retry_key:retryKey,attempts:0,first_attempt_at:null,lease_token:null,last_result:null,...over},
    attempts:[],reservations:new Map(),leaseExpired:false,txOpen:0,dead:false,drop:0,failIf:null,statements:[]};
  const order={id:51,user_id:1,order_status:'已出貨'},user={id:1,status:'active',is_deleted:0},binding={line_user_id:recipient,binding_version:'v1',notifications_enabled:1,consent_at:'x',blocked:0},shipment={id:61,order_id:51,carrier_name:'S',tracking_number:'T',shipped_at:'x'};
  const att=l=>s.attempts.find(a=>a.lease===l);
  const c={async query(sql,v=[]){
    s.statements.push(sql);
    if(s.failIf?.(sql,v))throw Error('injected failure');
    if(s.killIf?.(sql,v)){s.dead=true;throw Error('process killed');}
    const schema=schemaReply(sql);if(schema)return schema;
    if(sql.startsWith('INSERT IGNORE INTO line_bindings')||sql.startsWith('DELETE FROM line_link_requests')||sql.startsWith('INSERT INTO line_binding_audit'))return [{affectedRows:1}];
    if(sql.startsWith('UPDATE line_bindings SET line_user_id=')){
      Object.assign(binding,{line_user_id:v[0],binding_version:v[1],notifications_enabled:v[2],consent_at:v[3]});return [{affectedRows:1}];
    }
    if(sql.startsWith('INSERT IGNORE INTO line_webhook_receipts'))return [{affectedRows:1}];
    if(sql.startsWith('SELECT user_id FROM line_bindings'))return [[{user_id:1}]];
    if(sql.startsWith('SELECT id FROM users'))return [[user]];
    if(sql.startsWith('SELECT * FROM line_bindings'))return [[{...binding,user_id:1,bound_at:'2020-01-01'}]];
    if(sql.startsWith('UPDATE line_bindings SET blocked=')){Object.assign(binding,{blocked:1,notifications_enabled:0,binding_version:v[0]});return [{affectedRows:1}];}
    if(sql.startsWith('SELECT COUNT(*) n FROM information_schema.columns'))return [[{n:3}]];
    if(sql.startsWith('SELECT COUNT(*) n FROM information_schema.tables'))return [[{n:1}]];
    if(sql.startsWith('SELECT status,last_result,lease_token FROM notification_outbox'))return [[{status:s.ob.status,last_result:s.ob.last_result,lease_token:s.ob.lease_token}]];
    if(sql.startsWith('SELECT id,order_id,user_id FROM notification_outbox'))return [[{id:s.ob.id,order_id:51,user_id:1}]];
    if(sql.startsWith('SELECT id,user_id,order_status FROM orders'))return [[order]];
    if(sql.startsWith('SELECT id,status,is_deleted FROM users'))return [[user]];
    if(sql.startsWith('SELECT line_user_id'))return [[binding]];
    if(sql.startsWith('SELECT id,order_id,carrier_name'))return [[shipment]];
    if(sql.startsWith('SELECT * FROM notification_outbox'))return [[{...s.ob}]];
    if(sql.startsWith("UPDATE notification_outbox SET status='cancelled'")){if(sql.includes('WHERE user_id=')&&!['pending','retry'].includes(s.ob.status))return [{affectedRows:0}];s.ob.status='cancelled';return [{affectedRows:1}];}
    if(sql.startsWith("UPDATE notification_outbox SET status='uncertain'")){s.ob.status='uncertain';return [{affectedRows:1}];}
    if(sql.startsWith("UPDATE notification_outbox SET status='processing'")){
      if(!['pending','retry'].includes(s.ob.status))return [{affectedRows:0}];
      Object.assign(s.ob,{status:'processing',attempts:v[0],lease_token:v[1],first_attempt_at:s.ob.first_attempt_at||'now'});return [{affectedRows:1}];}
    if(sql.startsWith('INSERT INTO notification_attempts')){s.attempts.push({outbox_id:v[0],lease:v[1],retry_key:v[2],outcome:'started',phase:'claimed',finished_at:null});return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE notification_attempts SET phase=')){const a=att(v[1]);if(a&&!a.finished_at)a.phase=v[0];return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE notification_attempts SET outcome=?,phase=?')){Object.assign(att(v[5]),{outcome:v[0],phase:v[1],http_status:v[2],request_id:v[3],error_class:v[4],finished_at:'now'});return [{affectedRows:1}];}
    if(sql.startsWith("UPDATE notification_attempts SET outcome='manual_")){const a=att(v[0]);a.outcome=sql.match(/'(manual_[a-z_]+)'/)[1];a.finished_at='now';return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE notification_outbox SET status=?,last_result=?')){
      if(s.ob.status==='processing'&&s.ob.lease_token===v[3]){Object.assign(s.ob,{status:v[0],last_result:v[1],lease_token:null});return [{affectedRows:1}];}
      return [{affectedRows:0}];}
    if(sql.startsWith('INSERT INTO notification_send_reservations')){
      if(s.reservations.has(v[0]))throw Object.assign(Error('dup'),{code:'ER_DUP_ENTRY'});
      s.reservations.set(v[0],{outbox:v[1],lease:v[2]});return [{affectedRows:1}];}
    if(sql.includes("o.status='processing' ORDER BY")){
      if(s.ob.status!=='processing')return [[]];const a=att(s.ob.lease_token)||{};
      return [[{outbox_id:s.ob.id,lease_token:s.ob.lease_token,lease_expired:s.leaseExpired?1:0,phase:a.phase,outcome:a.outcome,finished_at:a.finished_at,http_status:a.http_status,protocol_ok:a.retry_key===s.ob.retry_key?1:0}]];}
    if(sql.includes('a.finished_at IS NULL AND o.status<>'))return [s.attempts.filter(a=>!a.finished_at&&s.ob.status!=='processing').map(a=>({outbox_id:s.ob.id,status:s.ob.status,phase:a.phase,outcome:a.outcome}))];
    if(sql.includes("o.status='accepted' AND a.phase<>'accepted'"))return [s.attempts.filter(a=>a.finished_at&&((s.ob.status==='accepted'&&a.phase!=='accepted')||(a.phase==='accepted'&&!['accepted','processing'].includes(s.ob.status)))).map(a=>({outbox_id:s.ob.id,status:s.ob.status,phase:a.phase}))];
    if(sql.includes('FOR UPDATE')&&sql.includes('o.id AS outbox_id,o.status,o.lease_token')){const a=att(s.ob.lease_token)||{};return [[{outbox_id:s.ob.id,status:s.ob.status,lease_token:s.ob.lease_token,lease_expired:s.leaseExpired?1:0,phase:a.phase,finished_at:a.finished_at,protocol_ok:a.retry_key===s.ob.retry_key?1:0}]];}
    throw Error('Unexpected SQL '+sql.slice(0,80));
  }};
  let chain=Promise.resolve();
  const transaction=fn=>{
    const run=chain.then(async()=>{
      if(s.dead)throw Error('db unavailable');
      if(s.drop>0){s.drop--;throw Error('connection lost');}
      const snap=structuredClone({ob:s.ob,attempts:s.attempts,reservations:[...s.reservations]});
      s.txOpen++;
      try{return await fn(c);}catch(e){s.ob=snap.ob;s.attempts=snap.attempts;s.reservations=new Map(snap.reservations);throw e;}finally{s.txOpen--;}
    });
    chain=run.catch(()=>{});return run;
  };
  return {s,binding,transaction,query:(sql,v)=>c.query(sql,v)};
}
async function mockLine(handler){
  const srv={hits:0,keys:[],auth:[]};
  const server=http.createServer(async(req,res)=>{srv.hits++;srv.keys.push(req.headers['x-line-retry-key']);srv.auth.push(req.headers.authorization);await handler(req,res,srv.hits);});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  srv.url=`http://127.0.0.1:${server.address().port}/`;
  srv.close=async()=>{server.closeAllConnections?.();await new Promise(r=>server.close(r));};
  return srv;
}
const reply=(status,headers={})=>(req,res)=>{res.writeHead(status,headers);res.end('{}');};
const senderFor=(srv,token=TOKEN,timeoutMs=2000)=>createLinePushSender({accessToken:token,fetchImpl:(_u,o)=>fetch(srv.url,o),timeoutMs});
const workerFor=(db,srv,opts={},token)=>createLinePushWorker({transaction:db.transaction,sender:senderFor(srv,token,opts.timeoutMs),...opts});
async function withLine(handler,fn){const srv=await mockLine(handler);try{return await fn(srv);}finally{await srv.close();}}

test('Claim -> HTTP 200 -> Finalize: one request, no DB transaction open during HTTP, durable phases',()=>withLine(async(req,res)=>{reply(200,{'x-line-request-id':'req-1234567890'})(req,res);},async srv=>{
  const db=makeDb();let openDuringHttp=null;
  const w=workerFor(db,srv);
  const r=await w.dispatchOne(41,{onDiagnostic:e=>{if(e.phase==='fetch_started')openDuringHttp=db.s.txOpen;}});
  assert.equal(r.status,'accepted');assert.equal(srv.hits,1);assert.equal(srv.keys[0],retryKey);assert.equal(srv.auth[0],'Bearer '+TOKEN);
  assert.equal(openDuringHttp,0);
  assert.equal(db.s.ob.status,'accepted');assert.equal(db.s.attempts.length,1);assert.equal(db.s.attempts[0].phase,'accepted');assert.equal(db.s.attempts[0].retry_key,retryKey);assert.equal(db.s.ob.lease_token,null);
}));
for(const [code,status,phase] of [[400,'dead','rejected'],[401,'dead','rejected'],[429,'dead','rejected'],[500,'uncertain','uncertain']]){
  test(`HTTP ${code} -> ${status}/${phase}, one request, never re-sent`,()=>withLine(reply(code),async srv=>{
    const db=makeDb(),w=workerFor(db,srv);
    const r=await w.dispatchOne(41);assert.equal(r.status,status);assert.equal(db.s.attempts[0].phase,phase);assert.equal(r.httpStatus,code);
    const again=await w.dispatchOne(41);assert.equal(again.status,'outbox_not_sendable');assert.equal(srv.hits,1);assert.equal(db.s.attempts.length,1);
  }));
}
test('timeout stays uncertain and is persisted with a safe classification; not re-sent',()=>withLine(()=>{},async srv=>{
  const db=makeDb(),w=workerFor(db,srv,{timeoutMs:80});
  const r=await w.dispatchOne(41);assert.equal(r.status,'uncertain');assert.equal(db.s.attempts[0].phase,'uncertain');assert.equal(db.s.attempts[0].error_class,'timeout');
  assert.equal((await w.dispatchOne(41)).status,'outbox_not_sendable');assert.equal(srv.hits,1);
}));
test('network error after request_started is uncertain (not not_sent) and never auto re-sent',async()=>{
  const db=makeDb();let calls=0;
  const sender=createLinePushSender({accessToken:TOKEN,fetchImpl:async()=>{calls++;throw Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNRESET'}});}});
  const w=createLinePushWorker({transaction:db.transaction,sender});
  const r=await w.dispatchOne(41);assert.equal(r.status,'uncertain');assert.equal(db.s.attempts[0].error_class,'connection_error');assert.equal(db.s.attempts[0].phase,'uncertain');
  await w.dispatchOne(41);assert.equal(calls,1);
});
test('preflight failure never reaches HTTP, reservation hook or DB reservation',()=>withLine(reply(200),async srv=>{
  const db=makeDb();let fileReservations=0;
  const w=workerFor(db,srv,{dbReservation:true},'BAD\ntoken');
  const r=await w.dispatchOne(41,{beforeRequest:()=>{fileReservations++;}});
  assert.equal(r.status,'dead');assert.equal(srv.hits,0);assert.equal(fileReservations,0);assert.equal(db.s.reservations.size,0);assert.equal(db.s.attempts[0].phase,'preflight_failed');assert.equal(db.s.ob.status,'dead');
}));
test('crash after Claim, before Reservation: no HTTP, no reservation, reconciler flags unverified and offers no repair',()=>withLine(reply(200),async srv=>{
  const db=makeDb();let reservations=0;const w=workerFor(db,srv);
  const r=await w.dispatchOne(41,{onDiagnostic:e=>{if(e.phase==='claim_committed')db.s.dead=true;},beforeRequest:()=>{if(db.s.dead)throw Error('process dead');reservations++;}}).catch(e=>e);
  assert.ok(r instanceof Error||r.status);assert.equal(srv.hits,0);assert.equal(reservations,0);
  db.s.dead=false;db.s.leaseExpired=true;
  assert.equal(db.s.ob.status,'processing');assert.equal(db.s.attempts[0].phase,'claimed');
  const rec=createLineReconciler({enableRepair:true,query:db.query,transaction:db.transaction}),d=await rec.diagnose();
  assert.deepEqual(d.findings.map(f=>[f.finding,f.repairActions.length]),[['crash_before_reservation_unverified',0]]);
  assert.equal((await w.dispatchOne(41)).status,'outbox_not_sendable');assert.equal(srv.hits,0);
}));
test('crash after Reservation, before HTTP: request_started never persisted, no HTTP, only controlled repair to dead (no requeue)',()=>withLine(reply(200),async srv=>{
  const db=makeDb();let reservations=0;
  db.s.killIf=(sql,v)=>sql.startsWith('UPDATE notification_attempts SET phase=')&&v[0]==='request_started';
  const w=workerFor(db,srv);
  await w.dispatchOne(41,{beforeRequest:()=>{reservations++;}}).catch(()=>{});
  assert.equal(srv.hits,0);assert.equal(reservations,1);assert.equal(db.s.attempts[0].phase,'reserved');assert.equal(db.s.ob.status,'processing');
  db.s.dead=false;db.s.killIf=null;db.s.leaseExpired=true;
  const rec=createLineReconciler({enableRepair:true,query:db.query,transaction:db.transaction});
  assert.deepEqual((await rec.diagnose()).findings.map(f=>f.finding),['crash_after_reservation_before_http']);
  await assert.rejects(rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:'yes'}),/confirmation/);
  assert.equal((await rec.repair({outboxId:41,action:'mark_uncertain',confirm:'REPAIR-OUTBOX:41:mark_uncertain'})).repaired,false);
  assert.equal((await rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:'REPAIR-OUTBOX:41:mark_not_sent_dead'})).reason,'operator_evidence_required');
  const fixed=await rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:'REPAIR-OUTBOX:41:mark_not_sent_dead',evidence:'mock_log_no_request'});
  assert.deepEqual([fixed.repaired,fixed.status],[true,'dead']);assert.equal(srv.hits,0);
  assert.equal((await w.dispatchOne(41)).status,'outbox_not_sendable');assert.equal(srv.hits,0);
}));
test('HTTP accepted but Finalize fails: known result is journaled, outbox stays processing, never re-sent',()=>withLine(reply(200,{'x-line-request-id':'req-1234567890'}),async srv=>{
  const db=makeDb(),journal=[];
  db.s.failIf=sql=>sql.startsWith('UPDATE notification_outbox SET status=?,last_result=');
  const w=workerFor(db,srv,{journal:e=>journal.push(e)});
  const r=await w.dispatchOne(41);
  assert.equal(r.status,'finalize_failed');assert.equal(r.knownStatus,'accepted');assert.equal(r.journaled,true);assert.equal(srv.hits,1);
  assert.equal(journal.length,1);assert.equal(journal[0].outcome,'accepted_by_line');assert.equal(journal[0].requestIdMasked,'req-****7890');
  assert.equal(JSON.stringify(journal).includes(recipient),false);assert.equal(JSON.stringify(journal).includes(TOKEN),false);
  assert.equal(db.s.ob.status,'processing');assert.equal(db.s.attempts[0].phase,'request_started');
  db.s.failIf=null;db.s.leaseExpired=true;
  assert.equal((await w.dispatchOne(41)).status,'outbox_not_sendable');assert.equal(srv.hits,1);
  const d=await createLineReconciler({enableRepair:true,query:db.query,transaction:db.transaction}).diagnose();
  assert.deepEqual(d.findings.map(f=>f.finding),['uncertain_in_flight']);
}));
test('transient Finalize/commit failure is retried; result recorded once',()=>withLine(reply(200),async srv=>{
  const db=makeDb();let n=0;db.s.failIf=sql=>sql.startsWith('UPDATE notification_outbox SET status=?,last_result=')&&n++<1;
  const r=await workerFor(db,srv).dispatchOne(41);
  assert.equal(r.status,'accepted');assert.equal(srv.hits,1);assert.equal(db.s.attempts.length,1);assert.equal(db.s.ob.status,'accepted');
}));
test('DB drops before Claim: nothing sent, row untouched, later retry sends exactly once',()=>withLine(reply(200),async srv=>{
  const db=makeDb(),w=workerFor(db,srv);db.s.drop=1;
  await assert.rejects(w.dispatchOne(41));
  assert.equal(db.s.ob.status,'pending');assert.equal(srv.hits,0);assert.equal(db.s.attempts.length,0);
  assert.equal((await w.dispatchOne(41)).status,'accepted');assert.equal(srv.hits,1);
}));
test('DB drop while recording request_started: no HTTP; restart cannot resend',()=>withLine(reply(200),async srv=>{
  const db=makeDb();let phaseWrites=0;
  db.s.failIf=(sql,v)=>sql.startsWith('UPDATE notification_attempts SET phase=')&&v[0]==='request_started'&&++phaseWrites>0;
  const r=await workerFor(db,srv).dispatchOne(41);
  assert.equal(srv.hits,0);assert.equal(r.status,'dead');
  db.s.failIf=null;
  assert.equal((await workerFor(db,srv).dispatchOne(41)).status,'outbox_not_sendable');assert.equal(srv.hits,0);
}));
test('five concurrent workers: one Claim, one HTTP request, one attempt',()=>withLine(reply(200),async srv=>{
  const db=makeDb();
  const results=await Promise.all(Array.from({length:5},()=>workerFor(db,srv).dispatchOne(41)));
  assert.equal(results.filter(r=>r.status==='accepted').length,1);assert.equal(results.filter(r=>r.status==='outbox_not_sendable').length,4);
  assert.equal(srv.hits,1);assert.equal(db.s.attempts.length,1);assert.deepEqual(srv.keys,[retryKey]);
}));
test('DB reservation: unique per retry key; existing row blocks send and is untouched',()=>withLine(reply(200),async srv=>{
  const db=makeDb();db.s.reservations.set(retryKey,{outbox:999,lease:'old'});
  const r=await workerFor(db,srv,{dbReservation:true}).dispatchOne(41);
  assert.equal(r.status,'dead');assert.equal(srv.hits,0);assert.deepEqual(db.s.reservations.get(retryKey),{outbox:999,lease:'old'});
  const ok=makeDb();await workerFor(ok,srv,{dbReservation:true}).dispatchOne(41);
  assert.equal(srv.hits,1);assert.equal(ok.s.reservations.size,1);
}));
test('stale worker after lease takeover cannot overwrite the newer state; lease expiry alone never resends',()=>{
  let db;
  return withLine(async(req,res)=>{db.s.ob.lease_token='newer-lease';db.s.leaseExpired=true;reply(200)(req,res);},async srv=>{
    db=makeDb();const journal=[],w=workerFor(db,srv,{journal:e=>journal.push(e)});
    const r=await w.dispatchOne(41);
    assert.equal(r.status,'lease_lost');assert.equal(r.knownStatus,'accepted');assert.equal(db.s.ob.status,'processing');assert.equal(db.s.ob.lease_token,'newer-lease');assert.equal(db.s.attempts[0].phase,'accepted');
    assert.equal(journal.length,1);assert.equal(journal[0].finalize,'lease_lost');
    assert.equal((await w.dispatchOne(41)).status,'outbox_not_sendable');assert.equal(srv.hits,1);
  });
});
test('Reconciler diagnose is read-only; repair cannot turn uncertain into accepted/failed/pending',async()=>{
  const db=makeDb({status:'processing',lease_token:'L1',attempts:1});
  db.s.attempts.push({outbox_id:41,lease:'L1',phase:'request_started',outcome:'started',finished_at:null,retry_key:retryKey});db.s.leaseExpired=true;
  const before=JSON.stringify([db.s.ob,db.s.attempts]);db.s.statements.length=0;
  const rec=createLineReconciler({enableRepair:true,query:db.query,transaction:db.transaction});
  const d=await rec.diagnose();
  assert.equal(d.readOnly,true);assert.deepEqual(d.findings.map(f=>f.finding),['uncertain_in_flight']);
  assert.ok(db.s.statements.length>=3&&db.s.statements.every(q=>/^\s*SELECT/i.test(q)));assert.equal(JSON.stringify([db.s.ob,db.s.attempts]),before);
  for(const action of ['finalize_from_attempt','mark_not_sent_dead'])assert.equal((await rec.repair({outboxId:41,action,confirm:`REPAIR-OUTBOX:41:${action}`})).repaired,false);
  await assert.rejects(rec.repair({outboxId:41,action:'mark_accepted',confirm:'REPAIR-OUTBOX:41:mark_accepted'}),/unsupported/);
  assert.equal(JSON.stringify([db.s.ob,db.s.attempts]),before);
  const fixed=await rec.repair({outboxId:41,action:'mark_uncertain',confirm:'REPAIR-OUTBOX:41:mark_uncertain'});
  assert.deepEqual([fixed.repaired,fixed.status],[true,'uncertain']);
});
test('Reconciler finalize_from_attempt uses only the recorded final result',async()=>{
  const db=makeDb({status:'processing',lease_token:'L2',attempts:1});
  db.s.attempts.push({outbox_id:41,lease:'L2',phase:'accepted',outcome:'accepted_by_line',finished_at:'now',retry_key:retryKey});db.s.leaseExpired=true;
  const rec=createLineReconciler({enableRepair:true,query:db.query,transaction:db.transaction});
  assert.deepEqual((await rec.diagnose()).findings.map(f=>f.finding),['finalize_failed_known_result']);
  const fixed=await rec.repair({outboxId:41,action:'finalize_from_attempt',confirm:'REPAIR-OUTBOX:41:finalize_from_attempt'});
  assert.deepEqual([fixed.repaired,fixed.status],[true,'accepted']);
});

// Drive the actual binding service against the same memory state as the worker.
// This checks API cancellation never changes an in-flight Attempt or Reservation.
for(const action of ['unlink','opt_out','unfollow'])for(const stage of ['claimed','reserved','request_started','finalize_failed']){
  test(`${action} racing ${stage}: worker owns Finalize, no duplicate HTTP`,async()=>{
    const db=makeDb();db.binding.friendship_confirmed_at='2026-10-21';
    const api=bindingService({pool:{query:db.query},transaction:db.transaction});
    const cancel=()=>action==='unfollow'?api.webhook([{type:'unfollow',webhookEventId:'synthetic-'+stage,timestamp:Date.now(),source:{userId:recipient}}]):api.change(1,false,action==='unlink');
    let hits=0,fired=false;
    const transaction=async fn=>{
      const r=await db.transaction(fn);
      if(stage==='reserved'&&!fired&&db.s.attempts[0]?.phase==='reserved') {fired=true;await cancel();}
      return r;
    };
    const realSender=createLinePushSender({accessToken:TOKEN,fetchImpl:async()=>{
      hits++;
      assert.equal(db.s.attempts[0].phase,'request_started');
      if(stage==='request_started'||stage==='finalize_failed'){
        const before=structuredClone(db.s.attempts);await cancel();assert.deepEqual(db.s.attempts,before);assert.equal(db.s.ob.status,'processing');
      }
      return new Response('{}',{status:200});
    }});
    const sender={mode:'line',async send(req,options){
      if(stage==='claimed'){
        const before=structuredClone(db.s.attempts);await cancel();assert.deepEqual(db.s.attempts,before);assert.equal(db.s.ob.status,'processing');
      }
      return realSender.send(req,options);
    }};
    if(stage==='finalize_failed')db.s.failIf=sql=>sql.startsWith('UPDATE notification_outbox SET status=?,last_result=');
    const worker=createLinePushWorker({transaction,sender}),r=await worker.dispatchOne(41);
    assert.equal(hits,['request_started','finalize_failed'].includes(stage)?1:0);
    assert.equal(r.status,stage==='finalize_failed'?'finalize_failed':stage==='request_started'?'accepted':'cancelled');
    assert.equal(db.s.reservations.size,stage==='claimed'?0:1);
    if(stage==='finalize_failed'){assert.equal(r.knownStatus,'accepted');assert.equal(db.s.attempts[0].phase,'request_started');}
    else assert.equal(db.s.attempts[0].phase,stage==='request_started'?'accepted':'cancelled');
    db.s.failIf=null;await worker.dispatchOne(41);assert.equal(hits,['request_started','finalize_failed'].includes(stage)?1:0);
  });
}
for(const code of [400,500])test(`opt-out after HTTP starts preserves ${code===400?'dead':'uncertain'} response`,async()=>{
  const db=makeDb(),api=bindingService({pool:{query:db.query},transaction:db.transaction});let hits=0;
  const sender=createLinePushSender({accessToken:TOKEN,fetchImpl:async()=>{hits++;await api.change(1,false);return new Response('{}',{status:code});}});
  const worker=createLinePushWorker({transaction:db.transaction,sender});const result=await worker.dispatchOne(41);
  assert.equal(result.status,code===400?'dead':'uncertain');assert.equal(db.s.attempts[0].http_status,code);
  await worker.dispatchOne(41);assert.equal(hits,1);assert.equal(db.s.reservations.size,1);
});
