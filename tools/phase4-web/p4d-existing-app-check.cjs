'use strict';
// Inspect the existing local APP account without choosing or changing a database.
const path=require('node:path'),{createRequire}=require('node:module');
const Ready=require('./p4d-readiness.cjs'),App=require('./p4d-app-readonly.cjs');
const Grants=require('../../backend/test/points-innodb-checks.cjs');
const {oldOnly}=require('./p4d-existing-app-grants.cjs');
const OLD=require('../phase4-simple/run.cjs').TARGET;
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const account=OLD.user+'@127.0.0.1',recipient=' TO `'+OLD.user+'`@`127.0.0.1`';
async function inspect(connection){
 const c=Ready.readOnly(connection);
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.transaction_read_only AS readOnly,@@GLOBAL.partial_revokes AS partialRevokes');
 need(r&&r.version===Ready.TARGET.version&&r.uuid===OLD.uuid&&Number(r.port)===OLD.port&&r.host===OLD.host&&r.account===account&&r.activeRole==='NONE'&&Number(r.readOnly)===1&&[0,1,'0','1'].includes(r.partialRevokes),'P4D_EXISTING_APP_IDENTITY_MISMATCH');
 const [rows]=await c.query('SHOW GRANTS');
 need(Array.isArray(rows)&&rows.length>0&&rows.every(row=>Object.values(row).length===1&&typeof Object.values(row)[0]==='string'),'P4D_EXISTING_APP_GRANTS_UNAVAILABLE');
 const texts=rows.map(row=>Object.values(row)[0]);
 const [databases]=await c.query('SHOW DATABASES');
 need(Array.isArray(databases)&&databases.every(row=>typeof row.Database==='string'),'P4D_EXISTING_APP_DATABASES_UNAVAILABLE');
 return {status:'P4D_EXISTING_APP_GRANTS_INSPECTED',account,oldSchemaOnlyExpectedDml:oldOnly(texts,Number(r.partialRevokes)),
  newSchemaVisible:databases.some(row=>row.Database===Ready.TARGET.schema),
  otherSchemasVisible:databases.some(row=>![OLD.database,Ready.TARGET.schema,'information_schema','performance_schema'].includes(row.Database)),
  exactNewFoundationProfile:texts.filter(text=>text==='GRANT USAGE ON *.*'+recipient).length===1&&texts.every(text=>text.endsWith(recipient))&&Grants.compareGrants(rows,App.expectedGrants('foundation'),Ready.TARGET.schema).length===0,
  grantRows:texts.length,activeRole:'NONE',databaseWrites:false,websiteStarted:false};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',account,targetHost:OLD.host,targetPort:OLD.port,databaseConnected:false,databaseWrites:false};
 need(args.length===1&&args[0]==='--check','P4D_EXISTING_APP_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_EXISTING_APP_TTY_REQUIRED');
 let password=await require('../../backend/services/terminal-password')('Existing local APP password (hidden): '),c;
 try{
  const mysql=createRequire(path.join(__dirname,'..','..','backend','package.json'))('mysql2/promise');
  c=await mysql.createConnection({host:OLD.host,port:OLD.port,user:OLD.user,password,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4'});
  password=null;await c.query('SET SESSION TRANSACTION READ ONLY');return await inspect(c);
 }finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_EXISTING_APP_CHECK_FAILED',databaseWrites:false,retryAllowed:false}));process.exitCode=1;
});
module.exports={oldOnly,inspect,main};
