'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const F=require('./p4d-foundation-plan.cjs'),Earn=require('../../backend/services/points-earn-policy');
const schema=require('../../verification/mysql/phase4-schema-static.json').tables;
const tag='WEB-0123456789abcdef',hash='$2b$10$'+'A'.repeat(53);
test('offline plan lists only the four synthetic foundation rows and exact insert columns',()=>{
 const plan=F.plan();
 assert.deepEqual(plan.fixtureCounts,{admin:1,member:1,beautyDivision:1,activePointsRule:1});
 assert.equal(plan.pointPolicy,Earn.VERSION);assert.equal(plan.databaseConnected,false);assert.equal(plan.databaseWrites,false);
 for(const [table,columns]of Object.entries(F.COLUMNS)){
  const definition=schema.find(t=>t.name===table);assert.ok(definition);
  for(const column of columns)assert.ok(Object.hasOwn(definition.columns,column),`${table}.${column}`);
 }
 assert.equal(JSON.stringify(plan).includes(hash),false);
});
test('parameterized statements use synthetic actors and the approved test points rule',()=>{
 const statements=[...F.users(tag,{admin:hash,member:hash}),...F.foundation(tag,'1')];
 assert.equal(statements.length,4);
 for(const s of statements)assert.equal((s.sql.match(/\?/g)||[]).length,s.params.length);
 assert.deepEqual(statements[0].params.slice(0,2),[tag+'-admin',tag.toLowerCase()+'-admin@example.invalid']);
 assert.equal(statements[0].params[3],'admin');assert.equal(statements[1].params[3],'member');
 assert.deepEqual(statements[2].params,['beauty',tag+'-beauty',1,1,'1']);
 assert.deepEqual(statements[3].params,[tag+'-points','active',1,1,0,'order_completed',8,'1']);
 assert.ok(statements.every(s=>!s.sql.includes(tag)&&!s.sql.includes(hash)));
});
test('invalid tag, unhashed passwords and invalid admin ids cannot produce statements',()=>{
 for(const tagValue of ['', 'WEB-0123456789abcdef-other', 'WEB-0123456789ABCDEF'])assert.throws(()=>F.foundation(tagValue,'1'),{code:'P4D_FOUNDATION_TAG_INVALID'});
 for(const value of ['plaintext', '$2b$04$'+'A'.repeat(53), hash.slice(0,-1)])assert.throws(()=>F.users(tag,{admin:value,member:hash}),{code:'P4D_FOUNDATION_HASH_INVALID'});
 for(const id of ['0','-1','1 OR 1=1','2147483648',1])assert.throws(()=>F.foundation(tag,id),{code:'P4D_FOUNDATION_ADMIN_INVALID'});
});
test('CLI only produces an offline plan and rejects execution flags',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-foundation-plan.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const execute=spawnSync(process.execPath,[file,'--run'],{encoding:'utf8'});assert.equal(execute.status,1);assert.deepEqual(JSON.parse(execute.stderr),{status:'STOPPED',code:'P4D_FOUNDATION_PLAN_ONLY'});
});
