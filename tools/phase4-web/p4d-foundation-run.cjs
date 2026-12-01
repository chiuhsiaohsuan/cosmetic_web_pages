'use strict';
// Explicit local-only one-shot initializer. No automatic retry or cleanup.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const App=require('./p4d-app-readonly.cjs'),Foundation=require('./p4d-foundation-plan.cjs'),Ready=require('./p4d-readiness.cjs');
const ROOT=path.resolve(__dirname,'..','..'),LOCK=path.join(ROOT,'.tmp','phase4-p4d','foundation.lock');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const unknown=code=>Object.assign(Error(code),{code,outcome:'unknown',retryAllowed:false});
function createRecord(file=LOCK){
 const fd=fs.openSync(file,'wx',0o600);
 return {
  write(value){
   const bytes=Buffer.from(JSON.stringify(value)+'\n');fs.ftruncateSync(fd,0);
   let offset=0;while(offset<bytes.length){const written=fs.writeSync(fd,bytes,offset,bytes.length-offset,offset);need(written>0,'P4D_FOUNDATION_RECORD_WRITE_FAILED');offset+=written;}
   fs.fsyncSync(fd);
  },
  close(){fs.closeSync(fd);},
 };
}
async function inspectOwner(connection,report,{requireEmpty=false}={}){
 const c=Ready.readOnly(connection);
 const result=await Ready.inspect(c,report);
 const [grants]=await c.query('SHOW GRANTS'),recipient=' TO `cosmetic_p4d_schema_owner`@`127.0.0.1`';
 const scope='`'+App.TARGET.schema.replace(/_/g,'\\_')+'`.*';
 const texts=grants.map(row=>String(Object.values(row)[0]));
 need(texts.some(text=>text.startsWith('GRANT ')&&text.endsWith(' ON '+scope+recipient)&&
  text.slice(6,text.indexOf(' ON ')).split(',').map(p=>p.trim()).includes('TRIGGER')),'P4D_FOUNDATION_OWNER_TRIGGER_PRIVILEGE_REQUIRED');
 const [objects]=await c.query('SELECT TABLE_NAME,TABLE_TYPE,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()');
 const tables=objects.filter(row=>row.TABLE_TYPE==='BASE TABLE'),views=objects.filter(row=>row.TABLE_TYPE==='VIEW');
 need(tables.length===App.TABLES.length&&App.TABLES.every(name=>tables.some(row=>row.TABLE_NAME===name&&row.ENGINE==='InnoDB'))&&
  views.length===1&&views[0].TABLE_NAME==='commerce_audit_trigger_metadata','P4D_FOUNDATION_OBJECTS_MISMATCH');
 const [triggers]=await c.query("SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE IN ('users','business_divisions','points_rules')");
 need(triggers.length===0,'P4D_FOUNDATION_UNEXPECTED_TRIGGER');
 if(requireEmpty)for(const table of App.TABLES){
  need(/^[a-z_]+$/.test(table),'P4D_FOUNDATION_TABLE_INVALID');
  const [[r]]=await c.query('SELECT COUNT(*) AS n FROM `'+table+'`');
  need(r&&String(r.n)==='0','P4D_FOUNDATION_DATABASE_NOT_EMPTY');
 }
 return result;
}
async function execute(c,{tag,hashes,record,profile='foundation',auditOwner}){
 need(record&&typeof record.write==='function','P4D_FOUNDATION_RECORD_REQUIRED');
 need(['foundation','existing-foundation'].includes(profile),'P4D_FOUNDATION_PROFILE_INVALID');
 need(profile!=='existing-foundation'||auditOwner,'P4D_FOUNDATION_AUDIT_OWNER_REQUIRED');
 const users=Foundation.users(tag,hashes);
 await App.inspect(c,{profile,auditOwner});
 const [variables]=await c.query("SHOW SESSION VARIABLES LIKE 'check_constraint_checks'");
 need(!variables.length||variables.every(v=>/^(ON|1)$/i.test(String(v.Value))),'P4D_FOUNDATION_CHECKS_DISABLED');
 await c.query('SET SESSION TRANSACTION ISOLATION LEVEL SERIALIZABLE');
 const [[isolation]]=await c.query('SELECT @@SESSION.transaction_isolation AS isolationLevel');
 need(isolation?.isolationLevel==='SERIALIZABLE','P4D_FOUNDATION_ISOLATION_REQUIRED');
 let active=false,committing=false,committed=false;
 try{
  try{await c.beginTransaction();active=true;}catch{throw unknown('P4D_FOUNDATION_BEGIN_UNKNOWN');}
  for(const table of App.TABLES){
   need(/^[a-z_]+$/.test(table),'P4D_FOUNDATION_TABLE_INVALID');
   const [[r]]=await c.query('SELECT COUNT(*) AS n FROM `'+table+'`');
   need(r&&String(r.n)==='0','P4D_FOUNDATION_DATABASE_NOT_EMPTY');
  }
  const ids={};
  async function insert(statement){
   const [r]=await c.query(statement.sql,statement.params);
   need(Number(r?.affectedRows)===1&&/^[1-9]\d*$/.test(String(r.insertId)),'P4D_FOUNDATION_INSERT_NOT_ACK');
   return String(r.insertId);
  }
  ids.admin=await insert(users[0]);ids.member=await insert(users[1]);
  need(ids.admin!==ids.member,'P4D_FOUNDATION_ACTORS_INVALID');
  const initial=Foundation.foundation(tag,ids.admin);
  ids.division=await insert(initial[0]);ids.pointsRule=await insert(initial[1]);
  if(profile==='existing-foundation')await require('./p4d-audit-review.cjs').verify(auditOwner);
  record.write({status:'COMMITTING',tag,ids});
  committing=true;await c.commit();active=false;committed=true;
  try{record.write({status:'ACK',tag,ids});}
  catch{throw Object.assign(Error('P4D_FOUNDATION_REPORT_FAILED_AFTER_COMMIT'),{code:'P4D_FOUNDATION_REPORT_FAILED_AFTER_COMMIT',outcome:'committed',retryAllowed:false});}
  return {status:'P4D_FOUNDATION_COMMITTED',tag,ids,websiteStarted:false};
 }catch(e){
  if(committing){
   if(committed)throw e;
   throw unknown('P4D_FOUNDATION_COMMIT_UNKNOWN');
  }
  if(active)try{await c.rollback();}catch{throw unknown('P4D_FOUNDATION_ROLLBACK_UNKNOWN');}
  throw e;
 }finally{c.destroy();}
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {...Foundation.plan(),mode:'PLAN_ONLY',oneShotLock:LOCK};
 const reuse=args.length===5&&args[4]==='--reuse-existing-app';
 need((args.length===4||reuse)&&args[0]==='--run'&&args[1]==='--run-tag'&&/^WEB-[a-f0-9]{16}$/.test(args[2])&&args[3]==='--confirm-empty-synthetic-exclusive','P4D_FOUNDATION_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_FOUNDATION_TTY_REQUIRED');
 const password=require('../../backend/services/terminal-password'),B=createRequire(path.join(ROOT,'backend','package.json'));
 let ownerPassword=await password('P4-4D schema owner password for read-only inspection (hidden): ');
 let dbPassword=await password(reuse?'Existing local APP password (hidden): ':'P4-4D APP password (hidden): ');
 let adminPassword=await password('Synthetic admin password (hidden): ');
 let memberPassword=await password('Synthetic member password (hidden): ');
 for(const value of [adminPassword,memberPassword])need(Array.from(value).length>=12&&Buffer.byteLength(value)<=72,'P4D_FOUNDATION_PASSWORD_LENGTH');
 need(adminPassword!==memberPassword,'P4D_FOUNDATION_DISTINCT_PASSWORDS_REQUIRED');
 const hashes={admin:await B('bcrypt').hash(adminPassword,10),member:await B('bcrypt').hash(memberPassword,10)};
 adminPassword=null;memberPassword=null;
 const record=createRecord();let c,owner;
 try{
  record.write({status:'STARTED',tag:args[2],target:App.TARGET.schema});
  const mysql=B('mysql2/promise'),options={host:App.TARGET.host,port:App.TARGET.port,database:App.TARGET.schema,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true};
  owner=await mysql.createConnection({...options,user:'cosmetic_p4d_schema_owner',password:ownerPassword});
  ownerPassword=null;await owner.query('SET SESSION TRANSACTION READ ONLY');
  await inspectOwner(owner,Ready.migrationReport());
  if(!reuse){owner.destroy();owner=null;}
  c=await mysql.createConnection({...options,user:reuse?'cosmetic_phase4_app':'cosmetic_p4d_app',password:dbPassword});
  dbPassword=null;await c.query('SET SESSION TRANSACTION READ WRITE');
  return await execute(c,{tag:args[2],hashes,record,profile:reuse?'existing-foundation':'foundation',auditOwner:owner});
 }finally{ownerPassword=null;dbPassword=null;if(owner)owner.destroy();if(c)c.destroy();record.close();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_FOUNDATION_FAILED',outcome:e?.outcome,retryAllowed:false,cleanup:false}));process.exitCode=1;
});
module.exports={execute,inspectOwner,createRecord,main};
