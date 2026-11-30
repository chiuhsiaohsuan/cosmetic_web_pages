'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {SQL,assertLineSchema}=require('./line-push-schema');
const oldRights={users:{readonly:['SELECT'],service:['SELECT','UPDATE']},orders:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE']},shipments:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE']},line_bindings:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE']},line_link_requests:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE','DELETE']},line_binding_audit:{readonly:['SELECT'],service:['INSERT']},notification_outbox:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE']},notification_attempts:{readonly:['SELECT'],service:['SELECT','INSERT','UPDATE']},notification_send_reservations:{readonly:['SELECT'],service:['SELECT','INSERT']}};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const BUSINESS=[...Object.keys(oldRights),'p3_acceptance_members'];
const TABLES=[...BUSINESS,'p3_acceptance_identity'];
const hash=x=>crypto.createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const fail=code=>{throw Error(code);};
function validDatabase(n){return /^cosmetic_test_line_acceptance_[a-f0-9]{16}$/.test(n||'');}
function rights(role){if(!['readonly','service'].includes(role))fail('p3_role_required');return {...Object.fromEntries(Object.entries(oldRights).map(([t,v])=>[t,v[role]])),p3_acceptance_members:['SELECT'],p3_acceptance_identity:['SELECT']};}
function assertPlan(p,digest,{approved=true,now=Date.now()}={}){
 if(p?.version!==2||!validDatabase(p.database)||!UUID.test(p.databaseId||'')||p.server?.host!=='127.0.0.1'||p.server.port!==33307||p.server.version!=='8.4.11'||!UUID.test(p.server.uuid||'')||!path.win32.isAbsolute(p.server.dataDirectory||'')||p.schemaProfile!=='p3-clean-005-v1'||!p.acl||!p.accounts||!p.paths)fail('p3_new_plan_invalid');
 for(const role of ['readonly','service'])if(!/^p3_(?:ro|svc)_[a-f0-9]{8}$/.test(p.accounts[role]?.user||'')||p.accounts[role].host!=='127.0.0.1')fail('p3_account_identity_invalid');
 if(p.accounts.readonly.user===p.accounts.service.user)fail('p3_account_identity_invalid');
 if(p.privilegeDigest!==hash({readonly:rights('readonly'),service:rights('service')}))fail('p3_privilege_policy_changed');
 if(p.creationPolicy?.mustNotExist!==true||p.creationPolicy.copyRows!==false||p.creationPolicy.initialMemberCount!==0||p.creationPolicy.seedProducts!==false||p.creationPolicy.automaticRollback!==false||p.historicalVerification!=='not_claimed')fail('p3_clean_creation_policy_required');
 const noCredentials=v=>{if(v&&typeof v==='object')for(const [k,x]of Object.entries(v)){if(/password|secret|access.?token|refresh.?token|line_user_id/i.test(k))fail('p3_credential_in_plan');noCredentials(x);}};noCredentials(p);
 const root=path.win32.resolve(p.paths.root||'');
 if(!path.win32.isAbsolute(p.paths.root||'')||/p3-acceptance-rBu52M|cosmetic_copy|\.\./i.test(root))fail('p3_private_layout_invalid');
 for(const n of ['state','journal','approval','once','baseline'])if(path.win32.resolve(p.paths[n]||'').toLowerCase()!==path.win32.join(root,n).toLowerCase())fail('p3_private_layout_invalid');
 if(!Array.isArray(p.acl.executorSids)||!p.acl.executorSids.length||p.acl.executorSids.some(s=>!/^S-1-5-21-(\d+-){3}\d+$/.test(s)))fail('p3_executor_sid_required');
 if(approved&&(p.approval?.approved!==true||!/^P3-CLEAN-APPROVAL-[A-Z0-9-]+$/.test(p.approval.reference||'')||!Number.isFinite(Date.parse(p.approval.approvedAt))||Date.parse(p.approval.approvedAt)>now||!digest||hash(p)!==digest))fail('p3_plan_approval_required');
 return p;
}
function aclCheck(p,mode='Verify',{policyDigest,confirm}={}){
 if(p.parentPolicy){
  const parent=require('../../verification/p3-parent.cjs');parent.assertPlanParent(p);
  if(mode!=='DryRun')parent.invoke(['Apply','VerifyAdmin','SealBaseline','SealMetadata'].includes(mode)?'VerifyAdmin':'Verify',p.parentPolicy);
 }
 const script=path.resolve(__dirname,'../../verification/p3-private-storage.ps1');
 const input=JSON.stringify({paths:p.paths,executorSids:p.acl.executorSids}),args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Mode',mode];
 if(mode==='SealBaseline'){const d=hash(input);args.push('-ApprovedPolicyDigest',d,'-Confirm','SEAL-P3-BASELINE:'+d);}
 if(mode==='SealMetadata'){const d=hash(input);args.push('-ApprovedPolicyDigest',d,'-Confirm','SEAL-P3-METADATA:'+d);}
 if(mode==='Apply'){
  if(policyDigest!==hash(input)||confirm!==`CREATE-NEW-P3-PRIVATE-ROOT:${policyDigest}`)fail('p3_storage_approval_required');
  args.push('-ApprovedPolicyDigest',policyDigest,'-Confirm',confirm);
 }
 const r=spawnSync('powershell.exe',args,{input,encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:65536});
 let data;try{data=JSON.parse(r.stdout);}catch{fail('p3_acl_verification_failed');}
 if(mode==='InspectRecovery'&&r.status===2&&data.restrictedPartial===true)return data;
 if(r.status!==0||data.valid!==true)fail('p3_acl_verification_failed');return data;
}
const ALL_SQL={tables:'SELECT table_name AS table_name,engine AS engine FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name',columns:'SELECT table_name,column_name,column_type,is_nullable,column_default,character_set_name,collation_name,extra FROM information_schema.columns WHERE table_schema=DATABASE() ORDER BY table_name,ordinal_position',indexes:'SELECT table_name,index_name,non_unique,seq_in_index,column_name,sub_part FROM information_schema.statistics WHERE table_schema=DATABASE() ORDER BY table_name,index_name,seq_in_index',foreignKeys:'SELECT k.table_name,k.column_name,k.referenced_table_name,k.referenced_column_name,r.delete_rule,r.update_rule FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema=k.constraint_schema AND r.constraint_name=k.constraint_name AND r.table_name=k.table_name WHERE k.table_schema=DATABASE() ORDER BY k.table_name,k.column_name'};
async function schemaEvidence(query){
 await assertLineSchema(query);const data={};for(const [key,sql]of Object.entries(ALL_SQL)){const [rows]=await query(sql);data[key]=rows;}
 if(JSON.stringify(data.tables.map(x=>x.table_name).sort())!==JSON.stringify([...TABLES].sort())||data.tables.some(x=>x.engine!=='InnoDB'))fail('p3_exact_schema_required');
 return {profile:'p3-clean-005-v1',digest:hash(data),tables:TABLES.length};
}
async function zeroCounts(query){const counts={};for(const table of BUSINESS){const [[r]]=await query(`SELECT COUNT(*) AS n FROM \`${table}\``);counts[table]=Number(r.n);}if(Object.values(counts).some(n=>n!==0))fail('p3_initial_database_not_empty');return counts;}
async function serverIdentity(query,p,{withDatabase=true,realpath=fs.realpathSync.native}={}){
 const [[s]]=await query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS bind_address,@@datadir AS data_directory,DATABASE() AS db,@@event_scheduler AS event_scheduler');
 if(s.version!==p.server.version||s.uuid!==p.server.uuid||Number(s.port)!==33307||s.bind_address!=='127.0.0.1'||s.event_scheduler!=='OFF'||withDatabase&&s.db!==p.database)fail('p3_new_database_identity_mismatch');
 if(realpath(s.data_directory).replace(/[\\/]+$/,'').toLowerCase()!==realpath(p.server.dataDirectory).replace(/[\\/]+$/,'').toLowerCase())fail('p3_new_database_identity_mismatch');return s;
}
async function accountCheck(query,p,role){
 const [[a]]=await query('SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS active_roles');
 if(a.account!==p.accounts[role].user+'@127.0.0.1'||a.active_roles!=='NONE')fail('p3_runtime_account_rejected');
 const [rows]=await query('SHOW GRANTS FOR CURRENT_USER');const expected=rights(role),seen={};
 for(const row of rows){const text=String(Object.values(row)[0]);if(/^GRANT USAGE ON \*\.\* TO /.test(text)&&!text.includes('WITH GRANT OPTION'))continue;
  const m=/^GRANT ([A-Z, ]+) ON `([^`]+)`\.`([^`]+)` TO `[^`]+`@`127\.0\.0\.1`$/.exec(text);
  if(!m||m[2]!==p.database||!expected[m[3]])fail('p3_excess_or_unreviewed_grant');
  seen[m[3]]=m[1].split(', ').sort();
 }
 for(const [t,v]of Object.entries(expected))if(JSON.stringify(seen[t])!==JSON.stringify([...v].sort()))fail('p3_missing_or_excess_grant');
 return true;
}
function checkBaseline(b,p,planDigest,digest){
 if(!digest||hash(b)!==digest||b?.version!==2||b.kind!=='p3-clean-initial-baseline'||b.planDigest!==planDigest||b.database!==p.database||b.databaseId!==p.databaseId||b.serverUuid!==p.server.uuid||b.serverVersion!==p.server.version||b.schema?.profile!==p.schemaProfile||!b.schema.digest||b.historicalVerification!=='not_claimed'||!b.createdAt||b.approval?.reference!==p.approval.reference||b.approval?.approvedAt!==p.approval.approvedAt||!b.zeroCounts||Object.keys(b.zeroCounts).sort().join()!==[...BUSINESS].sort().join()||Object.values(b.zeroCounts).some(n=>n!==0))fail('p3_clean_baseline_invalid');
 if(path.win32.resolve(b.dataDirectory||'').toLowerCase()!==path.win32.resolve(p.server.dataDirectory).toLowerCase()||!Number.isFinite(Date.parse(b.createdAt))||Date.parse(b.createdAt)<Date.parse(p.approval.approvedAt))fail('p3_clean_baseline_invalid');
}
async function assertMemberOrigin(query,p,id){
 const [[r]]=await query('SELECT u.id,u.name,u.email,u.role,u.status,u.is_deleted,m.fixture_digest FROM users u LEFT JOIN p3_acceptance_members m ON m.user_id=u.id WHERE u.id=?',[id]);
 if(!r||Number(r.id)<1000||r.name!=='P3 synthetic'||r.email!==`p3-${r.id}@example.test`||r.role!=='user'||r.status!=='active'||r.is_deleted||r.fixture_digest!==hash({databaseId:p.databaseId,memberId:Number(r.id),email:r.email,name:r.name,origin:'p3-synthetic-v1'}))fail('p3_synthetic_member_origin_required');
 return true;
}
async function runtimeGuard({query,plan,baseline,planDigest,baselineDigest,role,checkAcl=aclCheck,realpath,memberId}){
 assertPlan(plan,planDigest);checkAcl(plan);checkBaseline(baseline,plan,planDigest,baselineDigest);
 await serverIdentity(query,plan,{realpath});await accountCheck(query,plan,role);
 const s=await schemaEvidence(query);if(s.digest!==baseline.schema.digest)fail('p3_schema_digest_mismatch');
 const [[identity]]=await query('SELECT database_id,plan_digest,schema_digest FROM p3_acceptance_identity WHERE singleton=1');
 if(identity?.database_id!==plan.databaseId||identity.plan_digest!==planDigest||identity.schema_digest!==s.digest)fail('p3_initialization_evidence_required');
 const [[unknown]]=await query('SELECT COUNT(*) AS n FROM users u LEFT JOIN p3_acceptance_members m ON m.user_id=u.id WHERE m.user_id IS NULL');
 if(Number(unknown.n)!==0)fail('p3_unregistered_member_detected');
 if(memberId!=null)await assertMemberOrigin(query,plan,memberId);return true;
}
function writeBaseline(file,b){
 fs.writeFileSync(file,JSON.stringify(b,null,2)+'\n',{flag:'wx',mode:0o600});const back=read(file);if(hash(back)!==hash(b))fail('p3_baseline_readback_failed');return hash(back);
}
module.exports={UUID,BUSINESS,TABLES,ALL_SQL,hash,read,fail,validDatabase,rights,assertPlan,aclCheck,schemaEvidence,zeroCounts,serverIdentity,accountCheck,checkBaseline,assertMemberOrigin,runtimeGuard,writeBaseline};
