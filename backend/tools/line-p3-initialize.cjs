'use strict';
// One local confirmation. Existing safety primitives remain internal; no LINE or queue operations.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sec=require('../services/line-p3-isolation'),adminTool=require('./line-p3-admin.cjs'),parent=require('../../verification/p3-parent.cjs');
const CANDIDATE=path.resolve(__dirname,'../../verification/p3-clean.final-approval-candidate.json');
function candidate(){const p=sec.read(CANDIDATE);sec.assertPlan(p,null,{approved:false});parent.assertPlanParent(p);if(p.database!=='cosmetic_test_line_acceptance_5047e416bd5f3e3b'||p.accounts.readonly.user!=='p3_ro_5047e416'||p.accounts.service.user!=='p3_svc_5047e416'||p.ddlDigest!==adminTool.ddlDigest())throw Error('fixed_initialization_target_required');return p;}
function scope(p){return {parent:p.privateParent,root:p.paths.root,subdirectories:['state','journal','approval','once','baseline'],mysql:{host:p.server.host,port:p.server.port,version:p.server.version},database:p.database,accounts:Object.fromEntries(['readonly','service'].map(role=>[role,{user:p.accounts[role].user,host:'127.0.0.1',tables:sec.rights(role)}])),preserve:['cosmetic_test_line_p3_1ab2076ee776d555','cosmetic_copy_categories_010','all_other_databases_and_historical_reservations'],lineApiCalled:false,createMember:false,startServices:false,liveDatabaseCollisionCheck:'after_credentials_before_any_write',confirmation:'INITIALIZE P3'};}
function preview(p=candidate()){
 const windows=parent.invoke('DryRun',p.parentPolicy),storage=sec.aclCheck(p,'DryRun');
 if(storage.rootExists)throw Error('private_target_already_exists');
 return {scope:scope(p),previewDigest:sec.hash(p),readyForCredentials:windows.operatorMatch&&windows.elevated,operatorSid:windows.operatorSid,elevated:windows.elevated};
}
function realDependencies(){return {
 inspect:p=>preview(p),
 connect:async credentials=>{const mysql=require('mysql2/promise');const opts={host:'127.0.0.1',port:33307,user:credentials.adminUser,password:credentials.adminPassword,connectTimeout:5000,dateStrings:true,multipleStatements:false};const admin=await mysql.createConnection(opts);return {admin,connect:o=>mysql.createConnection({...opts,...o})};},
 preflight:({admin,p,credentials})=>adminTool.preflightNewDatabase({admin,plan:p,credentials}),
 parent:p=>parent.invoke('Apply',p.parentPolicy,{approvedDigest:p.parentPolicyDigest,confirm:`CREATE-P3-PARENT:${p.parentPolicyDigest}`}),
 storage:p=>sec.aclCheck(p,'Apply',{policyDigest:sec.hash(JSON.stringify({paths:p.paths,executorSids:p.acl.executorSids})),confirm:'CREATE-NEW-P3-PRIVATE-ROOT:'+sec.hash(JSON.stringify({paths:p.paths,executorSids:p.acl.executorSids}))}),
 persistPlan:p=>{fs.writeFileSync(path.join(p.paths.baseline,'approved-plan.json'),JSON.stringify(p,null,2)+'\n',{flag:'wx'});sec.aclCheck(p,'SealMetadata');},
 initialize:({admin,connect,p,credentials})=>adminTool.initialize({admin,connect,plan:p,planDigest:sec.hash(p),confirm:`CREATE-NEW-P3:${sec.hash(p)}`,credentials,baselineFile:path.join(p.paths.baseline,'initial-baseline.json')}),
 verify:async({connect,p,result})=>{
  const baseline=sec.read(path.join(p.paths.baseline,'initial-baseline.json'));
  for(const role of ['readonly','service']){const db=await connect({database:p.database,user:p.accounts[role].user,password:result.credentials[role]});try{await sec.runtimeGuard({query:db.query.bind(db),plan:p,baseline,planDigest:sec.hash(p),baselineDigest:result.baselineDigest,role});}finally{await db.end();}}
 },
 publish:({p,result})=>{
  const planFile=path.join(p.paths.baseline,'approved-plan.json'),environmentFile=path.join(p.paths.baseline,'environment.json');
  const cfg=sec.read(path.resolve(__dirname,'../../verification/p3-clean.runtime.template.json'));
  Object.assign(cfg,{target:{host:'127.0.0.1',port:33307,database:p.database,serverUuid:p.server.uuid},allowedDatabases:[p.database],security:{planFile,baselineFile:path.join(p.paths.baseline,'initial-baseline.json'),environmentFile},privateStateDirectory:p.paths.state});
  fs.writeFileSync(path.join(p.paths.state,'runtime.json'),JSON.stringify(cfg,null,2)+'\n',{flag:'wx'});
  const evidence={kind:'p3-local-initialization',completed:true,database:p.database,databaseId:p.databaseId,planDigest:sec.hash(p),baselineDigest:result.baselineDigest};
  fs.writeFileSync(environmentFile,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});sec.aclCheck(p,'SealMetadata');
  if(sec.hash(sec.read(planFile))!==evidence.planDigest||sec.hash(sec.read(environmentFile))!==sec.hash(evidence))throw Error('local_metadata_readback_failed');
  return {runtimeConfig:path.join(p.paths.state,'runtime.json')};
 }
};}
async function initializeOnce({p=candidate(),confirmation,previewDigest,credentials,deps=realDependencies()}){
 const stages=['targets','mysql','parent','storage','plan','database','runtime','local_record'],checks=Object.fromEntries(stages.map(k=>[k,'SKIP']));let stage='targets',connection,sideEffects=false;
 try{
  if(confirmation!=='INITIALIZE P3'||previewDigest!==sec.hash(p))throw Error('single_scope_confirmation_required');
  const inspected=await deps.inspect(p);if(inspected.previewDigest!==previewDigest||!inspected.readyForCredentials)throw Error('interactive_operator_or_target_rejected');checks.targets='PASS';
  // Empty is an explicit interactive password for this existing loopback-only instance;
  // missing/non-string credentials remain invalid. New account passwords are checked separately.
  if(!credentials||typeof credentials.adminUser!=='string'||!credentials.adminUser||typeof credentials.adminPassword!=='string')throw Error('secure_credentials_required');
  stage='mysql';connection=await deps.connect(credentials);await deps.preflight({...connection,p,credentials});checks.mysql='PASS';
  // This timestamp/reference records the real terminal confirmation; no historic approval is invented.
  p=structuredClone(p);p.approval={approved:true,reference:'P3-CLEAN-APPROVAL-LOCAL-'+crypto.randomBytes(8).toString('hex').toUpperCase(),approvedAt:new Date().toISOString()};p.requestedApproval={actions:['parent-create','storage-create','database-initialize']};sec.assertPlan(p,sec.hash(p));
  stage='parent';sideEffects=true;if((await deps.parent(p))?.valid!==true)throw Error('parent_acl_failed');checks.parent='PASS';
  stage='storage';if((await deps.storage(p))?.valid!==true)throw Error('storage_acl_failed');checks.storage='PASS';
  stage='plan';await deps.persistPlan(p);checks.plan='PASS';
  stage='database';const result=await deps.initialize({...connection,p,credentials});if(result.initialized!==true||!/^[a-f0-9]{64}$/.test(result.baselineDigest))throw Error('initialization_result_unknown');checks.database='PASS';
  stage='runtime';await deps.verify({...connection,p,result:{...result,credentials}});checks.runtime='PASS';
  stage='local_record';const local=await deps.publish({p,result});checks.local_record='PASS';
  return {status:'PASS',checks,database:p.database,...local,lineApiCalled:false,automaticRetry:false};
 }catch{checks[stage]='FAIL';return {status:'FAIL',checks,failedStage:stage,errorClass:'initialization_stopped_or_unknown',partialArtifactsMayExist:sideEffects,automaticRetry:false,automaticRollback:false,lineApiCalled:false};}
 finally{if(connection){try{await connection.admin.end();}catch{}}if(credentials)for(const k of Object.keys(credentials))credentials[k]=null;}
}
async function main(args){if(args[0]==='preview')return preview();if(args[0]!=='execute')throw Error('mode_required');let body='';for await(const b of process.stdin){body+=b;if(body.length>16384)throw Error('input_size');}let input;try{input=JSON.parse(body);body=null;return await initializeOnce({confirmation:input.confirmation,previewDigest:input.previewDigest,credentials:input.credentials});}finally{body=null;if(input?.credentials)for(const k of Object.keys(input.credentials))input.credentials[k]=null;}}
if(require.main===module)main(process.argv.slice(2)).then(r=>{console.log(JSON.stringify(r));if(r.status==='FAIL')process.exitCode=1;}).catch(()=>{console.log(JSON.stringify({status:'FAIL',errorClass:'initializer_launch_or_capture_error',automaticRetry:false,automaticRollback:false}));process.exitCode=1;});
module.exports={candidate,scope,preview,initializeOnce,realDependencies};
