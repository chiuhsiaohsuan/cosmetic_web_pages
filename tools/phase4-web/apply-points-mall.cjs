'use strict';
// Authorized local 032 only. The reviewed source guard is omitted in memory,
// never edited in place. No retries, DML, global changes or cleanup.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const old=require('./apply-migrations.cjs'),Types=require('./points-mall-preflight.cjs');
const ROOT=path.resolve(__dirname,'../..'),TARGET=old.TARGET;
const HASH='5841be2ee0dd3459531f3b160e6cc658ce79cdc4c695566f739efdf436905f59';
const NAMES=['points_mall_fulfillment','points_mall_shipping_receipts','points_mall_cancellations','points_mall_cancellation_lots'];
const fail=code=>{throw Object.assign(Error(code),{code});};
function plan(){const bytes=fs.readFileSync(path.join(ROOT,'.tmp/phase4-points-mall/032-local.guarded.sql'));if(crypto.createHash('sha256').update(bytes).digest('hex')!==HASH)fail('POINTS_032_HASH_CHANGED');
 const statements=old.split(bytes.toString('utf8'));
 if(statements.shift()!=="SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Points mall 032 REVIEW ONLY - no execution approval'")fail('POINTS_032_GUARD_CHANGED');
 if(statements.length!==4||statements.some((s,i)=>!s.startsWith('CREATE TABLE '+TARGET.database+'.'+NAMES[i]+' (')||/\b(DROP|TRUNCATE|INSERT|UPDATE|DELETE|REPLACE|GLOBAL)\b/i.test(s.replace(/ON DELETE RESTRICT/g,''))))fail('POINTS_032_PLAN_INVALID');
 return {file:'032-local.guarded.sql',sha256:HASH,statements};
}
async function checked(c,sql,args=[]){const [rows]=await c.query({sql,timeout:10000},args),[warnings]=await c.query({sql:'SHOW WARNINGS',timeout:5000});if(warnings.length||Number(rows?.warningStatus)>0)fail('MYSQL_WARNING');return rows;}
async function counts(c,after){const [r]=await checked(c,"SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE') AS tables_count,(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='VIEW') AS views_count,(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()) AS triggers_count,SUM(CONSTRAINT_TYPE='PRIMARY KEY') AS pk,SUM(CONSTRAINT_TYPE='FOREIGN KEY') AS fk,SUM(CONSTRAINT_TYPE='CHECK') AS checks_count,SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()");
 const keys=['tables_count','views_count','triggers_count','pk','fk','checks_count','enforced'],expected=after?[63,1,9,63,101,73,73]:[59,1,9,59,91,66,66];if(!r||keys.some((k,i)=>Number(r[k])!==expected[i]))fail('POINTS_032_COUNTS_MISMATCH');return r;}
async function preflight(c){await old.identity(c);await counts(c,false);
 const existing=await checked(c,'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?)',[TARGET.database,...NAMES]);if(existing.length)fail('POINTS_032_OBJECT_EXISTS');
 const columns=await checked(c,"SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND ((TABLE_NAME IN ('orders','users','points_transactions','points_lots') AND COLUMN_NAME='id') OR (TABLE_NAME='points_redemption_orders' AND COLUMN_NAME='order_id'))");
 const types=Types.types(columns);if(types.ORDER_ID_TYPE!=='int'||types.USER_ID_TYPE!=='int'||types.POINTS_TXN_ID_TYPE!=='bigint unsigned'||types.POINTS_LOT_ID_TYPE!=='bigint unsigned')fail('POINTS_032_ENDPOINT_CHANGED');
}
async function apply(c,file,emit=e=>console.log(JSON.stringify(e))){let active=null;const acknowledged=[];
 try{await preflight(c);emit({status:'PREFLIGHT_PASS',target:TARGET,sha256:file.sha256});
  for(let i=0;i<file.statements.length;i++){
   await old.identity(c);active={file:file.file,statement:i+1,table:NAMES[i]};emit({status:'EXECUTING',...active});let result;
   try{[result]=await c.query({sql:file.statements[i],timeout:30000});}catch(e){e.ddlOutcome=String(e.code||'').startsWith('ER_')?'SERVER_ERROR':'UNKNOWN';throw e;}
   acknowledged.push({...active,ddlOutcome:'ACK'});const [warnings]=await c.query({sql:'SHOW WARNINGS',timeout:5000});
   if(warnings.length||Number(result?.warningStatus)>0)throw Object.assign(Error('MYSQL_WARNING'),{code:'MYSQL_WARNING',ddlOutcome:'ACK_WITH_WARNING',warnings:warnings.map(w=>({level:w.Level,code:w.Code}))});
   emit({status:'DDL_ACK',...active});active=null;
  }
  const metadata=await counts(c,true);emit({status:'DDL_APPLIED_PENDING_FULL_METADATA_REVIEW',acknowledged,metadata,redemptionEnabled:false});return {acknowledged,metadata};
 }catch(e){emit({status:'STOPPED',code:e.code||'POINTS_032_STOPPED',active,ddlOutcome:e.ddlOutcome||(active?'UNKNOWN':'NOT_EXECUTING_DDL'),acknowledged,warnings:e.warnings,retryAllowed:false,cleanup:false});throw e;}
}
async function main(args){if(process.env.NODE_OPTIONS||process.execArgv.length)fail('PRELOAD_FORBIDDEN');const file=plan();
 if(!args.length||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({status:'PLAN_ONLY',target:TARGET,sha256:HASH,statements:4,tables:NAMES,databaseConnected:false}));return;}
 if(args.length!==1||!['--preflight','--apply'].includes(args[0]))fail('ARGUMENTS');let c,password=await require('../../backend/services/terminal-password')('Dedicated local migrator password (hidden): ');
 try{const mysql=require('node:module').createRequire(path.join(ROOT,'backend/package.json'))('mysql2/promise');c=await mysql.createConnection({...TARGET,password,multipleStatements:false,charset:'utf8mb4',dateStrings:true,timezone:'Z',connectTimeout:5000});password=null;
  if(args[0]==='--preflight'){await preflight(c);console.log(JSON.stringify({status:'PREFLIGHT_PASS_READ_ONLY',target:TARGET,ddlExecuted:false}));}else await apply(c,file);
 }finally{password=null;if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'STOPPED',code:e.code||'POINTS_032_STOPPED',retryAllowed:false}));process.exitCode=1;});
module.exports={plan,preflight,apply};
