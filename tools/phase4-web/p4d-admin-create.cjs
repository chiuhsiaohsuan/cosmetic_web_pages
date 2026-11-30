'use strict';
// Explicit local-only bootstrap of a persistent non-root provisioner.
const path=require('node:path'),{createRequire}=require('node:module');
const App=require('./p4d-app-readonly.cjs'),Account=require('./p4d-account-create.cjs');
const Foundation=require('./p4d-foundation-run.cjs'),Ready=require('./p4d-readiness.cjs');
const Checks=require('../../backend/test/points-innodb-checks.cjs');
const ROOT=path.resolve(__dirname,'..','..'),LOCK=path.join(ROOT,'.tmp','phase4-p4d','provisioner-account.lock');
const USER='cosmetic_p4d_provisioner',RECIPIENT=' TO `'+USER+'`@`127.0.0.1`';
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function plan(){
 const grants=Object.entries(App.expectedGrants('foundation')).map(([name,spec])=>'GRANT '+spec+' ON `'+App.TARGET.schema+'`.`'+name+'`'+RECIPIENT+' WITH GRANT OPTION');
 return {status:'PLAN_ONLY',target:App.TARGET.schema,account:USER+'@127.0.0.1',
  globalPrivilege:'CREATE USER',globalImpact:'Can manage MySQL accounts across the instance.',
  scopedGrantableObjects:grants.length,grants,
  persistent:true,databaseConnected:false,databaseWrites:false,websiteStarted:false};
}
async function inspectRoot(c){
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@GLOBAL.partial_revokes AS partialRevokes,@@GLOBAL.general_log AS generalLog,@@GLOBAL.slow_query_log AS slowLog,@@GLOBAL.log_bin AS binlog');
 need(r&&r.version===App.TARGET.version&&r.uuid===App.TARGET.serverUuid&&Number(r.port)===App.TARGET.port&&r.host===App.TARGET.host&&r.db===App.TARGET.schema&&
  ['root@127.0.0.1','root@localhost'].includes(r.account)&&r.activeRole==='NONE'&&[0,'0'].includes(r.partialRevokes),'P4D_ADMIN_ROOT_IDENTITY_MISMATCH');
 need([r.generalLog,r.slowLog,r.binlog].every(value=>[0,'0'].includes(value)),'P4D_ACCOUNT_LOGGING_ENABLED');
}
function exactGrants(rows){
 const normalized=[],global='GRANT CREATE USER ON *.*'+RECIPIENT,usage='GRANT USAGE ON *.*'+RECIPIENT;let create=0;
 for(const row of rows){
  const text=String(Object.values(row)[0]);
  if(text===global){create++;normalized.push(usage);continue;}
  if(text===usage){normalized.push(usage);continue;}
  need(text.endsWith(RECIPIENT+' WITH GRANT OPTION'),'P4D_ADMIN_GRANTS_MISMATCH');
  normalized.push(text.slice(0,-' WITH GRANT OPTION'.length));
 }
 need(create===1&&Checks.compareGrants(normalized,App.expectedGrants('foundation'),App.TARGET.schema).length===0,'P4D_ADMIN_GRANTS_MISMATCH');
}
async function provision(c,{password,record}){
 need(typeof password==='string'&&Array.from(password).length>=24&&Buffer.byteLength(password)<=128,'P4D_ADMIN_PASSWORD_LENGTH');
 const statements=[
  {sql:'CREATE USER `'+USER+'`@`127.0.0.1` IDENTIFIED BY ?',params:[password]},
  {sql:'GRANT CREATE USER ON *.*'+RECIPIENT,params:[]},
  ...plan().grants.map(sql=>({sql,params:[]})),
 ];
 return Account.applyStatements(c,statements,record);
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {...plan(),oneShotLock:LOCK};
 need(args.length===2&&args[0]==='--run'&&args[1]==='--confirm-exclusive-local-admin','P4D_ADMIN_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_ADMIN_TTY_REQUIRED');
 const prompt=require('../../backend/services/terminal-password'),B=createRequire(path.join(ROOT,'backend','package.json'));
 let rootPassword=await prompt('Local MySQL root password, one-time bootstrap (hidden): ');
 let ownerPassword=await prompt('P4-4D schema owner password for read-only inspection (hidden): ');
 let adminPassword=await prompt('New non-root provisioner password, at least 24 characters (hidden): ');
 let confirmation=await prompt('Repeat new provisioner password (hidden): ');
 need(adminPassword===confirmation&&Array.from(adminPassword).length>=24&&Buffer.byteLength(adminPassword)<=128,'P4D_ADMIN_PASSWORD_INVALID');confirmation=null;
 let owner,root,admin,record;
 try{
  const mysql=B('mysql2/promise'),options={host:App.TARGET.host,port:App.TARGET.port,database:App.TARGET.schema,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true};
  owner=await Account.connectStage('owner-connect',()=>mysql.createConnection({...options,user:'cosmetic_p4d_schema_owner',password:ownerPassword}));ownerPassword=null;
  await owner.query('SET SESSION TRANSACTION READ ONLY');await Foundation.inspectOwner(owner,Ready.migrationReport(),{requireEmpty:true});owner.destroy();owner=null;
  root=await Account.connectStage('root-connect',()=>mysql.createConnection({...options,user:'root',password:rootPassword}));rootPassword=null;
  await inspectRoot(root);
  record=Foundation.createRecord(LOCK);record.write({status:'STARTED',target:App.TARGET.schema});
  const result=await provision(root,{password:adminPassword,record});root.destroy();root=null;
  admin=await Account.connectStage('admin-connect',()=>mysql.createConnection({...options,user:USER,password:adminPassword}));adminPassword=null;
  await Account.inspectAdmin(admin,USER);
  const [grants]=await admin.query('SHOW GRANTS');exactGrants(grants);
  record.write({status:'VERIFIED',total:result.total});
  return {status:'P4D_ADMIN_ACCOUNT_VERIFIED',account:USER+'@127.0.0.1',target:App.TARGET.schema,statements:result.total,globalAccountManagement:true,databaseRowsWritten:false,websiteStarted:false};
 }finally{
  rootPassword=null;ownerPassword=null;adminPassword=null;confirmation=null;
  if(owner)owner.destroy();if(root)root.destroy();if(admin)admin.destroy();if(record)record.close();
 }
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_ADMIN_FAILED',stage:e?.stage,step:e?.step,causeCode:e?.causeCode,outcome:e?.outcome,retryAllowed:false,cleanup:false}));process.exitCode=1;
});
module.exports={plan,inspectRoot,exactGrants,provision,main};
