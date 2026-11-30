'use strict';
const {assertLineSchema}=require('./line-push-schema');
// This separate API has no transaction/repair/sender dependency and only SELECTs.
async function diagnoseLinePush(query){
  await assertLineSchema(query);
  const [outbox]=await query("SELECT id,status,lease_token,retry_key,attempts,(lease_until IS NULL OR lease_until<NOW(3)) AS lease_expired FROM notification_outbox WHERE sender_mode='line'");
  const [attempts]=await query("SELECT id,outbox_id,lease_token,retry_key,phase,outcome,http_status,error_class,finished_at FROM notification_attempts WHERE sender_mode='line'");
  const [reservations]=await query('SELECT retry_key,outbox_id,lease_token FROM notification_send_reservations');
  const findings=[];
  const add=(o,a,finding)=>findings.push({outboxId:Number(o?.id||a?.outbox_id),leaseToken:a?.lease_token||o?.lease_token||null,retryKey:a?.retry_key||o?.retry_key||null,phase:a?.phase||null,finding,repairEnabled:false});
  const terminal={accepted:'accepted',rejected:'dead',uncertain:'uncertain',preflight_failed:'dead',reserve_failed:'dead'};
  for(const o of outbox){
    const list=attempts.filter(a=>Number(a.outbox_id)===Number(o.id)),a=list.find(a=>a.lease_token===o.lease_token)||list.at(-1);
    if(Number(o.attempts)!==list.length)add(o,a,'attempt_count_mismatch');
    if(o.status==='processing'){
      if(!a||a.lease_token!==o.lease_token)add(o,a,'processing_attempt_lease_mismatch');
      if(Number(o.lease_expired))add(o,a,'processing_timeout');
      if(a?.finished_at)add(o,a,'finalize_failed_recorded_attempt');
      else if(Number(o.lease_expired)&&a?.phase==='request_started')add(o,a,'possible_finalize_failure_or_inflight_result_unknown');
    }
    if(o.status==='uncertain')add(o,a,'uncertain_manual_investigation');
    for(const attempt of list){
      if(!['claimed','reserved','request_started','accepted','rejected','uncertain','preflight_failed','reserve_failed'].includes(attempt.phase))add(o,attempt,'unknown_attempt_phase');
      if(attempt.retry_key!==o.retry_key)add(o,attempt,'attempt_retry_key_mismatch_or_legacy');
      if(!attempt.finished_at&&o.status!=='processing')add(o,attempt,'unfinished_attempt_with_terminal_outbox');
      if(attempt.finished_at&&terminal[attempt.phase]&&o.status!=='processing'&&o.status!==terminal[attempt.phase])add(o,attempt,'attempt_outbox_status_mismatch');
      if(['reserved','request_started','accepted','rejected','uncertain'].includes(attempt.phase)&&!reservations.some(r=>r.retry_key===attempt.retry_key&&Number(r.outbox_id)===Number(o.id)&&r.lease_token===attempt.lease_token))add(o,attempt,'missing_or_mismatched_reservation');
    }
  }
  for(const r of reservations){
    const o=outbox.find(o=>Number(o.id)===Number(r.outbox_id)),a=attempts.find(a=>a.lease_token===r.lease_token);
    if(!o||!a||Number(a.outbox_id)!==Number(r.outbox_id)||o.retry_key!==r.retry_key||a.retry_key!==r.retry_key)add(o,{outbox_id:r.outbox_id,lease_token:r.lease_token,retry_key:r.retry_key},'reservation_outbox_attempt_mismatch');
  }
  return {readOnly:true,repairEnabled:false,findings};
}
module.exports={diagnoseLinePush};
