'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),S=require('../services/points-mall-schema');
const C=require('../services/data/points-mall-schema-032.json');
function metadata(){const d=structuredClone(C);d.tables=S.TABLES.map(TABLE_NAME=>({TABLE_NAME,TABLE_TYPE:'BASE TABLE',ENGINE:'InnoDB',TABLE_COLLATION:'utf8mb4_0900_ai_ci'}));d.foreignKeys.forEach(r=>r.REFERENCED_TABLE_SCHEMA='synthetic');d.checks.forEach(r=>r.CHECK_CLAUSE=r.CHECK_CLAUSE.replace(/\\'/g,"'"));return d;}
test('reviewed complete 032 metadata validates independently of row ordering',()=>{const d=metadata();assert.equal(S.validate(d,'synthetic'),true);for(const key of ['columns','indexes','foreignKeys','checks'])d[key].reverse();assert.equal(S.validate(d,'synthetic'),true);});
test('observed escaped MySQL introducer literals match only the same reviewed CHECK conditions',()=>{
 const d=metadata();d.checks=structuredClone(C.checks);assert.equal(S.validate(d,'synthetic'),true);
 const wrongFee=structuredClone(d);wrongFee.checks.find(r=>r.CONSTRAINT_NAME==='chk_points_mall_delivery_fee').CHECK_CLAUSE=wrongFee.checks.find(r=>r.CONSTRAINT_NAME==='chk_points_mall_delivery_fee').CHECK_CLAUSE.replace('125','0');assert.throws(()=>S.validate(wrongFee,'synthetic'));
 const unknown=structuredClone(d);unknown.checks.find(r=>r.CONSTRAINT_NAME==='chk_points_mall_delivery_fee').CHECK_CLAUSE=unknown.checks.find(r=>r.CONSTRAINT_NAME==='chk_points_mall_delivery_fee').CHECK_CLAUSE.replace('pelican','unknown_carrier');assert.throws(()=>S.validate(unknown,'synthetic'));
 const weakened=structuredClone(d);weakened.checks[0].CHECK_CLAUSE+=' OR 1=1';assert.throws(()=>S.validate(weakened,'synthetic'));
});
test('same object counts cannot conceal changed types, defaults, collation, nullability or engine',()=>{
 for(const mutate of [d=>d.columns[0].COLUMN_TYPE='int unsigned',d=>d.columns[0].IS_NULLABLE='YES',d=>d.columns[0].COLUMN_DEFAULT='0',d=>d.columns[0].EXTRA='VIRTUAL GENERATED',d=>d.tables[0].ENGINE='MyISAM',d=>d.tables[0].TABLE_COLLATION='utf8mb4_bin']){const d=metadata();mutate(d);assert.throws(()=>S.validate(d,'synthetic'),{code:'POINTS_MYSQL_SCHEMA_NOT_VERIFIED'});}
});
test('FK source, target, order and actions must match without cross-schema references',()=>{
 for(const mutate of [r=>r.COLUMN_NAME='other',r=>r.REFERENCED_TABLE_NAME='users',r=>r.REFERENCED_COLUMN_NAME='other',r=>r.REFERENCED_TABLE_SCHEMA='production',r=>r.DELETE_RULE='CASCADE',r=>r.ORDINAL_POSITION='9']){const d=metadata();mutate(d.foreignKeys[0]);assert.throws(()=>S.validate(d,'synthetic'));}
});
test('unique and composite index definitions, sequence and visibility are checked',()=>{
 for(const mutate of [d=>d.indexes[0].COLUMN_NAME='other',d=>d.indexes[0].NON_UNIQUE='0',d=>d.indexes[0].IS_VISIBLE='NO',d=>d.indexes[0].SEQ_IN_INDEX='2',d=>d.indexes.pop()]){const d=metadata();mutate(d);assert.throws(()=>S.validate(d,'synthetic'));}
});
test('CHECK expression logic and NULL conditions cannot be weakened or disabled',()=>{
 for(const mutate of [r=>r.ENFORCED='NO',r=>r.CHECK_CLAUSE+=' OR 1=1',r=>r.CHECK_CLAUSE=r.CHECK_CLAUSE.replace('is null','is not null'),r=>r.TABLE_NAME='other']){const d=metadata();mutate(d.checks[0]);assert.throws(()=>S.validate(d,'synthetic'));}
 const d=metadata();d.checks[2].CHECK_CLAUSE=d.checks[2].CHECK_CLAUSE.replace('125','0');assert.throws(()=>S.validate(d,'synthetic'));
});
test('unexpected CHECK syntax and incomplete metadata fail closed',()=>{assert.throws(()=>S.clause('1=1; DROP TABLE users'));const d=metadata();d.columns.pop();assert.throws(()=>S.validate(d,'synthetic'));});
test('diagnostics name the exact schema group and preserve strict rejection',()=>{
 const d=metadata();d.columns[0].COLUMN_TYPE='int unsigned';
 assert.throws(()=>S.validate(d,'synthetic'),e=>{assert.equal(e.schemaStage,'columns_definition');assert.ok(e.differences.some(x=>x.unexpectedActual?.COLUMN_TYPE==='int unsigned'));return e.code==='POINTS_MYSQL_SCHEMA_NOT_VERIFIED';});
 const check=metadata();check.checks[0].CHECK_CLAUSE+=' OR 1=1';assert.throws(()=>S.validate(check,'synthetic'),e=>e.schemaStage==='check_definition'&&e.differences[0].constraint==='chk_points_mall_cancel_lot');
});
test('schema review CLI defaults to no connection and refuses non-interactive credentials',()=>{
 const script=require('node:path').resolve(__dirname,'../../tools/phase4-web/check-points-mall.cjs'),spawn=require('node:child_process').spawnSync;
 const options={encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:5000,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}};
 const plan=spawn(process.execPath,[script,'--plan'],options);assert.ifError(plan.error);assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const check=spawn(process.execPath,[script,'--check'],options);assert.ifError(check.error);assert.equal(check.status,1);assert.equal(JSON.parse(check.stderr).code,'LOCAL_TTY_REQUIRED');
});
