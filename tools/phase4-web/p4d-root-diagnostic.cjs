'use strict';
// One local, read-only login diagnostic; no account or database changes.
const path=require('node:path'),{createRequire}=require('node:module');
const App=require('./p4d-app-readonly.cjs'),Ready=require('./p4d-readiness.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
async function inspect(connection){
 const c=Ready.readOnly(connection);
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.transaction_read_only AS readOnly');
 need(r&&r.version===App.TARGET.version&&r.uuid===App.TARGET.serverUuid&&Number(r.port)===App.TARGET.port&&r.host===App.TARGET.host&&
  ['root@127.0.0.1','root@localhost'].includes(r.account)&&r.activeRole==='NONE'&&Number(r.readOnly)===1,'P4D_ROOT_IDENTITY_MISMATCH');
 return {status:'P4D_ROOT_LOGIN_VERIFIED',account:r.account,targetPort:App.TARGET.port,databaseWrites:false,websiteStarted:false};
}
async function inspectComponents(connection){
 await inspect(connection);
 const [rows]=await Ready.readOnly(connection).query('SELECT component_urn FROM mysql.component ORDER BY component_urn');
 need(Array.isArray(rows)&&rows.every(r=>typeof r.component_urn==='string'),'P4D_COMPONENT_METADATA_UNAVAILABLE');
 const registered=[],other=[];
 for(const row of rows){
  const match=/^file:\/\/(component_[a-z0-9_]+)$/i.exec(row.component_urn);
  if(match)registered.push(match[1]);else other.push(row);
 }
 return {status:'P4D_REGISTERED_COMPONENTS_READ',registered,otherCount:other.length,coverage:'mysql.component only',databaseWrites:false,websiteStarted:false};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',targetHost:App.TARGET.host,targetPort:App.TARGET.port,databaseConnected:false,databaseWrites:false};
 need(args.length===1&&['--check','--components'].includes(args[0]),'P4D_ROOT_DIAGNOSTIC_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_ROOT_DIAGNOSTIC_TTY_REQUIRED');
 let password=await require('../../backend/services/terminal-password')('Local MySQL root password (hidden): '),c;
 try{
  const mysql=createRequire(path.join(__dirname,'..','..','backend','package.json'))('mysql2/promise');
  c=await mysql.createConnection({host:App.TARGET.host,port:App.TARGET.port,user:'root',password,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4'});
  password=null;await c.query('SET SESSION TRANSACTION READ ONLY');
  return await (args[0]==='--components'?inspectComponents(c):inspect(c));
 }finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_ROOT_DIAGNOSTIC_FAILED',databaseWrites:false,retryAllowed:false}));process.exitCode=1;
});
module.exports={inspect,inspectComponents,main};
