'use strict';
// Six explicitly approved LOCAL DDL statements; no retries, cleanup or global changes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const old=require('./apply-migrations.cjs'),ROOT=path.resolve(__dirname,'../..'),TARGET=old.TARGET;
const FILES=[['029-service-schedule.proposed.sql','033af07e9142fef5217d5ef1345c2d7150d7bd9454de2e2b41c4e25efc93d360',4],['030-service-booking-requests.proposed.sql','b85c253c8c607ddaeb1e2e34698f099391372f12a1e15ab288b062f76da660a1',1],['031-service-resource-qualifications.proposed.sql','b853b4c1dc4fe00b1c64e0289694adfe2b1cf9a6531824f4e655c7483a34e5d5',1]];
const fail=code=>{throw Object.assign(Error(code),{code});};
function plan(){return FILES.map(([file,hash,count])=>{const bytes=fs.readFileSync(path.join(ROOT,'backend/migrations',file));if(crypto.createHash('sha256').update(bytes).digest('hex')!==hash)fail('BOOKING_HASH_CHANGED');const statements=old.split(bytes.toString('utf8'));if(statements.length!==count||statements.some(sql=>!/^(CREATE TABLE|ALTER TABLE) cosmetic_e2e_phase4_20261108\./.test(sql)||/\b(DROP|TRUNCATE|INSERT|UPDATE|DELETE|REPLACE|GLOBAL|DISABLE)\b/i.test(sql.replace(/ON DELETE RESTRICT/g,''))))fail('BOOKING_PLAN_INVALID');return {file,sha256:hash,statements};});}
async function checked(c,sql,args=[]){const [r]=await c.query({sql,timeout:10000},args),[w]=await c.query({sql:'SHOW WARNINGS',timeout:5000});if(w.length||Number(r?.warningStatus)>0)fail('MYSQL_WARNING');return r;}
async function counts(c,after){const [r]=await checked(c,"SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE') AS tables_count,(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='VIEW') AS views_count,(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()) AS triggers_count,SUM(CONSTRAINT_TYPE='PRIMARY KEY') AS pk,SUM(CONSTRAINT_TYPE='FOREIGN KEY') AS fk,SUM(CONSTRAINT_TYPE='CHECK') AS checks_count,SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()");
 const expected=after?[59,1,9,59,91,66,66]:[54,1,9,54,82,61,61],keys=['tables_count','views_count','triggers_count','pk','fk','checks_count','enforced'];if(!r||keys.some((key,i)=>Number(r[key])!==expected[i]))fail('BOOKING_COUNTS_MISMATCH');return r;}
async function preflight(c){await old.identity(c);await counts(c,false);
 const rows=await checked(c,"SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('service_schedule_rules','service_schedule_resources','service_schedule_slots','service_booking_requests','service_resource_qualifications')");if(rows.length)fail('BOOKING_OBJECT_ALREADY_EXISTS');
 const cols=await checked(c,"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='service_appointments' AND COLUMN_NAME='slot_id'");if(cols.length)fail('BOOKING_COLUMN_ALREADY_EXISTS');
}
async function apply(c,files,emit=entry=>console.log(JSON.stringify(entry))){let active=null;const acknowledged=[];
 try{await preflight(c);emit({status:'PREFLIGHT_PASS',target:TARGET});
  for(const file of files){for(let i=0;i<file.statements.length;i++){
   await old.identity(c);active={file:file.file,statement:i+1};emit({status:'EXECUTING',...active});let result;
   try{[result]=await c.query({sql:file.statements[i],timeout:30000});}catch(e){e.ddlOutcome=String(e.code||'').startsWith('ER_')?'SERVER_ERROR':'UNKNOWN';throw e;}
   acknowledged.push({...active,ddlOutcome:'ACK'});const [warnings]=await c.query({sql:'SHOW WARNINGS',timeout:5000});if(warnings.length||Number(result?.warningStatus)>0){const e=Object.assign(Error('MYSQL_WARNING'),{code:'MYSQL_WARNING',ddlOutcome:'ACK_WITH_WARNING'});throw e;}
   emit({status:'DDL_ACK',...active});active=null;
  }emit({status:'FILE_ACK',file:file.file});}
  const metadata=await counts(c,true);await require('../../backend/services/service-booking-requests').schema({query:async(sql,args)=>[await checked(c,sql,args)]});
  emit({status:'DDL_APPLIED_PENDING_FULL_METADATA_REVIEW',acknowledged,metadata});return {acknowledged,metadata};
 }catch(e){emit({status:'STOPPED',code:e.code||'BOOKING_MIGRATION_STOPPED',active,ddlOutcome:e.ddlOutcome||(active?'UNKNOWN':'NOT_EXECUTING_DDL'),acknowledged,retryAllowed:false,cleanup:false});throw e;}
}
async function main(args){if(process.env.NODE_OPTIONS||process.execArgv.length)fail('PRELOAD_FORBIDDEN');const files=plan();if(!args.length||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({status:'PLAN_ONLY',files:files.map(f=>({file:f.file,sha256:f.sha256,statements:f.statements.length})),databaseConnected:false}));return;}
 if(args.length!==1||!['--preflight','--apply'].includes(args[0]))fail('ARGUMENTS');
 let password=await require('../../backend/services/terminal-password')('Dedicated local migrator password (hidden): '),c;
 try{const mysql=require('node:module').createRequire(path.join(ROOT,'backend/package.json'))('mysql2/promise');c=await mysql.createConnection({...TARGET,password,multipleStatements:false,charset:'utf8mb4',dateStrings:true,timezone:'Z',connectTimeout:5000});password=null;if(args[0]==='--preflight'){await preflight(c);console.log(JSON.stringify({status:'PREFLIGHT_PASS_READ_ONLY',target:TARGET,ddlExecuted:false}));}else await apply(c,files);}finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'STOPPED',code:e.code||'BOOKING_MIGRATION_STOPPED',retryAllowed:false}));process.exitCode=1;});
module.exports={plan,preflight,apply};
