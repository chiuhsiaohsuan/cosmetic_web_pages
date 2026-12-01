'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{spawnSync}=require('node:child_process');
const parent=require('../../verification/p3-parent.cjs'),sec=require('../services/line-p3-isolation');
const mock=path.join(__dirname,'p3-parent-mock.ps1');
function run(name){const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',mock,'-Case',name],{encoding:'utf8',windowsHide:true,timeout:15000});assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');assert.ok(!r.stdout.includes('SYNTHETIC_ERROR_NOT_FOR_LOGS'));return JSON.parse(r.stdout);}
test('Parent absent: Dry Run leaves synthetic filesystem unchanged and matches canonical policy digest',()=>{const x=run('absent');assert.equal(x.result.valid,true);assert.equal(x.writes,0);assert.equal(x.targetRetained,false);assert.equal(x.result.applied,false);assert.equal(x.policyDigest,parent.hash(parent.policy()));});
for(const [name,stage]of [['existing','target'],['reparse','ancestry'],['wrong_owner','readback'],['inheritance','readback'],['broad_write','readback'],['wrong_sid','policy'],['wrong_target','policy'],['wrong_operator','identity'],['unelevated','identity']])test(`Parent fail closed: ${name}; never changes existing directories`,()=>{const x=run(name);assert.equal(x.result.valid,false);assert.equal(x.result.stage,stage);assert.equal(x.writes,0);assert.equal(x.nativeCreateInvoked,false);});
for(const [name,stage,writes,retained]of [['create_failure','create',0,false],['partial_failure','create',1,true],['readback_mismatch','readback',1,true],['ancestor_changed','ancestor_readback',1,true],['race','create',0,true]])test(`Parent failure preserves restricted artifacts: ${name}`,()=>{const x=run(name);assert.equal(x.result.valid,false);assert.equal(x.result.stage,stage);assert.equal(x.writes,writes);assert.equal(x.targetRetained,retained);assert.equal(x.result.automaticRetry,false);assert.equal(x.result.automaticRollback,false);});
test('Parent Mock success verifies descriptor and readback, then actual Root Dry Run performs no Apply',()=>{
 const x=run('success');assert.equal(x.result.valid,true);assert.equal(x.writes,1);assert.equal(x.result.readbackVerified,true);assert.equal(x.result.ancestorAclUnchanged,true);assert.equal(x.nativeCreateInvoked,false);
 const p=sec.read(path.join(__dirname,'../../verification/p3-clean.windows-candidate.json'));p.parentPolicy=parent.policy();p.parentPolicyDigest=parent.hash(p.parentPolicy);parent.assertPlanParent(p);
 // Storage Dry Run uses a synthetic absent target, independent of an initialized real parent.
 delete p.parentPolicy;delete p.parentPolicyDigest;
 const root=path.join(require('node:os').tmpdir(),'p3-parent-dry-'+require('node:crypto').randomUUID());
 p.paths=Object.fromEntries(['root','state','journal','approval','once','baseline'].map(n=>[n,n==='root'?root:path.join(root,n)]));
 const r=sec.aclCheck(p,'DryRun');assert.equal(r.valid,true);assert.equal(r.applied,false);assert.equal(fs.existsSync(root),false);
});
test('Parent CLI refuses unapproved Apply before native adapter invocation',()=>{
 const p=parent.policy();assert.throws(()=>parent.invoke('Apply',p,{approvedDigest:'0'.repeat(64),confirm:'UNAPPROVED'}),/approval/);
 const changed={...p,sddl:p.sddl.replace('0x1200a9','0x1301bf')};assert.throws(()=>parent.assertPolicy(changed),/policy/);
});
test('Approval metadata requires explicit candidate digest, real reference and operator-supplied time; only memory is changed in Mock',()=>{
 const p=sec.read(path.join(__dirname,'../../verification/p3-clean.windows-candidate.json'));p.parentPolicy=parent.policy();p.parentPolicyDigest=parent.hash(p.parentPolicy);
 const candidateDigest=parent.hash(p),options={candidateDigest,confirm:`APPROVE-P3-ACL-PLAN:${candidateDigest}`,reference:'P3-CLEAN-APPROVAL-MOCK',approvedAt:'2000-01-01T00:00:00.000Z'};
 for(const edit of [{reference:null},{approvedAt:null},{candidateDigest:'0'.repeat(64)},{confirm:'UNAPPROVED'},{approvedAt:'2999-01-01T00:00:00.000Z'}])assert.throws(()=>parent.approvedCopy(p,{...options,...edit}),/approval/);
 const approved=parent.approvedCopy(p,options);assert.equal(p.approval.approved,false);assert.equal(approved.approval.approved,true);assert.notEqual(parent.hash(approved),candidateDigest);assert.equal(parent.hash(approved.parentPolicy),parent.hash(p.parentPolicy));
});
test('Parent and Storage approval scope cannot initialize any database or read credentials',async()=>{
 const p=sec.read(path.join(__dirname,'../../verification/p3-clean.windows-candidate.json'));p.parentPolicy=parent.policy();p.parentPolicyDigest=parent.hash(p.parentPolicy);p.requestedApproval={actions:['parent-create','storage-create']};
 await assert.rejects(require('../tools/line-p3-admin.cjs').initialize({plan:p}),/separate_database_initialization_approval/);
});
test('Native exclusive creator compiles without invoking any Windows creation or ACL API',()=>{
 const script=path.join(__dirname,'../../verification/p3-parent.psm1');
 const command='$s=Get-Content -LiteralPath $args[0] -Raw; $m=[regex]::Match($s,"(?s)using System;.*?public static class P3ParentNative.*?\\r?\\n}\\r?\\n"); if(!$m.Success){exit 1}; Add-Type -TypeDefinition $m.Value -ErrorAction Stop; [ordered]@{compiled=$true;nativeCreateInvoked=$false}|ConvertTo-Json -Compress';
 // Use environment metadata for the script path to avoid shell quoting across Windows PowerShell -Command.
 const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command.replace('$args[0]','$env:P3_MOCK_MODULE_PATH')],{env:{...process.env,P3_MOCK_MODULE_PATH:script},encoding:'utf8',windowsHide:true,timeout:15000});assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).nativeCreateInvoked,false);
});
