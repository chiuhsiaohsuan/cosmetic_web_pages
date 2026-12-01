'use strict';

// Diagnose mode only issues SELECT statements. Repair mode is explicit, evidence-gated and fenced by lease_token.
// Nothing here ever re-queues, re-sends, or converts an uncertain result to accepted/failed.
const STUCK_SQL=`SELECT o.id AS outbox_id,o.lease_token,(o.lease_until IS NULL OR o.lease_until<NOW(3)) AS lease_expired,a.phase,a.outcome,a.finished_at,a.http_status,(a.retry_key IS NOT NULL AND a.retry_key=o.retry_key) AS protocol_ok
FROM notification_outbox o LEFT JOIN notification_attempts a ON a.lease_token=o.lease_token
WHERE o.sender_mode='line' AND o.status='processing' ORDER BY o.id`;
const ORPHAN_ATTEMPT_SQL=`SELECT o.id AS outbox_id,o.status,a.phase,a.outcome
FROM notification_outbox o JOIN notification_attempts a ON a.outbox_id=o.id
WHERE o.sender_mode='line' AND a.sender_mode='line' AND a.finished_at IS NULL AND o.status<>'processing' ORDER BY o.id`;
const ACCEPTED_MISMATCH_SQL=`SELECT o.id AS outbox_id,o.status,a.phase,a.outcome
FROM notification_outbox o JOIN notification_attempts a ON a.outbox_id=o.id
WHERE o.sender_mode='line' AND a.finished_at IS NOT NULL AND ((o.status='accepted' AND a.phase<>'accepted') OR (a.phase='accepted' AND o.status NOT IN ('accepted','processing'))) ORDER BY o.id`;

function stuckFinding(r){
  if(!Number(r.lease_expired))return null;
  const base={outboxId:Number(r.outbox_id),phase:r.phase||null};
  if(!r.phase)return {...base,finding:'missing_attempt',repairActions:[]};
  if(r.finished_at)return {...base,finding:'finalize_failed_known_result',repairActions:['finalize_from_attempt']};
  if(r.phase==='request_started')return {...base,finding:'uncertain_in_flight',repairActions:['mark_uncertain'],note:'request may have reached LINE; verify by phone/LINE console, never resend'};
  if(r.phase==='reserved')return {...base,finding:'crash_after_reservation_before_http',repairActions:Number(r.protocol_ok)?['mark_not_sent_dead']:[],note:'phase=reserved is protocol-ordering inference, not proof; repair also needs operator evidence from LINE/mock logs'};
  return {...base,finding:'crash_before_reservation_unverified',repairActions:[],note:'check the file/DB reservation before concluding anything'};
}
const terminalFor={accepted:'accepted',rejected:'dead',uncertain:'uncertain',preflight_failed:'dead',reserve_failed:'dead'};

const NO_REQUEST_EVIDENCE=['line_console_no_request','mock_log_no_request'];
function createLineReconciler({query,transaction,enableRepair=false}={}){
  async function diagnose(){
    const [stuck]=await query(STUCK_SQL),[orphans]=await query(ORPHAN_ATTEMPT_SQL),[mismatch]=await query(ACCEPTED_MISMATCH_SQL);
    const findings=[];
    for(const r of stuck){const f=stuckFinding(r);if(f)findings.push(f);}
    for(const r of orphans)findings.push({outboxId:Number(r.outbox_id),phase:r.phase,finding:'unfinished_attempt_with_terminal_outbox',repairActions:[]});
    for(const r of mismatch)findings.push({outboxId:Number(r.outbox_id),phase:r.phase,finding:'attempt_outbox_status_mismatch',repairActions:[]});
    return {readOnly:true,findings};
  }
  async function repair({outboxId,action,confirm,evidence=null}){
    if(enableRepair!==true)throw Error('repair_disabled');
    if(!Number.isSafeInteger(Number(outboxId))||Number(outboxId)<1)throw Error('outboxId required');
    if(!['finalize_from_attempt','mark_uncertain','mark_not_sent_dead'].includes(action))throw Error('unsupported repair action');
    if(confirm!==`REPAIR-OUTBOX:${Number(outboxId)}:${action}`)throw Error('explicit confirmation required');
    return transaction(async c=>{
      const [[r]]=await c.query(`SELECT o.id AS outbox_id,o.status,o.lease_token,(o.lease_until IS NULL OR o.lease_until<NOW(3)) AS lease_expired,      a.phase,a.finished_at,(a.retry_key IS NOT NULL AND a.retry_key=o.retry_key) AS protocol_ok
FROM notification_outbox o LEFT JOIN notification_attempts a ON a.lease_token=o.lease_token WHERE o.id=? AND o.sender_mode='line' FOR UPDATE`,[outboxId]);
      if(!r||r.status!=='processing'||!r.lease_token||!Number(r.lease_expired)||!r.phase)return {repaired:false,reason:'not_repairable_state'};
      let status,result,attemptSql=null;
      if(action==='finalize_from_attempt'){
        if(!r.finished_at||!terminalFor[r.phase])return {repaired:false,reason:'no_recorded_final_result'};
        status=terminalFor[r.phase];result='reconciled_'+r.phase;
      }else if(action==='mark_uncertain'){
        if(!['request_started','claimed'].includes(r.phase)||r.finished_at)return {repaired:false,reason:'phase_not_uncertain'};
        status='uncertain';result='manual_reconcile_uncertain';attemptSql="UPDATE notification_attempts SET outcome='manual_reconcile_uncertain',finished_at=NOW(3) WHERE lease_token=? AND finished_at IS NULL";
      }else{
        if(r.phase!=='reserved'||r.finished_at)return {repaired:false,reason:'phase_not_reserved'};
        if(!Number(r.protocol_ok))return {repaired:false,reason:'insufficient_durable_evidence'};
        if(!NO_REQUEST_EVIDENCE.includes(evidence))return {repaired:false,reason:'operator_evidence_required'};
        status='dead';result='recovered_not_sent_before_http';attemptSql="UPDATE notification_attempts SET outcome='manual_not_sent_before_http',finished_at=NOW(3) WHERE lease_token=? AND finished_at IS NULL";
      }
      if(attemptSql)await c.query(attemptSql,[r.lease_token]);
      const [done]=await c.query("UPDATE notification_outbox SET status=?,last_result=?,lease_token=NULL,lease_until=NULL,finished_at=NOW(3) WHERE id=? AND status='processing' AND lease_token=?",[status,result,outboxId,r.lease_token]);
      return done?.affectedRows===1?{repaired:true,status,lastResult:result}:{repaired:false,reason:'fenced'};
    });
  }
  return {diagnose,repair};
}
module.exports={createLineReconciler};
