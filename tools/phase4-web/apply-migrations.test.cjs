'use strict';
// Fake MySQL only. No TCP, passwords, .env, service startup or real DDL.
const test=require('node:test'),assert=require('node:assert/strict'),M=require('./apply-migrations.cjs'),S=require('../../backend/services/commerce-store');
function fake({failAt=0,lostAt=0,warnAt=0,existing=false,binaryBlocked=false,wrongAfter=-1,variableWarning=false}={}){
 const state={ddl:[],calls:[],events:[],warn:false};
 const c={async query(input){const sql=typeof input==='string'?input:input.sql;state.calls.push(sql);
  if(sql==='SHOW WARNINGS'){const rows=state.warn?[{Level:'Warning',Code:1287,Message:'Synthetic deprecation warning'}]:[];state.warn=false;return [rows];}
  if(sql.startsWith('SHOW GLOBAL VARIABLES')){state.warn=variableWarning;return [[{Variable_name:'log_bin_trust_function_creators',Value:binaryBlocked?'OFF':'ON'}]];}
  if(sql.startsWith('SELECT VERSION()'))return [[{version:'8.4.13',uuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c',port:33386,bindAddress:state.ddl.length===wrongAfter?'0.0.0.0':'127.0.0.1',db:M.TARGET.database,account:'cosmetic_phase4_migrator@127.0.0.1',activeRole:'NONE',mode:'STRICT_TRANS_TABLES',fk:1,partialRevokes:0,logBin:1,trustCreators:binaryBlocked?0:1}]];
  if(sql==='SHOW GRANTS')return [[{g:'GRANT USAGE ON *.* TO `cosmetic_phase4_migrator`@`127.0.0.1`'},{g:'GRANT SELECT, CREATE, REFERENCES, ALTER, CREATE VIEW, SHOW VIEW, TRIGGER ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_migrator`@`127.0.0.1`'}]];
  if(sql.startsWith('SELECT TABLE_NAME FROM'))return [existing?[{TABLE_NAME:'commerce_order_terms'}]:[]];
  if(sql.startsWith('SELECT TRIGGER_NAME FROM information_schema.TRIGGERS'))return [[]];
  if(sql.startsWith('SELECT (SELECT COUNT(*)')){const after=state.ddl.length===10;return [[{tables_count:after?54:48,views_count:after?1:0,triggers_count:after?9:7,pk:after?54:48,fk:after?82:68,checks_count:after?57:48,enforced:after?57:48}]];}
  if(sql.startsWith('SELECT COUNT(*) AS n FROM points_lots'))return [[{n:0}]];
  if(/^(CREATE|ALTER)\b/.test(sql)){const n=state.ddl.length+1;if(n===failAt)throw Object.assign(Error('Synthetic server error'),{code:'ER_CANT_CREATE_TABLE'});state.ddl.push(sql);if(n===lostAt)throw Object.assign(Error('Synthetic connection loss'),{code:'PROTOCOL_CONNECTION_LOST'});state.warn=n===warnAt;return [{warningStatus:state.warn?1:0}];}
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[...['UPDATE','DELETE'].map(event=>({TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:S.AUDIT_BODY}))]];
  if(sql.startsWith('SELECT SECURITY_TYPE'))return [[{SECURITY_TYPE:'DEFINER',IS_UPDATABLE:'NO',DEFINER:'cosmetic_phase4_migrator@127.0.0.1'}]];
  throw Error('Unexpected SQL: '+sql);
 }};return {state,c,emit:event=>state.events.push(event)};
}
test('pinned original scripts split into 8 + 1 + 1 statements, retaining complete trigger bodies',()=>{
 const files=M.plan();assert.deepEqual(files.map(f=>f.statements.length),[8,1,1]);
 assert.match(files[0].statements[6],/^CREATE TRIGGER commerce_audit_no_update/);assert.match(files[0].statements[6],/SIGNAL SQLSTATE '45000'.*; END$/);assert.doesNotMatch(files.flatMap(f=>f.statements).join('\n'),/DELIMITER/);
 assert.throws(()=>M.split('SELECT 1'),{code:'SQL_PARSE'});
});
test('success executes only the ten reviewed DDLs in order, without DML, transactions or cleanup',async()=>{
 const f=fake(),files=M.plan();const result=await M.apply(f.c,files,f.emit);
 assert.deepEqual(f.state.ddl,files.flatMap(x=>x.statements));assert.equal(result.acknowledged.length,10);assert.equal(f.state.events.filter(e=>e.status==='FILE_ACK').length,3);assert.equal(f.state.events.at(-1).status,'DDL_APPLIED_PENDING_FULL_METADATA_REVIEW');
 assert.ok(f.state.calls.filter(s=>s.startsWith('SELECT VERSION()')).length===11);
 assert.ok(!f.state.calls.some(s=>/^(INSERT|UPDATE|DELETE|DROP|TRUNCATE|SET|BEGIN|START TRANSACTION|COMMIT|ROLLBACK|GRANT|REVOKE)\b/.test(s)));
});
test('server error in 025 immediately stops without running 026/027, retry or cleanup',async()=>{
 const f=fake({failAt:7});await assert.rejects(M.apply(f.c,M.plan(),f.emit),{code:'ER_CANT_CREATE_TABLE'});assert.equal(f.state.ddl.length,6);assert.equal(f.state.events.at(-1).ddlOutcome,'SERVER_ERROR');assert.equal(f.state.events.at(-1).acknowledged.length,6);assert.ok(!f.state.ddl.some(s=>s.startsWith('ALTER')));
});
test('warning stops immediately despite DDL ACK and preserves earlier effects',async()=>{
 const f=fake({warnAt:1});await assert.rejects(M.apply(f.c,M.plan(),f.emit),{code:'MYSQL_WARNING'});assert.equal(f.state.ddl.length,1);assert.equal(f.state.events.at(-1).ddlOutcome,'ACK_WITH_WARNING');assert.equal(f.state.events.at(-1).acknowledged.length,1);assert.equal(f.state.events.at(-1).retryAllowed,false);
});
test('lost DDL ACK is UNKNOWN and never retries, rolls back or attempts cleanup',async()=>{
 const f=fake({lostAt:2});await assert.rejects(M.apply(f.c,M.plan(),f.emit),{code:'PROTOCOL_CONNECTION_LOST'});assert.equal(f.state.ddl.length,2);assert.equal(f.state.events.at(-1).ddlOutcome,'UNKNOWN');assert.equal(f.state.events.at(-1).acknowledged.length,1);assert.equal(f.state.events.at(-1).cleanup,false);
});
test('object collision and predictable binary log/1419 restriction stop before any DDL',async()=>{
 for(const options of [{existing:true},{binaryBlocked:true}]){const f=fake(options);await assert.rejects(M.apply(f.c,M.plan(),f.emit));assert.equal(f.state.ddl.length,0);}
});
test('identity is verified again before each statement; changed target stops before next DDL',async()=>{
 const f=fake({wrongAfter:1});await assert.rejects(M.apply(f.c,M.plan(),f.emit),{code:'MIGRATION_IDENTITY_MISMATCH'});assert.equal(f.state.ddl.length,1);
});
test('non-interactive apply and preflight stop at the hidden password gate before creating a MySQL connection',()=>{
 for(const mode of ['--apply','--preflight']){const r=require('node:child_process').spawnSync(process.execPath,[require.resolve('./apply-migrations.cjs'),mode],{stdio:['pipe','pipe','pipe'],encoding:'utf8',timeout:5000,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}});
 assert.ifError(r.error);assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(JSON.parse(r.stderr).code,'LOCAL_TTY_REQUIRED');}
});
test('read-only preflight avoids deprecated SELECT @@ access without skipping the binary log check',async()=>{
 const f=fake();await M.preflight(f.c);assert.equal(f.state.ddl.length,0);assert.ok(!f.state.calls.some(sql=>sql.includes('@@GLOBAL.log_bin_trust_function_creators')));assert.ok(f.state.calls.some(sql=>sql.startsWith('SHOW GLOBAL VARIABLES')));
});
test('warning 1287 from the replacement read still stops, retains its message and executes no DDL',async()=>{
 const f=fake({variableWarning:true});await assert.rejects(M.apply(f.c,M.plan(),f.emit),{code:'MYSQL_WARNING',check:'binary_log_permission'});assert.equal(f.state.ddl.length,0);assert.equal(f.state.events.at(-1).warnings[0].message,'Synthetic deprecation warning');assert.equal(f.state.events.at(-1).retryAllowed,false);
});
