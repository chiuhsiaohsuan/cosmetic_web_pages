'use strict';
// Metadata-only diagnostic. No global setting changes or account DDL.
const path=require('node:path'),{createRequire}=require('node:module');
const Ready=require('./p4d-readiness.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const NAMES=Object.freeze(['general_log','slow_query_log','log_bin','log_raw','log_slow_admin_statements']);
async function inspect(connection){
 const c=Ready.readOnly(connection),target=Ready.TARGET;
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.transaction_read_only AS readOnly');
 need(r&&r.version===target.version&&r.uuid===target.serverUuid&&Number(r.port)===target.port&&r.host===target.host&&r.db===target.schema&&r.account===target.account&&r.activeRole==='NONE'&&Number(r.readOnly)===1,'P4D_LOG_IDENTITY_MISMATCH');
 const [rows]=await c.query("SHOW GLOBAL VARIABLES WHERE Variable_name IN ('general_log','slow_query_log','log_bin','log_raw','log_slow_admin_statements')");
 const values={};
 for(const name of NAMES){
  const found=rows.filter(row=>String(row.Variable_name).toLowerCase()===name);
  need(found.length===1&&/^(ON|OFF|0|1)$/i.test(String(found[0].Value)),'P4D_LOG_VARIABLE_UNAVAILABLE');
  values[name]=/^(ON|1)$/i.test(String(found[0].Value));
 }
 const [plugins]=await c.query('SHOW PLUGINS');
 need(Array.isArray(plugins)&&plugins.every(p=>typeof p.Name==='string'&&typeof p.Status==='string'&&typeof p.Type==='string'),'P4D_LOG_PLUGIN_METADATA_UNAVAILABLE');
 const relevantPlugins=plugins.filter(p=>p.Type.toUpperCase()==='AUDIT'||/audit|rewrit/i.test(p.Name)).map(p=>({name:p.Name,status:p.Status,type:p.Type}));
 return {status:'P4D_LOG_SETTINGS_READ',...values,relevantPlugins,componentCoverage:'not_checked',databaseWrites:false,websiteStarted:false};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',target:Ready.TARGET.schema,databaseConnected:false,databaseWrites:false};
 need(args.length===1&&args[0]==='--check','P4D_LOG_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_LOG_TTY_REQUIRED');
 let password=await require('../../backend/services/terminal-password')('P4-4D schema owner password (hidden): '),c;
 try{
  const mysql=createRequire(path.join(__dirname,'..','..','backend','package.json'))('mysql2/promise'),t=Ready.TARGET;
  c=await mysql.createConnection({host:t.host,port:t.port,database:t.schema,user:'cosmetic_p4d_schema_owner',password,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4'});
  password=null;await c.query('SET SESSION TRANSACTION READ ONLY');return await inspect(c);
 }finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_LOG_DIAGNOSTIC_FAILED',databaseWrites:false,retryAllowed:false}));process.exitCode=1;
});
module.exports={inspect,main};
