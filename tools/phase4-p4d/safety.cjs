'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'../..');
const APPROVAL_DIR=path.join(ROOT,'.tmp','phase4-p4d');
const MIGRATION='backend/migrations/033_commerce_item_refunds.proposed.sql';
const DESIGN='verification/mysql/phase4-p4d-migration-runner-design.md';
const BUNDLE_FILES=['tools/phase4-p4d/runner.cjs','tools/phase4-p4d/safety.cjs',MIGRATION,DESIGN];
const TABLES=['order_items','commerce_order_terms','commerce_refunds','commerce_refund_items'];
const ALLOWED_DDL_PRIVILEGES=['ALTER','CREATE','INDEX','REFERENCES','SELECT'];
const POST_CONTRACT='commerce-item-refunds-033-v1';
function need(ok,code){if(!ok)throw Object.assign(new Error(code),{code});}
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function bundleHash(){return sha(BUNDLE_FILES.map(file=>file+'\0'+sha(fs.readFileSync(path.join(ROOT,file)))).join('\n'));}
function migrationHash(){return sha(fs.readFileSync(path.join(ROOT,MIGRATION)));}
function parseArgs(args){
 if(args.length===1&&args[0]==='--list')return {list:true};
 let mode,approval;
 for(let i=0;i<args.length;i++){
  const key=args[i];
  need((key==='--mode'||key==='--approval')&&i+1<args.length&&!args[i+1].startsWith('--'),'P4D_INVALID_ARGUMENT');
  const value=args[++i];
  if(key==='--mode'){need(!mode,'P4D_DUPLICATE_OPTION');mode=value;}
  else {need(!approval,'P4D_DUPLICATE_OPTION');approval=value;}
 }
 need(['preflight','apply'].includes(mode)&&approval,'P4D_EXPLICIT_MODE_AND_APPROVAL_REQUIRED');
 return {mode,approval};
}
function safeTarget(target){
 need(target&&typeof target==='object'&&!Array.isArray(target),'P4D_TARGET_INVALID');
 need(Object.keys(target).sort().join(',')==='account,host,port,schema,serverUuid,version','P4D_TARGET_FIELDS');
 need(target.host==='127.0.0.1'&&Number.isInteger(target.port)&&target.port>0&&target.port<=65535,'P4D_TARGET_NOT_LOOPBACK');
 need(/^cosmetic_e2e_p4d_[a-z0-9_]{1,40}$/.test(target.schema)&&target.schema!=='cosmetic_e2e_phase4_20261108','P4D_TEST_SCHEMA_REQUIRED');
 need(/^[A-Za-z0-9_]+@127\.0\.0\.1$/.test(target.account)&&target.account!=='cosmetic_phase4_app@127.0.0.1','P4D_DEDICATED_ACCOUNT_REQUIRED');
 need(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target.serverUuid),'P4D_SERVER_UUID_REQUIRED');
 need(/^8\.4\.\d+$/.test(target.version),'P4D_MYSQL_VERSION_REQUIRED');
 return target;
}
function validateApproval(a,mode,{bundleSha256,migrationSha256,now=Date.now()}){
 const expected=['authorized','bundleSha256','expiresAt','migrationSha256','mode','reviewRef','runTag','snapshotRef','target',...(mode==='apply'?['preflightSha256']:[])].sort();
 need(a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).sort().join(',')===expected.join(','),'P4D_APPROVAL_FIELDS');
 need(a.mode==='ddl-migration'&&a.authorized===(mode==='apply'),'P4D_APPROVAL_NOT_AUTHORIZED');
 need(/^P4D-[a-f0-9]{16}$/.test(a.runTag),'P4D_RUN_TAG_INVALID');
 need(a.bundleSha256===bundleSha256&&/^[a-f0-9]{64}$/.test(bundleSha256),'P4D_BUNDLE_HASH_MISMATCH');
 need(a.migrationSha256===migrationSha256&&/^[a-f0-9]{64}$/.test(migrationSha256),'P4D_MIGRATION_HASH_MISMATCH');
 safeTarget(a.target);
 for(const name of ['snapshotRef','reviewRef'])need(typeof a[name]==='string'&&/^[A-Za-z0-9._:-]{3,160}$/.test(a[name]),'P4D_REVIEW_REFERENCE_REQUIRED');
 const expiry=Date.parse(a.expiresAt);
 need(typeof a.expiresAt==='string'&&Number.isFinite(expiry)&&new Date(expiry).toISOString()===a.expiresAt&&expiry>now&&expiry<=now+86400000,'P4D_APPROVAL_EXPIRED_OR_TOO_LONG');
 if(mode==='apply')need(/^[a-f0-9]{64}$/.test(a.preflightSha256),'P4D_PREFLIGHT_HASH_REQUIRED');
 return a;
}
function approvalPath(value){
 const resolved=path.resolve(value);
 need(resolved.startsWith(APPROVAL_DIR+path.sep),'P4D_APPROVAL_PATH');
 const stat=fs.lstatSync(resolved);
 need(stat.isFile()&&!stat.isSymbolicLink()&&/^[A-Za-z0-9-]+\.json$/.test(path.basename(resolved)),'P4D_APPROVAL_FILE');
 need(fs.realpathSync(path.dirname(resolved))===fs.realpathSync(APPROVAL_DIR),'P4D_APPROVAL_DIRECTORY');
 return resolved;
}
function parseMigration(source){
 need(typeof source==='string'&&source.length>0,'P4D_MIGRATION_MISSING');
 const lines=source.split(/\r?\n/).map(line=>{
  if(line.trimStart().startsWith('--'))return '';
  need(!line.includes('--')&&!line.includes('/*')&&!line.includes('#'),'P4D_MIGRATION_COMMENT_SHAPE');
  return line;
 });
 const statements=lines.join('\n').split(/;\s*(?=\r?\n|$)/).map(sql=>sql.trim()).filter(Boolean);
 const starts=[/^ALTER\s+TABLE\s+order_items\b/i,/^ALTER\s+TABLE\s+commerce_order_terms\b/i,/^ALTER\s+TABLE\s+commerce_refunds\b/i,/^CREATE\s+TABLE\s+commerce_refund_items\b/i];
 need(statements.length===starts.length&&statements.every((sql,index)=>starts[index].test(sql)&&!sql.includes(';')),'P4D_MIGRATION_STATEMENTS');
 return statements;
}
function exactKeys(value,keys,code){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(','),code);}
function validateIdentity(identity,target){
 need(identity&&identity.version===target.version&&identity.serverUuid===target.serverUuid&&Number(identity.port)===target.port&&identity.schema===target.schema&&identity.account===target.account&&identity.role==='NONE'&&Number(identity.foreignKeyChecks)===1&&String(identity.sqlMode).split(',').includes('STRICT_TRANS_TABLES'),'P4D_IDENTITY_MISMATCH');
}
function validateGrants(rows,target,{partialRevokes=false}={}){
 need(Array.isArray(rows)&&rows.length>0,'P4D_GRANTS_MISSING');
 const name=target.account.split('@')[0],scope='`'+target.schema.replace(/_/g,'\\_')+'`.*',privileges=new Set();let usage=false;
 for(const row of rows){
  const grant=String(Object.values(row||{})[0]||'');
  const match=/^GRANT (.+) ON (.+) TO `([^`]+)`@`([^`]+)`$/.exec(grant);
  need(match&&match[3]===name&&match[4]==='127.0.0.1','P4D_GRANT_PRINCIPAL');
  const list=match[1].split(',').map(x=>x.trim().toUpperCase());
  if(match[2]==='*.*'){need(list.length===1&&list[0]==='USAGE','P4D_GLOBAL_PRIVILEGE');usage=true;continue;}
  need(match[2]===scope&&!/GRANT OPTION|ALL PRIVILEGES|PROXY/i.test(match[1]),'P4D_GRANT_SCOPE');
  if(!partialRevokes&&target.schema.includes('_'))need(match[2]===scope,'P4D_WILDCARD_DATABASE_GRANT');
  for(const item of list){need(ALLOWED_DDL_PRIVILEGES.includes(item),'P4D_EXTRA_PRIVILEGE');privileges.add(item);}
 }
 need(usage&&[...privileges].sort().join(',')===ALLOWED_DDL_PRIVILEGES.slice().sort().join(','),'P4D_REQUIRED_PRIVILEGES');
}
const table=(s,name)=>s.tables.find(x=>String(x.TABLE_NAME).toLowerCase()===name);
function requireInnoDb(s,name){need(table(s,name)&&String(table(s,name).ENGINE).toUpperCase()==='INNODB','P4D_TABLE_ENGINE_'+name.toUpperCase());}
function column(s,t,name){return s.columns.find(x=>String(x.TABLE_NAME).toLowerCase()===t&&String(x.COLUMN_NAME).toLowerCase()===name);}
function requireColumn(s,t,name,type,nullable='NO'){
 const c=column(s,t,name);need(c&&String(c.COLUMN_TYPE).toLowerCase()===type&&String(c.IS_NULLABLE).toUpperCase()===nullable,'P4D_COLUMN_CONTRACT_'+t.toUpperCase()+'_'+name.toUpperCase());return c;
}
function indexColumns(s,t,name){
 return s.indexes.filter(x=>String(x.TABLE_NAME).toLowerCase()===t&&x.INDEX_NAME===name).sort((a,b)=>Number(a.SEQ_IN_INDEX)-Number(b.SEQ_IN_INDEX)).map(x=>String(x.COLUMN_NAME).toLowerCase());
}
function requireIndex(s,t,name,columns,unique=true){
 const rows=s.indexes.filter(x=>String(x.TABLE_NAME).toLowerCase()===t&&x.INDEX_NAME===name);
 need(rows.length===columns.length&&indexColumns(s,t,name).join(',')===columns.join(',')&&rows.every(x=>Number(x.NON_UNIQUE)===(unique?0:1)),'P4D_INDEX_CONTRACT_'+name.toUpperCase());
}
function requireAbsentIndex(s,t,name){need(!s.indexes.some(x=>String(x.TABLE_NAME).toLowerCase()===t&&x.INDEX_NAME===name),'P4D_PARTIAL_MIGRATION_'+name.toUpperCase());}
function fkColumns(s,name){
 return s.foreignKeys.filter(x=>x.CONSTRAINT_NAME===name).sort((a,b)=>Number(a.ORDINAL_POSITION)-Number(b.ORDINAL_POSITION));
}
function requireFk(s,name,tableName,columns,refTable,refColumns){
 const rows=fkColumns(s,name);
 need(rows.length===columns.length&&rows.every((r,i)=>String(r.TABLE_NAME).toLowerCase()===tableName&&String(r.COLUMN_NAME).toLowerCase()===columns[i]&&String(r.REFERENCED_TABLE_NAME).toLowerCase()===refTable&&String(r.REFERENCED_COLUMN_NAME).toLowerCase()===refColumns[i]&&String(r.DELETE_RULE).toUpperCase()==='RESTRICT'),'P4D_FK_CONTRACT_'+name.toUpperCase());
}
function requireCheck(s,name,pattern){
 const row=s.checks.find(x=>x.CONSTRAINT_NAME===name);
 need(row&&String(row.ENFORCED).toUpperCase()==='YES'&&pattern.test(String(row.CHECK_CLAUSE).replace(/`/g,'').replace(/[()]/g,' ').replace(/\s+/g,' ').toLowerCase()),'P4D_CHECK_CONTRACT_'+name.toUpperCase());
}
function validatePreSchema(s){
 for(const name of TABLES.slice(0,3))requireInnoDb(s,name);
 need(!table(s,'commerce_refund_items'),'P4D_PARTIAL_MIGRATION_TABLE');
 requireColumn(s,'order_items','id','int');requireColumn(s,'order_items','order_id','int');requireColumn(s,'order_items','product_id','int');requireColumn(s,'order_items','quantity','int');requireColumn(s,'order_items','price','decimal(12,2)');
 requireColumn(s,'commerce_order_terms','order_id','int');requireColumn(s,'commerce_order_terms','goods_paid','int unsigned');requireColumn(s,'commerce_order_terms','refunded_goods','int unsigned');
 requireColumn(s,'commerce_refunds','id','bigint unsigned');requireColumn(s,'commerce_refunds','order_id','int');requireColumn(s,'commerce_refunds','goods_amount','int unsigned');requireColumn(s,'commerce_refunds','shipping_amount','int unsigned');
 need(!column(s,'order_items','goods_paid_snapshot'),'P4D_PARTIAL_MIGRATION_COLUMN');
 for(const name of ['uq_order_items_order_item','chk_order_items_goods_paid_snapshot'])need(!s.indexes.some(x=>x.INDEX_NAME===name)&&!s.checks.some(x=>x.CONSTRAINT_NAME===name),'P4D_PARTIAL_MIGRATION_OBJECT');
 requireIndex(s,'order_items','PRIMARY',['id']);requireIndex(s,'order_items','uq_sku_order_item_identity',['id','order_id','product_id']);
 requireIndex(s,'commerce_order_terms','PRIMARY',['order_id']);requireIndex(s,'commerce_refunds','PRIMARY',['id']);
 requireIndex(s,'commerce_refunds','uq_commerce_refund_key',['order_id','request_key']);requireIndex(s,'commerce_refunds','idx_commerce_refund_state',['order_id','status','id'],false);
 requireAbsentIndex(s,'commerce_refunds','uq_commerce_refund_order');
 requireFk(s,'fk_commerce_refund_order','commerce_refunds',['order_id'],'commerce_order_terms',['order_id']);
 for(const [name,pattern] of [['chk_commerce_refunded',/refunded_goods\s*<=\s*goods_paid/],['chk_commerce_refund_positive',/goods_amount\s*\+\s*shipping_amount\s*>\s*0/]])requireCheck(s,name,pattern);
 for(const name of ['order_items','commerce_order_terms','commerce_refunds'])need(Number(s.rowCounts[name])===0,'P4D_TARGET_NOT_EMPTY_'+name.toUpperCase());
 return fingerprint(s);
}
function validatePostStep(s,step){
 if(step==='order_items'){
  requireInnoDb(s,'order_items');
  requireColumn(s,'order_items','goods_paid_snapshot','decimal(12,2)','YES');requireIndex(s,'order_items','uq_order_items_order_item',['order_id','id']);requireCheck(s,'chk_order_items_goods_paid_snapshot',/goods_paid_snapshot\s+is\s+null.*goods_paid_snapshot\s*>=\s*0/);return;
 }
 if(step==='commerce_order_terms'){
  requireInnoDb(s,'commerce_order_terms');
  requireColumn(s,'commerce_order_terms','goods_paid','decimal(12,2) unsigned');requireColumn(s,'commerce_order_terms','refunded_goods','decimal(12,2) unsigned');return;
 }
 if(step==='commerce_refunds'){
  requireInnoDb(s,'commerce_refunds');
  requireColumn(s,'commerce_refunds','goods_amount','decimal(12,2) unsigned');requireIndex(s,'commerce_refunds','uq_commerce_refund_order',['id','order_id']);return;
 }
 if(step==='commerce_refund_items'){
  need(table(s,'commerce_refund_items')&&String(table(s,'commerce_refund_items').ENGINE).toUpperCase()==='INNODB','P4D_POST_TABLE_MISSING');
  requireColumn(s,'commerce_refund_items','refund_id','bigint unsigned');requireColumn(s,'commerce_refund_items','order_id','int');requireColumn(s,'commerce_refund_items','order_item_id','int');requireColumn(s,'commerce_refund_items','quantity','int unsigned');requireColumn(s,'commerce_refund_items','goods_amount','decimal(12,2) unsigned');
  requireIndex(s,'commerce_refund_items','PRIMARY',['refund_id','order_item_id']);requireIndex(s,'commerce_refund_items','idx_commerce_refund_items_refund_order',['refund_id','order_id'],false);requireIndex(s,'commerce_refund_items','idx_commerce_refund_items_order_item',['order_id','order_item_id'],false);
  requireFk(s,'fk_commerce_refund_items_refund','commerce_refund_items',['refund_id','order_id'],'commerce_refunds',['id','order_id']);requireFk(s,'fk_commerce_refund_items_order_item','commerce_refund_items',['order_id','order_item_id'],'order_items',['order_id','id']);
  requireCheck(s,'chk_commerce_refund_items_values',/quantity\s*>\s*0.*goods_amount\s*>=\s*0/);return;
 }
 need(false,'P4D_UNKNOWN_STEP');
}
function fingerprint(s){
 const normalize=(rows,keys)=>rows.map(row=>Object.fromEntries(keys.map(key=>[key,row[key]??null]))).sort((a,b)=>{const left=JSON.stringify(a),right=JSON.stringify(b);return left<right?-1:left>right?1:0;});
 const payload={
  tables:normalize(s.tables.filter(r=>TABLES.includes(String(r.TABLE_NAME).toLowerCase())),['TABLE_NAME','ENGINE']),
  columns:normalize(s.columns.filter(r=>TABLES.includes(String(r.TABLE_NAME).toLowerCase())),['TABLE_NAME','COLUMN_NAME','COLUMN_TYPE','IS_NULLABLE','COLUMN_DEFAULT','EXTRA']),
  indexes:normalize(s.indexes.filter(r=>TABLES.includes(String(r.TABLE_NAME).toLowerCase())),['TABLE_NAME','INDEX_NAME','NON_UNIQUE','SEQ_IN_INDEX','COLUMN_NAME']),
  foreignKeys:normalize(s.foreignKeys.filter(r=>TABLES.includes(String(r.TABLE_NAME).toLowerCase())),['TABLE_NAME','CONSTRAINT_NAME','COLUMN_NAME','REFERENCED_TABLE_NAME','REFERENCED_COLUMN_NAME','ORDINAL_POSITION','DELETE_RULE']),
  checks:normalize(s.checks.filter(r=>TABLES.includes(String(r.TABLE_NAME).toLowerCase())),['TABLE_NAME','CONSTRAINT_NAME','CHECK_CLAUSE','ENFORCED']),
  rowCounts:Object.fromEntries(Object.keys(s.rowCounts).sort().map(key=>[key,Number(s.rowCounts[key])]))
 };
 return sha(JSON.stringify(payload));
}
function preflightDigest({runTag,bundleSha256,migrationSha256,target,fingerprint:stateFingerprint,snapshotRef,reviewRef}){
 const normalizedTarget=Object.fromEntries(Object.keys(target).sort().map(key=>[key,target[key]]));
 return sha(JSON.stringify({runTag,bundleSha256,migrationSha256,target:normalizedTarget,fingerprint:stateFingerprint,snapshotRef,reviewRef,postContract:POST_CONTRACT}));
}
function validatePreflightReport(report,a){
 need(report&&report.status==='PREFLIGHT_PASS'&&report.runTag===a.runTag&&report.bundleSha256===a.bundleSha256&&report.migrationSha256===a.migrationSha256&&JSON.stringify(Object.fromEntries(Object.keys(report.target||{}).sort().map(key=>[key,report.target[key]])))===JSON.stringify(Object.fromEntries(Object.keys(a.target).sort().map(key=>[key,a.target[key]])))&&report.snapshotRef===a.snapshotRef&&report.reviewRef===a.reviewRef&&report.postContract===POST_CONTRACT,'P4D_PREFLIGHT_REPORT_MISMATCH');
 need(report.preflightSha256===preflightDigest(report),'P4D_PREFLIGHT_REPORT_HASH');
 need(report.preflightSha256===a.preflightSha256,'P4D_PREFLIGHT_APPROVAL_MISMATCH');
}
function validateTagState(mode,{hasPreflight,hasApply,hasLock}){
 if(mode==='preflight')need(!hasPreflight&&!hasApply&&!hasLock,'P4D_RUN_TAG_ALREADY_USED');
 else need(hasPreflight&&!hasApply&&!hasLock,'P4D_PREFLIGHT_OR_RUN_TAG_STATE');
}
module.exports={ROOT,APPROVAL_DIR,MIGRATION,DESIGN,BUNDLE_FILES,TABLES,POST_CONTRACT,need,sha,bundleHash,migrationHash,parseArgs,safeTarget,validateApproval,approvalPath,parseMigration,validateIdentity,validateGrants,validatePreSchema,validatePostStep,fingerprint,preflightDigest,validatePreflightReport,validateTagState};
