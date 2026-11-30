'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const M=require('./points-mall-preflight.cjs'),L=require('../../backend/services/local-commerce-target');
const columns=[['orders','id','int'],['points_redemption_orders','order_id','int'],['users','id','int'],['points_transactions','id','bigint unsigned'],['points_lots','id','bigint unsigned']].map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE:'NO',COLUMN_KEY:'PRI'}));
test('type resolution preserves signedness and rejects unsupported/missing/unindexed endpoint metadata',()=>{
 assert.deepEqual(M.types(columns),{ORDER_ID_TYPE:'int',USER_ID_TYPE:'int',POINTS_TXN_ID_TYPE:'bigint unsigned',POINTS_LOT_ID_TYPE:'bigint unsigned'});
 for(const mutate of [x=>x.pop(),x=>x.push({...x[0]}),x=>x[0].IS_NULLABLE='YES',x=>x[0].COLUMN_KEY='',x=>x[0].COLUMN_TYPE='int); DROP TABLE users',x=>x[1].COLUMN_TYPE='int unsigned']){const copy=structuredClone(columns);mutate(copy);assert.throws(()=>M.types(copy));}
});
test('local artifact qualifies only intended tables, resolves types and retains execution stop guard',()=>{
 const source=fs.readFileSync(path.resolve(__dirname,'../../backend/migrations/032_points_mall_shipping.proposed.sql'),'utf8'),sql=M.render(source,columns);
 assert.doesNotMatch(sql,/\{\{/);assert.match(sql,/SIGNAL SQLSTATE '45000'/);assert.equal((sql.match(/CREATE TABLE cosmetic_e2e_phase4_20261108\./g)||[]).length,4);assert.equal((sql.match(/REFERENCES cosmetic_e2e_phase4_20261108\./g)||[]).length,10);
 assert.throws(()=>M.render(source.replace("SIGNAL SQLSTATE '45000'",'REMOVED'),columns));
});
function fake({objects=false,wrong=false}={}){const calls=[];return {calls,async query(input){const sql=typeof input==='string'?input:input.sql;calls.push(sql);
 if(sql==='SHOW WARNINGS')return [[]];
 if(sql.startsWith('SELECT @@server_uuid'))return [[{uuid:wrong?'wrong':L.TARGET.uuid,port:33386,bindAddress:'127.0.0.1',db:L.TARGET.database,account:L.TARGET.user+'@127.0.0.1',role:'NONE',fk:1,mode:'STRICT_TRANS_TABLES',version:'8.4.13'}]];
 if(sql==='SHOW GRANTS')return [[{g:'GRANT USAGE ON *.* TO `cosmetic_phase4_app`@`127.0.0.1`'},{g:'GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_app`@`127.0.0.1`'}]];
 if(sql==='SET SESSION TRANSACTION READ ONLY')return [[]];
 if(sql.includes('transaction_read_only'))return [[{readOnly:1}]];
 if(sql.startsWith('SELECT TABLE_NAME FROM information_schema.TABLES'))return [objects?[{TABLE_NAME:'points_mall_fulfillment'}]:[]];
 if(sql.startsWith('SELECT (SELECT COUNT(*)'))return [[{tables_count:59,fk:91,checks_count:66,enforced:66}]];
 if(sql.startsWith('SELECT TABLE_NAME,COLUMN_NAME'))return [columns];
 if(sql.startsWith('SELECT COLUMN_NAME,COLUMN_TYPE'))return [[...['receiver_county','receiver_district','receiver_postal_code','receiver_address_detail','receiver_address_data_version'].map(COLUMN_NAME=>({COLUMN_NAME,IS_NULLABLE:'YES'}))]];
 throw Error('Unexpected SQL');
 }};}
test('preflight reads only metadata after checking target and setting session read-only',async()=>{const f=fake(),r=await M.inspect(f);assert.equal(r.ddlExecuted,false);assert.equal(r.businessWrites,false);assert.ok(f.calls.every(s=>/^(SELECT|SHOW)\b/.test(s)||s==='SET SESSION TRANSACTION READ ONLY'));});
test('wrong identity or existing 032 objects stops without any business SQL',async()=>{for(const options of [{wrong:true},{objects:true}])await assert.rejects(M.inspect(fake(options)));});
test('non-interactive terminal cannot reach credentialed MySQL connection',()=>{const r=require('node:child_process').spawnSync(process.execPath,[__filename.replace('.test.cjs','.cjs'),'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',timeout:5000,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}});assert.ifError(r.error);assert.equal(r.status,1);assert.equal(JSON.parse(r.stderr).code,'LOCAL_TTY_REQUIRED');});
