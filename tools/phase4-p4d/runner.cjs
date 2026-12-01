'use strict';
const fs=require('node:fs'),path=require('node:path');
const Safe=require('./safety.cjs');

async function passwordPrompt(){
 Safe.need(process.stdin.isTTY&&process.stdout.isTTY,'P4D_SECURE_TTY_REQUIRED');
 const {Writable}=require('node:stream'),readline=require('node:readline');
 const sink=new Writable({write(_chunk,_encoding,done){done();}});
 process.stdout.write('Local test migration password (hidden; never stored): ');
 const rl=readline.createInterface({input:process.stdin,output:sink,terminal:true,historySize:0});
 return new Promise((resolve,reject)=>{
  let settled=false;
  const cancel=()=>{rl.close();process.stdout.write('\n');reject(Object.assign(new Error('P4D_INPUT_CANCELLED'),{code:'P4D_INPUT_CANCELLED'}));};
  rl.once('SIGINT',cancel);
  rl.once('line',value=>{settled=true;rl.close();process.stdout.write('\n');if(!value.length)reject(Object.assign(new Error('P4D_PASSWORD_REQUIRED'),{code:'P4D_PASSWORD_REQUIRED'}));else resolve(value);});
  rl.once('close',()=>{if(!settled)reject(Object.assign(new Error('P4D_INPUT_CANCELLED'),{code:'P4D_INPUT_CANCELLED'}));});
 });
}
function reportFile(runTag,suffix){return path.join(Safe.APPROVAL_DIR,runTag+'.'+suffix+'.json');}
function writeNewReport(file,report){
 const fd=fs.openSync(file,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(report,null,2)+'\n',{encoding:'utf8'});}finally{fs.closeSync(fd);}
}
function updateReport(file,report){fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n',{encoding:'utf8',flag:'w',mode:0o600});}
async function queryRows(connection,stage,sql,args=[]){
 try{const [rows]=await connection.query(sql,args);return rows;}
 catch(error){throw Object.assign(new Error('P4D_INSPECTION_FAILED'),{code:error.code,stage});}
}
async function inspect(connection,target){
 const [identity]=await queryRows(connection,'identity','SELECT VERSION() AS `version`,@@server_uuid AS `serverUuid`,@@port AS `port`,DATABASE() AS `schema`,CURRENT_USER() AS `account`,CURRENT_ROLE() AS `role`,@@SESSION.sql_mode AS `sqlMode`,@@SESSION.foreign_key_checks AS `foreignKeyChecks`');
 const grants=await queryRows(connection,'grants','SHOW GRANTS');
 const partial=await queryRows(connection,'partial-revokes',"SHOW SESSION VARIABLES LIKE 'partial_revokes'");
 const checkVariable=await queryRows(connection,'check-variable',"SHOW SESSION VARIABLES LIKE 'check_constraint_checks'");
 const tables=await queryRows(connection,'tables','SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?) AND TABLE_TYPE=\'BASE TABLE\'',[target.schema,...Safe.TABLES]);
 const columns=await queryRows(connection,'columns','SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?) ORDER BY TABLE_NAME,ORDINAL_POSITION',[target.schema,...Safe.TABLES]);
 const indexes=await queryRows(connection,'indexes','SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?) ORDER BY TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX',[target.schema,...Safe.TABLES]);
 const foreignKeys=await queryRows(connection,'foreign-keys','SELECT k.TABLE_NAME,k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,k.ORDINAL_POSITION,r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA=? AND k.TABLE_NAME IN (?,?,?,?) AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.TABLE_NAME,k.CONSTRAINT_NAME,k.ORDINAL_POSITION',[target.schema,...Safe.TABLES]);
 const checks=await queryRows(connection,'checks','SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,c.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=? AND t.TABLE_NAME IN (?,?,?,?) AND t.CONSTRAINT_TYPE=\'CHECK\' ORDER BY t.TABLE_NAME,t.CONSTRAINT_NAME',[target.schema,...Safe.TABLES]);
 const rowCounts={};
 for(const name of Safe.TABLES.slice(0,3)){
  if(tables.some(row=>row.TABLE_NAME===name)){const [count]=await queryRows(connection,'row-counts','SELECT COUNT(*) AS n FROM `'+name+'`');rowCounts[name]=Number(count.n);}
 }
 return {identity,grants,partialRevokesOn:partial.some(row=>/^(ON|1)$/i.test(String(row.Value))),checkVariable,metadata:{tables,columns,indexes,foreignKeys,checks,rowCounts}};
}
function checkSession(result,target){
 Safe.validateIdentity(result.identity,target);
 Safe.validateGrants(result.grants,target,{partialRevokes:result.partialRevokesOn});
 Safe.need(!result.checkVariable.length||result.checkVariable.every(row=>/^(ON|1)$/i.test(String(row.Value))),'P4D_CHECKS_DISABLED');
}
function digestCore(approval,bundleSha256,migrationSha256,fingerprint){
 return {runTag:approval.runTag,bundleSha256,migrationSha256,target:approval.target,fingerprint,snapshotRef:approval.snapshotRef,reviewRef:approval.reviewRef};
}
function readJson(file,code){
 try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Object.assign(new Error(code),{code});}
}
async function main(argv=process.argv.slice(2),deps={}){
 const options=Safe.parseArgs(argv);
 if(options.list){
  const source=fs.readFileSync(path.join(Safe.ROOT,Safe.MIGRATION),'utf8');
  process.stdout.write(JSON.stringify({mode:'offline-list',bundleSha256:Safe.bundleHash(),migrationSha256:Safe.migrationHash(),targetPolicy:{host:'127.0.0.1',schemaPrefix:'cosmetic_e2e_p4d_',mysqlVersion:'8.4.x',account:'dedicated local DDL-only'},postContract:Safe.POST_CONTRACT,statements:Safe.parseMigration(source).map((sql,index)=>({step:index+1,verb:sql.split(/\s+/)[0],target:sql.split(/\s+/).slice(2,4).join(' ')}))},null,2)+'\n');
  return;
 }
 Safe.need(!process.env.NODE_OPTIONS&&process.execArgv.length===0,'P4D_NODE_PRELOAD_FORBIDDEN');
 const bundleSha256=Safe.bundleHash(),migrationSha256=Safe.migrationHash();
 const approvalFile=Safe.approvalPath(options.approval),approval=Safe.validateApproval(readJson(approvalFile,'P4D_APPROVAL_INVALID'),options.mode,{bundleSha256,migrationSha256});
 const preflightPath=reportFile(approval.runTag,'preflight'),applyPath=reportFile(approval.runTag,'apply'),lockPath=path.join(Safe.APPROVAL_DIR,approval.runTag+'.apply.lock');
 Safe.validateTagState(options.mode,{hasPreflight:fs.existsSync(preflightPath),hasApply:fs.existsSync(applyPath),hasLock:fs.existsSync(lockPath)});
 if(options.mode==='apply'){
  const previous=readJson(preflightPath,'P4D_PREFLIGHT_REPORT_INVALID');
  Safe.validatePreflightReport(previous,approval);
 }
 Safe.need(process.stdin.isTTY&&process.stdout.isTTY,'P4D_SECURE_TTY_REQUIRED');
 const password=await (deps.passwordPrompt||passwordPrompt)();
 const mysql=deps.mysql||(deps.loadMysql||(()=>require(path.join(Safe.ROOT,'node_modules','mysql2','promise')))());
 const connect=deps.connect||((config)=>mysql.createConnection(config));
 const connection=await connect({host:approval.target.host,port:approval.target.port,database:approval.target.schema,user:approval.target.account.split('@')[0],password,connectTimeout:5000,multipleStatements:false,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,timezone:'Z',charset:'utf8mb4',enableKeepAlive:false});
 let report=null,locked=false,reportCreated=false,currentStep=null;
 try{
  const before=await inspect(connection,approval.target);checkSession(before,approval.target);
  const beforeFingerprint=Safe.validatePreSchema(before.metadata);
  const core=digestCore(approval,bundleSha256,migrationSha256,beforeFingerprint);
  if(options.mode==='preflight'){
   report={status:'PREFLIGHT_PASS',...core,preflightSha256:Safe.preflightDigest(core),snapshotRef:approval.snapshotRef,reviewRef:approval.reviewRef,postContract:Safe.POST_CONTRACT,createdAt:new Date().toISOString()};
   writeNewReport(preflightPath,report);
   reportCreated=true;
   process.stdout.write(JSON.stringify({status:report.status,runTag:approval.runTag,preflightSha256:report.preflightSha256,beforeFingerprint,bundleSha256,migrationSha256},null,2)+'\n');
   return;
  }
  const prior=readJson(preflightPath,'P4D_PREFLIGHT_REPORT_INVALID');
  Safe.need(beforeFingerprint===prior.fingerprint,'P4D_SCHEMA_CHANGED_AFTER_PREFLIGHT');
  Safe.need(Safe.preflightDigest(core)===approval.preflightSha256,'P4D_PREFLIGHT_APPROVAL_MISMATCH');
  const statements=Safe.parseMigration(fs.readFileSync(path.join(Safe.ROOT,Safe.MIGRATION),'utf8'));
  const fd=fs.openSync(lockPath,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({runTag:approval.runTag,bundleSha256,migrationSha256,startedAt:new Date().toISOString()}));fs.closeSync(fd);locked=true;
  report={status:'DDL_IN_PROGRESS',runTag:approval.runTag,bundleSha256,migrationSha256,target:approval.target,snapshotRef:approval.snapshotRef,beforeFingerprint,steps:statements.map((_,index)=>({step:index+1,status:'NOT_STARTED'})),startedAt:new Date().toISOString()};
  writeNewReport(applyPath,report);
  reportCreated=true;
  for(let i=0;i<statements.length;i++){
   currentStep=i;report.steps[i].status='STARTED';updateReport(applyPath,report);
   await connection.query(statements[i]);
   const after=await inspect(connection,approval.target);checkSession(after,approval.target);Safe.validatePostStep(after.metadata,['order_items','commerce_order_terms','commerce_refunds','commerce_refund_items'][i]);
   report.steps[i].status='VERIFIED';updateReport(applyPath,report);
   currentStep=null;
  }
  const final=await inspect(connection,approval.target);checkSession(final,approval.target);
  for(const step of ['order_items','commerce_order_terms','commerce_refunds','commerce_refund_items'])Safe.validatePostStep(final.metadata,step);
  report.status='MIGRATION_VERIFIED';report.afterFingerprint=Safe.fingerprint(final.metadata);report.completedAt=new Date().toISOString();updateReport(applyPath,report);
  process.stdout.write(JSON.stringify({status:report.status,runTag:approval.runTag,report:applyPath,afterFingerprint:report.afterFingerprint},null,2)+'\n');
 }catch(error){
  if(report&&reportCreated){
   report.status='STOPPED';report.errorCode=/^[A-Za-z0-9_-]{1,100}$/.test(error.code||'')?error.code:'P4D_RUN_FAILED';
   if(currentStep!==null&&report.steps&&report.steps[currentStep].status==='STARTED')report.steps[currentStep].status='OUTCOME_UNKNOWN';
   report.stoppedAt=new Date().toISOString();updateReport(options.mode==='apply'&&locked?applyPath:preflightPath,report);
  }
  throw Object.assign(new Error('P4D_STOPPED'),{code:/^[A-Za-z0-9_-]{1,100}$/.test(error.code||'')?error.code:'P4D_RUN_FAILED',stage:/^[a-z-]{1,40}$/.test(error.stage||'')?error.stage:undefined});
 }finally{
  if(connection&&typeof connection.end==='function')await connection.end();
 }
}
if(require.main===module)main().catch(error=>{const code=/^[A-Za-z0-9_-]{1,100}$/.test(error.code||'')?error.code:'P4D_BLOCKED';const stage=/^[a-z-]{1,40}$/.test(error.stage||'')?error.stage:undefined;process.stderr.write(JSON.stringify({status:'STOPPED',code,stage})+'\n');process.exitCode=1;});
module.exports={main,passwordPrompt,inspect,checkSession};
