'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),crypto=require('node:crypto');
const hash=x=>crypto.createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const SID='S-1-5-21-3424453350-3708514365-1616155733-1001',TARGET='C:\\ProgramData\\CosmeticLineP3';
function policy(){return {version:1,target:TARGET,executorSid:SID,operatorSid:SID,ownerSid:'S-1-5-32-544',inheritanceProtected:true,sddl:`O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;${SID})`,creationMethod:'CreateDirectoryW-with-DirectorySecurity',mustNotExist:true,rejectAncestorReparse:true,readbackRequired:true,automaticRollback:false};}
function assertPolicy(p){if(JSON.stringify(p)!==JSON.stringify(policy()))throw Error('parent_policy_rejected');}
function assertPlanParent(p){assertPolicy(p.parentPolicy);if(p.privateParent!==TARGET||p.paths.root!==TARGET+'\\acceptance-5047e416'||JSON.stringify(p.acl.executorSids)!==JSON.stringify([SID])||p.parentPolicyDigest!==hash(p.parentPolicy))throw Error('parent_plan_policy_mismatch');}
function approvedCopy(candidate,{candidateDigest,confirm,reference,approvedAt}){
 const sec=require('../backend/services/line-p3-isolation');sec.assertPlan(candidate,null,{approved:false});assertPlanParent(candidate);
 if(candidate.approval.approved!==false||candidate.approval.reference!==null||candidate.approval.approvedAt!==null||hash(candidate)!==candidateDigest||confirm!==`APPROVE-P3-ACL-PLAN:${candidateDigest}`||!/^P3-CLEAN-APPROVAL-[A-Z0-9-]+$/.test(reference||'')||!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(approvedAt||'')||!Number.isFinite(Date.parse(approvedAt))||Date.parse(approvedAt)>Date.now())throw Error('real_operator_approval_metadata_required');
 const p=structuredClone(candidate);p.approval={approved:true,reference,approvedAt};sec.assertPlan(p,hash(p));return p;
}
function invoke(mode,p,{approvedDigest,confirm}={}){
 assertPolicy(p);if(mode==='Apply'&&(approvedDigest!==hash(p)||confirm!==`CREATE-P3-PARENT:${approvedDigest}`))throw Error('parent_explicit_approval_required');
 const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'p3-parent.ps1'),'-Mode',mode];if(mode==='Apply')args.push('-ApprovedPolicyDigest',approvedDigest,'-Confirm',confirm);
 const r=spawnSync('powershell.exe',args,{input:JSON.stringify(p),encoding:'utf8',timeout:20000,windowsHide:true,maxBuffer:65536});
 let result;try{result=JSON.parse(r.stdout);}catch{throw Error('parent_summary_unavailable');}
 if(r.error||r.status!==0||r.stderr||result.valid!==true)throw Object.assign(Error('parent_operation_stopped'),{safeResult:result});return result;
}
async function main(args){const get=k=>{const i=args.indexOf(k);return i<0?undefined:args[i+1];},sec=require('../backend/services/line-p3-isolation');
 if(args[0]==='candidate'){
  const p=sec.read(get('--source'));if(p.approval.approved!==false||p.approval.reference!==null||p.approval.approvedAt!==null)throw Error('unapproved_source_required');
  p.parentPolicy=policy();p.parentPolicyDigest=hash(p.parentPolicy);p.requestedApproval={actions:['parent-create','storage-create']};
  sec.assertPlan(p,null,{approved:false});assertPlanParent(p);fs.writeFileSync(get('--out'),JSON.stringify(p,null,2)+'\n',{flag:'wx'});return {status:'UNAPPROVED',planDigest:hash(p),parentPolicyDigest:p.parentPolicyDigest,approval:p.approval};
 }
 if(args[0]==='prepare-approved'){
  const p=approvedCopy(sec.read(get('--source')),{candidateDigest:get('--candidate-digest'),confirm:get('--confirm'),reference:get('--reference'),approvedAt:get('--approved-at')});
  fs.writeFileSync(get('--out'),JSON.stringify(p,null,2)+'\n',{flag:'wx'});return {approvedMetadataWritten:true,planDigest:hash(p),applyExecuted:false,externalDigestAdoptionRequired:true};
 }
 const p=sec.read(get('--plan'));assertPlanParent(p);sec.assertPlan(p,process.env.P3_APPROVED_PLAN_DIGEST,{approved:args[0]==='apply'});
 const mode={'dry-run':'DryRun',apply:'Apply',verify:'Verify'}[args[0]];if(!mode)throw Error('parent_mode_required');
 return invoke(mode,p.parentPolicy,{approvedDigest:process.env.P3_APPROVED_PARENT_DIGEST,confirm:get('--confirm')});
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.log(JSON.stringify(e.safeResult||{valid:false,errorClass:'parent_command_stopped',automaticRetry:false,automaticRollback:false}));process.exitCode=1;});
module.exports={policy,hash,assertPolicy,assertPlanParent,invoke,approvedCopy};
