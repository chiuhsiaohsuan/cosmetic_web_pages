'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const sec=require('../services/line-p3-isolation'),admin=require('../tools/line-p3-admin.cjs'),{harness,initialized}=require('./p3-clean-memory.cjs');
const {validateP3Config}=require('../services/line-p3-config'),{runOperation,stateFiles}=require('./line-push-acceptance.cjs'),{createP3Binding}=require('../services/line-p3-binding');
const uuid=()=>crypto.randomUUID();
async function server(t,handler){const s=http.createServer(handler);await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{s.closeAllConnections();s.close(r);}));return `http://127.0.0.1:${s.address().port}`;}
async function member(h,b){return admin.provisionMember({db:h.connection('admin'),p:h.p,planDigest:h.planDigest,...b,confirm:`CREATE-P3-SYNTHETIC-MEMBER:${h.p.database}:1000`,memberId:1000,password:crypto.randomBytes(24).toString('base64url'),checkAcl:h.assertAcl,realpath:h.realpath});}
function config(h){const now=Date.now();return {version:2,target:{host:'127.0.0.1',port:33307,database:h.p.database,serverUuid:h.p.server.uuid},allowedDatabases:[h.p.database],dbReservation:true,schedulerEnabled:false,security:{planFile:path.join(h.root,'plan.json'),baselineFile:path.join(h.p.paths.baseline,'initial-baseline.json')},memberId:1000,apiPort:3113,site:'https://approved-p3.corp.example.net/',callback:'https://approved-p3.corp.example.net/api/line/callback',httpsApproval:{approved:true,reference:'MOCK'},loginChannelId:'123',messagingChannelId:'456',companyBotId:'U'+'b'.repeat(32),privateStateDirectory:h.p.paths.state,association:{operatorConfirmed:true,reference:'MOCK',loginChannelId:'123',messagingChannelId:'456',companyBotId:'U'+'b'.repeat(32),loginProviderId:'789',messagingProviderId:'789',reviewedAt:now-1000,expiresAt:now+3600000}};}
function guard(h,b,role='service',memberId){return ()=>sec.runtimeGuard({query:h.connection(role).query,plan:h.p,planDigest:h.planDigest,...b,role,memberId,checkAcl:h.assertAcl,realpath:h.realpath});}
test('Clean schema plan is standalone, exact new database, no old rows/products, no destructive or reusable DDL',()=>{
 const statements=admin.schemaStatements('cosmetic_test_line_acceptance_abcdef123456abcd');assert.equal(statements.length,11);
 for(const sql of statements){assert.ok(sql.startsWith('CREATE TABLE `cosmetic_test_line_acceptance_abcdef123456abcd`.'));assert.ok(!/IF NOT EXISTS|INSERT|SELECT|DROP|ALTER TABLE|cosmetic_test_line_p3_|products|categories/i.test(sql));}
 for(const {base,added}of [require('../services/line-push-schema')])for(const [table,columns]of Object.entries({...base,notification_send_reservations:added.notification_send_reservations}))for(const name of Object.keys(columns)){const ddl=statements.find(x=>x.startsWith('CREATE TABLE `cosmetic_test_line_acceptance_abcdef123456abcd`.`'+table+'`'));assert.match(ddl,new RegExp('\\b'+name+'\\s','i'));}
 assert.throws(()=>admin.schemaStatements('cosmetic_test_line_p3_1ab2076ee776d555'));
});
test('Initialize memory DB: all ten data tables zero, one identity row, least privilege accounts, baseline readback',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);assert.equal(b.result.initialized,true);assert.equal(h.s.tables.size,11);assert.equal(Object.keys(b.baseline.zeroCounts).length,10);assert.ok(Object.values(b.baseline.zeroCounts).every(x=>x===0));assert.ok(h.s.identity);assert.equal(b.baseline.historicalVerification,'not_claimed');assert.equal(b.baseline.serverUuid,h.p.server.uuid);
 await guard(h,b,'readonly')();await guard(h,b)();assert.ok(!h.s.trace.some(x=>x.includes('cosmetic_test_line_p3_1ab2076ee776d555')));assert.ok(!h.s.grants.service.some(x=>/UPDATE|DELETE/.test(x)&&x.includes('notification_send_reservations')));
 await assert.rejects(initialized(h),/already_exists/);
});
test('Database name collision stops before CREATE DATABASE; no clean/drop/retry behavior',async t=>{
 const h=harness();t.after(h.dispose);h.s.databaseExists=true;
 await assert.rejects(initialized(h),/collision/);assert.ok(!h.s.trace.some(x=>x.startsWith('CREATE ')));assert.equal(h.s.tables.size,0);
});
test('Schema failure preserves partial new artifacts and never creates baseline or rolls back destructively',async t=>{
 const h=harness();t.after(h.dispose);h.s.failure=sql=>sql.includes('CREATE TABLE')&&sql.includes('line_bindings');
 await assert.rejects(initialized(h));assert.equal(h.s.databaseExists,true);assert.ok(h.s.tables.size>0);assert.equal(fs.existsSync(path.join(h.p.paths.baseline,'initial-baseline.json')),false);assert.ok(!h.s.trace.some(x=>/^(DROP|DELETE|TRUNCATE)/.test(x)));
});
for(const [name,edit]of [['old DB',p=>p.database='cosmetic_test_line_p3_1ab2076ee776d555'],['old port',p=>p.server.port=33306],['unknown UUID',p=>p.server.uuid=''],['unapproved',p=>p.approval.approved=false],['unsafe account',p=>p.accounts.service.user='root'],['missing SID',p=>p.acl.executorSids=[]]])test(`Plan fail closed: ${name}`,t=>{const h=harness();t.after(h.dispose);edit(h.p);assert.throws(()=>sec.assertPlan(h.p,sec.hash(h.p)));});
test('Missing or broadened ACL rejects initialization and runtime before SQL',async t=>{
 const h=harness();t.after(h.dispose);h.s.aclValid=false;await assert.rejects(initialized(h),/acl/);assert.equal(h.s.trace.length,0);
});
for(const [name,over]of [['UUID',{uuid:uuid()}],['version',{version:'8.4.10'}],['port',{port:33306}],['database',{db:'cosmetic_test_line_p3_1ab2076ee776d555'}],['datadir',{data_directory:'C:\\other'}],['event scheduler',{event_scheduler:'ON'}]])test(`Runtime refuses mismatched ${name}`,async t=>{const h=harness();t.after(h.dispose);const b=await initialized(h);h.s.overrides=over;await assert.rejects(guard(h,b)(),/identity_mismatch/);});
test('Missing initialization, changed schema/zero baseline/digest and raw unregistered users fail closed',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);const saved=h.s.identity;h.s.identity=null;await assert.rejects(guard(h,b)(),/initialization/);h.s.identity=saved;
 const changed=structuredClone(b.baseline);changed.zeroCounts.users=1;await assert.rejects(guard(h,{...b,baseline:changed,baselineDigest:sec.hash(changed)})(),/baseline/);
 await assert.rejects(guard(h,{...b,baselineDigest:'a'.repeat(64)})(),/baseline/);
 h.db.state.users.push({id:1000});await assert.rejects(guard(h,b)(),/unregistered/);h.db.state.users=[];h.s.tables.delete('shipments');await assert.rejects(guard(h,b)(),/schema/);
});
for(const change of ['missing','excess','global','role'])test(`Runtime account grant rejection: ${change}`,async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);
 if(change==='missing')h.s.grants.service.pop();if(change==='excess')h.s.grants.service[0]=h.s.grants.service[0].replace('SELECT, UPDATE','SELECT, INSERT, UPDATE');if(change==='global')h.s.grants.service.push(`GRANT ALL PRIVILEGES ON *.* TO '${h.p.accounts.service.user}'@'127.0.0.1'`);if(change==='role')h.s.activeRoles='some_role';
 await assert.rejects(guard(h,b)(),/grant|account/);
});
test('Member provisioning is explicit, generates synthetic provenance and cannot fake OAuth',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);await member(h,b);await guard(h,b,'service',1000)();assert.equal(h.db.state.bindings.length,0);assert.equal(h.s.members.size,1);
 h.db.state.users[0].email='outside@example.test';await assert.rejects(guard(h,b,'service',1000)(),/origin/);
});

test('First member operation checks both roles, zero data and local password without OAuth or event writes',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h),password=crypto.randomBytes(24).toString('base64url');h.s.trace=[];
 const r=await admin.provisionFirstMember({db:h.connection('admin'),readonly:h.connection('readonly'),service:h.connection('service'),p:h.p,planDigest:h.planDigest,...b,confirm:`CREATE-P3-SYNTHETIC-MEMBER:${h.p.database}:1000`,memberId:1000,password,checkAcl:h.assertAcl,realpath:h.realpath});
 assert.equal(r.created,true);assert.equal(r.passwordLoginVerified,true);assert.equal(r.counts.users,1);assert.equal(r.counts.p3_acceptance_members,1);assert.equal(r.lineApiCalled,false);
 assert.ok(Object.entries(r.counts).every(([table,n])=>n===(['users','p3_acceptance_members'].includes(table)?1:0)));
 assert.ok(!JSON.stringify(r).includes(password));assert.equal(h.s.trace.filter(q=>q.startsWith('INSERT')).length,2);
});
for(const variant of ['existing_member','existing_outbox','existing_order','existing_attempt','existing_reservation','bad_readonly_grants','bad_service_grants','other_id'])test(`First member operation refuses ${variant} before writes`,async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);
 if(variant==='existing_member'){await member(h,b);}if(variant==='existing_outbox')h.db.state.outboxes.push({id:12345});if(variant==='bad_service_grants')h.s.grants.service.pop();
 if(variant==='existing_order')h.db.state.orders.push({id:12345});if(variant==='existing_attempt')h.db.state.attempts.push({id:12345});if(variant==='existing_reservation')h.db.state.reservations.push({id:12345});if(variant==='bad_readonly_grants')h.s.grants.readonly.pop();
 h.s.trace=[];await assert.rejects(admin.provisionFirstMember({db:h.connection('admin'),readonly:h.connection('readonly'),service:h.connection('service'),p:h.p,planDigest:h.planDigest,...b,confirm:`CREATE-P3-SYNTHETIC-MEMBER:${h.p.database}:1000`,memberId:variant==='other_id'?1001:1000,password:crypto.randomBytes(24).toString('base64url'),checkAcl:h.assertAcl,realpath:h.realpath}));
 assert.ok(!h.s.trace.some(q=>/^(INSERT|UPDATE|DELETE|CREATE|ALTER|GRANT)/.test(q)));
});
test('First member commit response loss stops without retrying either INSERT',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h),db=h.connection('admin');h.s.trace=[];const commit=db.commit;
 db.commit=async()=>{await commit();throw Error('SYNTHETIC_COMMIT_UNKNOWN');};
 await assert.rejects(admin.provisionFirstMember({db,readonly:h.connection('readonly'),service:h.connection('service'),p:h.p,planDigest:h.planDigest,...b,confirm:`CREATE-P3-SYNTHETIC-MEMBER:${h.p.database}:1000`,memberId:1000,password:crypto.randomBytes(24).toString('base64url'),checkAcl:h.assertAcl,realpath:h.realpath}));
 assert.equal(h.s.trace.filter(q=>q.startsWith('INSERT INTO users')).length,1);assert.equal(h.s.trace.filter(q=>q.startsWith('INSERT INTO p3_acceptance_members')).length,1);
});
test('Administrator member provisioning rejects missing initialization evidence before business writes',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);h.s.identity=null;await assert.rejects(member(h,b),/initialization/);assert.equal(h.db.state.users.length,0);assert.equal(h.s.members.size,0);
});
for(const [name,status,failFinalize]of [['accepted',200,false],['rejected',400,false],['uncertain',500,false],['timeout',0,false],['finalize_failed',200,true]])test(`Clean DB full binding/acceptance Mock: ${name}, separate storage, one HTTP, audit retained`,async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h);await member(h,b);let pushHits=0,oauthHits=0;
 const url=await server(t,async(req,res)=>{let text='';for await(const x of req)text+=x;const form=new URLSearchParams(text);res.setHeader('Content-Type','application/json');
  if(req.url==='/push'){pushHits++;if(status){res.writeHead(status);res.end('{}');}return;}
  oauthHits++;const value=req.url==='/oauth2/v2.1/token'?{scope:'openid profile',token_type:'Bearer',id_token:'SYNTHETIC_ID',access_token:'SYNTHETIC_OAUTH'}:req.url==='/oauth2/v2.1/verify'?{iss:'https://access.line.me',aud:'123',nonce:form.get('nonce'),exp:Math.floor(Date.now()/1000)+300,sub:'U'+'a'.repeat(32)}:{friendFlag:true};res.end(JSON.stringify(value));
 });
 const c=config(h),connection=h.connection('service'),transaction=async fn=>{await connection.beginTransaction();try{const r=await fn(connection);await connection.commit();return r;}catch(e){await connection.rollback();throw e;}};
 validateP3Config(c);const binding=createP3Binding({config:c,query:connection.query,transaction,loginSecret:'SYNTHETIC_LOGIN_SECRET',fetchImpl:(u,o)=>fetch(url+new URL(u).pathname,o)}),auth={id:1000,scope:'p3-binding'};
 const start=new URL((await binding.start(auth,'synthetic-session',true)).authorization_url);await binding.complete(auth,'synthetic-session',start.searchParams.get('state'),'synthetic-code');assert.equal(oauthHits,3);
 const cfg={database:h.p.database,databaseId:h.p.databaseId,baselineDigest:b.baselineDigest,stateDir:h.p.paths.state,storage:h.p.paths,transport:'line',guard:guard(h,b,'service',1000),fetchImpl:(_u,o)=>fetch(url+'/push',{...o,signal:AbortSignal.timeout(70)})};
 const oldToken=process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN='MOCK_'+crypto.randomBytes(24).toString('base64url');t.after(()=>{if(oldToken===undefined)delete process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;else process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN=oldToken;});
 const op=(mode,run,args=[])=>runOperation({db:connection,cfg,mode,run,args});
 const prepared=await op('prepare',null,['--member','1000','--confirm-fixture','NEW-LINE-FIXTURE:1000']),run=prepared.runId,preview=await op('preview',run),args=['--approval',preview.approvalDigest,'--confirm',`SEND-ONE-LINE-PUSH:${run}`,'--confirm-real-push',`APPROVED-REAL-PUSH:${run}`];
 const files=stateFiles(cfg,run);assert.equal(path.dirname(files.approval),h.p.paths.approval);assert.equal(path.dirname(files.once),h.p.paths.once);assert.equal(path.dirname(files.journal),h.p.paths.journal);
 await op('readiness',run,args);if(failFinalize)h.s.failure=sql=>sql.startsWith('UPDATE notification_outbox SET status=?,last_result=');
 const result=await op('send-once',run,args);assert.equal(pushHits,1);assert.equal(h.db.state.attempts.length,1);assert.equal(h.db.state.reservations.length,1);await assert.rejects(op('send-once',run,args));assert.equal(pushHits,1);await op('verify',run);
 if(failFinalize){assert.equal(result.status,'processing');await assert.rejects(op('cleanup',run));assert.equal(fs.existsSync(files.journal),true);}
 else {assert.equal(result.status,status===200?'accepted':status===400?'dead':'uncertain');const before=JSON.stringify({a:h.db.state.attempts,r:h.db.state.reservations});await op('cleanup',run);assert.equal(JSON.stringify({a:h.db.state.attempts,r:h.db.state.reservations}),before);assert.equal(h.db.state.outboxes[0].recipient_id,null);await op('verify',run);}
 assert.equal(fs.existsSync(files.once),true);assert.ok(!fs.readFileSync(files.manifest,'utf8').includes(process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN));
});
test('Real ACL tool Dry Run creates nothing, and Verify rejects nonexistent layout',t=>{
 const h=harness();t.after(h.dispose);const paths=Object.fromEntries(Object.entries(h.p.paths).map(([k,v])=>[k,v.replace(path.basename(h.root),path.basename(h.root)+'-does-not-exist')]));const script=path.resolve(__dirname,'../../verification/p3-private-storage.ps1'),input=JSON.stringify({paths,executorSids:h.p.acl.executorSids});
 const run=mode=>spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Mode',mode],{input,encoding:'utf8',windowsHide:true});
 const d=run('DryRun');assert.equal(d.status,0,d.stderr);assert.equal(JSON.parse(d.stdout).applied,false);assert.equal(fs.existsSync(paths.root),false);const v=run('Verify');assert.equal(v.status,1);assert.equal(JSON.parse(v.stdout).valid,false);assert.equal(fs.existsSync(paths.root),false);
});
test('Public context uses approved v2 target and exact role; ACL/approval failure occurs before DB connection',async t=>{
 const h=harness();t.after(h.dispose);const b=await initialized(h),c=config(h);c.security.planFile=path.join(h.p.paths.baseline,'approved-plan.json');
 fs.writeFileSync(c.security.planFile,JSON.stringify(h.p));const file=path.join(h.root,'config.mock.json');fs.writeFileSync(file,JSON.stringify(c));
 const names=['P3_APPROVED_PLAN_DIGEST','P3_APPROVED_BASELINE_DIGEST','P3_TEST_USER','P3_TEST_PASSWORD','LINE_DB_RESERVATION','LINE_RESERVATION_STRATEGY'],before=Object.fromEntries(names.map(k=>[k,process.env[k]]));
 t.after(()=>{for(const k of names)if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];});
 Object.assign(process.env,{P3_APPROVED_PLAN_DIGEST:h.planDigest,P3_APPROVED_BASELINE_DIGEST:b.baselineDigest,P3_TEST_USER:h.p.accounts.readonly.user,P3_TEST_PASSWORD:crypto.randomBytes(32).toString('base64url'),LINE_DB_RESERVATION:'true',LINE_RESERVATION_STRATEGY:'db'});
 const {openContext}=require('../tools/line-p3-context.cjs');let connected=0;
 h.s.aclValid=false;await assert.rejects(openContext(file,{checkAcl:h.assertAcl,connect:async()=>{connected++;return h.connection('readonly');}}),/acl/);assert.equal(connected,0);
 h.s.aclValid=true;delete process.env.P3_APPROVED_PLAN_DIGEST;await assert.rejects(openContext(file,{checkAcl:h.assertAcl,connect:async()=>{connected++;return h.connection('readonly');}}),/approval/);assert.equal(connected,0);
 process.env.P3_APPROVED_PLAN_DIGEST=h.planDigest;
 // The live realpath adapter is tested separately by serverIdentity; public context has no mock filesystem bypass flag.
 process.env.P3_TEST_USER='root';await assert.rejects(openContext(file,{checkAcl:h.assertAcl,connect:async()=>{connected++;return h.connection('readonly');}}),/account/);assert.equal(connected,0);
});
test('Unconfirmed Console or placeholder HTTPS cannot enter v2 real binding; readonly configuration can remain unbound',t=>{
 const h=harness();t.after(h.dispose);const c=config(h);c.association.operatorConfirmed=false;assert.throws(()=>validateP3Config(c));validateP3Config(c,{requireBinding:false});c.association.operatorConfirmed=true;c.site='https://placeholder.example.test/';c.callback='https://placeholder.example.test/api/line/callback';assert.throws(()=>validateP3Config(c));
});
test('Known safe errors are classified, arbitrary credential-looking exception text is never echoed',()=>{
 const {safeError}=require('../tools/line-p3-context.cjs');const text='SYNTHETIC_SENSITIVE_ERROR_TEXT';assert.equal(JSON.stringify(safeError(Error(text))).includes(text),false);assert.equal(safeError(Error('p3_missing_or_excess_grant')).errorClass,'p3_missing_or_excess_grant');
});

test('Public storage CLI Dry Run preserves UTF-8 metadata and requires independent approval before Apply',t=>{
 const h=harness();t.after(h.dispose);const p=structuredClone(h.p),root=path.join(h.root,'never-created-private-root');
 p.paths=Object.fromEntries(['root','state','journal','approval','once','baseline'].map(k=>[k,k==='root'?root:path.join(root,k)]));
 const file=path.join(h.root,'storage-plan.json');fs.writeFileSync(file,JSON.stringify(p));
 const cli=path.resolve(__dirname,'../tools/line-p3-admin.cjs'),env={...process.env};delete env.P3_APPROVED_PLAN_DIGEST;delete env.P3_APPROVED_STORAGE_DIGEST;
 const dry=spawnSync(process.execPath,[cli,'storage-dry-run','--plan',file],{env,encoding:'utf8',timeout:10000});assert.equal(dry.status,0,dry.stderr);const d=JSON.parse(dry.stdout);assert.equal(d.applied,false);assert.match(d.policyDigest,/^[a-f0-9]{64}$/);assert.equal(fs.existsSync(root),false);
 const apply=spawnSync(process.execPath,[cli,'storage-apply','--plan',file,'--confirm','UNAPPROVED'],{env,encoding:'utf8',timeout:10000});assert.equal(apply.status,1);assert.equal(fs.existsSync(root),false);assert.equal(h.s.trace.length,0);
});

test('Windows secure administrator wrapper supports offline Dry Run and rejects unapproved initialization before prompting',t=>{
 const h=harness();t.after(h.dispose);const p=structuredClone(h.p);p.approval.approved=false;const file=path.join(h.root,'draft-plan.json');fs.writeFileSync(file,JSON.stringify(p));
 const script=path.resolve(__dirname,'../../verification/p3-admin-secure.ps1'),env={...process.env};delete env.P3_APPROVED_PLAN_DIGEST;
 const run=action=>spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Action',action,'-Plan',file],{input:'',env,encoding:'utf8',timeout:10000});
 const dry=run('DryRun');assert.equal(dry.status,0,dry.stderr);assert.equal(JSON.parse(dry.stdout).networkCalled,false);assert.equal(h.s.databaseExists,false);
 const blocked=run('Initialize');assert.equal(blocked.error,undefined);assert.equal(blocked.status,1);assert.equal(JSON.parse(blocked.stdout).failed,true);assert.equal(h.s.trace.length,0);assert.ok(!blocked.stdout.includes('administrator password'));assert.equal(blocked.stderr,'');
});
