'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path'),{spawnSync}=require('node:child_process');
const init=require('../tools/line-p3-initialize.cjs'),adminTool=require('../tools/line-p3-admin.cjs'),sec=require('../services/line-p3-isolation'),{harness}=require('./p3-clean-memory.cjs');
function fixture(t){
 const h=harness();t.after(h.dispose);const p=init.candidate();
 for(const k of ['database','databaseId','server','accounts'])h.p[k]=structuredClone(p[k]);
 const events=[],files=new Map(),old={attempts:9,reservations:7,outboxes:9},oldSnapshot=JSON.stringify(old);
 const credentials={adminUser:'synthetic_admin',adminPassword:crypto.randomBytes(32).toString('base64url'),readonly:crypto.randomBytes(32).toString('base64url'),service:crypto.randomBytes(32).toString('base64url')};
 const deps={
  inspect:async p=>{events.push('inspect');return {previewDigest:sec.hash(p),readyForCredentials:true};},
  connect:async()=>{events.push('connect');return {admin:h.connection('admin',null),connect:async o=>h.connection(o.user===h.p.accounts.readonly.user?'readonly':o.user===h.p.accounts.service.user?'service':'admin',o.database)};},
  preflight:async({admin,p,credentials})=>{events.push('preflight');await adminTool.preflightNewDatabase({admin,plan:p,credentials,realpath:h.realpath});},
  parent:async()=>{events.push('parent');files.set('parent',true);return {valid:true};},
  storage:async()=>{events.push('storage');files.set('storage',true);return {valid:true};},
  persistPlan:async p=>{events.push('persistPlan');files.set('plan',p);},
  initialize:async({admin,connect,p,credentials})=>{events.push('initialize');h.p.approval=p.approval;h.p.requestedApproval=p.requestedApproval;return adminTool.initialize({admin,connect,plan:h.p,planDigest:sec.hash(h.p),confirm:`CREATE-NEW-P3:${sec.hash(h.p)}`,credentials,checkAcl:h.assertAcl,realpath:h.realpath,baselineFile:path.join(h.p.paths.baseline,'initial-baseline.json')});},
  verify:async({connect,result})=>{events.push('verify');const baseline=sec.read(path.join(h.p.paths.baseline,'initial-baseline.json'));for(const role of ['readonly','service'])await sec.runtimeGuard({query:h.connection(role).query,plan:h.p,planDigest:sec.hash(h.p),baseline,baselineDigest:result.baselineDigest,role,checkAcl:h.assertAcl,realpath:h.realpath});},
  publish:async()=>{events.push('publish');files.set('completed',true);return {runtimeConfig:path.join(p.paths.state,'runtime.json')};}
 };
 return {h,p,events,files,old,oldSnapshot,credentials,deps,run:(extra={})=>init.initializeOnce({p,confirmation:'INITIALIZE P3',previewDigest:sec.hash(p),credentials,deps,...extra})};
}
test('Single confirmation initializes only clean memory DB, validates both roles, retains old fixtures, and publishes local runtime record',async t=>{
 const x=fixture(t),r=await x.run();assert.equal(r.status,'PASS');assert.ok(Object.values(r.checks).every(v=>v==='PASS'));assert.equal(x.h.s.tables.size,11);assert.equal(x.h.db.state.users.length,0);assert.equal(x.h.db.state.attempts.length,0);assert.equal(x.h.db.state.reservations.length,0);assert.equal(JSON.stringify(x.old),x.oldSnapshot);assert.ok(!x.h.s.trace.some(q=>q.includes('cosmetic_test_line_p3_1ab2076ee776d555')));assert.equal(x.events.filter(v=>v==='initialize').length,1);assert.equal(r.lineApiCalled,false);assert.equal(x.files.has('completed'),true);assert.ok(Object.values(x.credentials).every(v=>v===null));
});
test('Explicit empty administrator password reaches fixed local preflight and completes memory initialization',async t=>{
 const x=fixture(t);x.credentials.adminPassword='';let calls=0;const connect=x.deps.connect;
 x.deps.connect=async credentials=>{calls++;assert.equal(credentials.adminPassword,'');assert.equal(x.p.server.host,'127.0.0.1');assert.equal(x.p.server.port,33307);return connect(credentials);};
 const r=await x.run();assert.equal(r.status,'PASS');assert.equal(calls,1);assert.equal(JSON.stringify(x.old),x.oldSnapshot);assert.ok(Object.values(x.credentials).every(v=>v===null));
});
test('Missing administrator password remains rejected before connection',async t=>{
 const x=fixture(t);delete x.credentials.adminPassword;const r=await x.run();assert.equal(r.failedStage,'targets');assert.ok(!x.events.includes('connect'));assert.equal(x.files.size,0);
});
for(const role of ['readonly','service'])test(`Empty administrator password does not permit short ${role} password`,async t=>{
 const x=fixture(t);x.credentials.adminPassword='';x.credentials[role]='short';const r=await x.run();assert.equal(r.failedStage,'mysql');assert.equal(x.files.size,0);assert.ok(!x.h.s.trace.some(q=>/^(CREATE|ALTER|GRANT|INSERT|UPDATE|DELETE)/.test(q)));
});
for(const variant of ['existing_parent','existing_root','unelevated'])test(`Simple init rejects ${variant} before connecting or writing`,async t=>{
 const x=fixture(t);x.deps.inspect=async()=>{if(variant==='unelevated')return {previewDigest:sec.hash(x.p),readyForCredentials:false};throw Error(variant);};const r=await x.run();assert.equal(r.status,'FAIL');assert.equal(r.failedStage,'targets');assert.equal(x.files.size,0);assert.equal(x.h.s.trace.length,0);assert.equal(r.partialArtifactsMayExist,false);
});
for(const variant of ['database_collision','account_collision','wrong_mysql_identity'])test(`Live readonly preflight rejects ${variant} before any ACL or DB write`,async t=>{
 const x=fixture(t);if(variant==='database_collision')x.h.s.databaseExists=true;if(variant==='account_collision')x.h.s.accounts.add(x.p.accounts.service.user);if(variant==='wrong_mysql_identity')x.h.s.overrides.uuid=crypto.randomUUID();const r=await x.run();assert.equal(r.failedStage,'mysql');assert.equal(x.files.size,0);assert.ok(!x.h.s.trace.some(q=>/^(CREATE|ALTER|GRANT|INSERT|UPDATE|DELETE)/.test(q)));assert.equal(r.automaticRetry,false);
});
for(const stage of ['parent','storage'])test(`ACL ${stage} failure is terminal and cannot create database`,async t=>{
 const x=fixture(t);x.deps[stage]=async()=>({valid:false});const r=await x.run();assert.equal(r.status,'FAIL');assert.equal(r.failedStage,stage);assert.equal(x.h.s.tables.size,0);assert.equal(r.partialArtifactsMayExist,true);assert.equal(x.files.has('completed'),false);
});
test('Failure during non-atomic DDL retains partial new artifacts, never drops, retries, or publishes readiness',async t=>{
 const x=fixture(t);x.h.s.failure=q=>q.includes('CREATE TABLE')&&q.includes('line_bindings');const r=await x.run();assert.equal(r.failedStage,'database');assert.ok(x.h.s.tables.size>0);assert.equal(x.h.s.trace.filter(q=>q.startsWith('CREATE DATABASE ')).length,1);assert.ok(!x.h.s.trace.some(q=>/^(DROP|TRUNCATE|DELETE)/.test(q)));assert.equal(x.files.has('parent'),true);assert.equal(x.files.has('completed'),false);assert.equal(JSON.stringify(x.old),x.oldSnapshot);
});
test('Lost database completion result never retries or advances to publish',async t=>{
 const x=fixture(t),create=x.deps.initialize;x.deps.initialize=async args=>{await create(args);throw Error('synthetic_result_unknown');};const r=await x.run();assert.equal(r.failedStage,'database');assert.equal(x.h.s.trace.filter(q=>q.startsWith('CREATE DATABASE ')).length,1);assert.equal(x.files.has('completed'),false);assert.equal(r.automaticRollback,false);
});
for(const stage of ['verify','publish'])test(`Post-initialization ${stage} failure stops without retrying initialization`,async t=>{
 const x=fixture(t);x.deps[stage]=async()=>{throw Error('SYNTHETIC_SENSITIVE_EXCEPTION');};const r=await x.run();assert.equal(r.status,'FAIL');assert.equal(x.events.filter(v=>v==='initialize').length,1);assert.equal(r.automaticRetry,false);assert.ok(!JSON.stringify(r).includes('SYNTHETIC_SENSITIVE_EXCEPTION'));
});
test('Missing confirmation or changed reviewed settings never connects or writes',async t=>{
 for(const extra of [{confirmation:'NO'},{previewDigest:'0'.repeat(64)}]){const x=fixture(t),r=await x.run(extra);assert.equal(r.failedStage,'targets');assert.equal(x.events.length,0);assert.equal(x.files.size,0);}
});
test('Credentials and raw connection exceptions never appear in result; references are cleared',async t=>{
 const x=fixture(t),password=x.credentials.adminPassword;x.deps.connect=async()=>{throw Error(password);};const r=await x.run();assert.ok(!JSON.stringify(r).includes(password));assert.ok(Object.values(x.credentials).every(v=>v===null));assert.equal(r.partialArtifactsMayExist,false);
});
test('Protected local runtime trust replaces manual digest env, but rejects bad ACL, incomplete or altered records',t=>{
 const x=fixture(t),p=x.p;p.approval={approved:true,reference:'P3-CLEAN-APPROVAL-MOCK',approvedAt:'2000-01-01T00:00:00.000Z'};
 const config={security:{planFile:path.join(p.paths.baseline,'approved-plan.json'),environmentFile:path.join(p.paths.baseline,'environment.json')}};
 const record={kind:'p3-local-initialization',completed:true,database:p.database,databaseId:p.databaseId,planDigest:sec.hash(p),baselineDigest:'a'.repeat(64)},load=require('../tools/line-p3-context.cjs').loadLocalTrust;
 const deps={checkAcl:()=>{},read:()=>record};assert.equal(load(config,p,deps).baselineDigest,record.baselineDigest);
 let reads=0;assert.throws(()=>load(config,p,{checkAcl:()=>{throw Error('acl');},read:()=>{reads++;return record;}}),/acl/);assert.equal(reads,0);
 for(const bad of [{completed:false},{planDigest:'0'.repeat(64)},{database:'cosmetic_test_line_p3_1ab2076ee776d555'}])assert.throws(()=>load(config,p,{...deps,read:()=>({...record,...bad})}),/invalid/);
});
test('Public PowerShell entry Preview is offline and does not prompt, initialize or expose credentials',()=>{
 const script=path.resolve(__dirname,'../../verification/p3-initialize.ps1');const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Preview'],{encoding:'utf8',timeout:20000,windowsHide:true});assert.equal(r.stderr,'');assert.ok(!r.stdout.includes('MySQL administrator password'));
 const summary=JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1));
 if(r.status===0){assert.equal(summary.status,'PREVIEW');assert.equal(summary.changed,false);}
 else{assert.equal(r.status,1);assert.equal(summary.status,'FAIL');assert.equal(summary.failedStage,'preview');assert.equal(summary.partialArtifactsMayExist,false);}
});
for(const outcome of ['success','unknown'])test(`PowerShell single-confirmation secure stdin transport: ${outcome}`,()=>{
 const script=path.resolve(__dirname,'p3-initialize-wrapper-mock.ps1');const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Outcome',outcome],{encoding:'utf8',timeout:20000,windowsHide:true});assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');const result=JSON.parse(r.stdout);assert.equal(result.secretLeaked,false);assert.equal(result.passwordPrompts,3);assert.equal(result.confirmationPrompts,1);assert.equal(result.executeCalls,1);assert.equal(result.exitCode,outcome==='success'?0:1);assert.equal(result.passSummary,outcome==='success');assert.equal(result.unknownSummary,outcome==='unknown');
});
