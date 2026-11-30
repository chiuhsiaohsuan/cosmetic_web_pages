'use strict';
// One connection, ten pinned DDL statements, no retry, cleanup, .env or transaction rollback.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'../..'),USER='cosmetic_phase4_migrator';
const TARGET={host:'127.0.0.1',port:33386,database:'cosmetic_e2e_phase4_20261108',user:USER};
const FILES=[['025_commerce_release.proposed.sql','8c0a1373158a29d6610d1ef653b76bf73c0cde127f1160b900648786af3194e5',8],['026_points_lot_null_guard.proposed.sql','d484807ffdde4d33c0e6259a6469ca088eb32a4eaac1c6c59a9e3e703c9ecb77',1],['027_commerce_local_trigger_metadata.proposed.sql','46e23e208bfadd104df3f08dbdbc9163d805944f783bf5cb73f2b3baffa347ab',1]];
const fail=(code,details={})=>{throw Object.assign(Error(code),{code,...details});};
function split(source){let delimiter=';',buffer='',result=[];
 for(const line of source.replace(/^\uFEFF/,'').split(/\r?\n/)){
  if(!line.trim()||line.trimStart().startsWith('--'))continue;
  const change=/^DELIMITER (\$\$|;)\s*$/.exec(line);if(change){if(buffer.trim())fail('SQL_PARSE');delimiter=change[1];continue;}
  buffer+=line+'\n';if(buffer.trimEnd().endsWith(delimiter)){result.push(buffer.trimEnd().slice(0,-delimiter.length).trim());buffer='';}
 }
 if(buffer.trim()||delimiter!==';')fail('SQL_PARSE');return result;
}
function plan(){return FILES.map(([file,hash,count])=>{const bytes=fs.readFileSync(path.join(ROOT,'backend/migrations',file));if(crypto.createHash('sha256').update(bytes).digest('hex')!==hash)fail('MIGRATION_HASH_CHANGED',{file});const statements=split(bytes.toString('utf8'));if(statements.length!==count)fail('STATEMENT_COUNT',{file});return {file,sha256:hash,statements};});}
async function checked(c,sql,args=[]){const [rows]=await c.query({sql,timeout:10000},args);const [warnings]=await c.query({sql:'SHOW WARNINGS',timeout:5000});if(warnings.length||Number(rows?.warningStatus)>0)fail('MYSQL_WARNING',{check:sql.startsWith('SELECT VERSION()')?'identity':sql.startsWith('SHOW GLOBAL VARIABLES')?'binary_log_permission':'read_only_preflight',warnings:warnings.map(w=>({level:w.Level,code:w.Code,message:String(w.Message||'').slice(0,500)}))});return rows;}
async function identity(c){
 const [r]=await checked(c,'SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS bindAddress,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.sql_mode AS mode,@@SESSION.foreign_key_checks AS fk,@@GLOBAL.partial_revokes AS partialRevokes,@@GLOBAL.log_bin AS logBin');
 if(r.version!=='8.4.13'||r.uuid!=='8264d309-dad9-11f1-8f2b-bcfce7f2591c'||Number(r.port)!==33386||r.bindAddress!=='127.0.0.1'||r.db!==TARGET.database||r.account!==USER+'@127.0.0.1'||r.activeRole!=='NONE'||!String(r.mode).split(',').includes('STRICT_TRANS_TABLES')||Number(r.fk)!==1||Number(r.partialRevokes)!==0)fail('MIGRATION_IDENTITY_MISMATCH');
 // Avoid a predictable ERROR 1419 after partially creating tables. Never SET GLOBAL.
 if(![0,1].includes(Number(r.logBin)))fail('BINARY_LOG_STATE_UNVERIFIED');
 if(Number(r.logBin)===1){
  // SELECT @@ on this deprecated variable itself emits warning 1287 in MySQL 8.4.
  // SHOW is read-only and needs no additional performance_schema grants. Any warning still stops.
  const rows=await checked(c,"SHOW GLOBAL VARIABLES WHERE Variable_name='log_bin_trust_function_creators'");
  if(rows.length!==1||rows[0].Variable_name!=='log_bin_trust_function_creators'||!['ON','OFF','1','0'].includes(String(rows[0].Value).toUpperCase()))fail('BINARY_LOG_STATE_UNVERIFIED');
  if(!['ON','1'].includes(String(rows[0].Value).toUpperCase()))fail('TRIGGER_BINARY_LOG_PERMISSION_BLOCKED');
 }
 const grants=await checked(c,'SHOW GRANTS'),required=['SELECT','CREATE','REFERENCES','ALTER','CREATE VIEW','SHOW VIEW','TRIGGER'];let scoped=false;
 for(const row of grants){const value=String(Object.values(row)[0]);if(value===`GRANT USAGE ON *.* TO \`${USER}\`@\`127.0.0.1\``)continue;
  const m=/^GRANT ([A-Z, ]+) ON `([^`]+)`\.\* TO `cosmetic_phase4_migrator`@`127\.0\.0\.1`$/.exec(value);
  if(!m||m[2]!==TARGET.database.replace(/_/g,'\\_'))fail('MIGRATION_GRANTS_MISMATCH');const privileges=m[1].split(', ');if(privileges.length!==required.length||!required.every(p=>privileges.includes(p)))fail('MIGRATION_GRANTS_MISMATCH');scoped=true;
 }if(!scoped)fail('MIGRATION_GRANTS_MISMATCH');return r;
}
async function preflight(c){await identity(c);
 const names=['commerce_order_terms','commerce_refunds','service_entitlements','service_appointments','commerce_notifications','commerce_admin_audit','commerce_audit_trigger_metadata'];
 const objects=await checked(c,'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?,?,?,?)',[TARGET.database,...names]);if(objects.length)fail('MIGRATION_OBJECT_ALREADY_EXISTS');
 const triggers=await checked(c,"SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=? AND TRIGGER_NAME IN ('commerce_audit_no_update','commerce_audit_no_delete')",[TARGET.database]);if(triggers.length)fail('MIGRATION_TRIGGER_ALREADY_EXISTS');
 await counts(c,false);
 const [bad]=await checked(c,'SELECT COUNT(*) AS n FROM points_lots WHERE (points>0 AND ((effective_at IS NULL AND expires_at IS NULL) OR (effective_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>effective_at))) IS NOT TRUE');if(Number(bad.n)!==0)fail('POINTS_CHECK_EXISTING_VIOLATIONS');
}
async function counts(c,after){
 const [r]=await checked(c,"SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE') AS tables_count,(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='VIEW') AS views_count,(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()) AS triggers_count,SUM(CONSTRAINT_TYPE='PRIMARY KEY') AS pk,SUM(CONSTRAINT_TYPE='FOREIGN KEY') AS fk,SUM(CONSTRAINT_TYPE='CHECK') AS checks_count,SUM(CONSTRAINT_TYPE='CHECK' AND ENFORCED='YES') AS enforced FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()");
 const expected=after?[54,1,9,54,82,57,57]:[48,0,7,48,68,48,48];if(Object.values(r).map(Number).some((n,i)=>n!==expected[i])||Object.keys(r).length!==7)fail('MIGRATION_METADATA_COUNTS_MISMATCH');return r;
}
async function apply(c,files,emit=entry=>console.log(JSON.stringify(entry))){const acknowledged=[];let active=null;
 try{await preflight(c);emit({status:'PREFLIGHT_PASS',target:TARGET});
  for(const file of files){for(let i=0;i<file.statements.length;i++){
   await identity(c);active={file:file.file,statement:i+1};emit({status:'EXECUTING',...active});
   let result;try{[result]=await c.query({sql:file.statements[i],timeout:30000});}catch(e){e.ddlOutcome=String(e.code||'').startsWith('ER_')?'SERVER_ERROR':'UNKNOWN';throw e;}
   acknowledged.push({...active,ddlOutcome:'ACK'});
   const [warnings]=await c.query({sql:'SHOW WARNINGS',timeout:5000});if(warnings.length||Number(result?.warningStatus)>0)fail('MYSQL_WARNING',{ddlOutcome:'ACK_WITH_WARNING',warnings:warnings.map(w=>({level:w.Level,code:w.Code}))});
   emit({status:'DDL_ACK',...active});active=null;
  }emit({status:'FILE_ACK',file:file.file});}
  const metadata=await counts(c,true);await require('../../backend/services/commerce-store').assertSchema({query:async(sql,args)=>{const rows=await checked(c,sql,args);return [rows];}});
  const [view]=await checked(c,"SELECT SECURITY_TYPE,IS_UPDATABLE,DEFINER FROM information_schema.VIEWS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='commerce_audit_trigger_metadata'");
  if(!view||view.SECURITY_TYPE!=='DEFINER'||view.IS_UPDATABLE!=='NO'||view.DEFINER!==USER+'@127.0.0.1')fail('MIGRATION_VIEW_REVIEW_FAILED');
  emit({status:'DDL_APPLIED_PENDING_FULL_METADATA_REVIEW',acknowledged,metadata});return {acknowledged,metadata};
 }catch(e){emit({status:'STOPPED',code:e.code||'MIGRATION_STOPPED',check:e.check,active,ddlOutcome:e.ddlOutcome||(active?'UNKNOWN':'NOT_EXECUTING_DDL'),acknowledged,warnings:e.warnings,retryAllowed:false,cleanup:false});throw e;}
}
async function main(args){if(process.env.NODE_OPTIONS||process.execArgv.length)fail('PRELOAD_FORBIDDEN');const files=plan();if(!args.length||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({status:'PLAN_ONLY',target:TARGET,files:files.map(f=>({file:f.file,sha256:f.sha256,statements:f.statements.length})),databaseConnected:false}));return;}
 if(args.length!==1||!['--apply','--preflight'].includes(args[0]))fail('ARGUMENTS');
 const password=await require('../../backend/services/terminal-password')('Dedicated local migrator password (hidden): ');
 const mysql=require('node:module').createRequire(path.join(ROOT,'backend/package.json'))('mysql2/promise');let c;
 try{c=await mysql.createConnection({...TARGET,password,multipleStatements:false,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,timezone:'Z',connectTimeout:5000});if(args[0]==='--preflight'){await preflight(c);console.log(JSON.stringify({status:'PREFLIGHT_PASS_READ_ONLY',target:TARGET,ddlExecuted:false}));}else await apply(c,files);}finally{if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'STOPPED',code:e.code||'MIGRATION_STOPPED',check:e.check,warnings:e.warnings,retryAllowed:false}));process.exitCode=1;});
module.exports={split,plan,identity,preflight,apply,TARGET,FILES};
