'use strict';
// One-shot grant to an existing account; no CREATE USER, REVOKE, or password SQL.
const path=require('node:path'),{createRequire}=require('node:module');
const Ready=require('./p4d-readiness.cjs'),App=require('./p4d-app-readonly.cjs');
const Existing=require('./p4d-existing-app-check.cjs'),Plan=require('./p4d-existing-app-plan.cjs');
const Account=require('./p4d-account-create.cjs'),Foundation=require('./p4d-foundation-run.cjs');
const ReuseGrants=require('./p4d-existing-app-grants.cjs');
const ROOT=path.resolve(__dirname,'..','..'),LOCK=path.join(ROOT,'.tmp','phase4-p4d','existing-app-grants.lock');
const USER='cosmetic_phase4_app';
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function combinedGrants(rows,partialRevokes){
 return ReuseGrants.combinedGrants(rows,partialRevokes,App.expectedGrants('foundation'),App.TARGET.schema);
}
async function inspectRoot(c){
 const [[r]]=await Ready.readOnly(c).query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@GLOBAL.partial_revokes AS partialRevokes');
 need(r&&r.version===App.TARGET.version&&r.uuid===App.TARGET.serverUuid&&Number(r.port)===App.TARGET.port&&r.host===App.TARGET.host&&
  ['root@127.0.0.1','root@localhost'].includes(r.account)&&r.activeRole==='NONE'&&[0,1,'0','1'].includes(r.partialRevokes),'P4D_REUSE_ROOT_IDENTITY_MISMATCH');
 const grantee=`'root'@'${r.account.slice(5)}'`,read=Ready.readOnly(c);
 const [global]=await read.query('SELECT PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 const [schema]=await read.query('SELECT TABLE_SCHEMA,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 const [tables]=await read.query('SELECT TABLE_SCHEMA,TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 const [columns]=await read.query('SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 Account.checkPrivileges({global,schema,tables,columns},{requireCreateUser:false});
 return Number(r.partialRevokes);
}
async function grant(root,{record,partialRevokes}){
 const [before]=await Ready.readOnly(root).query("SHOW GRANTS FOR 'cosmetic_phase4_app'@'127.0.0.1'");
 need(Existing.oldOnly(ReuseGrants.texts(before),partialRevokes),'P4D_REUSE_PREEXISTING_GRANTS_CHANGED');
 return Account.applyStatements(root,Plan.plan().grants.map(g=>({sql:g.sql,params:[]})),record);
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {...Plan.plan(),oneShotLock:LOCK};
 need(args.length===2&&args[0]==='--run'&&args[1]==='--confirm-exclusive-local-grants','P4D_REUSE_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_REUSE_TTY_REQUIRED');
 const prompt=require('../../backend/services/terminal-password'),mysql=createRequire(path.join(ROOT,'backend','package.json'))('mysql2/promise');
 let ownerPassword=await prompt('P4-4D schema owner password (hidden): ');
 let appPassword=await prompt('Existing local APP password (hidden): ');
 let rootPassword=await prompt('Local MySQL root password, grant only (hidden): ');
 let owner,app,root,record;
 try{
  const options={host:App.TARGET.host,port:App.TARGET.port,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true};
  owner=await Account.connectStage('owner-connect',()=>mysql.createConnection({...options,database:App.TARGET.schema,user:'cosmetic_p4d_schema_owner',password:ownerPassword}));ownerPassword=null;
  await owner.query('SET SESSION TRANSACTION READ ONLY');await Foundation.inspectOwner(owner,Ready.migrationReport(),{requireEmpty:true});owner.destroy();owner=null;
  app=await Account.connectStage('app-connect',()=>mysql.createConnection({...options,user:USER,password:appPassword}));
  await app.query('SET SESSION TRANSACTION READ ONLY');
  const initial=await Existing.inspect(app);need(initial.oldSchemaOnlyExpectedDml&&!initial.newSchemaVisible&&!initial.otherSchemasVisible,'P4D_REUSE_PREEXISTING_GRANTS_CHANGED');
  root=await Account.connectStage('root-connect',()=>mysql.createConnection({...options,user:'root',password:rootPassword}));rootPassword=null;
  const partialRevokes=await inspectRoot(root);
  record=Foundation.createRecord(LOCK);record.write({status:'STARTED',target:App.TARGET.schema,account:USER+'@127.0.0.1'});
  const result=await grant(root,{record,partialRevokes});root.destroy();root=null;
  app.destroy();app=null;
  app=await Account.connectStage('app-verify-connect',()=>mysql.createConnection({...options,user:USER,password:appPassword}));appPassword=null;
  await app.query('SET SESSION TRANSACTION READ ONLY');
  const current=await Existing.inspect(app);
  need(current.newSchemaVisible&&!current.otherSchemasVisible,'P4D_REUSE_VISIBLE_SCHEMAS_MISMATCH');
  const [rows]=await Ready.readOnly(app).query('SHOW GRANTS');
  need(combinedGrants(rows,partialRevokes),'P4D_REUSE_GRANTS_MISMATCH');
  record.write({status:'VERIFIED',total:result.total});
  return {status:'P4D_EXISTING_APP_FOUNDATION_GRANTS_VERIFIED',account:USER+'@127.0.0.1',target:App.TARGET.schema,statements:result.total,oldSchemaPrivilegesRetained:true,databaseRowsWritten:false,websiteStarted:false};
 }finally{
  ownerPassword=null;appPassword=null;rootPassword=null;
  if(owner)owner.destroy();if(app)app.destroy();if(root)root.destroy();if(record)record.close();
 }
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_REUSE_FAILED',stage:e?.stage,step:e?.step,causeCode:e?.causeCode,outcome:e?.outcome,retryAllowed:false,cleanup:false}));process.exitCode=1;
});
module.exports={combinedGrants,inspectRoot,grant,main};
