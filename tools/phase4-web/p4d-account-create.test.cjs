'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Account=require('./p4d-account-create.cjs'),App=require('./p4d-app-readonly.cjs'),Foundation=require('./p4d-foundation-plan.cjs');
const secret='synthetic-password-for-offline-tests';
const globalPrivileges=()=>[{PRIVILEGE_TYPE:'CREATE USER',IS_GRANTABLE:'NO'},{PRIVILEGE_TYPE:'SELECT',IS_GRANTABLE:'YES'},{PRIVILEGE_TYPE:'INSERT',IS_GRANTABLE:'YES'}];
test('connection failures identify the stage without exposing driver details',async()=>{
 for(const stage of ['owner-connect','admin-connect','app-connect']){
  await assert.rejects(Account.connectStage(stage,async()=>{throw Object.assign(Error(secret),{code:'ER_ACCESS_DENIED_ERROR'});}),e=>{
   assert.equal(e.code,'ER_ACCESS_DENIED_ERROR');assert.equal(e.stage,stage);assert.ok(!e.message.includes(secret));return true;
  });
 }
});
function admin({identity={},global=globalPrivileges(),schema=[],tables=[],columns=[]}={}){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,db:App.TARGET.schema,account:'provisioner@127.0.0.1',activeRole:'NONE',partialRevokes:0,generalLog:0,slowLog:0,binlog:0,...identity}]];
  if(sql.includes('information_schema.USER_PRIVILEGES'))return [global];
  if(sql.includes('information_schema.SCHEMA_PRIVILEGES'))return [schema];
  if(sql.includes('information_schema.TABLE_PRIVILEGES'))return [tables];
  if(sql.includes('information_schema.COLUMN_PRIVILEGES'))return [columns];
  throw Error('unexpected query');
 }};
}
test('administrator is local and non-root, with logging disabled and grantable required privileges',async()=>{
 await Account.inspectAdmin(admin(),'provisioner');
 for(const name of ['root','Root','cosmetic_p4d_schema_owner','cosmetic_p4d_app','a@b',''])assert.throws(()=>Account.adminName(name),{code:'P4D_ACCOUNT_ADMIN_INVALID'});
 for(const identity of [{uuid:'wrong'},{host:'0.0.0.0'},{db:'other'},{account:'provisioner@%'},{activeRole:'admin'},{partialRevokes:1}])
  await assert.rejects(Account.inspectAdmin(admin({identity}),'provisioner'),{code:'P4D_ACCOUNT_ADMIN_IDENTITY_MISMATCH'});
 for(const identity of [{generalLog:1},{slowLog:1},{binlog:1},{generalLog:null}])
  await assert.rejects(Account.inspectAdmin(admin({identity}),'provisioner'),{code:'P4D_ACCOUNT_LOGGING_ENABLED'});
});
test('admin preflight needs CREATE USER and grant option for every SELECT and INSERT column',async()=>{
 const create={PRIVILEGE_TYPE:'CREATE USER',IS_GRANTABLE:'NO'};
 const selected=App.OBJECTS.map(TABLE_NAME=>({TABLE_SCHEMA:App.TARGET.schema,TABLE_NAME,PRIVILEGE_TYPE:'SELECT',IS_GRANTABLE:'YES'}));
 const columns=Object.entries(Foundation.COLUMNS).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_SCHEMA:App.TARGET.schema,TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE:'INSERT',IS_GRANTABLE:'YES'})));
 await Account.inspectAdmin(admin({global:[create],tables:selected,columns}),'provisioner');
 await assert.rejects(Account.inspectAdmin(admin({global:globalPrivileges().slice(1)}),'provisioner'),{code:'P4D_ACCOUNT_CREATE_USER_REQUIRED'});
 await assert.rejects(Account.inspectAdmin(admin({global:[create],tables:selected.slice(1),columns}),'provisioner'),{code:'P4D_ACCOUNT_SELECT_GRANT_REQUIRED'});
 await assert.rejects(Account.inspectAdmin(admin({global:[create],tables:selected,columns:columns.slice(1)}),'provisioner'),{code:'P4D_ACCOUNT_INSERT_GRANT_REQUIRED'});
 await assert.rejects(Account.inspectAdmin(admin({global:[create,...globalPrivileges().slice(1).map(row=>({...row,IS_GRANTABLE:'NO'}))]}),'provisioner'),{code:'P4D_ACCOUNT_SELECT_GRANT_REQUIRED'});
 const escaped=App.TARGET.schema.replace(/_/g,'\\_');
 const scoped=['SELECT','INSERT'].map(PRIVILEGE_TYPE=>({TABLE_SCHEMA:escaped,PRIVILEGE_TYPE,IS_GRANTABLE:'YES'}));
 await Account.inspectAdmin(admin({global:[create],schema:scoped}),'provisioner');
 await assert.rejects(Account.inspectAdmin(admin({global:[create],schema:scoped.map(row=>({...row,TABLE_SCHEMA:App.TARGET.schema}))}),'provisioner'),{code:'P4D_ACCOUNT_SELECT_GRANT_REQUIRED'});
});
function fake({failAt=0,warnAt=0,recordFailAt=0}={}){
 const records=[],calls=[];let count=0;
 const c={async query(sql,args=[]){
  if(sql==='SHOW WARNINGS')return [count===warnAt?[{Code:123}]:[]];
  count++;calls.push({sql,args});assert.equal(records.at(-1)?.status,'STATEMENT_STARTED');assert.equal(records.at(-1)?.step,count);
  if(count===failAt)throw Object.assign(Error('driver failure'),{code:'ER_MOCK'});return [[]];
 }};
 const record={write(value){if(value.status==='STATEMENT_ACK'&&value.step===recordFailAt)throw Error('disk failure');records.push(value);}};
 return {c,record,calls,records};
}
test('one-shot provisioning writes only the intended account and object grants',async()=>{
 const d=fake(),r=await Account.provision(d.c,{password:secret,record:d.record});
 assert.equal(r.total,App.OBJECTS.length+1);assert.equal(d.calls.length,r.total);
 assert.match(d.calls[0].sql,/^CREATE USER `cosmetic_p4d_app`@`127\.0\.0\.1` IDENTIFIED BY \?$/);
 assert.deepEqual(d.calls[0].args,[secret]);
 assert.ok(d.calls.slice(1).every(call=>call.sql.startsWith('GRANT ')&&!call.sql.includes('*')));
 assert.equal(d.records.at(-1).status,'GRANTS_ACK');assert.ok(!JSON.stringify(d.records).includes(secret));
});
test('statement errors, warnings and lost record writes stop without retry',async()=>{
 for(const [fault,code]of [[{failAt:2},'P4D_ACCOUNT_STATEMENT_UNCONFIRMED'],[{warnAt:2},'P4D_ACCOUNT_STATEMENT_UNCONFIRMED'],[{recordFailAt:2},'P4D_ACCOUNT_RECORD_FAILED_AFTER_STATEMENT']]){
  const d=fake(fault);await assert.rejects(Account.provision(d.c,{password:secret,record:d.record}),{code,step:2,outcome:'unknown',retryAllowed:false});
  assert.equal(d.calls.length,2);assert.equal(d.records.at(-1).status,'STATEMENT_STARTED');
 }
});
test('CLI is offline by default and rejects noninteractive credentials',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-account-create.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--run','--confirm-exclusive-local-account'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_ACCOUNT_TTY_REQUIRED');
});
