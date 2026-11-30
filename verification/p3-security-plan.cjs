'use strict';
// OFFLINE PREVIEW ONLY. No database driver, credential reader, network, process launcher or ACL setter.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const DB='cosmetic_test_line_p3_1ab2076ee776d555';
const ROOT=path.resolve(__dirname,'..');
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const json=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const error=code=>{throw Error(code);};
const SOURCES=['backend/services/line.js','backend/services/line-p3-config.js','backend/services/line-p3-binding.js','backend/services/line-push-worker.js','backend/services/line-push-schema.js','backend/services/line-push-diagnostics.js','backend/tools/line-p3-context.cjs','backend/tools/line-p3-binding-server.cjs','backend/test/line-push-acceptance.cjs'];
const TABLES={
 users:{readonly:['SELECT'],service:['SELECT','UPDATE'],why:'member authentication/eligibility; UPDATE required by current FOR UPDATE (not member provisioning)'},
 orders:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE'],why:'eligibility, real prepare and deidentifying cleanup'},
 shipments:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE'],why:'prepare; UPDATE required by current FOR UPDATE, no explicit shipment UPDATE'},
 line_bindings:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE'],why:'binding start/complete/status and consent/version checks'},
 line_link_requests:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE','DELETE'],why:'new member OAuth state lifecycle; readonly aggregate privacy inspection'},
 line_binding_audit:{readonly:['SELECT'],service:['INSERT'],why:'immutable binding audit insert; readonly aggregate provenance inspection'},
 notification_outbox:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE'],why:'exact-run prepare/claim/finalize/verify/cleanup'},
 notification_attempts:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE'],why:'claim, phase and finalize audit'},
 notification_send_reservations:{readonly:['SELECT'],service:['SELECT','INSERT'],why:'permanent unique reservation; never UPDATE or DELETE'}
};
function sqlPreview(){
 const lines=['-- REVIEW ONLY. This file is never executed by the preview tool.','-- Administrator executes approved operations separately; passwords are memory-bound parameters.','-- No IF NOT EXISTS: an existing account must fail and be investigated.','-- No global/database wildcard grants; table-qualified scope is exact (database contains underscores).'];
 for(const [role,user] of [['readonly','p3_readiness_v1'],['service','p3_binding_acceptance_v1']]){
  lines.push(`-- CREATE USER '${user}'@'127.0.0.1' IDENTIFIED WITH caching_sha2_password BY <SECURE_INTERACTIVE_PARAMETER> ACCOUNT LOCK;`);
  for(const [table,p] of Object.entries(TABLES))lines.push(`-- GRANT ${p[role].join(', ')} ON \`${DB}\`.\`${table}\` TO '${user}'@'127.0.0.1';`);
  lines.push(`-- SHOW GRANTS FOR '${user}'@'127.0.0.1';`,`-- ALTER USER '${user}'@'127.0.0.1' ACCOUNT UNLOCK; -- only after privilege/identity review`);
  lines.push(`-- Incident stop: ALTER USER '${user}'@'127.0.0.1' ACCOUNT LOCK; -- does not kill existing sessions`);
  for(const [table,p] of Object.entries(TABLES))lines.push(`-- REVOKE ${p[role].join(', ')} ON \`${DB}\`.\`${table}\` FROM '${user}'@'127.0.0.1';`);
  lines.push(`-- Rotation: ALTER USER '${user}'@'127.0.0.1' IDENTIFIED WITH caching_sha2_password BY <NEW_SECURE_INTERACTIVE_PARAMETER>;`);
 }
 return lines.join('\n')+'\n';
}
function inventory(root=ROOT){
 const files=SOURCES.map(file=>{const raw=fs.readFileSync(path.join(root,file)),text=raw.toString('utf8');const literals=[];
  // Review inventory, not a general JavaScript parser; source digests pin the reviewed version.
  const pattern=/(['"`])((?:\\[\s\S]|(?!\1)[\s\S])*?)\1/g;
  for(const m of text.matchAll(pattern))if(/^(SELECT|INSERT|UPDATE|DELETE)\s/i.test(m[2])){
   const line=text.slice(0,m.index).split('\n').length;
   const scope=file==='backend/services/line.js'&&m.index>text.indexOf('async change(')?'shared_change_webhook_not_exposed_by_P3':'reviewed_P3_or_metadata_or_mock_literal';
   literals.push({line,scope,sql:m[2]});
  }return {file,sha256:sha(raw),literals};
 });return {generatedAt:new Date().toISOString(),files,limitations:['literal inventory includes mock-only branches and startsWith fragments; see human reachability review','existing runtime does not yet enforce the new approved baseline/history snapshot']};
}
function evidence(root=ROOT){
 const data=fs.realpathSync.native(path.join(root,'tmp/mysql8-p3/data'));
 const auto=fs.readFileSync(path.join(data,'auto.cnf')),uuid=/^server-uuid=([^\r\n]+)$/im.exec(auto.toString('utf8'))?.[1];
 if(!UUID.test(uuid||''))error('invalid_auto_cnf_uuid');
 const auditPath=path.join(root,'verification/P3_READONLY_AUDIT_RESULTS.json'),audit=json(auditPath),post=json(path.join(root,'verification/P3_READONLY_POSTFLIGHT.json'));
 const observed=audit.commands.flatMap(c=>{const i=c.args.indexOf('--expect-server-uuid');return i<0?[]:[c.args[i+1]];});
 return {kind:'baseline_proposal',version:1,createdAt:new Date().toISOString(),host:'127.0.0.1',port:33307,database:DB,serverVersion:'8.4.11',serverUuid:uuid,realDataDirectory:data,autoCnfSha256:sha(auto),binarySha256:post.binarySha256.toLowerCase(),auditEvidenceSha256:sha(fs.readFileSync(auditPath)),historicalVerification:'UNKNOWN',approval:{approved:false,reference:null,approvedAt:null},consistency:{localAutoAndPriorObservedUuid:observed.length>0&&observed.every(x=>x===uuid),priorIdentityChecks:audit.identity},sources:['existing datadir/auto.cnf','previous offline-preserved readonly audit and postflight; not independent historical identity proof']};
}
function baselineProposal(e){
 // Explicit metadata allowlist. Never copy arbitrary audit rows, members or credentials into a baseline.
 return {kind:'new_baseline_proposal',version:1,createdAt:e.createdAt,origin:'newly_established_not_historically_verified',host:e.host,port:e.port,database:e.database,serverVersion:e.serverVersion,serverUuid:e.serverUuid,realDataDirectory:e.realDataDirectory,autoCnfSha256:e.autoCnfSha256,binarySha256:e.binarySha256,auditEvidenceSha256:e.auditEvidenceSha256,historicalVerification:'UNKNOWN',approval:{approved:false,reference:null,approvedAt:null}};
}
function validateBaseline(b,approvedDigest,now=Date.now()){
 const allowed=['kind','version','createdAt','origin','host','port','database','serverVersion','serverUuid','realDataDirectory','autoCnfSha256','binarySha256','auditEvidenceSha256','historicalVerification','approval'];
 if(!b||Object.keys(b).some(k=>!allowed.includes(k))||b.kind!=='new_baseline_proposal'||b.version!==1||b.origin!=='newly_established_not_historically_verified'||b.historicalVerification!=='UNKNOWN'||b.host!=='127.0.0.1'||b.port!==33307||b.database!==DB||b.serverVersion!=='8.4.11'||!UUID.test(b.serverUuid||'')||!path.win32.isAbsolute(b.realDataDirectory||''))error('baseline_invalid');
 for(const k of ['autoCnfSha256','binarySha256','auditEvidenceSha256'])if(!/^[a-f0-9]{64}$/.test(b[k]||''))error('baseline_invalid');
 if(!Number.isFinite(Date.parse(b.createdAt))||Date.parse(b.createdAt)>now||b.approval?.approved!==true||typeof b.approval.reference!=='string'||!/^P3-BASELINE-APPROVAL-[A-Z0-9-]+$/.test(b.approval.reference)||!Number.isFinite(Date.parse(b.approval.approvedAt))||Date.parse(b.approval.approvedAt)>now||Date.parse(b.approval.approvedAt)<Date.parse(b.createdAt))error('baseline_approval_required');
 if(Object.keys(b.approval).some(k=>!['approved','reference','approvedAt'].includes(k)))error('baseline_invalid');
 if(!/^[a-f0-9]{64}$/.test(approvedDigest||'')||sha(JSON.stringify(b))!==approvedDigest)error('external_baseline_digest_required');
 return true;
}
function historyFromReport(audit){
 if(audit.database!==DB||audit.counts?.attempts!==9||audit.counts?.reservations!==7||audit.outboxes?.length!==9||audit.dataUnchanged!==true)error('history_evidence_incomplete');
 return {version:1,database:DB,source:'previous_readonly_report_not_current_database',sourceDigest:sha(JSON.stringify(audit)),outboxIds:[],orderIds:[],memberIds:[],outboxIdHashes:audit.outboxes.map(o=>sha('outbox:'+o.id)),orderIdHashes:audit.outboxes.map(o=>sha('order:'+o.order_id)),memberIdHashes:[...new Set(audit.outboxes.map(o=>o.user_id).filter(Number.isSafeInteger))].map(id=>sha('member:'+id)),hashNotice:'comparison-only pseudonyms, not proof of anonymization or provenance; no raw IDs in preview',historicalRetryKeysComplete:false,historicalMembersComplete:false,expected:{attempts:9,reservations:7,outboxes:9},findingsRetained:11,privacyProvenance:'unproven',runtimeGuardIntegrated:false};
}
function guardNewRun(run,h){
 if(h.database!==DB||run.database!==DB||!UUID.test(run.runId||'')||!UUID.test(run.retryKey||'')||run.transport!=='line'||![run.memberId,run.orderId,run.shipmentId,run.outboxId].every(n=>Number.isSafeInteger(n)&&n>=1000)||run.outboxId===10||run.orderId===115||run.shipmentId===13)error('new_run_scope_invalid');
 if(h.outboxIds.includes(run.outboxId)||h.orderIds.includes(run.orderId)||h.memberIds.includes(run.memberId)||h.outboxIdHashes?.includes(sha('outbox:'+run.outboxId))||h.orderIdHashes?.includes(sha('order:'+run.orderId))||h.memberIdHashes?.includes(sha('member:'+run.memberId))||h.runIds?.includes(run.runId)||h.retryKeyHashes?.includes(sha(run.retryKey)))error('historical_identity_forbidden');
 if(!h.historicalRetryKeysComplete||!h.historicalMembersComplete||h.privacyProvenance!=='proven_synthetic'||!h.runtimeGuardIntegrated)error('historical_isolation_not_proven');
 return {scopeCheckPassed:true,claimAllowed:false,sendAllowed:false,requiresLiveReadOnlyRecheck:true};
}
function configPreview(b){
 return {previewOnly:true,version:1,target:{host:'127.0.0.1',port:33307,database:DB,serverUuid:b.serverUuid},allowedDatabases:[DB],baselineDigest:null,dbReservation:true,reservationStrategy:'db',schedulerEnabled:false,memberId:null,syntheticMemberRequired:true,memberEmailDomain:'example.test',site:null,callback:null,httpsApproval:{approved:false,reference:null},loginChannelId:null,messagingChannelId:null,companyBotId:null,association:{operatorConfirmed:false,reference:null},privateRootDirectory:null,privateStateDirectory:null,paths:{journal:null,approval:null,once:null,baseline:null},historyPolicy:{excludeAllExistingRuns:true,requiresCompleteApprovedSnapshot:true,repairEnabled:false,automaticRetry:false},runtimeIntegrationReady:false};
}
function validateConfig(c,b,digest,{now=Date.now(),history}={}){
 const reasons=[];const add=x=>reasons.push(x);
 const allowed=Object.keys(configPreview(b));
 if(!c||typeof c!=='object')return {configurationReady:false,operationalReady:false,reasons:['configuration_missing']};
 if(Object.keys(c).some(k=>!allowed.includes(k)))add('unknown_configuration_key');
 try{validateBaseline(b,digest,now);}catch(e){add(e.message);}
 if(c.version!==1||c.target?.host!=='127.0.0.1'||c.target.port!==33307||c.target.database!==DB||c.target.serverUuid!==b.serverUuid||JSON.stringify(c.allowedDatabases)!==JSON.stringify([DB])||c.baselineDigest!==digest)add('exact_target_or_baseline_mismatch');
 if(c.dbReservation!==true||c.reservationStrategy!=='db'||c.schedulerEnabled!==false)add('db_reservation_or_scheduler_policy');
 if(!Number.isSafeInteger(c.memberId)||c.memberId<1000||c.syntheticMemberRequired!==true||c.memberEmailDomain!=='example.test'||history?.memberIds?.includes(c.memberId)||history?.memberIdHashes?.includes(sha('member:'+c.memberId)))add('new_synthetic_member_required');
 try{const u=new URL(c.site),v=new URL(c.callback);if(u.protocol!=='https:'||u.pathname!=='/'||u.search||u.hash||u.username||u.password||u.port||v.href!==new URL('/api/line/callback',u).href||/(?:REPLACE|PLACEHOLDER|example\.(?:test|com|org)|localhost|127\.0\.0\.1|\.invalid)/i.test(u.hostname)||c.httpsApproval?.approved!==true||!c.httpsApproval.reference)throw Error();}catch{add('approved_https_and_callback_required');}
 const a=c.association;
 if(!/^\d+$/.test(c.loginChannelId||'')||!/^\d+$/.test(c.messagingChannelId||'')||!/^U[a-f0-9]{32}$/.test(c.companyBotId||'')||a?.operatorConfirmed!==true||!a.reference||a.loginChannelId!==c.loginChannelId||a.messagingChannelId!==c.messagingChannelId||a.companyBotId!==c.companyBotId||!a.loginProviderId||a.loginProviderId!==a.messagingProviderId||!Number.isFinite(a.reviewedAt)||a.reviewedAt>now||!Number.isFinite(a.expiresAt)||a.expiresAt<=now||a.expiresAt-a.reviewedAt>86400000)add('console_association_confirmation_required');
 const dirs=[c.privateStateDirectory,...Object.values(c.paths||{})];
 if(dirs.length!==5||dirs.some(p=>typeof p!=='string'||!path.win32.isAbsolute(p)||/REPLACE|PLACEHOLDER|p3-acceptance-rBu52M/i.test(p))||new Set(dirs.map(p=>typeof p==='string'?path.win32.resolve(p).toLowerCase():p)).size!==5)add('new_private_directories_required');
 else if(!path.win32.isAbsolute(c.privateRootDirectory||'')||dirs.some(p=>{const rel=path.win32.relative(c.privateRootDirectory,p);return !rel||rel.startsWith('..')||path.win32.isAbsolute(rel);}))add('private_directories_must_be_children');
 if(c.historyPolicy?.excludeAllExistingRuns!==true||c.historyPolicy?.requiresCompleteApprovedSnapshot!==true||c.historyPolicy?.repairEnabled!==false||c.historyPolicy?.automaticRetry!==false)add('history_policy_invalid');
 if(!history||!history.historicalRetryKeysComplete||!history.historicalMembersComplete||history.privacyProvenance!=='proven_synthetic'||!history.runtimeGuardIntegrated)add('history_isolation_and_runtime_guard_required');
 if(c.runtimeIntegrationReady!==true)add('existing_runtime_not_integrated');
 function credentials(v){if(v&&typeof v==='object')for(const [k,x] of Object.entries(v)){if(/password|secret|access.?token|refresh.?token|line_user_id|recipient_id/i.test(k))add('credential_or_personal_data_forbidden');credentials(x);}}
 credentials(c);
 return {configurationReady:reasons.length===0,operationalReady:false,requiresLiveReadOnlyChecks:true,reasons:[...new Set(reasons)],networkCalled:false,databaseConnected:false};
}
function aclPreview({directory,executorSids,administratorSids=['S-1-5-18','S-1-5-32-544'],beforeSddl=null}){
 const sid=/^S-1-(?:\d+-)*\d+$/;
 if(!path.win32.isAbsolute(directory||'')||/p3-acceptance-rBu52M|\.\./i.test(directory)||!Array.isArray(executorSids)||executorSids.length<1||executorSids.some(s=>!sid.test(s)||['S-1-1-0','S-1-5-11','S-1-5-32-545','S-1-5-32-544','S-1-5-18'].includes(s))||JSON.stringify(administratorSids)!==JSON.stringify(['S-1-5-18','S-1-5-32-544']))error('explicit_new_acl_target_and_sids_required');
 const executors=[...new Set(executorSids)];
 const descriptor=rights=>'D:P'+administratorSids.map(s=>`(A;OICI;FA;;;${s})`).join('')+executors.map(s=>`(A;OICI;${rights};;;${s})`).join('');
 return {previewOnly:true,directory,existingDirectoryMustNotExist:true,beforeSddl,afterSddl:descriptor('0x1200a9'),childSddl:{state:descriptor('0x1301bf'),journal:descriptor('0x1301bf'),approval:descriptor('0x1301bf'),once:descriptor('0x1301bf'),baseline:descriptor('0x1200a9')},executorSids:executors,administratorSids,expectedInheritanceProtected:true,children:['state','journal','approval','once','baseline'],applied:false,rollback:'Stop all related processes; preserve files and reservations; restore verified prechange SDDL only on this new target. If target was absent, retain restricted directory pending approved removal; never grant broad groups automatically.',limitations:['Modify allows an executor to alter local markers; DB permanent reservation remains authoritative','existing runtime writes all state files into privateStateDirectory; child directory routing needs a separate reviewed code change','executors share one local authorization root; multi-host cannot rely on local once files alone']};
}
function exclusivePreview(file,value){
 // Even proposal files are create-only. No overwrite option, no unlink-on-error.
 fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
}
function isolationSqlPreview(){return [
 'SELECT (SELECT COUNT(*) FROM notification_attempts) AS attempts,(SELECT COUNT(*) FROM notification_send_reservations) AS reservations,(SELECT COUNT(*) FROM notification_outbox) AS outboxes',
 'SELECT status,COUNT(*) AS n FROM notification_outbox GROUP BY status',
 "SELECT COUNT(*) AS queued FROM notification_outbox WHERE status IN ('pending','retry')",
 'SELECT COUNT(*) AS orphan_attempts FROM notification_attempts a LEFT JOIN notification_outbox o ON o.id=a.outbox_id WHERE o.id IS NULL',
 'SELECT COUNT(*) AS inconsistent_reservations FROM notification_send_reservations r LEFT JOIN notification_outbox o ON o.id=r.outbox_id LEFT JOIN notification_attempts a ON a.lease_token=r.lease_token WHERE o.id IS NULL OR a.id IS NULL OR a.outbox_id<>r.outbox_id OR o.retry_key<>r.retry_key OR a.retry_key<>r.retry_key',
 "SELECT COUNT(*) AS members,SUM(email NOT LIKE '%@example.test' OR role<>'user' OR name NOT IN ('Synthetic','P3 synthetic')) AS suspicious_members FROM users",
 "SELECT COUNT(*) AS orders,SUM(receiver_name NOT IN ('Synthetic','P3 synthetic') OR COALESCE(receiver_phone,'') NOT IN ('','0000000000') OR (COALESCE(receiver_email,'')<>'' AND receiver_email NOT LIKE '%@example.test') OR COALESCE(receiver_address,'') NOT IN ('','Synthetic only')) AS suspicious_orders FROM orders",
 'SELECT COUNT(*) AS bindings,SUM(line_user_id IS NOT NULL) AS linked_bindings FROM line_bindings',
 'SELECT COUNT(*) AS binding_audit_rows FROM line_binding_audit',
 'SELECT COUNT(*) AS oauth_state_rows FROM line_link_requests'
 ].map(sql=>sql+';').join('\n')+'\n-- Known-synthetic binding provenance must be independently approved; format or current snapshots cannot prove it.\n';}
function assessIsolationAggregate(input){
 const keys=['members','suspiciousMembers','orders','suspiciousOrders','linkedBindings','independentlyProvenSyntheticBindings','unreviewedPrivacyTables','pendingRetry'];
 if(keys.some(k=>!Number.isSafeInteger(input?.[k])||input[k]<0)||input.independentlyProvenSyntheticBindings>input.linkedBindings)error('aggregate_evidence_invalid');
 const pass=input.suspiciousMembers===0&&input.suspiciousOrders===0&&input.linkedBindings===input.independentlyProvenSyntheticBindings&&input.unreviewedPrivacyTables===0&&input.pendingRetry===0;
 return {isolation:pass?'PASS':'FAIL',...Object.fromEntries(keys.map(k=>[k,input[k]])),personalFieldsPrinted:false,source:'caller_supplied_mock_or_future_approved_readonly_aggregates',liveVerified:false};
}
function prepare(out){
 const destination=path.resolve(out);if(fs.existsSync(destination))error('preview_destination_must_be_new');
 const e=evidence(),b=baselineProposal(e),audit=json(path.join(ROOT,'verification/P3_READONLY_AUDIT_RESULTS.json'));
 fs.mkdirSync(destination,{recursive:false,mode:0o700});
 for(const [name,v] of Object.entries({'baseline.proposal.json':b,'evidence-review.json':e,'privileges.preview.sql':sqlPreview(),'privileges.matrix.json':TABLES,'sql-source-inventory.json':inventory(),'history.exclusion.incomplete.json':historyFromReport(audit),'config.preview.json':configPreview(b),'isolation.readonly.preview.sql':isolationSqlPreview(),'acl.request.json':{directory:null,executorSids:[],administratorSids:['S-1-5-18','S-1-5-32-544'],beforeSddl:null}}))exclusivePreview(path.join(destination,name),v);
 const verdict=validateConfig(configPreview(b),b,null,{history:historyFromReport(audit)});exclusivePreview(path.join(destination,'validation.json'),verdict);
 return {previewCreated:true,files:10,approvedBaselineCreated:false,configurationReady:false,operationalReady:false,databaseConnected:false,aclChanged:false};
}
function main(args){
 const mode=args[0],get=k=>{const i=args.indexOf(k);return i<0?null:args[i+1];};
 if(mode==='prepare')return prepare(get('--out')||error('new_output_directory_required'));
 if(mode==='validate'){const c=json(get('--config')),b=json(get('--baseline')),h=json(get('--history'));return validateConfig(c,b,get('--approved-baseline-digest'),{history:h});}
 if(mode==='acl'){const p=aclPreview(json(get('--input')));if(get('--out'))exclusivePreview(get('--out'),p);return p;}
 if(mode==='digest'){const b=json(get('--baseline'));return {canonicalSha256:sha(JSON.stringify(b)),approvalGranted:false};}
 error('offline_preview_mode_required');
}
if(require.main===module){try{const r=main(process.argv.slice(2));console.log(JSON.stringify(r));if(r.configurationReady===false&&process.argv[2]==='validate')process.exitCode=2;}catch{console.log(JSON.stringify({failed:true,errorClass:'offline_preview_rejected',databaseConnected:false,aclChanged:false}));process.exitCode=1;}}
module.exports={DB,TABLES,SOURCES,sha,sqlPreview,inventory,evidence,baselineProposal,validateBaseline,historyFromReport,guardNewRun,configPreview,validateConfig,aclPreview,exclusivePreview,isolationSqlPreview,assessIsolationAggregate,prepare};
