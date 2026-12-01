'use strict';
// Dry run is offline. Real administrative mutations require explicit confirmation, approved digest and secure stdin.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sec=require('../services/line-p3-isolation');
const SCHEMA_FILE=path.join(__dirname,'p3-clean-schema.sql');
function schemaStatements(database){if(!sec.validDatabase(database))sec.fail('p3_new_database_required');
 const text=fs.readFileSync(SCHEMA_FILE,'utf8').replace(/^--.*$/mg,'');
 return text.split(';').map(x=>x.trim()).filter(Boolean).map(sql=>{if(!/^CREATE TABLE [a-z0-9_]+ \(/.test(sql))sec.fail('p3_schema_template_invalid');return sql.replace(/^CREATE TABLE ([a-z0-9_]+)/,`CREATE TABLE \`${database}\`.\`$1\``).replace(/\bREFERENCES ([a-z0-9_]+)\(/g,`REFERENCES \`${database}\`.\`$1\`(`);});
}
function ddlDigest(){return sec.hash(fs.readFileSync(SCHEMA_FILE));}
function createProposal(){
 const suffix=crypto.randomBytes(8).toString('hex'),auto=fs.readFileSync(path.resolve(__dirname,'../../tmp/mysql8-p3/data/auto.cnf'),'utf8');
 return {version:2,database:`cosmetic_test_line_acceptance_${suffix}`,databaseId:crypto.randomUUID(),server:{host:'127.0.0.1',port:33307,version:'8.4.11',uuid:/server-uuid=([^\r\n]+)/.exec(auto)?.[1],dataDirectory:fs.realpathSync.native(path.resolve(__dirname,'../../tmp/mysql8-p3/data'))},schemaProfile:'p3-clean-005-v1',ddlDigest:ddlDigest(),privilegeDigest:sec.hash({readonly:sec.rights('readonly'),service:sec.rights('service')}),accounts:{readonly:{user:'p3_ro_'+suffix.slice(0,8),host:'127.0.0.1'},service:{user:'p3_svc_'+suffix.slice(0,8),host:'127.0.0.1'}},paths:{root:null,state:null,journal:null,approval:null,once:null,baseline:null},acl:{executorSids:[]},approval:{approved:false,reference:null,approvedAt:null},creationPolicy:{mustNotExist:true,copyRows:false,initialMemberCount:0,seedProducts:false,automaticRollback:false},historicalVerification:'not_claimed'};
}
function grantSql(p,role){return Object.entries(sec.rights(role)).map(([t,v])=>`GRANT ${v.join(', ')} ON \`${p.database}\`.\`${t}\` TO '${p.accounts[role].user}'@'127.0.0.1'`);}
function dryRun(p){if(!sec.validDatabase(p.database)||p.ddlDigest!==ddlDigest())sec.fail('p3_schema_plan_mismatch');return {dryRun:true,database:p.database,databaseId:p.databaseId,collisionChecked:false,approvalGranted:false,sql:[`CREATE DATABASE \`${p.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,...schemaStatements(p.database),...['readonly','service'].flatMap(role=>[`CREATE USER '${p.accounts[role].user}'@'127.0.0.1' IDENTIFIED WITH caching_sha2_password BY <SECURE_PIPE_PARAMETER> ACCOUNT LOCK`,...grantSql(p,role),`ALTER USER '${p.accounts[role].user}'@'127.0.0.1' ACCOUNT UNLOCK`])],baselineCreated:false,networkCalled:false};}
async function preflightNewDatabase({admin,plan:p,credentials,realpath}){
 await sec.serverIdentity(admin.query.bind(admin),p,{withDatabase:false,realpath});
 const [[logging]]=await admin.query("SELECT @@general_log AS general_log,@@slow_query_log AS slow_query_log,@@read_only AS read_only,@@super_read_only AS super_read_only");
 const [[plugins]]=await admin.query("SELECT COUNT(*) AS n FROM information_schema.plugins WHERE plugin_status='ACTIVE' AND plugin_name LIKE '%audit%'");
 if(logging.general_log||logging.slow_query_log||logging.read_only||logging.super_read_only||Number(plugins.n))sec.fail('p3_admin_logging_or_readonly_policy');
 const [[exists]]=await admin.query('SELECT COUNT(*) AS n FROM information_schema.schemata WHERE schema_name=?',[p.database]);if(Number(exists.n))sec.fail('p3_new_database_collision');
 for(const role of ['readonly','service']){if(typeof credentials[role]!=='string'||credentials[role].length<24||credentials[role].length>256||/[\r\n\0]/.test(credentials[role]))sec.fail('p3_secure_new_credentials_required');const [[n]]=await admin.query('SELECT COUNT(*) AS n FROM mysql.user WHERE User=?',[p.accounts[role].user]);if(Number(n.n))sec.fail('p3_new_account_collision');}
}
async function initialize({admin,connect,plan:p,planDigest,confirm,credentials,checkAcl=(p,mode='VerifyAdmin')=>sec.aclCheck(p,mode),realpath,baselineFile}){
 if(p.parentPolicy&&!p.requestedApproval?.actions?.includes('database-initialize'))sec.fail('p3_separate_database_initialization_approval_required');
 sec.assertPlan(p,planDigest);if(confirm!==`CREATE-NEW-P3:${planDigest}`||p.ddlDigest!==ddlDigest()||path.resolve(baselineFile)!==path.resolve(p.paths.baseline,'initial-baseline.json'))sec.fail('p3_explicit_initialize_approval_required');
 checkAcl(p);if(fs.existsSync(baselineFile))sec.fail('p3_baseline_already_exists');
 await preflightNewDatabase({admin,plan:p,credentials,realpath});
 // DDL cannot be rolled back atomically. Stop on first failure, never drop/recreate/repair automatically.
 await admin.query(`CREATE DATABASE \`${p.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
 for(const sql of schemaStatements(p.database))await admin.query(sql);
 const db=await connect({database:p.database});let baseline;const createdAccounts=[];
 try{
  const query=db.query.bind(db),schema=await sec.schemaEvidence(query),counts=await sec.zeroCounts(query);
  await db.query('INSERT INTO p3_acceptance_identity(singleton,database_id,plan_digest,schema_digest) VALUES(1,?,?,?)',[p.databaseId,planDigest,schema.digest]);
  for(const role of ['readonly','service']){
   // Only memory contains the escaped credential statement; never include SQL/errors in output or logs.
   const escaped=admin.escape(credentials[role]);
   await admin.query(`CREATE USER '${p.accounts[role].user}'@'127.0.0.1' IDENTIFIED WITH caching_sha2_password BY ${escaped} ACCOUNT LOCK`);
   createdAccounts.push(role);
   for(const sql of grantSql(p,role))await admin.query(sql);
  }
  for(const role of ['readonly','service']){
   await admin.query(`ALTER USER '${p.accounts[role].user}'@'127.0.0.1' ACCOUNT UNLOCK`);
   const app=await connect({database:p.database,user:p.accounts[role].user,password:credentials[role]});
   try{await sec.accountCheck(app.query.bind(app),p,role);await sec.serverIdentity(app.query.bind(app),p,{realpath});}finally{await app.end();await admin.query(`ALTER USER '${p.accounts[role].user}'@'127.0.0.1' ACCOUNT LOCK`);}
  }
  // Recheck empty data after all account verification; baseline has no member/recipient or secret.
  await sec.zeroCounts(query);
  baseline={version:2,kind:'p3-clean-initial-baseline',createdAt:new Date().toISOString(),planDigest,database:p.database,databaseId:p.databaseId,serverUuid:p.server.uuid,serverVersion:p.server.version,dataDirectory:p.server.dataDirectory,schema,zeroCounts:counts,approval:p.approval,historicalVerification:'not_claimed'};
  const digest=sec.writeBaseline(baselineFile,baseline);checkAcl(p,'SealBaseline');checkAcl(p);sec.checkBaseline(sec.read(baselineFile),p,planDigest,digest);
  for(const role of createdAccounts)await admin.query(`ALTER USER '${p.accounts[role].user}'@'127.0.0.1' ACCOUNT UNLOCK`);
  return {initialized:true,database:p.database,zeroBaselineVerified:true,baselineDigest:digest,storeDigestSeparately:true,automaticRollback:false};
 }catch{for(const role of createdAccounts){try{await admin.query(`ALTER USER '${p.accounts[role].user}'@'127.0.0.1' ACCOUNT LOCK`);}catch{}}sec.fail('p3_initialization_stopped_partial_artifacts_retained');}finally{await db.end();}
}
async function provisionMember({db,p,planDigest,baseline,baselineDigest,confirm,memberId,password,checkAcl=sec.aclCheck,realpath}){
 sec.assertPlan(p,planDigest);sec.checkBaseline(baseline,p,planDigest,baselineDigest);checkAcl(p);await sec.serverIdentity(db.query.bind(db),p,{realpath});const s=await sec.schemaEvidence(db.query.bind(db));if(s.digest!==baseline.schema.digest)sec.fail('p3_schema_digest_mismatch');
 const [[identity]]=await db.query('SELECT database_id,plan_digest,schema_digest FROM p3_acceptance_identity WHERE singleton=1');
 if(identity?.database_id!==p.databaseId||identity.plan_digest!==planDigest||identity.schema_digest!==s.digest)sec.fail('p3_initialization_evidence_required');
 const [[unknown]]=await db.query('SELECT COUNT(*) AS n FROM users u LEFT JOIN p3_acceptance_members m ON m.user_id=u.id WHERE m.user_id IS NULL');
 if(Number(unknown.n)!==0)sec.fail('p3_unregistered_member_detected');
 if(confirm!==`CREATE-P3-SYNTHETIC-MEMBER:${p.database}:${memberId}`||!Number.isSafeInteger(memberId)||memberId<1000||typeof password!=='string'||password.length<16||password.length>128)sec.fail('p3_member_approval_required');
 const email=`p3-${memberId}@example.test`,name='P3 synthetic',fixture=sec.hash({databaseId:p.databaseId,memberId,email,name,origin:'p3-synthetic-v1'}),passwordHash=await require('bcrypt').hash(password,12);
 await db.beginTransaction();try{await db.query("INSERT INTO users(id,name,email,password,role,status,is_deleted) VALUES(?,?,?,?,'user','active',0)",[memberId,name,email,passwordHash]);await db.query('INSERT INTO p3_acceptance_members(user_id,fixture_digest) VALUES(?,?)',[memberId,fixture]);await db.commit();}catch{await db.rollback();sec.fail('p3_member_creation_failed');}
 return {created:true,memberId,syntheticOriginRegistered:true,bindingCreated:false};
}
async function stdin(){let text='';for await(const b of process.stdin){text+=b;if(text.length>16384)sec.fail('p3_secure_input_too_large');}return JSON.parse(text);}
async function provisionFirstMember({db,readonly,service,p,planDigest,baseline,baselineDigest,confirm,memberId,password,checkAcl=sec.aclCheck,realpath}){
 if(memberId!==1000)sec.fail('p3_first_member_1000_required');
 for(const [role,connection]of [['readonly',readonly],['service',service]])await sec.runtimeGuard({query:connection.query.bind(connection),plan:p,planDigest,baseline,baselineDigest,role,checkAcl,realpath});
 // No business writes occur until both role guards and all ten zero counts pass.
 await sec.zeroCounts(readonly.query.bind(readonly));
 const [[existing]]=await readonly.query('SELECT id,email,role,status,is_deleted,password FROM users WHERE id=?',[memberId]);
 if(existing)sec.fail('p3_member_id_already_used');
 const result=await provisionMember({db,p,planDigest,baseline,baselineDigest,confirm,memberId,password,checkAcl,realpath});
 await sec.assertMemberOrigin(readonly.query.bind(readonly),p,memberId);
 const counts={};for(const table of sec.BUSINESS){const [[r]]=await readonly.query(`SELECT COUNT(*) AS n FROM \`${table}\``);counts[table]=Number(r.n);}
 if(Object.entries(counts).some(([table,n])=>n!==(table==='users'||table==='p3_acceptance_members'?1:0)))sec.fail('p3_member_postcheck_failed');
 const [[member]]=await readonly.query('SELECT id,email,role,status,is_deleted,password FROM users WHERE id=?',[memberId]);
 if(!member||!await require('bcrypt').compare(password,member.password))sec.fail('p3_member_login_check_failed');
 return {...result,counts,passwordLoginVerified:true,lineApiCalled:false,automaticRetry:false};
}
async function memberFromRuntime(args){
 const arg=k=>{const i=args.indexOf(k);return i<0?null:args[i+1];};
 const {loadP3Config}=require('../services/line-p3-config'),{loadLocalTrust}=require('./line-p3-context.cjs');
 const c=loadP3Config(arg('--config'),{requireBinding:false}),p=sec.read(c.security.planFile);
 const trust=loadLocalTrust(c,p);sec.assertPlan(p,trust.planDigest);sec.aclCheck(p);
 if(c.target.database!=='cosmetic_test_line_acceptance_5047e416bd5f3e3b'||c.memberId!==1000||c.target.database!==p.database||c.target.serverUuid!==p.server.uuid||c.privateStateDirectory!==p.paths.state||path.resolve(c.security.baselineFile)!==path.resolve(p.paths.baseline,'initial-baseline.json'))sec.fail('p3_config_plan_scope_mismatch');
 if(Number(arg('--member'))!==1000||arg('--confirm')!==`CREATE-P3-SYNTHETIC-MEMBER:${p.database}:1000`)sec.fail('p3_member_approval_required');
 const baseline=sec.read(c.security.baselineFile);sec.checkBaseline(baseline,p,trust.planDigest,trust.baselineDigest);
 if(args.includes('--check-only'))return {metadataReady:true,databaseChecked:false,memberId:1000,changed:false};
 const secrets=await stdin(),connections=[];
 try{
  if(typeof secrets.adminUser!=='string'||!secrets.adminUser||typeof secrets.adminPassword!=='string'||typeof secrets.readonlyPassword!=='string'||!secrets.readonlyPassword||typeof secrets.servicePassword!=='string'||!secrets.servicePassword||typeof secrets.memberPassword!=='string')sec.fail('p3_secure_credentials_required');
  const mysql=require('mysql2/promise');
  const open=async(user,password)=>{const db=await mysql.createConnection({host:'127.0.0.1',port:33307,database:p.database,user,password,connectTimeout:5000,dateStrings:true,multipleStatements:false});connections.push(db);return db;};
  const readonly=await open(p.accounts.readonly.user,secrets.readonlyPassword),service=await open(p.accounts.service.user,secrets.servicePassword),db=await open(secrets.adminUser,secrets.adminPassword);
  return await provisionFirstMember({db,readonly,service,p,...trust,baseline,confirm:arg('--confirm'),memberId:1000,password:secrets.memberPassword});
 }finally{for(const k of Object.keys(secrets))secrets[k]=null;for(const db of connections){try{await db.end();}catch{}}}
}
async function main(args){const arg=k=>{const i=args.indexOf(k);return i<0?null:args[i+1];};
 if(args[0]==='member-runtime')return memberFromRuntime(args);
 if(args[0]==='proposal'){const p=createProposal();fs.writeFileSync(arg('--out'),JSON.stringify(p,null,2)+'\n',{flag:'wx',mode:0o600});return {proposalCreated:true,database:p.database,approved:false,collisionChecked:false};}
 const p=sec.read(arg('--plan'));if(args[0]==='dry-run')return dryRun(p);
 if(p.parentPolicy&&(args[0]==='initialize'||args[0]==='preflight'&&arg('--action')==='initialize')&&!p.requestedApproval?.actions?.includes('database-initialize'))sec.fail('p3_separate_database_initialization_approval_required');
 if(args[0]==='storage-dry-run'){sec.assertPlan(p,null,{approved:false});return sec.aclCheck(p,'DryRun');}
 if(['storage-apply','storage-verify','storage-recovery'].includes(args[0])){
  sec.assertPlan(p,process.env.P3_APPROVED_PLAN_DIGEST);
  const mode={'storage-apply':'Apply','storage-verify':'Verify','storage-recovery':'InspectRecovery'}[args[0]];
  return sec.aclCheck(p,mode,{policyDigest:process.env.P3_APPROVED_STORAGE_DIGEST,confirm:arg('--confirm')});
 }
 const planDigest=process.env.P3_APPROVED_PLAN_DIGEST;sec.assertPlan(p,planDigest);sec.aclCheck(p,(args[0]==='initialize'||args[0]==='preflight'&&arg('--action')==='initialize')?'VerifyAdmin':'Verify');
 if(args[0]==='preflight')return {ready:true,approvalVerified:true,aclVerified:true,networkCalled:false};
 if(args[0]==='baseline-check'){const b=sec.read(path.join(p.paths.baseline,'initial-baseline.json'));sec.checkBaseline(b,p,planDigest,process.env.P3_APPROVED_BASELINE_DIGEST);return {baselineVerified:true,readBackVerified:true,historicalVerification:'not_claimed',networkCalled:false};}
 if(!['initialize','member'].includes(args[0]))sec.fail('p3_admin_action_required');
 const confirm=arg('--confirm');if(args[0]==='initialize'&&confirm!==`CREATE-NEW-P3:${planDigest}`)sec.fail('p3_explicit_initialize_approval_required');
 // Read credentials only after metadata/ACL/approval preflight. No admin/root credential env fallback.
 const secrets=await stdin();let admin;
 try{
  if(typeof secrets.adminUser!=='string'||!secrets.adminUser||typeof secrets.adminPassword!=='string')sec.fail('p3_secure_admin_credentials_required');
  const mysql=require('mysql2/promise'),options={host:'127.0.0.1',port:33307,user:secrets.adminUser,password:secrets.adminPassword,connectTimeout:5000,dateStrings:true,multipleStatements:false};
  admin=await mysql.createConnection({...options,...(args[0]==='member'?{database:p.database}:{})});
  if(args[0]==='initialize')return await initialize({admin,connect:o=>mysql.createConnection({...options,...o}),plan:p,planDigest,confirm,credentials:{readonly:secrets.readonlyPassword,service:secrets.servicePassword},baselineFile:path.join(p.paths.baseline,'initial-baseline.json')});
  return await provisionMember({db:admin,p,planDigest,baseline:sec.read(path.join(p.paths.baseline,'initial-baseline.json')),baselineDigest:process.env.P3_APPROVED_BASELINE_DIGEST,confirm,memberId:Number(arg('--member')),password:secrets.memberPassword});
 }finally{for(const k of Object.keys(secrets))secrets[k]=null;if(admin)await admin.end();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(()=>{console.log(JSON.stringify({failed:true,errorClass:'p3_administration_stopped',automaticRetry:false,automaticRollback:false,partialNewArtifactsMayExist:true}));process.exitCode=1;});
module.exports={schemaStatements,ddlDigest,createProposal,grantSql,dryRun,initialize,preflightNewDatabase,provisionMember,provisionFirstMember};
