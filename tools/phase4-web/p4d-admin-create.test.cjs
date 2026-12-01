'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Admin=require('./p4d-admin-create.cjs'),App=require('./p4d-app-readonly.cjs');
const recipient=' TO `cosmetic_p4d_provisioner`@`127.0.0.1`';
const global='GRANT CREATE USER ON *.*'+recipient;
const secret='synthetic-password-for-offline-tests';
test('plan confines grantable object privileges and discloses global account administration',()=>{
 const plan=Admin.plan();assert.equal(plan.databaseConnected,false);assert.equal(plan.websiteStarted,false);
 assert.equal(plan.globalPrivilege,'CREATE USER');assert.equal(plan.persistent,true);assert.equal(plan.scopedGrantableObjects,App.OBJECTS.length);
 assert.ok(plan.grants.every(sql=>sql.endsWith(recipient+' WITH GRANT OPTION')&&!sql.includes('*')));
 assert.doesNotMatch(plan.grants.join('\n'),/\b(?:UPDATE|DELETE|ALTER|DROP)\b/);
});
test('root bootstrap checks local instance and rejects logging or proxy identities',async()=>{
 const base={version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,db:App.TARGET.schema,account:'root@localhost',activeRole:'NONE',partialRevokes:0,generalLog:0,slowLog:0,binlog:0};
 const c=identity=>({query:async()=>[[{...base,...identity}]]});
 await Admin.inspectRoot(c({}));
 for(const identity of [{uuid:'wrong'},{host:'0.0.0.0'},{db:'other'},{account:'root@%'},{account:'user@localhost'},{activeRole:'admin'},{partialRevokes:1}])
  await assert.rejects(Admin.inspectRoot(c(identity)),{code:'P4D_ADMIN_ROOT_IDENTITY_MISMATCH'});
 for(const identity of [{generalLog:1},{slowLog:1},{binlog:1},{binlog:null}])
  await assert.rejects(Admin.inspectRoot(c(identity)),{code:'P4D_ACCOUNT_LOGGING_ENABLED'});
});
test('exact administrator grants require global CREATE USER and only the approved grantable objects',()=>{
 const good=[global,...Admin.plan().grants];Admin.exactGrants(good.map(grant=>({grant})));
 for(const grants of [good.slice(1),good.slice(0,-1),[...good,'GRANT SUPER ON *.*'+recipient],
  good.map(sql=>sql.replace('`cosmetic_p4d_provisioner`','`other`')),
  [good[0],good[1].replace(' WITH GRANT OPTION',''),...good.slice(2)]]){
  assert.throws(()=>Admin.exactGrants(grants.map(grant=>({grant}))),{code:'P4D_ADMIN_GRANTS_MISMATCH'});
 }
});
test('provisioning uses parameterized password and stops on a failed grant without retry',async()=>{
 let n=0;const calls=[],records=[];
 const c={async query(sql,params=[]){
  if(sql==='SHOW WARNINGS')return [[]];
  calls.push({sql,params});n++;if(n===3)throw Object.assign(Error(secret),{code:'ER_MOCK'});return [[]];
 }};
 await assert.rejects(Admin.provision(c,{password:secret,record:{write:r=>records.push(r)}}),{code:'P4D_ACCOUNT_STATEMENT_UNCONFIRMED',step:3,outcome:'unknown',retryAllowed:false});
 assert.equal(calls.length,3);assert.equal(calls[0].sql,'CREATE USER `cosmetic_p4d_provisioner`@`127.0.0.1` IDENTIFIED BY ?');
 assert.deepEqual(calls[0].params,[secret]);assert.equal(calls[1].sql,global);
 assert.equal(records.at(-1).status,'STATEMENT_STARTED');assert.ok(!JSON.stringify(records).includes(secret));
});
test('CLI only plans without credentials and rejects piped credentials',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-admin-create.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--run','--confirm-exclusive-local-admin'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_ADMIN_TTY_REQUIRED');
});
