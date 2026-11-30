'use strict';
// Read-only comparison of visible audit metadata; never alters triggers or grants.
const path=require('node:path'),{createRequire}=require('node:module');
const Ready=require('./p4d-readiness.cjs'),Store=require('../../backend/services/commerce-store');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const SELECT='SELECT TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT';
const VIEW=SELECT+' FROM commerce_audit_trigger_metadata WHERE TRIGGER_SCHEMA=DATABASE()';
const DIRECT=SELECT+" FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE='commerce_admin_audit'";
async function identity(connection,account){
 const c=Ready.readOnly(connection),t=Ready.TARGET;
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.transaction_read_only AS readOnly');
 need(r&&r.version===t.version&&r.uuid===t.serverUuid&&Number(r.port)===t.port&&r.host===t.host&&r.db===t.schema&&r.account===account&&r.activeRole==='NONE'&&Number(r.readOnly)===1,'P4D_AUDIT_IDENTITY_MISMATCH');
 return c;
}
function describe(rows){
 need(Array.isArray(rows),'P4D_AUDIT_METADATA_INVALID');
 const triggers=['UPDATE','DELETE'].map(event=>{
  const found=rows.filter(r=>r.TRIGGER_NAME==='commerce_audit_no_'+event.toLowerCase());
  return {event,count:found.length,definitionMatches:found.length===1&&found[0].ACTION_TIMING==='BEFORE'&&found[0].EVENT_MANIPULATION===event&&found[0].EVENT_OBJECT_TABLE==='commerce_admin_audit'&&found[0].ACTION_ORIENTATION==='ROW'&&Store.auditBodyMatches(found[0].ACTION_STATEMENT)};
 });
 return {rows:rows.length,triggers};
}
async function inspect(owner,app){
 const o=await identity(owner,Ready.TARGET.account),a=await identity(app,'cosmetic_phase4_app@127.0.0.1');
 const [direct]=await o.query(DIRECT),[ownerView]=await o.query(VIEW),[appView]=await a.query(VIEW);
 const [views]=await o.query("SELECT SECURITY_TYPE,IS_UPDATABLE,DEFINER FROM information_schema.VIEWS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='commerce_audit_trigger_metadata'");
 need(views.length===1,'P4D_AUDIT_VIEW_METADATA_UNAVAILABLE');
 return {status:'P4D_AUDIT_DIAGNOSTIC_READ',ownerDirect:describe(direct),ownerView:describe(ownerView),appView:describe(appView),
  viewSecurityDefiner:views[0].SECURITY_TYPE==='DEFINER',viewNonupdatable:views[0].IS_UPDATABLE==='NO',viewDefinerIsOwner:views[0].DEFINER===Ready.TARGET.account,
  databaseWrites:false,websiteStarted:false};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',target:Ready.TARGET.schema,databaseConnected:false,databaseWrites:false};
 need(args.length===1&&args[0]==='--check','P4D_AUDIT_DIAGNOSTIC_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_AUDIT_DIAGNOSTIC_TTY_REQUIRED');
 const prompt=require('../../backend/services/terminal-password'),mysql=createRequire(path.join(__dirname,'..','..','backend','package.json'))('mysql2/promise'),t=Ready.TARGET;
 let ownerPassword=await prompt('P4-4D schema owner password (hidden): ');
 let appPassword=await prompt('Existing local APP password (hidden): '),owner,app;
 try{
  const options={host:t.host,port:t.port,database:t.schema,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4'};
  owner=await mysql.createConnection({...options,user:'cosmetic_p4d_schema_owner',password:ownerPassword});ownerPassword=null;
  await owner.query('SET SESSION TRANSACTION READ ONLY');
  app=await mysql.createConnection({...options,user:'cosmetic_phase4_app',password:appPassword});appPassword=null;
  await app.query('SET SESSION TRANSACTION READ ONLY');
  return await inspect(owner,app);
 }finally{ownerPassword=null;appPassword=null;if(owner)owner.destroy();if(app)app.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_AUDIT_DIAGNOSTIC_FAILED',databaseWrites:false,retryAllowed:false}));process.exitCode=1;
});
module.exports={describe,identity,inspect,main};
