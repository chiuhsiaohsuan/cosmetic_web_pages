'use strict';
// Explicit local-only account provisioning; never retries or repairs partial DDL.
const path=require('node:path'),{createRequire}=require('node:module');
const App=require('./p4d-app-readonly.cjs'),Plan=require('./p4d-account-plan.cjs');
const Foundation=require('./p4d-foundation-run.cjs'),Ready=require('./p4d-readiness.cjs');
const ROOT=path.resolve(__dirname,'..','..'),LOCK=path.join(ROOT,'.tmp','phase4-p4d','app-account.lock');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
async function connectStage(stage,connect){
 try{return await connect();}
 catch(e){throw Object.assign(Error('P4D_ACCOUNT_CONNECTION_FAILED'),{code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_ACCOUNT_CONNECTION_FAILED',stage});}
}
function adminName(name){
 need(typeof name==='string'&&/^[A-Za-z0-9_]{1,32}$/.test(name)&&!['root','cosmetic_p4d_app','cosmetic_p4d_schema_owner','cosmetic_p4d_migrator'].includes(name.toLowerCase()),'P4D_ACCOUNT_ADMIN_INVALID');
 return name;
}
function grantable(rows,privilege){return rows.some(r=>r.PRIVILEGE_TYPE===privilege&&r.IS_GRANTABLE==='YES');}
function checkPrivileges({global,schema,tables,columns},{requireCreateUser=true}={}){
 if(requireCreateUser)need(global.some(r=>r.PRIVILEGE_TYPE==='CREATE USER'),'P4D_ACCOUNT_CREATE_USER_REQUIRED');
 const scoped=schema.filter(r=>r.TABLE_SCHEMA===App.TARGET.schema.replace(/_/g,'\\_'));
 for(const [object,spec]of Object.entries(App.expectedGrants('foundation'))){
  const table=tables.filter(r=>r.TABLE_SCHEMA===App.TARGET.schema&&r.TABLE_NAME===object);
  need(grantable(global,'SELECT')||grantable(scoped,'SELECT')||grantable(table,'SELECT'),'P4D_ACCOUNT_SELECT_GRANT_REQUIRED');
  if(spec.includes('INSERT (')){
   const names=require('./p4d-foundation-plan.cjs').COLUMNS[object];
   for(const name of names)need(grantable(global,'INSERT')||grantable(scoped,'INSERT')||grantable(table,'INSERT')||
    grantable(columns.filter(r=>r.TABLE_SCHEMA===App.TARGET.schema&&r.TABLE_NAME===object&&r.COLUMN_NAME===name),'INSERT'),'P4D_ACCOUNT_INSERT_GRANT_REQUIRED');
  }
 }
}
async function inspectAdmin(c,name){
 adminName(name);
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@GLOBAL.partial_revokes AS partialRevokes,@@GLOBAL.general_log AS generalLog,@@GLOBAL.slow_query_log AS slowLog,@@GLOBAL.log_bin AS binlog');
 need(r&&r.version===App.TARGET.version&&r.uuid===App.TARGET.serverUuid&&Number(r.port)===App.TARGET.port&&r.host===App.TARGET.host&&r.db===App.TARGET.schema&&
  [name+'@127.0.0.1',name+'@localhost'].includes(r.account)&&r.activeRole==='NONE'&&[0,'0'].includes(r.partialRevokes),'P4D_ACCOUNT_ADMIN_IDENTITY_MISMATCH');
 need([r.generalLog,r.slowLog,r.binlog].every(value=>[0,'0'].includes(value)),'P4D_ACCOUNT_LOGGING_ENABLED');
 const host=r.account.slice(name.length+1),grantee=`'${name}'@'${host}'`;
 const [global]=await c.query('SELECT PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 const [schema]=await c.query('SELECT TABLE_SCHEMA,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 const [tables]=await c.query('SELECT TABLE_SCHEMA,TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 const [columns]=await c.query('SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE=?',[grantee]);
 checkPrivileges({global,schema,tables,columns});
 return {verified:true};
}
async function applyStatements(c,statements,record){
 need(record&&typeof record.write==='function','P4D_ACCOUNT_RECORD_REQUIRED');
 for(let i=0;i<statements.length;i++){
  record.write({status:'STATEMENT_STARTED',step:i+1,total:statements.length});
  try{
   await c.query(statements[i].sql,statements[i].params);
   const [warnings]=await c.query('SHOW WARNINGS');
   need(warnings.length===0,'P4D_ACCOUNT_STATEMENT_WARNING');
  }catch(e){throw Object.assign(Error('P4D_ACCOUNT_STATEMENT_UNCONFIRMED'),{code:'P4D_ACCOUNT_STATEMENT_UNCONFIRMED',step:i+1,causeCode:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:undefined,outcome:'unknown',retryAllowed:false});}
  try{record.write({status:'STATEMENT_ACK',step:i+1,total:statements.length});}
  catch{throw Object.assign(Error('P4D_ACCOUNT_RECORD_FAILED_AFTER_STATEMENT'),{code:'P4D_ACCOUNT_RECORD_FAILED_AFTER_STATEMENT',step:i+1,outcome:'unknown',retryAllowed:false});}
 }
 try{record.write({status:'GRANTS_ACK',total:statements.length});}
 catch{throw Object.assign(Error('P4D_ACCOUNT_RECORD_FAILED_AFTER_STATEMENT'),{code:'P4D_ACCOUNT_RECORD_FAILED_AFTER_STATEMENT',step:statements.length,outcome:'unknown',retryAllowed:false});}
 return {total:statements.length};
}
async function provision(c,{password,record}){
 need(typeof password==='string'&&Array.from(password).length>=24&&Buffer.byteLength(password)<=128,'P4D_ACCOUNT_PASSWORD_LENGTH');
 const statements=[{sql:'CREATE USER `cosmetic_p4d_app`@`127.0.0.1` IDENTIFIED BY ?',params:[password]},...Plan.plan().grants.map(g=>({sql:g.sql,params:[]}))];
 return applyStatements(c,statements,record);
}
async function adminPrompt(){
 const readline=require('node:readline'),rl=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true,historySize:0});
 return new Promise((resolve,reject)=>{
  let answered=false;
  rl.once('line',value=>{answered=true;rl.close();try{resolve(adminName(value.trim()));}catch(e){reject(e);}});
  rl.once('SIGINT',()=>{rl.close();reject(Object.assign(Error('INPUT_CANCELLED'),{code:'INPUT_CANCELLED'}));});
  rl.once('close',()=>{if(!answered)reject(Object.assign(Error('INPUT_CANCELLED'),{code:'INPUT_CANCELLED'}));});
  rl.setPrompt('Non-root local MySQL administrator username: ');rl.prompt();
 });
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {...Plan.plan(),oneShotLock:LOCK};
 need(args.length===2&&args[0]==='--run'&&args[1]==='--confirm-exclusive-local-account','P4D_ACCOUNT_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_ACCOUNT_TTY_REQUIRED');
 const prompt=require('../../backend/services/terminal-password'),B=createRequire(path.join(ROOT,'backend','package.json'));
 const name=await adminPrompt();
 let adminPassword=await prompt('Non-root MySQL administrator password (hidden): ');
 let ownerPassword=await prompt('P4-4D schema owner password for read-only inspection (hidden): ');
 let appPassword=await prompt('New P4-4D APP password, at least 24 characters (hidden): ');
 let confirmation=await prompt('Repeat new APP password (hidden): ');
 need(appPassword===confirmation&&Array.from(appPassword).length>=24&&Buffer.byteLength(appPassword)<=128,'P4D_ACCOUNT_PASSWORD_INVALID');confirmation=null;
 let owner,admin,app,record;
 try{
  const mysql=B('mysql2/promise'),options={host:App.TARGET.host,port:App.TARGET.port,database:App.TARGET.schema,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true};
  owner=await connectStage('owner-connect',()=>mysql.createConnection({...options,user:'cosmetic_p4d_schema_owner',password:ownerPassword}));ownerPassword=null;
  await owner.query('SET SESSION TRANSACTION READ ONLY');await Foundation.inspectOwner(owner,Ready.migrationReport(),{requireEmpty:true});owner.destroy();owner=null;
  admin=await connectStage('admin-connect',()=>mysql.createConnection({...options,user:name,password:adminPassword}));adminPassword=null;
  await inspectAdmin(admin,name);
  record=Foundation.createRecord(LOCK);record.write({status:'STARTED',target:App.TARGET.schema});
  const result=await provision(admin,{password:appPassword,record});admin.destroy();admin=null;
  app=await connectStage('app-connect',()=>mysql.createConnection({...options,user:'cosmetic_p4d_app',password:appPassword}));appPassword=null;
  await app.query('SET SESSION TRANSACTION READ WRITE');await App.inspect(app,{profile:'foundation'});
  record.write({status:'VERIFIED',total:result.total});
  return {status:'P4D_APP_ACCOUNT_VERIFIED',target:App.TARGET.schema,account:App.TARGET.account,statements:result.total,databaseRowsWritten:false,websiteStarted:false};
 }finally{
  ownerPassword=null;adminPassword=null;appPassword=null;confirmation=null;
  if(owner)owner.destroy();if(admin)admin.destroy();if(app)app.destroy();if(record)record.close();
 }
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_ACCOUNT_FAILED',stage:e?.stage,step:e?.step,causeCode:e?.causeCode,outcome:e?.outcome,retryAllowed:false,cleanup:false}));process.exitCode=1;
});
module.exports={adminName,checkPrivileges,inspectAdmin,applyStatements,provision,connectStage,main};
