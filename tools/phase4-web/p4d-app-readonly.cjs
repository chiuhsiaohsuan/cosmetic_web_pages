'use strict';
// Temporary read-only account profile for the isolated P4-4D schema; never starts the website.
const path=require('node:path'),{createRequire}=require('node:module');
const Ready=require('./p4d-readiness.cjs'),Release=require('./release-checks.cjs');
const Grants=require('../../backend/test/points-innodb-checks.cjs');
const Store=require('../../backend/services/commerce-store');
const ReuseGrants=require('./p4d-existing-app-grants.cjs'),OLD=require('../phase4-simple/run.cjs').TARGET;
const TARGET=Object.freeze({...Ready.TARGET,account:'cosmetic_p4d_app@127.0.0.1'});
const TABLES=Object.freeze([...require('./points-mall-profile.cjs').tables]);
const OBJECTS=Object.freeze([...TABLES,'commerce_audit_trigger_metadata']);
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function expectedGrants(profile){
 need(['readonly','foundation'].includes(profile),'P4D_APP_PROFILE_INVALID');
 const wanted=Object.fromEntries(OBJECTS.map(name=>[name,'SELECT']));
 if(profile==='foundation')for(const [table,columns]of Object.entries(require('./p4d-foundation-plan.cjs').COLUMNS))wanted[table]='SELECT, INSERT ('+columns.join(', ')+')';
 return wanted;
}
async function inspect(connection,{profile='readonly',auditOwner}={}){
 const reuse=['existing-foundation','existing-readonly'].includes(profile),wanted=expectedGrants(reuse?'foundation':profile);
 const readOnly=['readonly','existing-readonly'].includes(profile);
 const account=reuse?OLD.user+'@127.0.0.1':TARGET.account;
 const c=Ready.readOnly(connection);
 const [[r]]=await c.query('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.foreign_key_checks AS fk,@@SESSION.sql_mode AS mode,@@SESSION.transaction_read_only AS readOnly');
 need(r&&r.version===TARGET.version&&r.uuid===TARGET.serverUuid&&Number(r.port)===TARGET.port&&r.host===TARGET.host&&r.db===TARGET.schema&&r.account===account&&r.activeRole==='NONE'&&Number(r.fk)===1&&String(r.mode).split(',').includes('STRICT_TRANS_TABLES')&&Number(r.readOnly)===(readOnly?1:0),'P4D_APP_IDENTITY_MISMATCH');
 const [rows]=await c.query('SHOW GRANTS');
 const recipient=' TO `cosmetic_p4d_app`@`127.0.0.1`';
 const texts=rows.map(row=>String(Object.values(row)[0]));
 if(reuse){
  const [[r]]=await c.query('SELECT @@GLOBAL.partial_revokes AS partialRevokes');
  need(r&&[0,1,'0','1'].includes(r.partialRevokes)&&ReuseGrants.combinedGrants(rows,Number(r.partialRevokes),wanted,TARGET.schema),'P4D_APP_GRANTS_MISMATCH');
 }else need(texts.filter(text=>text==='GRANT USAGE ON *.*'+recipient).length===1&&texts.every(text=>text.endsWith(recipient))&&
  Grants.compareGrants(rows,wanted,TARGET.schema).length===0,'P4D_APP_GRANTS_MISMATCH');
 const [databases]=await c.query('SHOW DATABASES');
 if(reuse){
  const names=databases.map(row=>String(Object.values(row)[0]).toLowerCase()),allowed=[TARGET.schema,OLD.database,'information_schema','performance_schema'];
  need(names.includes(TARGET.schema)&&names.includes(OLD.database)&&names.every(name=>allowed.includes(name)),'P4D_APP_VISIBLE_DATABASES_MISMATCH');
 }else need(Grants.checkVisibleDatabases(databases,TARGET.schema).length===0,'P4D_APP_VISIBLE_DATABASES_MISMATCH');
 const expected=Release.expectedChecks({booking:true,mall:true});
 const [checks]=await c.query("SELECT CONSTRAINT_NAME,ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='CHECK'");
 need(checks.length===expected.length&&checks.every(x=>x.ENFORCED==='YES')&&expected.every(name=>checks.some(x=>x.CONSTRAINT_NAME===name)),'P4D_APP_CHECKS_MISMATCH');
 const [triggers]=await c.query('SELECT TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT FROM commerce_audit_trigger_metadata WHERE TRIGGER_SCHEMA=DATABASE()');
 let auditMode='APP_VIEW',auditTriggers=triggers.length;
 if(reuse&&triggers.length===0&&auditOwner){
  await require('./p4d-audit-review.cjs').verify(auditOwner);auditMode='LOCAL_OWNER_REVIEW';auditTriggers=2;
 }else Store.assertAuditDefinitions(triggers);
 return {status:readOnly?'P4D_APP_READ_ONLY_VERIFIED':'P4D_APP_FOUNDATION_GRANTS_VERIFIED',target:TARGET.schema,account,tableSelect:TABLES.length,viewSelect:1,checks:checks.length,auditTriggers,auditMode,databaseWrites:false,websiteStarted:false,writePrivilegesVerified:profile!=='readonly'};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',target:TARGET,tableSelect:TABLES,viewSelect:'commerce_audit_trigger_metadata',databaseConnected:false,databaseWrites:false,websiteStarted:false,writePrivilegesVerified:false};
 need(args.length===1&&['--check','--check-existing'].includes(args[0]),'P4D_APP_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_APP_TTY_REQUIRED');
 const reuse=args[0]==='--check-existing';
 const prompt=require('../../backend/services/terminal-password');
 let password=await prompt(reuse?'Existing local APP password (hidden): ':'P4-4D read-only APP password (hidden): '),ownerPassword=reuse?await prompt('P4-4D schema owner password for read-only audit review (hidden): '):null,c,owner;
 try{
  const mysql=createRequire(path.join(__dirname,'..','..','backend','package.json'))('mysql2/promise');
  c=await mysql.createConnection({host:TARGET.host,port:TARGET.port,database:TARGET.schema,user:reuse?OLD.user:'cosmetic_p4d_app',password,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true});
  password=null;
  await c.query('SET SESSION TRANSACTION READ ONLY');
  if(reuse){
   owner=await mysql.createConnection({host:TARGET.host,port:TARGET.port,database:TARGET.schema,user:'cosmetic_p4d_schema_owner',password:ownerPassword,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4'});
   ownerPassword=null;await owner.query('SET SESSION TRANSACTION READ ONLY');
  }
  return await inspect(c,{profile:reuse?'existing-readonly':'readonly',auditOwner:owner});
 }finally{password=null;ownerPassword=null;if(c)c.destroy();if(owner)owner.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_APP_CHECK_FAILED'}));process.exitCode=1;});
module.exports={TARGET,TABLES,OBJECTS,expectedGrants,inspect,main};
