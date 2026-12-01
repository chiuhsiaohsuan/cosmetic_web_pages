'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const Safe=require('./safety.cjs'),Runner=require('./runner.cjs');
const target={host:'127.0.0.1',port:33386,schema:'cosmetic_e2e_p4d_20261114',account:'cosmetic_p4d_migrator@127.0.0.1',serverUuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c',version:'8.4.13'};
function approval(mode='preflight'){
 return {authorized:mode==='apply',mode:'ddl-migration',runTag:'P4D-0123456789abcdef',bundleSha256:Safe.bundleHash(),migrationSha256:Safe.migrationHash(),target:{...target},snapshotRef:'snapshot-033-test',reviewRef:'review-033-v1',expiresAt:'2026-11-14T01:00:00.000Z',...(mode==='apply'?{preflightSha256:'a'.repeat(64)}:{})};
}
function index(tableName,indexName,columns,nonUnique=0){
 return columns.map((COLUMN_NAME,index)=>({TABLE_NAME:tableName,INDEX_NAME:indexName,NON_UNIQUE:nonUnique,SEQ_IN_INDEX:index+1,COLUMN_NAME}));
}
function beforeSchema(){
 return {
  tables:['order_items','commerce_order_terms','commerce_refunds'].map(TABLE_NAME=>({TABLE_NAME,ENGINE:'InnoDB'})),
  columns:[
   ['order_items','id','int'],['order_items','order_id','int'],['order_items','product_id','int'],['order_items','quantity','int'],['order_items','price','decimal(12,2)'],
   ['commerce_order_terms','order_id','int'],['commerce_order_terms','goods_paid','int unsigned'],['commerce_order_terms','refunded_goods','int unsigned'],
   ['commerce_refunds','id','bigint unsigned'],['commerce_refunds','order_id','int'],['commerce_refunds','goods_amount','int unsigned'],['commerce_refunds','shipping_amount','int unsigned'],
  ].map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE:'NO',COLUMN_DEFAULT:null,EXTRA:''})),
  indexes:[
   ...index('order_items','PRIMARY',['id']),
   ...index('order_items','uq_sku_order_item_identity',['id','order_id','product_id']),
   ...index('commerce_order_terms','PRIMARY',['order_id']),
   ...index('commerce_refunds','PRIMARY',['id']),
   ...index('commerce_refunds','uq_commerce_refund_key',['order_id','request_key']),
   ...index('commerce_refunds','idx_commerce_refund_state',['order_id','status','id'],1),
  ],
  foreignKeys:[{TABLE_NAME:'commerce_refunds',CONSTRAINT_NAME:'fk_commerce_refund_order',COLUMN_NAME:'order_id',REFERENCED_TABLE_NAME:'commerce_order_terms',REFERENCED_COLUMN_NAME:'order_id',ORDINAL_POSITION:1,DELETE_RULE:'RESTRICT'}],
  checks:[
   {TABLE_NAME:'commerce_order_terms',CONSTRAINT_NAME:'chk_commerce_refunded',ENFORCED:'YES',CHECK_CLAUSE:'`refunded_goods` <= `goods_paid`'},
   {TABLE_NAME:'commerce_refunds',CONSTRAINT_NAME:'chk_commerce_refund_positive',ENFORCED:'YES',CHECK_CLAUSE:'`goods_amount` + `shipping_amount` > 0'},
  ],
  rowCounts:{order_items:0,commerce_order_terms:0,commerce_refunds:0},
 };
}
function postSchema(){
 const schema=beforeSchema();
 schema.columns.find(row=>row.TABLE_NAME==='commerce_order_terms'&&row.COLUMN_NAME==='goods_paid').COLUMN_TYPE='decimal(12,2) unsigned';
 schema.columns.find(row=>row.TABLE_NAME==='commerce_order_terms'&&row.COLUMN_NAME==='refunded_goods').COLUMN_TYPE='decimal(12,2) unsigned';
 schema.columns.find(row=>row.TABLE_NAME==='commerce_refunds'&&row.COLUMN_NAME==='goods_amount').COLUMN_TYPE='decimal(12,2) unsigned';
 schema.columns.push(
  {TABLE_NAME:'order_items',COLUMN_NAME:'goods_paid_snapshot',COLUMN_TYPE:'decimal(12,2)',IS_NULLABLE:'YES'},
  ...[['commerce_refund_items','refund_id','bigint unsigned'],['commerce_refund_items','order_id','int'],['commerce_refund_items','order_item_id','int'],['commerce_refund_items','quantity','int unsigned'],['commerce_refund_items','goods_amount','decimal(12,2) unsigned']].map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE:'NO'})),
 );
 schema.tables.push({TABLE_NAME:'commerce_refund_items',ENGINE:'InnoDB'});
 schema.indexes.push(
  ...index('order_items','uq_order_items_order_item',['order_id','id']),
  ...index('commerce_refunds','uq_commerce_refund_order',['id','order_id']),
  ...index('commerce_refund_items','PRIMARY',['refund_id','order_item_id']),
  ...index('commerce_refund_items','idx_commerce_refund_items_refund_order',['refund_id','order_id'],1),
  ...index('commerce_refund_items','idx_commerce_refund_items_order_item',['order_id','order_item_id'],1),
 );
 schema.foreignKeys.push(
  ...[['fk_commerce_refund_items_refund','commerce_refund_items','refund_id','commerce_refunds','id',1],['fk_commerce_refund_items_refund','commerce_refund_items','order_id','commerce_refunds','order_id',2],['fk_commerce_refund_items_order_item','commerce_refund_items','order_id','order_items','order_id',1],['fk_commerce_refund_items_order_item','commerce_refund_items','order_item_id','order_items','id',2]].map(([CONSTRAINT_NAME,TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME,ORDINAL_POSITION])=>({CONSTRAINT_NAME,TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME,ORDINAL_POSITION,DELETE_RULE:'RESTRICT'})),
 );
 schema.checks.push(
  {TABLE_NAME:'order_items',CONSTRAINT_NAME:'chk_order_items_goods_paid_snapshot',ENFORCED:'YES',CHECK_CLAUSE:'goods_paid_snapshot IS NULL OR goods_paid_snapshot >= 0'},
  {TABLE_NAME:'commerce_refund_items',CONSTRAINT_NAME:'chk_commerce_refund_items_values',ENFORCED:'YES',CHECK_CLAUSE:'quantity > 0 AND goods_amount >= 0'},
 );
 return schema;
}
test('runner has no default execution mode and rejects unsafe or password-bearing arguments',()=>{
 assert.deepEqual(Safe.parseArgs(['--list']),{list:true});
 for(const args of [[],['--mode','apply'],['--mode','preflight','--approval','x','--approval','y'],['--mode','integration','--approval','x'],['--password','not-a-secret'],['--mode','apply','--approval','x','--extra','y']])assert.throws(()=>Safe.parseArgs(args));
});
test('approval is exact, local-test-only, time-bounded, and mode-specific',()=>{
 const now=Date.parse('2026-11-14T00:00:00.000Z');
 assert.equal(Safe.validateApproval(approval('preflight'),'preflight',{bundleSha256:Safe.bundleHash(),migrationSha256:Safe.migrationHash(),now}).authorized,false);
 assert.equal(Safe.validateApproval(approval('apply'),'apply',{bundleSha256:Safe.bundleHash(),migrationSha256:Safe.migrationHash(),now}).authorized,true);
 for(const mutate of [
  a=>{a.authorized=true;},
  a=>{a.target.schema='cosmetic_prod';},
  a=>{a.target.host='192.0.2.1';},
  a=>{a.migrationSha256='0'.repeat(64);},
  a=>{a.expiresAt='2026-11-13T23:59:59.000Z';},
  a=>{a.password='must-never-be-stored';},
 ]){const a=approval('preflight');mutate(a);assert.throws(()=>Safe.validateApproval(a,'preflight',{bundleSha256:Safe.bundleHash(),migrationSha256:Safe.migrationHash(),now}));}
});
test('migration parser finds only the four ordered, approved DDL statements',()=>{
 const source=require('node:fs').readFileSync(path.join(Safe.ROOT,Safe.MIGRATION),'utf8');
 const statements=Safe.parseMigration(source);
 assert.equal(statements.length,4);
 assert.match(statements[0],/^ALTER TABLE order_items/i);
 assert.match(statements[1],/^ALTER TABLE commerce_order_terms/i);
 assert.match(statements[2],/^ALTER TABLE commerce_refunds/i);
 assert.match(statements[3],/^CREATE TABLE commerce_refund_items/i);
 assert.match(statements[3],/idx_commerce_refund_items_refund_order \(refund_id,order_id\)/);
 assert.throws(()=>Safe.parseMigration(source+'; DROP TABLE users;'));
});
test('schema preflight requires exact source money/key types, indexes, enforced checks and empty commerce data',()=>{
 const schema=beforeSchema();
 assert.match(Safe.validatePreSchema(schema),/^[a-f0-9]{64}$/);
 const missingIndex=beforeSchema();missingIndex.indexes=missingIndex.indexes.filter(row=>row.INDEX_NAME!=='uq_sku_order_item_identity');
 assert.throws(()=>Safe.validatePreSchema(missingIndex),{code:'P4D_INDEX_CONTRACT_UQ_SKU_ORDER_ITEM_IDENTITY'});
 const rows=beforeSchema();rows.rowCounts.order_items=1;
 assert.throws(()=>Safe.validatePreSchema(rows),{code:'P4D_TARGET_NOT_EMPTY_ORDER_ITEMS'});
 const wrongType=beforeSchema();wrongType.columns.find(row=>row.COLUMN_NAME==='goods_paid').COLUMN_TYPE='int';
 assert.throws(()=>Safe.validatePreSchema(wrongType),{code:'P4D_COLUMN_CONTRACT_COMMERCE_ORDER_TERMS_GOODS_PAID'});
});
test('inspection preserves complete metadata result sets for preflight',async()=>{
 const schema=beforeSchema(),queries=[];
 const connection={async query(sql,args){
  queries.push(sql);
  if(sql.startsWith('SELECT VERSION()')){assert.match(sql,/DATABASE\(\) AS `schema`/);return [[{version:target.version,serverUuid:target.serverUuid,port:target.port,schema:target.schema,account:target.account,role:'NONE',sqlMode:'STRICT_TRANS_TABLES',foreignKeyChecks:1}]];}
  if(sql==='SHOW GRANTS')return [[
   {grant:'GRANT USAGE ON *.* TO `cosmetic_p4d_migrator`@`127.0.0.1`'},
   {grant:'GRANT ALTER, CREATE, INDEX, REFERENCES, SELECT ON `cosmetic\\_e2e\\_p4d\\_20261114`.* TO `cosmetic_p4d_migrator`@`127.0.0.1`'},
  ]];
  if(sql.includes("LIKE 'partial_revokes'"))return [[{Value:'OFF'}]];
  if(sql.includes("LIKE 'check_constraint_checks'"))return [[{Value:'ON'}]];
  if(sql.includes('information_schema.TABLES'))return [schema.tables];
  if(sql.includes('information_schema.COLUMNS'))return [schema.columns];
  if(sql.includes('information_schema.STATISTICS'))return [schema.indexes];
  if(sql.includes('information_schema.KEY_COLUMN_USAGE'))return [schema.foreignKeys];
  if(sql.includes('information_schema.TABLE_CONSTRAINTS'))return [schema.checks];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM '))return [[{n:0}]];
  throw Error('unexpected query: '+sql);
 }};
 const result=await Runner.inspect(connection,target);
 Runner.checkSession(result,target);
 assert.deepEqual(result.metadata,schema);
 assert.match(Safe.validatePreSchema(result.metadata),/^[a-f0-9]{64}$/);
 assert.ok(queries.every(sql=>/^(SELECT|SHOW) /i.test(sql)));
});
test('inspection identifies the failed query stage without exposing SQL errors',async()=>{
 const connection={async query(){throw Object.assign(new Error('sensitive database error'),{code:'ER_PARSE_ERROR'});}};
 await assert.rejects(Runner.inspect(connection,target),error=>error.code==='ER_PARSE_ERROR'&&error.stage==='identity'&&error.message==='P4D_INSPECTION_FAILED');
});
test('postflight enforces exact DECIMAL types, InnoDB, child indexes, composite foreign keys and CHECKs',()=>{
 const schema=postSchema();
 for(const step of ['order_items','commerce_order_terms','commerce_refunds','commerce_refund_items'])assert.doesNotThrow(()=>Safe.validatePostStep(schema,step));
 const wrongType=postSchema();wrongType.columns.find(row=>row.TABLE_NAME==='commerce_refunds'&&row.COLUMN_NAME==='goods_amount').COLUMN_TYPE='decimal(10,2) unsigned';
 assert.throws(()=>Safe.validatePostStep(wrongType,'commerce_refunds'),{code:'P4D_COLUMN_CONTRACT_COMMERCE_REFUNDS_GOODS_AMOUNT'});
 const missingIndex=postSchema();missingIndex.indexes=missingIndex.indexes.filter(row=>row.INDEX_NAME!=='idx_commerce_refund_items_refund_order');
 assert.throws(()=>Safe.validatePostStep(missingIndex,'commerce_refund_items'),{code:'P4D_INDEX_CONTRACT_IDX_COMMERCE_REFUND_ITEMS_REFUND_ORDER'});
});
test('migration account grants permit only scoped DDL and read-only inspection',()=>{
 const grants=[
  {grant:'GRANT USAGE ON *.* TO `cosmetic_p4d_migrator`@`127.0.0.1`'},
  {grant:'GRANT ALTER, CREATE, INDEX, REFERENCES, SELECT ON `cosmetic\\_e2e\\_p4d\\_20261114`.* TO `cosmetic_p4d_migrator`@`127.0.0.1`'},
 ];
 assert.doesNotThrow(()=>Safe.validateGrants(grants,target));
 const dangerous=[...grants,{grant:'GRANT INSERT ON `cosmetic\\_e2e\\_p4d\\_20261114`.* TO `cosmetic_p4d_migrator`@`127.0.0.1`'}];
 assert.throws(()=>Safe.validateGrants(dangerous,target),{code:'P4D_EXTRA_PRIVILEGE'});
 assert.throws(()=>Safe.validateGrants([{grant:'GRANT ALL PRIVILEGES ON *.* TO `cosmetic_p4d_migrator`@`127.0.0.1`'}],target));
});
test('identity drift and reused Run Tags stop before the connection is authorized for DDL',()=>{
 const identity={version:target.version,serverUuid:target.serverUuid,port:target.port,schema:target.schema,account:target.account,role:'NONE',foreignKeyChecks:1,sqlMode:'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'};
 assert.doesNotThrow(()=>Safe.validateIdentity(identity,target));
 assert.throws(()=>Safe.validateIdentity({...identity,schema:'cosmetic_prod'},target),{code:'P4D_IDENTITY_MISMATCH'});
 assert.doesNotThrow(()=>Safe.validateTagState('preflight',{hasPreflight:false,hasApply:false,hasLock:false}));
 assert.throws(()=>Safe.validateTagState('preflight',{hasPreflight:true,hasApply:false,hasLock:false}),{code:'P4D_RUN_TAG_ALREADY_USED'});
 assert.doesNotThrow(()=>Safe.validateTagState('apply',{hasPreflight:true,hasApply:false,hasLock:false}));
 assert.throws(()=>Safe.validateTagState('apply',{hasPreflight:true,hasApply:true,hasLock:false}),{code:'P4D_PREFLIGHT_OR_RUN_TAG_STATE'});
});
test('preflight report hash binds target, snapshot reference, schema fingerprint, and reviewed code',()=>{
 const a=approval('preflight'),fingerprint='b'.repeat(64);
 const report={status:'PREFLIGHT_PASS',runTag:a.runTag,bundleSha256:a.bundleSha256,migrationSha256:a.migrationSha256,target:a.target,snapshotRef:a.snapshotRef,reviewRef:a.reviewRef,postContract:Safe.POST_CONTRACT,fingerprint};
 report.preflightSha256=Safe.preflightDigest(report);a.authorized=true;a.preflightSha256=report.preflightSha256;
 assert.doesNotThrow(()=>Safe.validatePreflightReport(report,a));
 assert.throws(()=>Safe.validatePreflightReport({...report,fingerprint:'c'.repeat(64)},a),{code:'P4D_PREFLIGHT_REPORT_HASH'});
});
test('apply with no local approval is refused before password prompt or database connection',async()=>{
 let prompts=0,connections=0;
 await assert.rejects(Runner.main(['--mode','apply','--approval',path.join(Safe.APPROVAL_DIR,'P4D-0123456789abcdef.json')],{
  passwordPrompt:async()=>{prompts++;return 'synthetic-only';},
  connect:async()=>{connections++;throw Error('offline test must not connect');},
 }));
 assert.equal(prompts,0);assert.equal(connections,0);
});
