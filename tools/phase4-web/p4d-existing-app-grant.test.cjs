'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Reuse=require('./p4d-existing-app-grant.cjs'),Plan=require('./p4d-existing-app-plan.cjs'),Ready=require('./p4d-readiness.cjs');
const recipient=' TO `cosmetic_phase4_app`@`127.0.0.1`';
const usage='GRANT USAGE ON *.*'+recipient;
const old='GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.*'+recipient;
const rows=xs=>xs.map(g=>({grant:g}));
const expected=()=>[usage,old,...Plan.plan().grants.map(g=>g.sql)];
test('requires exactly old privileges plus all new foundation grants',()=>{
 assert.equal(Reuse.combinedGrants(rows(expected()),0),true);
 assert.equal(Reuse.combinedGrants(rows(expected().slice(0,-1)),0),false);
 assert.equal(Reuse.combinedGrants(rows([...expected(),'GRANT SELECT ON *.*'+recipient]),0),false);
 assert.equal(Reuse.combinedGrants(rows(expected().map(s=>s===old?s.replace(/\\_/g,'_'):s)),0),false);
 assert.equal(Reuse.combinedGrants(rows([...expected().slice(0,-1),expected().at(-1)+' WITH GRANT OPTION']),0),false);
});
test('root must match local identity and have grantable foundation privileges',async()=>{
 function connection(identity={},grantable=true){
  const calls=[];
  return {calls,async query(sql){
   calls.push(sql);
   if(sql.startsWith('SELECT VERSION()'))return [[{version:Ready.TARGET.version,uuid:Ready.TARGET.serverUuid,port:Ready.TARGET.port,host:Ready.TARGET.host,account:'root@localhost',activeRole:'NONE',partialRevokes:0,...identity}]];
   if(sql.includes('information_schema.USER_PRIVILEGES'))return [[{PRIVILEGE_TYPE:'SELECT',IS_GRANTABLE:grantable?'YES':'NO'},{PRIVILEGE_TYPE:'INSERT',IS_GRANTABLE:grantable?'YES':'NO'}]];
   return [[]];
  }};
 }
 assert.equal(await Reuse.inspectRoot(connection()),0);
 const wrong=connection({uuid:'wrong'});await assert.rejects(Reuse.inspectRoot(wrong),{code:'P4D_REUSE_ROOT_IDENTITY_MISMATCH'});assert.equal(wrong.calls.length,1);
 await assert.rejects(Reuse.inspectRoot(connection({},false)),{code:'P4D_ACCOUNT_SELECT_GRANT_REQUIRED'});
});
test('grant stops at first failure without retrying or cleanup',async()=>{
 const calls=[],events=[];
 const c={async query(sql){
  calls.push(sql);
  if(sql.startsWith('SHOW GRANTS'))return [rows([usage,old])];
  if(sql==='SHOW WARNINGS')return [[]];
  if(sql===Plan.plan().grants[1].sql)throw Object.assign(Error('failed'),{code:'ER_TEST'});
  return [{}];
 }};
 await assert.rejects(Reuse.grant(c,{record:{write:e=>events.push(e)},partialRevokes:0}),{code:'P4D_ACCOUNT_STATEMENT_UNCONFIRMED',step:2,outcome:'unknown',retryAllowed:false});
 assert.equal(calls.filter(s=>s.startsWith('GRANT ')).length,2);
 assert.deepEqual(events.map(e=>e.status),['STATEMENT_STARTED','STATEMENT_ACK','STATEMENT_STARTED']);
 assert.ok(calls.every(s=>!/CREATE USER|REVOKE|IDENTIFIED/i.test(s)));
});
test('grants the complete preview only after confirming the old scope',async()=>{
 const calls=[],events=[],c={async query(sql,params){
  calls.push({sql,params});
  if(sql.startsWith('SHOW GRANTS'))return [rows([usage,old])];
  if(sql==='SHOW WARNINGS')return [[]];
  return [{}];
 }};
 const result=await Reuse.grant(c,{record:{write:e=>events.push(e)},partialRevokes:0});
 assert.equal(result.total,65);
 assert.deepEqual(calls.filter(x=>x.sql.startsWith('GRANT ')).map(x=>x.sql),Plan.plan().grants.map(g=>g.sql));
 assert.ok(calls.filter(x=>x.sql.startsWith('GRANT ')).every(x=>x.params.length===0));
 assert.equal(events.at(-1).status,'GRANTS_ACK');
});
test('pre-existing drift prevents every grant',async()=>{
 const calls=[],c={async query(sql){calls.push(sql);return [rows([usage,old,'GRANT SELECT ON *.*'+recipient])];}};
 await assert.rejects(Reuse.grant(c,{record:{write(){}},partialRevokes:0}),{code:'P4D_REUSE_PREEXISTING_GRANTS_CHANGED'});
 assert.equal(calls.length,1);
});
test('CLI is offline by default and rejects noninteractive credentials',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-existing-app-grant.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--run','--confirm-exclusive-local-grants'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_REUSE_TTY_REQUIRED');
});
