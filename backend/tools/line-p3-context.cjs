'use strict';
// No .env loading; no server starts or database writes in readiness.
const fs=require('node:fs'),path=require('node:path');
const mysql=require('mysql2/promise');
const sec=require('../services/line-p3-isolation');
const {loadP3Config,checkP3Identity,checkP3Member}=require('../services/line-p3-config');
const {assertLineSchema,assertReservationPolicy}=require('../services/line-push-schema');
const {runOperation,stateFiles}=require('../test/line-push-acceptance.cjs');
function argument(args,k){const i=args.indexOf(k);return i<0?null:args[i+1];}
async function openContext(file,{role='readonly',requireBinding=false,connect=mysql.createConnection,checkAcl=sec.aclCheck}={}){
  const config=loadP3Config(file,{requireBinding});
  if(config.version!==2)throw Error('p3_approved_clean_database_required');
  const plan=sec.read(config.security.planFile);
  const {planDigest,baselineDigest}=loadLocalTrust(config,plan,{checkAcl});
  sec.assertPlan(plan,planDigest);checkAcl(plan);
  if(config.target.database!==plan.database||config.target.serverUuid!==plan.server.uuid||config.privateStateDirectory!==plan.paths.state||require('node:path').resolve(config.security.baselineFile)!==require('node:path').resolve(plan.paths.baseline,'initial-baseline.json'))throw Error('p3_config_plan_scope_mismatch');
  const baseline=sec.read(config.security.baselineFile);sec.checkBaseline(baseline,plan,planDigest,baselineDigest);
  assertReservationPolicy(true);
  const reservationConfigured=config.security.environmentFile?(config.dbReservation===true&&(!process.env.LINE_DB_RESERVATION||process.env.LINE_DB_RESERVATION==='true')):process.env.LINE_DB_RESERVATION==='true';
  if(!process.env.P3_TEST_USER||!process.env.P3_TEST_PASSWORD||!reservationConfigured)throw Error('p3_process_credentials_and_db_reservation_required');
  const {serverUuid,...target}=config.target;
  if(process.env.P3_TEST_USER!==plan.accounts[role].user)throw Error('p3_runtime_account_rejected');
  const db=await connect({...target,user:process.env.P3_TEST_USER,password:process.env.P3_TEST_PASSWORD,connectTimeout:3000,dateStrings:true,multipleStatements:false});
  const guard=memberId=>sec.runtimeGuard({query:db.query.bind(db),plan,baseline,planDigest,baselineDigest,role,checkAcl,memberId});
  try{await guard();return {config,db,plan,guard,cfg:{...config.target,database:config.target.database,stateDir:config.privateStateDirectory,storage:plan.paths,databaseId:plan.databaseId,baselineDigest,guard:()=>guard(config.memberId),transport:'line'}};}catch(e){await db.end();throw e;}
}
function loadLocalTrust(config,plan,{checkAcl=sec.aclCheck,read=sec.read}={}){
  if(!config.security.environmentFile)return {planDigest:process.env.P3_APPROVED_PLAN_DIGEST,baselineDigest:process.env.P3_APPROVED_BASELINE_DIGEST};
  sec.assertPlan(plan,null,{approved:false});
  const expected=path.resolve(plan.paths.baseline,'environment.json');
  if(path.resolve(config.security.environmentFile)!==expected||path.resolve(config.security.planFile)!==path.resolve(plan.paths.baseline,'approved-plan.json'))throw Error('p3_local_environment_scope_mismatch');
  // Trust comes from the existing private directory/file ACL, not a user-entered digest.
  checkAcl(plan);
  const record=read(expected);
  if(record.kind!=='p3-local-initialization'||record.completed!==true||record.database!==plan.database||record.databaseId!==plan.databaseId||record.planDigest!==sec.hash(plan)||! /^[a-f0-9]{64}$/.test(record.baselineDigest||''))throw Error('p3_local_environment_invalid');
  sec.assertPlan(plan,record.planDigest);
  return {planDigest:record.planDigest,baselineDigest:record.baselineDigest};
}
async function checkBindingEvidence(db,config){
  const [[b]]=await db.query('SELECT binding_version,notifications_enabled,consent_at,blocked,line_user_id FROM line_bindings WHERE user_id=?',[config.memberId]);
  const evidence=JSON.parse(fs.readFileSync(path.join(config.privateStateDirectory,`p3-friendship-${config.memberId}.json`),'utf8'));
  if(evidence.configDigest!==config.configDigest||evidence.memberId!==config.memberId||evidence.bindingVersion!==b?.binding_version||!Number.isFinite(evidence.confirmedAt)||!Number.isFinite(evidence.expiresAt)||evidence.confirmedAt>Date.now()||evidence.expiresAt<=Date.now()||evidence.expiresAt-evidence.confirmedAt>1800000||!b.notifications_enabled||!b.consent_at||b.blocked||!/^U[a-f0-9]{32}$/.test(b.line_user_id||''))throw Error('fresh_oauth_friendship_evidence_required');
}
async function execute(args,{stdinToken}={}){
  const mode=args[0],file=argument(args,'--config');
  if(!['readiness','prepare','preview','send-once','verify','cleanup'].includes(mode)||!file)throw Error('explicit_p3_mode_and_config_required');
  const {config,db,cfg,guard}=await openContext(file,{role:mode==='verify'||mode==='readiness'&&!args.includes('--for-send')?'readonly':'service',requireBinding:['prepare','preview','send-once'].includes(mode)});
  try{
    const run=argument(args,'--run');
    if(mode==='readiness'&&!run){
      const [[member]]=await db.query('SELECT id,email,role,status,is_deleted,password FROM users WHERE id=?',[config.memberId]);
      if(member)await guard(config.memberId);
      const [[counts]]=await db.query('SELECT (SELECT COUNT(*) FROM notification_attempts) AS attempts,(SELECT COUNT(*) FROM notification_send_reservations) AS reservations');
      const [[binding]]=await db.query('SELECT line_user_id,notifications_enabled,consent_at,blocked FROM line_bindings WHERE user_id=?',[config.memberId]);
      return {schemaReady:true,databaseIdentityMatch:true,baselineVerified:true,memberEligible:!!member,bindingReady:!!(binding?.line_user_id&&binding.notifications_enabled&&binding.consent_at&&!binding.blocked),attempts:Number(counts.attempts),reservations:Number(counts.reservations),dbReservation:true,readOnly:true,sendReady:false};
    }
    await checkP3Member(db.query.bind(db),config,{fresh:mode==='prepare'});
    await guard(config.memberId);
    if(run){const manifest=JSON.parse(fs.readFileSync(stateFiles(cfg,run).manifest,'utf8'));if(manifest.memberId!==config.memberId||manifest.transport!=='line')throw Error('p3_run_member_mismatch');}
    if(['prepare','preview','readiness','send-once'].includes(mode))await checkBindingEvidence(db,config);
    if(mode==='prepare'&&Number(argument(args,'--member'))!==config.memberId)throw Error('explicit_p3_member_required');
    if(mode==='send-once'){
      // SELECT preflight runs before reading stdin; public wrapper also preflights before Get-Secret.
      await runOperation({db,cfg,mode:'readiness',run,args});
      if(!stdinToken||argument(args,'--confirm-real-push')!==`APPROVED-REAL-PUSH:${run}`)throw Error('explicit_real_send_approval_required');
      const token=await stdinToken();
      if(typeof token!=='string'||! /^[\x21-\x7e]{1,2048}$/.test(token))throw Error('secure_pipe_token_required');
      process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN=token;
    }
    return await runOperation({db,cfg,mode,run,args});
  }finally{delete process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;await db.end();}
}
async function pipeToken(){
  let result='';for await(const b of process.stdin){result+=b.toString('ascii');if(result.length>2048)throw Error('secure_pipe_token_required');}return result;
}
const safeClasses=new Set(['p3_configuration_not_ready','p3_approved_clean_database_required','p3_plan_approval_required','p3_acl_verification_failed','p3_new_plan_invalid','p3_config_plan_scope_mismatch','p3_runtime_account_rejected','p3_missing_or_excess_grant','p3_excess_or_unreviewed_grant','p3_initialization_evidence_required','p3_clean_baseline_invalid','p3_schema_digest_mismatch','p3_new_database_identity_mismatch','p3_synthetic_member_origin_required','p3_unregistered_member_detected','fresh_oauth_friendship_evidence_required','exact_unexpired_approval_required','fresh_unused_run_required']);
function safeError(e){return {failed:true,errorClass:safeClasses.has(e?.message)?e.message:'p3_operation_failed',automaticRetry:false};}
if(require.main===module)execute(process.argv.slice(2),{stdinToken:pipeToken}).then(x=>{console.log(JSON.stringify(x));if(x.status&&!(x.status==='accepted'&&x.finalize==='success')&&process.argv[2]==='send-once')process.exitCode=2;}).catch(e=>{console.log(JSON.stringify(safeError(e)));process.exitCode=1;});
module.exports={openContext,checkBindingEvidence,execute,safeError,loadLocalTrust};
