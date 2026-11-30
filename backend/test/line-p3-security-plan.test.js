'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const p=require('../../verification/p3-security-plan.cjs');
const uuid='123e4567-e89b-42d3-a456-426614174001';
function baseline(){const t=new Date(Date.now()-1000).toISOString();return {kind:'new_baseline_proposal',version:1,createdAt:t,origin:'newly_established_not_historically_verified',host:'127.0.0.1',port:33307,database:p.DB,serverVersion:'8.4.11',serverUuid:uuid,realDataDirectory:'C:\\SyntheticP3\\data',autoCnfSha256:'a'.repeat(64),binarySha256:'b'.repeat(64),auditEvidenceSha256:'c'.repeat(64),historicalVerification:'UNKNOWN',approval:{approved:true,reference:'P3-BASELINE-APPROVAL-MOCK',approvedAt:t}};}
function history(){return {database:p.DB,outboxIds:[1001,1002],orderIds:[2001,2002],memberIds:[3001],runIds:[uuid],retryKeyHashes:[p.sha(uuid)],historicalRetryKeysComplete:true,historicalMembersComplete:true,privacyProvenance:'proven_synthetic',runtimeGuardIntegrated:true};}
function validConfig(b,h){const c=p.configPreview(b);Object.assign(c,{baselineDigest:p.sha(JSON.stringify(b)),memberId:4001,site:'https://approved-p3.corp.example.net/',callback:'https://approved-p3.corp.example.net/api/line/callback',httpsApproval:{approved:true,reference:'MOCK'},loginChannelId:'123',messagingChannelId:'456',companyBotId:'U'+'b'.repeat(32),association:{operatorConfirmed:true,reference:'MOCK',loginChannelId:'123',messagingChannelId:'456',companyBotId:'U'+'b'.repeat(32),loginProviderId:'789',messagingProviderId:'789',reviewedAt:Date.now()-1000,expiresAt:Date.now()+60000},privateRootDirectory:'C:\\P3-Private\\new-run',privateStateDirectory:'C:\\P3-Private\\new-run\\state',paths:{journal:'C:\\P3-Private\\new-run\\journal',approval:'C:\\P3-Private\\new-run\\approval',once:'C:\\P3-Private\\new-run\\once',baseline:'C:\\P3-Private\\new-run\\baseline'},runtimeIntegrationReady:true});return c;}
test('New baseline is a metadata allowlist; never promotes current observation into historical verification',()=>{
 const e={...baseline(),memberId:123,password:'SYNTHETIC_NOT_A_CREDENTIAL',line_user_id:'synthetic'};const b=p.baselineProposal(e);
 assert.equal(b.approval.approved,false);assert.equal(b.historicalVerification,'UNKNOWN');assert.equal(b.origin,'newly_established_not_historically_verified');assert.ok(!JSON.stringify(b).includes('SYNTHETIC_NOT_A_CREDENTIAL'));assert.equal(b.memberId,undefined);
 assert.throws(()=>p.validateBaseline(b,p.sha(JSON.stringify(b))),/approval_required/);
});
test('Approved baseline must match independent canonical digest; changed UUID, approval, extra fields and future times fail',()=>{
 const b=baseline(),d=p.sha(JSON.stringify(b));assert.equal(p.validateBaseline(b,d),true);
 for(const edit of [x=>x.serverUuid='223e4567-e89b-42d3-a456-426614174001',x=>x.approval.approved=false,x=>x.memberId=999,x=>x.historicalVerification='PASS',x=>x.approval.approvedAt=new Date(Date.now()+60000).toISOString(),x=>x.host='localhost',x=>x.database='cosmetic_copy_categories_010']){const changed=structuredClone(b);edit(changed);assert.throws(()=>p.validateBaseline(changed,d));}
 assert.throws(()=>p.validateBaseline(b,null),/digest_required/);
});
test('Proposal persistence refuses overwrite and preserves original bytes',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-plan-mock-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const file=path.join(dir,'baseline.json');p.exclusivePreview(file,{mock:true});const before=fs.readFileSync(file);assert.throws(()=>p.exclusivePreview(file,{mock:false}),{code:'EEXIST'});assert.deepEqual(fs.readFileSync(file),before);
});
test('SQL preview is fully commented, exact table scope, no password value, wildcard grants, audit deletion or account overwrite',()=>{
 const sql=p.sqlPreview();assert.ok(sql.trim().split('\n').every(line=>line.startsWith('--')));const grants=sql.split('\n').filter(line=>line.startsWith('-- GRANT '));assert.equal(grants.length,18);assert.ok(grants.every(line=>line.includes('`'+p.DB+'`.`')&&!line.includes('.*')&&!/ALL|GRANT OPTION|ALTER|DROP|CREATE USER/.test(line)));
 assert.ok(!grants.some(line=>/UPDATE|DELETE/.test(line)&&line.includes('notification_send_reservations')));assert.ok(!grants.some(line=>/DELETE/.test(line)&&!line.includes('line_link_requests')));assert.ok(!grants.some(line=>/INSERT/.test(line)&&line.includes('`.`users`')));assert.ok(!/CREATE USER[^\n]*IF NOT EXISTS/.test(sql));assert.match(sql,/SECURE_INTERACTIVE_PARAMETER/);
});
test('SQL reachability inventory captures current locks and separates unexposed webhook/change paths',()=>{
 const i=p.inventory(),worker=i.files.find(x=>x.file.endsWith('line-push-worker.js')),line=i.files.find(x=>x.file.endsWith('/line.js'));
 assert.ok(worker.literals.some(x=>x.sql.includes('FROM users')&&x.sql.includes('FOR UPDATE')));assert.ok(worker.literals.some(x=>x.sql.includes('FROM shipments')&&x.sql.includes('FOR UPDATE')));assert.ok(line.literals.some(x=>x.scope==='shared_change_webhook_not_exposed_by_P3'&&x.sql.includes('line_webhook_receipts')));
 assert.ok(p.TABLES.users.service.includes('UPDATE'));assert.ok(p.TABLES.shipments.service.includes('UPDATE'));assert.equal(p.TABLES.line_webhook_receipts,undefined);
});
test('Actual preview with unresolved hostname, approval and member stays blocked; prints reasons, not input credentials',()=>{
 const b=baseline(),c=p.configPreview(b),r=p.validateConfig(c,b,null,{history:history()});assert.equal(r.configurationReady,false);assert.ok(r.reasons.includes('approved_https_and_callback_required'));assert.ok(r.reasons.includes('console_association_confirmation_required'));assert.equal(c.site,null);assert.equal(c.association.operatorConfirmed,false);
 c.password='SYNTHETIC_NOT_A_CREDENTIAL';const bad=p.validateConfig(c,b,null);assert.ok(bad.reasons.includes('credential_or_personal_data_forbidden'));assert.ok(!JSON.stringify(bad).includes(c.password));
});
test('Synthetic complete metadata can validate but never grants operational readiness',()=>{
 const b=baseline(),h=history(),c=validConfig(b,h),r=p.validateConfig(c,b,c.baselineDigest,{history:h});assert.equal(r.configurationReady,true);assert.equal(r.operationalReady,false);assert.equal(r.databaseConnected,false);assert.equal(r.networkCalled,false);
});
for(const [name,edit] of [['old database',c=>c.target.database='cosmetic_copy_categories_010'],['wrong port',c=>c.target.port=33306],['wildcard allowlist',c=>c.allowedDatabases=[p.DB,'cosmetic_test_%']],['DB reservation off',c=>c.dbReservation=false],['scheduler on',c=>c.schedulerEnabled=true],['legacy member',c=>c.memberId=1],['historical member',c=>c.memberId=3001],['placeholder hostname',c=>{c.site='https://placeholder.example.test/';c.callback='https://placeholder.example.test/api/line/callback';}],['callback mismatch',c=>c.callback='https://else.example.net/api/line/callback'],['Console unconfirmed',c=>c.association.operatorConfirmed=false],['different provider',c=>c.association.messagingProviderId='wrong'],['old state',c=>c.privateStateDirectory='C:\\old\\p3-acceptance-rBu52M'],['external journal',c=>c.paths.journal='D:\\outside'],['repair enabled',c=>c.historyPolicy.repairEnabled=true],['unknown key',c=>c.unreviewedOverride=true]])test(`Offline config fail-closed: ${name}`,()=>{const b=baseline(),h=history(),c=validConfig(b,h);edit(c);assert.equal(p.validateConfig(c,b,c.baselineDigest,{history:h}).configurationReady,false);});
test('New Run guard excludes historical IDs/keys/runs and rejects incomplete provenance; never claims or sends',()=>{
 const h=history(),r={database:p.DB,transport:'line',runId:'223e4567-e89b-42d3-a456-426614174002',retryKey:'323e4567-e89b-42d3-a456-426614174003',memberId:4001,orderId:4002,shipmentId:4003,outboxId:4004};
 assert.equal(p.guardNewRun(r,h).sendAllowed,false);
 for(const edit of [x=>x.outboxId=1001,x=>x.memberId=3001,x=>x.orderId=2001,x=>x.runId=uuid,x=>x.retryKey=uuid,x=>x.outboxId=10]){const x={...r};edit(x);assert.throws(()=>p.guardNewRun(x,h));}
 for(const field of ['historicalRetryKeysComplete','historicalMembersComplete','runtimeGuardIntegrated'])assert.throws(()=>p.guardNewRun(r,{...h,[field]:false}),/not_proven/);
 assert.throws(()=>p.guardNewRun(r,{...h,privacyProvenance:'unproven'}),/not_proven/);
});
test('Historical snapshots cannot be invented from insufficient reports',()=>{
 assert.throws(()=>p.historyFromReport({database:p.DB,counts:{attempts:8,reservations:7},outboxes:[]}),/incomplete/);
 const audit={database:p.DB,counts:{attempts:9,reservations:7},outboxes:Array.from({length:9},(_,i)=>({id:i+1000,order_id:i+2000,user_id:3000+i})),dataUnchanged:true};const h=p.historyFromReport(audit);assert.equal(h.historicalRetryKeysComplete,false);assert.equal(h.historicalMembersComplete,false);assert.equal(h.privacyProvenance,'unproven');assert.deepEqual(h.memberIds,[]);assert.equal(h.memberIdHashes.length,9);assert.ok(!JSON.stringify(h).includes('"memberId":'));assert.throws(()=>p.guardNewRun({database:p.DB,transport:'line',runId:uuid,retryKey:uuid,memberId:3000,orderId:6000,shipmentId:6001,outboxId:6002},h),/historical_identity_forbidden/);
});
test('Privacy aggregation cannot certify live bindings from synthetic-looking names/email alone',()=>{
 const a={members:9,suspiciousMembers:0,orders:9,suspiciousOrders:0,linkedBindings:5,independentlyProvenSyntheticBindings:0,unreviewedPrivacyTables:13,pendingRetry:0};assert.equal(p.assessIsolationAggregate(a).isolation,'FAIL');assert.equal(p.assessIsolationAggregate({...a,independentlyProvenSyntheticBindings:5,unreviewedPrivacyTables:0}).isolation,'PASS');assert.equal(p.assessIsolationAggregate(a).liveVerified,false);assert.throws(()=>p.assessIsolationAggregate({...a,independentlyProvenSyntheticBindings:6}));
 assert.ok(p.isolationSqlPreview().split('\n').filter(x=>x&&!x.startsWith('--')).every(x=>x.startsWith('SELECT ')));
});
test('ACL plan rejects broad principals, old roots and unresolved SIDs; grants baseline/root read-only to executors',()=>{
 const input={directory:'C:\\P3-Private\\fresh-batch',executorSids:['S-1-5-21-111-222-333-1001']};const a=p.aclPreview(input);assert.equal(a.applied,false);assert.match(a.afterSddl,/0x1200a9/);assert.ok(!a.afterSddl.includes('0x1301bf'));assert.match(a.childSddl.state,/0x1301bf/);assert.ok(!a.childSddl.baseline.includes('0x1301bf'));
 for(const edit of [{executorSids:['S-1-1-0']},{executorSids:['S-1-5-11']},{executorSids:[]},{directory:'C:\\old\\p3-acceptance-rBu52M'},{directory:'relative'}])assert.throws(()=>p.aclPreview({...input,...edit}));
});
test('Windows parses proposed SDDL entirely in memory; no filesystem ACL is applied',()=>{
 const a=p.aclPreview({directory:'C:\\P3-Private\\fake',executorSids:['S-1-5-21-111-222-333-1001']});
 const literals=[a.afterSddl,...Object.values(a.childSddl)].map(s=>"'"+s+"'").join(',');
 const code="$ErrorActionPreference='Stop';foreach($sddl in @("+literals+")){$d=[Security.AccessControl.DirectorySecurity]::new();$d.SetSecurityDescriptorSddlForm($sddl);if(!$d.AreAccessRulesProtected){throw 'not_protected'};if($d.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]).Count -ne 3){throw 'unexpected_ace_count'}};Write-Output 'memory_only_ok'";
 const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0);assert.equal(r.stderr,'');assert.match(r.stdout,/memory_only_ok/);
});
test('Offline CLI unresolved config returns exit 2 and ACL unresolved SID returns exit 1 without side effects',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-cli-mock-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const b=baseline(),h=history();
 for(const [name,data] of Object.entries({baseline:b,history:h,config:p.configPreview(b),acl:{directory:null,executorSids:[]}}))fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(data));
 const cli=path.resolve(__dirname,'../../verification/p3-security-plan.cjs');
 const r=spawnSync(process.execPath,[cli,'validate','--config',path.join(dir,'config.json'),'--baseline',path.join(dir,'baseline.json'),'--history',path.join(dir,'history.json'),'--approved-baseline-digest',p.sha(JSON.stringify(b))],{encoding:'utf8',windowsHide:true});assert.equal(r.status,2);assert.equal(r.stderr,'');assert.equal(JSON.parse(r.stdout).databaseConnected,false);
 const a=spawnSync(process.execPath,[cli,'acl','--input',path.join(dir,'acl.json')],{encoding:'utf8',windowsHide:true});assert.equal(a.status,1);assert.equal(JSON.parse(a.stdout).aclChanged,false);
});
test('Offline prepare refuses existing output directory before reading real evidence',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-cli-exists-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.writeFileSync(path.join(dir,'sentinel'),'mock');
 const r=spawnSync(process.execPath,[path.resolve(__dirname,'../../verification/p3-security-plan.cjs'),'prepare','--out',dir],{encoding:'utf8',windowsHide:true});assert.equal(r.status,1);assert.deepEqual(fs.readdirSync(dir),['sentinel']);assert.equal(fs.readFileSync(path.join(dir,'sentinel'),'utf8'),'mock');
});
