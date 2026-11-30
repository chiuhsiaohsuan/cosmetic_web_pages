'use strict';
// Metadata-only check for the new isolated test schema. It does not start the site or seed data.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const Safe=require('../phase4-p4d/safety.cjs'),Runner=require('../phase4-p4d/runner.cjs');
const Release=require('./release-checks.cjs');
const TARGET=Object.freeze({host:'127.0.0.1',port:33386,schema:'cosmetic_e2e_p4d_full_20261114',account:'cosmetic_p4d_schema_owner@127.0.0.1',serverUuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c',version:'8.4.13'});
const REPORT=path.join(Safe.APPROVAL_DIR,'P4D-be2441ad81b3f882.apply.json');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function readOnly(c){
 return Object.freeze({query(sql,args){
  need(typeof sql==='string'&&/^\s*(?:SELECT|SHOW)\b/i.test(sql)&&
   !/;|\/\*|--|\bINTO\b|\bFOR\s+(?:UPDATE|SHARE)\b|\b(?:LOAD_FILE|GET_LOCK|SLEEP)\s*\(/i.test(sql),'P4D_READ_ONLY_SQL_REQUIRED');
  return c.query(sql,args);
 }});
}
function migrationReport(){
 const r=JSON.parse(fs.readFileSync(REPORT,'utf8'));
 need(r.status==='MIGRATION_VERIFIED'&&r.runTag==='P4D-be2441ad81b3f882'&&
  r.bundleSha256===Safe.bundleHash()&&r.migrationSha256===Safe.migrationHash()&&
  r.target?.host===TARGET.host&&r.target.port===TARGET.port&&r.target.schema===TARGET.schema&&
  r.target.account==='cosmetic_p4d_migrator@127.0.0.1'&&r.target.serverUuid===TARGET.serverUuid&&r.target.version===TARGET.version&&
  r.afterFingerprint==='e44f7a3707359bca9ec121843bd42a299f02efe531d7e321986516b62ef7c307'&&
  r.steps?.length===4&&r.steps.every((s,i)=>s.step===i+1&&s.status==='VERIFIED'),
 'P4D_MIGRATION_REPORT_INVALID');
 return r;
}
async function inspect(connection,report,validators={
 mall:require('../../backend/services/points-mall-schema').verify,
 booking:require('../../backend/services/service-booking-requests').schema,
 shipment:require('../../backend/services/shipment-schema').assertShipmentSchema,
}){
 const c=readOnly(connection);
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.foreign_key_checks AS fk,@@SESSION.sql_mode AS mode');
 need(r&&r.version===TARGET.version&&r.uuid===TARGET.serverUuid&&Number(r.port)===TARGET.port&&r.host===TARGET.host&&r.db===TARGET.schema&&r.account===TARGET.account&&r.activeRole==='NONE'&&Number(r.fk)===1&&String(r.mode).split(',').includes('STRICT_TRANS_TABLES'),'P4D_READINESS_IDENTITY_MISMATCH');
 const observed=await Runner.inspect(c,TARGET);
 for(const name of Safe.TABLES)Safe.validatePostStep(observed.metadata,name);
 need(Safe.fingerprint(observed.metadata)===report.afterFingerprint,'P4D_READINESS_SCHEMA_CHANGED');
 const expected=Release.expectedChecks({booking:true,mall:true});
 const [checks]=await c.query("SELECT CONSTRAINT_NAME,ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='CHECK'");
 need(checks.length===expected.length&&checks.every(x=>x.ENFORCED==='YES')&&expected.every(name=>checks.some(x=>x.CONSTRAINT_NAME===name)),'P4D_READINESS_CHECKS_MISMATCH');
 await validators.shipment(c);
 const [timeChecks]=await c.query("SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,k.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS k ON k.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=DATABASE() AND t.CONSTRAINT_TYPE='CHECK' AND t.CONSTRAINT_NAME IN (?,?,?,?)",Release.TIME_CHECKS.map(x=>x[1]));
 Release.assertTimeChecks(timeChecks);
 await validators.booking(c);
 const mall=await validators.mall(c,{write:true});
 const [[seed]]=await c.query("SELECT (SELECT COUNT(*) FROM business_divisions WHERE code='beauty' AND is_active=1 AND show_in_nav=1) AS beauty,(SELECT COUNT(*) FROM points_rules WHERE status='active') AS active_rules");
 return {status:'P4D_READINESS_SCHEMA_VERIFIED',target:TARGET.schema,checks:checks.length,mallSchema:mall.schemaVersion,storeAddressNullable:mall.storeAddressNullable,beautyDivisions:Number(seed.beauty),activePointsRules:Number(seed.active_rules),databaseWrites:false,websiteStarted:false};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',target:TARGET.schema,databaseConnected:false,databaseWrites:false,websiteStarted:false};
 need(args.length===1&&args[0]==='--check','P4D_READINESS_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_READINESS_TTY_REQUIRED');
 const report=migrationReport();
 let password=await require('../../backend/services/terminal-password')('Test schema owner password (hidden): '),c;
 try{
  const mysql=createRequire(path.join(Safe.ROOT,'backend','package.json'))('mysql2/promise');
  c=await mysql.createConnection({host:TARGET.host,port:TARGET.port,database:TARGET.schema,user:'cosmetic_p4d_schema_owner',password,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true});
  password=null;
  return await inspect(c,report);
 }finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e.code||'')?e.code:'P4D_READINESS_FAILED',stage:/^[A-Za-z0-9_-]{1,100}$/.test(e.schemaStage||e.stage||'')?e.schemaStage||e.stage:undefined}));process.exitCode=1;});
module.exports={TARGET,readOnly,migrationReport,inspect,main};
