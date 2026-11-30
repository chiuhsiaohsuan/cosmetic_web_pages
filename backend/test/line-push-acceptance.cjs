'use strict';
// P3 single-event acceptance. Explicit isolated DB only; never loads .env/SecretStore.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {assertLineSchema}=require('../services/line-push-schema');
const {digest}=require('../services/line-push-approval');
const {startLinePushWorker,createFileJournal,eligible}=require('../services/line-push-worker');
const {createLinePushSender}=require('../services/line-push-sender');
const mysql=require('mysql2/promise');
const context=new(require('node:async_hooks').AsyncLocalStorage)();
const uuid=()=>crypto.randomUUID(),arg=k=>{const args=context.getStore()||process.argv;const i=args.indexOf(k);return i<0?null:args[i+1];};
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const phases=new Set(['claimed','reserved','request_started','accepted','rejected','uncertain','preflight_failed','reserve_failed']);
const terminal=new Set(['accepted','dead','uncertain','cancelled']);
function settings(env=process.env){
  const database=env.P3_ACCEPTANCE_DB,port=Number(env.P3_PORT);
  if(database==='cosmetic_test_line_p3_1ab2076ee776d555')throw Error('protected_historical_database');
  if(env.P3_HOST!=='127.0.0.1'||!env.P3_PORT||!Number.isInteger(port)||port<1024||port>65535||(port>=33300&&port<=33399)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(env.P3_EXPECTED_SERVER_UUID||'')||!path.isAbsolute(env.P3_EXPECTED_DATADIR||'')||!/^cosmetic_test_line_(?:p3|acceptance)_[a-f0-9]{12,32}$/.test(database||''))throw Error('isolated_target_required');
  if(!env.P3_TEST_USER||!env.P3_TEST_PASSWORD)throw Error('process_scoped_db_credentials_required');
  const stateDir=env.P3_ACCEPTANCE_STATE_DIR;
  if(!stateDir||!path.isAbsolute(stateDir))throw Error('explicit_private_state_directory_required');
  const transport=arg('--transport')||'mock';if(!['mock','line'].includes(transport))throw Error('unsupported_transport');
  if(transport==='mock'&&env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN)throw Error('real_token_forbidden_in_mock');
  if(transport==='line'&&env.LINE_ACCEPTANCE_REAL_ENABLED!=='true')throw Error('real_acceptance_disabled');
  if(env.LINE_DB_RESERVATION&&env.LINE_DB_RESERVATION!=='true')throw Error('db_reservation_required');
  return {host:'127.0.0.1',port,user:env.P3_TEST_USER,password:env.P3_TEST_PASSWORD,database,stateDir:path.resolve(stateDir),transport};
}
function stateFiles(cfg,run){if(!uuidPattern.test(run||''))throw Error('valid_run_required');return {manifest:path.join(cfg.stateDir,`p3-run-${run}.json`),approval:path.join(cfg.storage?.approval||cfg.stateDir,`p3-approval-${run}.json`),once:path.join(cfg.storage?.once||cfg.stateDir,`p3-once-${run}.json`),journal:path.join(cfg.storage?.journal||cfg.stateDir,`p3-finalize-${run}.jsonl`)};}
function write(file,value,exclusive=false){fs.writeFileSync(file,JSON.stringify(value),{mode:0o600,flag:exclusive?'wx':'w'});}
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
async function tx(db,fn){await db.beginTransaction();try{const result=await fn(db);await db.commit();return result;}catch(e){await db.rollback().catch(()=>{});throw e;}}
function assertIds(m){if(!uuidPattern.test(m.runId||'')||m.version!==3||![m.memberId,m.orderId,m.shipmentId,m.outboxId].every(n=>Number.isSafeInteger(n)&&n>=1000))throw Error('protected_or_invalid_acceptance_identity');}
async function loadRun(db,cfg,run){
  const f=stateFiles(cfg,run),m=read(f.manifest);assertIds(m);
  if(cfg.databaseId&&(m.databaseId!==cfg.databaseId||m.baselineDigest!==cfg.baselineDigest))throw Error('clean_database_run_identity_mismatch');
  if(m.database!==cfg.database||m.transport!==cfg.transport||m.runId!==run)throw Error('run_scope_mismatch');
  const [[ob]]=await db.query('SELECT * FROM notification_outbox WHERE id=?',[m.outboxId]);
  if(!ob||Number(ob.order_id)!==m.orderId||ob.event_key!==`shipment:${m.shipmentId}:dispatched:v1`||ob.retry_key!==m.retryKey||ob.sender_mode!=='line')throw Error('outbox_scope_mismatch');
  const [[order]]=await db.query('SELECT id,user_id,order_status FROM orders WHERE id=?',[m.orderId]);
  const [[shipment]]=await db.query('SELECT id,order_id,shipped_at FROM shipments WHERE id=?',[m.shipmentId]);
  const [[member]]=await db.query('SELECT id,email,status,is_deleted,role FROM users WHERE id=?',[m.memberId]);
  const emailHash=member&&crypto.createHash('sha256').update(member.email||'').digest('hex');
  if(!order||!shipment||Number(shipment.order_id)!==m.orderId||emailHash!==m.memberEmailHash||order.order_status!=='已出貨'||order.user_id!=null&&Number(order.user_id)!==m.memberId)throw Error('fixture_scope_mismatch');
  return {m,f,ob,order,shipment,member};
}
async function audit(db,m){
  const [attempts]=await db.query('SELECT lease_token,retry_key,phase,outcome,http_status,error_class,finished_at FROM notification_attempts WHERE outbox_id=? ORDER BY id',[m.outboxId]);
  const [reservations]=await db.query('SELECT retry_key,outbox_id,lease_token,created_at FROM notification_send_reservations WHERE outbox_id=? OR retry_key=?',[m.outboxId,m.retryKey]);
  if(attempts.some(a=>!phases.has(a.phase)||a.retry_key!==m.retryKey||!uuidPattern.test(a.lease_token))||reservations.some(r=>Number(r.outbox_id)!==m.outboxId||r.retry_key!==m.retryKey)||reservations.length>1)throw Error('audit_protocol_mismatch');
  return {attempts,reservations};
}
async function prepare(db,cfg){
  const runId=uuid(),key=uuid(),bindingVersion=uuid(),files=stateFiles(cfg,runId);
  // Use random explicit high IDs to avoid every historical fixture (not only 10/115/13/1).
  const id=()=>crypto.randomInt(1000000,1000000000),memberId=cfg.transport==='mock'?id():Number(arg('--member')),orderId=id(),shipmentId=id(),outboxId=id();
  if(!Number.isSafeInteger(memberId)||memberId<1000)throw Error('new_unprotected_member_required');
  if(cfg.transport==='line'&&arg('--confirm-fixture')!==`NEW-LINE-FIXTURE:${memberId}`)throw Error('explicit_new_fixture_approval_required');
  let recipient='U'+crypto.randomBytes(16).toString('hex'),version=bindingVersion;
  const m={version:3,runId,database:cfg.database,transport:cfg.transport,memberId,orderId,shipmentId,outboxId,retryKey:key,state:'prepared',ownsMember:cfg.transport==='mock'};
  if(cfg.databaseId)Object.assign(m,{databaseId:cfg.databaseId,baselineDigest:cfg.baselineDigest});
  // A rollback cannot be mistaken for an old run: manifests are exclusive and never reused.
  write(files.manifest,{...m,state:'preparing'},true);
  await tx(db,async c=>{
    let memberEmail=`p3-${runId}@example.test`;
    if(cfg.transport==='mock'){
      await c.query("INSERT INTO users(id,name,email,password,role,status,is_deleted) VALUES(?,'P3 synthetic',?,?,'user','active',0)",[memberId,memberEmail,crypto.randomBytes(48).toString('hex')]);
      await c.query('INSERT INTO line_bindings(user_id,line_user_id,binding_version,notifications_enabled,consent_at,bound_at) VALUES(?,?,?,1,NOW(3),NOW(3))',[memberId,recipient,version]);
    }else{
      const [[member]]=await c.query('SELECT email,role,status,is_deleted FROM users WHERE id=? FOR UPDATE',[memberId]);
      const [[binding]]=await c.query('SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked FROM line_bindings WHERE user_id=? FOR UPDATE',[memberId]);
      const [[history]]=await c.query('SELECT COUNT(*) n FROM orders WHERE user_id=?',[memberId]);
      if(!member||!/@example\.test$/.test(member.email)||member.role!=='user'||member.status!=='active'||member.is_deleted||Number(history.n)||!binding?.notifications_enabled||!binding.consent_at||binding.blocked||!/^U[a-f0-9]{32}$/.test(binding.line_user_id||''))throw Error('new_consented_synthetic_member_required');
      memberEmail=member.email;recipient=binding.line_user_id;version=binding.binding_version;
    }
    m.memberEmailHash=crypto.createHash('sha256').update(memberEmail).digest('hex');
    await c.query("INSERT INTO orders(id,user_id,receiver_name,receiver_phone,receiver_email,receiver_address,total_amount,order_status,payment_method,payment_status,shipped_at) VALUES(?,?,'P3 synthetic','0000000000','','Synthetic only',0,'已出貨','cash_on_delivery','待付款',NOW())",[orderId,memberId]);
    await c.query("INSERT INTO shipments(id,order_id,carrier_name,tracking_number,shipped_at) VALUES(?,?,'Synthetic',?,NOW())",[shipmentId,orderId,`P3-${runId.slice(0,8)}`]);
    await c.query("INSERT INTO notification_outbox(id,event_key,order_id,user_id,recipient_id,binding_version,payload,sender_mode,status,retry_key) VALUES(?,?,?,?,?,?,?,'line','pending',?)",[outboxId,`shipment:${shipmentId}:dispatched:v1`,orderId,memberId,recipient,version,JSON.stringify({type:'text',text:'P3 synthetic shipment notification'}),key]);
  });
  write(files.manifest,m);return {prepared:true,runId,memberId,orderId,shipmentId,outboxId:m.outboxId,lineApiCalled:false};
}
function approvalFields(cfg,m,ob){return {database:cfg.database,memberId:m.memberId,orderId:m.orderId,shipmentId:m.shipmentId,outboxId:m.outboxId,eventKey:ob.event_key,retryKey:ob.retry_key,bindingVersion:ob.binding_version,recipientId:ob.recipient_id,payload:ob.payload};}
async function preview(db,cfg,run){
  const {m,f,ob,order,shipment,member}=await loadRun(db,cfg,run),a=await audit(db,m);
  if(m.state!=='prepared'||ob.status!=='pending'||Number(ob.attempts)!==0||a.attempts.length||a.reservations.length||fs.existsSync(f.once))throw Error('fresh_unused_run_required');
  const [[binding]]=await db.query('SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked FROM line_bindings WHERE user_id=?',[m.memberId]);
  if(member.role!=='user'||eligible({outbox:ob,order,user:member,binding,shipment}))throw Error('target_no_longer_eligible');
  const approvalDigest=digest(approvalFields(cfg,m,ob));
  if(fs.existsSync(f.approval))throw Error('approval_already_exists');
  write(f.approval,{runId:run,database:cfg.database,approvalDigest,expiresAt:Date.now()+1200000},true);
  const payload=typeof ob.payload==='string'?JSON.parse(ob.payload):ob.payload;
  if(payload.type!=='text'||typeof payload.text!=='string')throw Error('unsupported_preview_payload');
  return {preview:'READY',runId:run,orderId:m.orderId,shipmentId:m.shipmentId,outboxId:m.outboxId,recipientMasked:ob.recipient_id.slice(0,4)+'****'+ob.recipient_id.slice(-4),message:payload.text,approvalDigest,reservationStrategy:'db',automaticRetry:false,lineApiCalled:false};
}
async function verifyRun(db,cfg,run){
  const {m,ob}=await loadRun(db,cfg,run),{attempts,reservations}=await audit(db,m);
  if(!['pending','processing','accepted','dead','uncertain','cancelled'].includes(ob.status))throw Error('unexpected_outbox_status');
  if(Number(ob.attempts)!==attempts.length||attempts.length>1)throw Error('attempt_count_mismatch');
  if(ob.status==='pending'&&(attempts.length||reservations.length))throw Error('pending_audit_mismatch');
  if(reservations.length&&!attempts.some(a=>a.lease_token===reservations[0].lease_token))throw Error('reservation_attempt_mismatch');
  const latest=attempts.at(-1);
  if(ob.status==='accepted'&&(!latest||latest.phase!=='accepted'||!latest.finished_at||reservations.length!==1))throw Error('accepted_audit_mismatch');
  if(ob.status==='processing'&&(!latest||ob.lease_token!==latest.lease_token))throw Error('processing_lease_mismatch');
  if(latest&&['accepted','rejected','uncertain','preflight_failed','reserve_failed'].includes(latest.phase)&&!latest.finished_at)throw Error('unfinished_terminal_attempt');
  if(['reserved','request_started','accepted','rejected','uncertain'].includes(latest?.phase)&&reservations.length!==1)throw Error('request_without_reservation');
  const expectedStatus={accepted:'accepted',rejected:'dead',uncertain:'uncertain',preflight_failed:'dead',reserve_failed:'dead'};
  if(['accepted','dead','uncertain'].includes(ob.status)&&(!latest?.finished_at||expectedStatus[latest.phase]!==ob.status))throw Error('terminal_outbox_attempt_mismatch');
  const finalize=ob.status==='processing'?(latest?.finished_at?'failed':'unknown'):latest?.finished_at?'success':'not_started';
  return {runId:run,outboxId:m.outboxId,status:ob.status,finalize,finalizeReported:m.result?.status==='finalize_failed'?'failed_or_commit_unknown':m.result?.status==='lease_lost'?'fenced':null,attempts:attempts.map(a=>({...a,finished_at:!!a.finished_at})),reservationCount:reservations.length,automaticRetry:false,anotherSendAllowed:false};
}
async function sendOnce(db,cfg,run){
  const {m,f,ob}=await loadRun(db,cfg,run),approval=read(f.approval),given=arg('--approval');
  if(arg('--confirm')!==`SEND-ONE-LINE-PUSH:${run}`||approval.runId!==run||approval.database!==cfg.database||approval.expiresAt<Date.now()||approval.approvalDigest!==given||digest(approvalFields(cfg,m,ob))!==given)throw Error('exact_unexpired_approval_required');
  const a=await audit(db,m);
  if(m.state!=='prepared'||ob.status!=='pending'||Number(ob.attempts)!==0||a.attempts.length||a.reservations.length||fs.existsSync(f.once))throw Error('single_send_already_used_or_invalid_state');
  let fetchImpl,accessToken;
  if(cfg.transport==='mock'){
    const url=new URL(process.env.P3_MOCK_URL||'');
    if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/push'||url.search||url.hash)throw Error('loopback_mock_required');
    accessToken='SYNTHETIC-P3-ACCEPTANCE';fetchImpl=(_url,options)=>fetch(url,options);
  }else{
    if(arg('--confirm-real-push')!==`APPROVED-REAL-PUSH:${run}`)throw Error('separate_real_push_approval_required');
    accessToken=process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;if(!accessToken)throw Error('secure_process_token_required');
    fetchImpl=cfg.fetchImpl||globalThis.fetch; // Imported synthetic test dependency; never populated from CLI/config JSON.
  }
  // Permanent local authorization marker supplements (never replaces) DB reservation.
  write(f.once,{runId:run,outboxId:m.outboxId,approvalDigest:given,reservedAt:new Date().toISOString()},true);
  m.state='send_started';write(f.manifest,m);
  const transaction=fn=>tx(db,fn);
  const fault=process.env.P3_ACCEPTANCE_FINALIZE_FAULT;
  if(fault&&cfg.transport!=='mock')throw Error('fault_injection_is_mock_only');
  const wrapped=async fn=>{
    let finalizing=false;
    const value=await transaction(async c=>fn({query:async(sql,v)=>{
      if(sql.startsWith('UPDATE notification_outbox SET status=?,last_result=')){
        finalizing=true;if(fault==='fail')throw Error('synthetic_finalize_failure');
      }
      return c.query(sql,v);
    }}));
    if(finalizing&&fault==='commit_unknown')throw Error('synthetic_finalize_commit_ack_lost');
    return value;
  };
  const sender=createLinePushSender({accessToken,fetchImpl,timeoutMs:cfg.transport==='mock'?1000:10000});
  const worker=await startLinePushWorker({transaction:wrapped,sender,dbReservation:true,database:cfg.database,journal:createFileJournal(f.journal),beforeClaim:cfg.guard});
  const diagnostics=[];
  const result=await worker.dispatchOne(m.outboxId,{expectedApprovalDigest:given,beforeRequest:async()=>{if(cfg.guard)await cfg.guard();const [[binding]]=await db.query('SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked FROM line_bindings WHERE user_id=?',[m.memberId]);if(!binding?.notifications_enabled||!binding.consent_at||binding.blocked||binding.line_user_id!==ob.recipient_id||binding.binding_version!==ob.binding_version)throw Error('binding_changed_before_request');},onDiagnostic:e=>{
    diagnostics.push({phase:e.phase,httpStatus:e.httpStatus||null,errorClass:/^[a-z_]{1,40}$/.test(e.errorClass||'')?e.errorClass:null});
  }});
  m.state=result.status;m.result={status:result.status,knownStatus:result.knownStatus||null,httpStatus:result.httpStatus||null};m.diagnostics=diagnostics;write(f.manifest,m);
  const snapshot=await verifyRun(db,cfg,run);
  return {...snapshot,result:m.result,diagnostics,requestMayHaveStarted:snapshot.reservationCount>0};
}
async function readinessRun(db,cfg,run){
  const {m,f,ob,order,shipment,member}=await loadRun(db,cfg,run),a=await audit(db,m),approval=read(f.approval);
  const given=arg('--approval');
  if(m.state!=='prepared'||ob.status!=='pending'||Number(ob.attempts)!==0||a.attempts.length||a.reservations.length||fs.existsSync(f.once))throw Error('fresh_unused_run_required');
  if(approval.runId!==run||approval.database!==cfg.database||approval.expiresAt<=Date.now()||approval.approvalDigest!==given||digest(approvalFields(cfg,m,ob))!==given)throw Error('exact_unexpired_approval_required');
  const [[binding]]=await db.query('SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked FROM line_bindings WHERE user_id=?',[m.memberId]);
  if(member.role!=='user'||eligible({outbox:ob,order,user:member,binding,shipment}))throw Error('target_no_longer_eligible');
  return {ready:true,runId:run,outboxId:m.outboxId,reservationStrategy:'db',tokenRead:false,lineApiCalled:false};
}
// Dependency injection is available only to imported local tests, never through CLI flags.
async function runOperation({db,cfg,mode,run,args=[]}){
  return context.run(args,async()=>{
    if(cfg.guard)await cfg.guard();
    await assertLineSchema(db.query.bind(db));
    const op={prepare,preview,'send-once':sendOnce,verify:verifyRun,cleanup,readiness:readinessRun}[mode];
    if(!op)throw Error('unsupported_mode');return op(db,cfg,run);
  });
}
async function cleanup(db,cfg,run){
  const {m,f}=await loadRun(db,cfg,run);
  await verifyRun(db,cfg,run);
  if(m.state==='cleaned')return {cleaned:true,idempotent:true,retainedAudit:true,retainedReservation:true};
  await tx(db,async c=>{
    const [[ob]]=await c.query('SELECT status FROM notification_outbox WHERE id=? FOR UPDATE',[m.outboxId]);
    // Cleanup is NOT reconciliation: never rewrite an active/unknown attempt or lease.
    if(!terminal.has(ob.status))throw Error('cleanup_requires_terminal_finalize_or_separate_manual_reconciliation');
    await verifyRun(c,cfg,run);
    await c.query("UPDATE notification_outbox SET user_id=NULL,recipient_id=NULL,binding_version=NULL,payload=JSON_OBJECT('type','text','text','[REDACTED P3 ACCEPTANCE]') WHERE id=?",[m.outboxId]);
    await c.query("UPDATE orders SET user_id=NULL,receiver_name='Synthetic',receiver_phone='0000000000',receiver_email='',receiver_address='Synthetic only' WHERE id=?",[m.orderId]);
    if(m.ownsMember){
      await c.query('UPDATE line_bindings SET notifications_enabled=0,line_user_id=NULL WHERE user_id=?',[m.memberId]);
      await c.query("UPDATE users SET status='disabled',is_deleted=1 WHERE id=?",[m.memberId]);
    }
  });
  m.state='cleaned';write(f.manifest,m);
  return {cleaned:true,outboxId:m.outboxId,retainedAudit:true,retainedReservation:true,permanentAuthorizationRetained:fs.existsSync(f.once)};
}
async function main(){
  const cfg=settings(),mode=process.argv[2];
  if(cfg.transport==='line')throw Error('real_acceptance_requires_clean_v2_context');
  if(!['prepare','preview','send-once','verify','cleanup'].includes(mode))throw Error('unsupported_mode');
  fs.mkdirSync(cfg.stateDir,{recursive:true,mode:0o700});
  const {stateDir,transport,...connection}=cfg,db=await mysql.createConnection({...connection,connectTimeout:3000,dateStrings:true});
  try{
    const [[server]]=await db.query('SELECT DATABASE() db,@@port port,@@bind_address bind_address,@@server_uuid uuid,@@datadir datadir');
    if(server.db!==cfg.database||Number(server.port)!==cfg.port||server.bind_address!=='127.0.0.1'||server.uuid!==process.env.P3_EXPECTED_SERVER_UUID||fs.realpathSync(server.datadir).toLowerCase()!==fs.realpathSync(process.env.P3_EXPECTED_DATADIR).toLowerCase())throw Error('server_identity_mismatch');
    await assertLineSchema(db.query.bind(db));
    const output=mode==='prepare'?await prepare(db,cfg):await ({preview, 'send-once':sendOnce,verify:verifyRun,cleanup})[mode](db,cfg,arg('--run'));
    console.log(JSON.stringify(output));
    if(mode==='send-once'&&(output.status!=='accepted'||output.finalize!=='success'))process.exitCode=2;
  }finally{await db.end();}
}
if(require.main===module)main().catch(e=>{const allowed=/^[a-z_]+$/;console.error(JSON.stringify({failed:true,errorClass:allowed.test(e.message)?e.message:'acceptance_operation_failed',automaticRetry:false}));process.exitCode=1;});
module.exports={settings,stateFiles,verifyRun,runOperation};
