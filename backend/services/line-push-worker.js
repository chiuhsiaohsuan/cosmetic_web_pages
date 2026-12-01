'use strict';

const crypto=require('node:crypto');
const fs=require('node:fs');
const {digest:approvalDigest}=require('./line-push-approval');
const {assertLineSchema,assertReservationPolicy}=require('./line-push-schema');
const diagnostic=(hook,phase,data={})=>{try{hook?.({phase,...data});}catch{}};
const maskId=v=>typeof v==='string'&&v.length>8?v.slice(0,4)+'****'+v.slice(-4):null;
const safeClasses=new Set(['preflight_validation_failed','request_reservation_failed','reservation','timeout','dns','dns_error','tls','tls_error','connection','connection_error','request_construction','request_construction_error','network','network_error','network_result_uncertain','server_error','conflict_without_accepted_request_id','unexpected_response','worker_exception']);
const safeClass=value=>safeClasses.has(value)?value:null;
const eligible=({outbox,order,user,binding,shipment})=>{
  if(!outbox||!order||!user||!binding||!shipment)return 'record_missing';
  if(outbox.sender_mode!=='line')return 'sender_mode_mismatch';
  if(!['pending','retry'].includes(outbox.status))return 'outbox_not_sendable';
  if(order.order_status!=='已出貨'||!shipment.shipped_at)return 'shipment_not_dispatched';
  if(order.user_id==null||Number(order.user_id)!==Number(outbox.user_id)||Number(shipment.order_id)!==Number(order.id)||Number(user.id)!==Number(outbox.user_id))return 'order_member_mismatch';
  if(user.status!=='active'||user.is_deleted)return 'member_inactive';
  if(!binding.line_user_id||binding.line_user_id!==outbox.recipient_id||binding.binding_version!==outbox.binding_version)return 'binding_changed';
  if(!binding.notifications_enabled||!binding.consent_at)return 'consent_disabled';
  if(binding.blocked)return 'official_account_blocked';
  return null;
};
// Append-only local journal of a KNOWN HTTP result when the DB finalize could not be written.
// Contains no token, recipient or payload.
function createFileJournal(file){
  return entry=>{fs.appendFileSync(file,JSON.stringify({...entry,journaledAt:new Date().toISOString()})+'\n',{mode:0o600});};
}
// Attempt phases: claimed -> reserved -> request_started -> accepted | rejected | uncertain
//                 claimed -> preflight_failed | reserve_failed
function classify(result){
  switch(result.kind){
    case 'not_sent':return {status:'dead',outcome:'not_sent_pre_request',phase:result.errorClass==='preflight_validation_failed'?'preflight_failed':'reserve_failed'};
    case 'accepted':return {status:'accepted',outcome:'accepted_by_line',phase:'accepted'};
    case 'already_accepted':return {status:'accepted',outcome:'retry_key_already_accepted',phase:'accepted'};
    case 'permanent_failure':return {status:'dead',outcome:'permanent_rejection',phase:'rejected'};
    case 'rate_limited':return {status:'dead',outcome:'rate_limited_manual_review',phase:'rejected'};
    case 'uncertain':return {status:'uncertain',outcome:('uncertain_'+(safeClass(result.errorClass)||safeClass(result.reason)||'unknown')).slice(0,40),phase:'uncertain'};
    default:return {status:'uncertain',outcome:'uncertain_unsupported_sender_result',phase:'uncertain'};
  }
}
function createLinePushWorker({transaction,sender,now=()=>Date.now(),timeoutWindowMs=23*60*60*1000,maxAttempts=8,journal=null,dbReservation=true,finalizeTries=3,database=process.env.DB_NAME,beforeClaim=null,validateClaim=null,requireFriendship=false}={}){
  if(typeof transaction!=='function')throw Error('Transaction function is required');
  if(!sender||sender.mode!=='line'||typeof sender.send!=='function')throw Error('An explicit LINE sender is required');
  assertReservationPolicy(dbReservation);
  let schemaOk=false;
  // Refuses to run before any Claim when migration 005 is missing, instead of failing with a SQL error mid-send.
  async function assertSchemaReady(){
    if(schemaOk)return;
    await transaction(c=>assertLineSchema(c.query.bind(c)));
    schemaOk=true;
  }
  // retryTransient is accepted for compatibility but ignored: a request that may have reached LINE is never re-sent automatically.
  async function dispatchOne(outboxId,{expectedApprovalDigest=null,beforeRequest=null,onDiagnostic=null}={}){
    if(!Number.isSafeInteger(Number(outboxId))||Number(outboxId)<1)throw Error('A single outbox ID is required');
    await assertSchemaReady();
    if(beforeClaim)await beforeClaim();
    // ---- Claim: short transaction; committed before any HTTP ----
    const claim=await transaction(async c=>{
      const [[candidate]]=await c.query('SELECT id,order_id,user_id FROM notification_outbox WHERE id=?',[outboxId]);
      if(!candidate)return {status:'not_found',sent:false};
      const [[order]]=await c.query('SELECT id,user_id,order_status FROM orders WHERE id=? FOR UPDATE',[candidate.order_id]);
      const [[user]]=await c.query('SELECT id,status,is_deleted FROM users WHERE id=? FOR UPDATE',[candidate.user_id]);
      const [[binding]]=await c.query(`SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked${requireFriendship?',friendship_confirmed_at':''} FROM line_bindings WHERE user_id=? FOR UPDATE`,[candidate.user_id]);
      const [[shipment]]=await c.query('SELECT id,order_id,carrier_name,tracking_number,shipped_at FROM shipments WHERE order_id=? ORDER BY id LIMIT 1 FOR UPDATE',[candidate.order_id]);
      const [[row]]=await c.query('SELECT * FROM notification_outbox WHERE id=? FOR UPDATE',[outboxId]);
      if(!row)return {status:'not_found',sent:false};
      if(validateClaim){const reason=await validateClaim(c,{outbox:row,order,user,binding,shipment});if(reason)return {status:reason,sent:false};}
      if(requireFriendship&&!binding?.friendship_confirmed_at)return {status:'friendship_not_confirmed',sent:false};
      const reason=eligible({outbox:row,order,user,binding,shipment});
      if(reason){
        if(row.sender_mode==='line'&&['pending','retry'].includes(row.status))await c.query("UPDATE notification_outbox SET status='cancelled',last_result=?,finished_at=NOW(3),lease_token=NULL,lease_until=NULL WHERE id=? AND status IN ('pending','retry')",[reason,row.id]);
        return {status:reason==='outbox_not_sendable'||reason==='sender_mode_mismatch'?reason:'cancelled',sent:false,reason};
      }
      if(row.first_attempt_at&&now()-new Date(row.first_attempt_at).getTime()>=timeoutWindowMs||row.attempts>=maxAttempts){
        await c.query("UPDATE notification_outbox SET status='uncertain',last_result='retry_budget_or_window_exhausted',finished_at=NOW(3),lease_token=NULL,lease_until=NULL WHERE id=?",[row.id]);
        return {status:'uncertain',sent:false,reason:'retry_budget_or_window_exhausted'};
      }
      let payload;try{payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;}catch{return {status:'dead',sent:false,reason:'invalid_payload'};}
      if(!payload||payload.type!=='text'||typeof payload.text!=='string')return {status:'dead',sent:false,reason:'unsupported_payload'};
      // Internal source metadata is never sent to LINE.
      if(validateClaim)payload={type:'text',text:payload.text};
      if(expectedApprovalDigest){
        const actual=approvalDigest({database,memberId:row.user_id,orderId:order.id,shipmentId:shipment.id,outboxId:row.id,eventKey:row.event_key,retryKey:row.retry_key,bindingVersion:row.binding_version,recipientId:row.recipient_id,payload});
        if(!/^[a-f0-9]{64}$/.test(expectedApprovalDigest)||actual!==expectedApprovalDigest)return {status:'approval_mismatch',sent:false,reason:'approved_snapshot_changed'};
      }
      const lease=crypto.randomUUID(),attempt=(Number(row.attempts)||0)+1;
      const [moved]=await c.query("UPDATE notification_outbox SET status='processing',sender_mode='line',attempts=?,lease_token=?,lease_until=DATE_ADD(NOW(3),INTERVAL 60 SECOND),first_attempt_at=COALESCE(first_attempt_at,NOW(3)) WHERE id=? AND status IN ('pending','retry')",[attempt,lease,row.id]);
      if(moved?.affectedRows!==1)return {status:'claim_lost',sent:false};
      await c.query("INSERT INTO notification_attempts(outbox_id,lease_token,sender_mode,outcome,phase,retry_key) VALUES(?,?,'line','started','claimed',?)",[row.id,lease,row.retry_key]);
      return {__claim:{outboxId:Number(row.id),orderId:order.id,userId:row.user_id,retryKey:row.retry_key,recipient:row.recipient_id,payload,lease,attempt}};
    });
    if(!claim.__claim)return claim;
    const {retryKey,recipient,payload,lease,attempt}=claim.__claim;
    diagnostic(onDiagnostic,'preflight_passed',{outboxId:Number(outboxId),attempt});
    diagnostic(onDiagnostic,'claim_committed',{outboxId:Number(outboxId),attempt});
    // ---- Send: no DB transaction is open while HTTP runs ----
    const setPhase=phase=>transaction(c=>c.query("UPDATE notification_attempts SET phase=? WHERE lease_token=? AND finished_at IS NULL",[phase,lease]));
    let started=false,cancelledBeforeRequest=false;
    // Same users -> bindings -> outbox lock order as consent changes. This is the
    // authorization boundary: after request_started commits, preserve the HTTP result.
    const checkCurrent = markStarted => transaction(async c=>{
      const {userId}=claim.__claim;
      const [[user]]=await c.query('SELECT id,status,is_deleted FROM users WHERE id=? FOR UPDATE',[userId]);
      const [[binding]]=await c.query(`SELECT line_user_id,binding_version,notifications_enabled,consent_at,blocked${requireFriendship?',friendship_confirmed_at':''} FROM line_bindings WHERE user_id=? FOR UPDATE`,[userId]);
      const [[row]]=await c.query('SELECT * FROM notification_outbox WHERE id=? FOR UPDATE',[outboxId]);
      if(!row||row.status!=='processing'||row.lease_token!==lease||!user||user.status!=='active'||user.is_deleted||
        !binding||binding.line_user_id!==recipient||binding.binding_version!==row.binding_version||
        row.recipient_id!==recipient||!binding.notifications_enabled||!binding.consent_at||binding.blocked||requireFriendship&&!binding.friendship_confirmed_at) return false;
      if(markStarted)await c.query('UPDATE notification_attempts SET phase=? WHERE lease_token=? AND finished_at IS NULL',['request_started',lease]);
      return true;
    });
    const requireCurrent = async markStarted => {
      if(!await checkCurrent(markStarted)){cancelledBeforeRequest=true;throw Error('recipient_no_longer_eligible');}
    };
    const onRequestStart=async()=>{
      await requireCurrent(false);
      if(beforeRequest)await beforeRequest();
      if(dbReservation)await transaction(c=>c.query('INSERT INTO notification_send_reservations(retry_key,outbox_id,lease_token) VALUES(?,?,?)',[retryKey,outboxId,lease]));
      await setPhase('reserved');
      // Persisted BEFORE fetch: from here on the request may have reached LINE.
      await requireCurrent(true);
      started=true;
    };
    let result;
    try{result=await sender.send({headers:{'X-Line-Retry-Key':retryKey},body:{to:recipient,messages:[payload]}},{onRequestStart,onDiagnostic});}
    catch{result={kind:'uncertain',status:0,retryable:false,reason:'network_error',errorClass:'worker_exception'};diagnostic(onDiagnostic,'sender_exception',{errorClass:'worker_exception'});}
    const {status,outcome,phase}=cancelledBeforeRequest&&!started
      ?{status:'cancelled',outcome:'recipient_no_longer_eligible',phase:'cancelled'}:classify(result);
    const httpStatus=Number.isInteger(result.status)&&result.status>0?result.status:null;
    const requestId=result.acceptedRequestId||result.requestId||null;
    const errorClass=safeClass(result.classification)||safeClass(result.errorClass)||safeClass(result.reason);
    const entry={outboxId:Number(outboxId),attempt,leaseToken:lease,retryKey,attemptPhase:phase,outcome,status,httpStatus,requestIdMasked:maskId(requestId),errorClass:errorClass&&String(errorClass).slice(0,40)};
    // ---- Finalize: fenced by lease_token; retried; never relies on memory alone ----
    let fenced=false,lastError=false;
    for(let i=0;i<Math.max(1,finalizeTries);i++){
      try{
        fenced=await transaction(async c=>{
          await c.query('UPDATE notification_attempts SET outcome=?,phase=?,http_status=?,request_id=?,error_class=?,finished_at=NOW(3) WHERE lease_token=?',[outcome,phase,httpStatus,requestId,entry.errorClass,lease]);
          const [done]=await c.query("UPDATE notification_outbox SET status=?,last_result=?,lease_token=NULL,lease_until=NULL,finished_at=NOW(3) WHERE id=? AND status='processing' AND lease_token=?",[status,outcome,outboxId,lease]);
          if(done?.affectedRows===1)return false;
          // A previous finalize whose commit acknowledgement was lost may already have stored exactly this result.
          const [[cur]]=await c.query('SELECT status,last_result,lease_token FROM notification_outbox WHERE id=?',[outboxId]);
          return !(cur&&cur.status===status&&cur.last_result===outcome&&cur.lease_token==null);
        });
        lastError=false;break;
      }catch{lastError=true;}
    }
    const view={status,sent:status==='accepted',httpStatus,requestIdMasked:entry.requestIdMasked};
    if(lastError||fenced){
      const kind=lastError?'finalize_failed':'lease_lost';
      let journaled=false;try{if(journal){journal({...entry,finalize:kind});journaled=true;}}catch{}
      diagnostic(onDiagnostic,kind,{...entry,journaled});
      return {...view,status:kind,knownStatus:status,knownOutcome:outcome,journaled};
    }
    diagnostic(onDiagnostic,'attempt_persisted',{outboxId:entry.outboxId,status,outcome,attemptPhase:phase,httpStatus,requestIdMasked:entry.requestIdMasked});
    return view;
  }
  return {dispatchOne,assertSchemaReady};
}
async function startLinePushWorker(options){const worker=createLinePushWorker(options);await worker.assertSchemaReady();return worker;}
module.exports={createLinePushWorker,startLinePushWorker,createFileJournal,eligible,classify};
