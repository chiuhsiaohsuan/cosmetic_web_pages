'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Run=require('./p4d-foundation-run.cjs'),App=require('./p4d-app-readonly.cjs'),Release=require('./release-checks.cjs'),Store=require('../../backend/services/commerce-store');
const Ready=require('./p4d-readiness.cjs');
const tag='WEB-0123456789abcdef',hash='$2b$10$'+'A'.repeat(53),hashes={admin:hash,member:hash};
function fake(fault={}){
 const calls=[],records=[];let begins=0,commits=0,rollbacks=0,destroys=0,inserts=0;
 const recipient=' TO `'+(fault.reuse?'cosmetic_phase4_app':'cosmetic_p4d_app')+'`@`127.0.0.1`';
 const grants=['GRANT USAGE ON *.*'+recipient,...(fault.reuse?['GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.*'+recipient]:[]),...Object.entries(App.expectedGrants('foundation')).map(([name,spec])=>'GRANT '+spec+' ON `'+App.TARGET.schema+'`.`'+name+'`'+recipient)];
 const triggers=[['commerce_audit_no_update','UPDATE'],['commerce_audit_no_delete','DELETE']].map(([TRIGGER_NAME,EVENT_MANIPULATION])=>({TRIGGER_NAME,EVENT_MANIPULATION,ACTION_TIMING:'BEFORE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY}));
 const c={
  async query(sql){
   calls.push(sql);
   if(sql.startsWith('SELECT VERSION()'))return [[{version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,db:App.TARGET.schema,account:fault.reuse?'cosmetic_phase4_app@127.0.0.1':App.TARGET.account,activeRole:'NONE',fk:1,mode:'STRICT_TRANS_TABLES',readOnly:0}]];
   if(sql==='SHOW GRANTS')return [(fault.grants||grants).map(grant=>({grant}))];
   if(sql==='SELECT @@GLOBAL.partial_revokes AS partialRevokes')return [[{partialRevokes:0}]];
   if(sql==='SHOW DATABASES')return [[{Database:'information_schema'},{Database:App.TARGET.schema},...(fault.reuse?[{Database:'cosmetic_e2e_phase4_20261108'}]:[])]];
   if(sql.startsWith('SELECT CONSTRAINT_NAME'))return [Release.expectedChecks({booking:true,mall:true}).map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'}))];
   if(sql.startsWith('SELECT TRIGGER_NAME'))return [fault.reuse?[]:triggers];
   if(sql.startsWith('SHOW SESSION VARIABLES'))return [fault.checksDisabled?[{Value:'OFF'}]:[]];
   if(sql==='SET SESSION TRANSACTION ISOLATION LEVEL SERIALIZABLE')return [[]];
   if(sql.startsWith('SELECT @@SESSION.transaction_isolation'))return [[{isolationLevel:fault.isolation||'SERIALIZABLE'}]];
   if(sql.startsWith('SELECT COUNT(*)'))return [[{n:sql.includes('`users`')&&fault.nonempty?1:0}]];
   if(sql.startsWith('INSERT INTO')){inserts++;if(fault.insert&&inserts===1)throw Error('insert failure');return [{affectedRows:1,insertId:inserts}];}
   throw Error('unexpected SQL');
  },
  async beginTransaction(){begins++;if(fault.begin)throw Error('lost begin ACK');},
  async commit(){assert.equal(records.at(-1)?.status,'COMMITTING');commits++;if(fault.commit)throw Error('lost commit ACK');},
  async rollback(){rollbacks++;if(fault.rollback)throw Error('lost rollback ACK');},
  destroy(){destroys++;},
 };
 let auditChecks=0;
 const auditOwner={async query(sql){
  if(sql.startsWith('SELECT VERSION()'))return [[{version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,db:App.TARGET.schema,account:Ready.TARGET.account,activeRole:'NONE',readOnly:1}]];
  if(sql.includes('information_schema.TRIGGERS')){auditChecks++;return [fault.auditChanged&&auditChecks>1?[]:triggers.map(r=>({...r,TRIGGER_SCHEMA:App.TARGET.schema,DEFINER:Ready.TARGET.account}))];}
  if(sql==='SHOW WARNINGS')return [[]];throw Error('unexpected audit SQL');
 }};
 const record={write(value){if(value.status===fault.record)throw Error('record write failed');records.push(JSON.parse(JSON.stringify(value)));}};
 return {c,record,auditOwner,calls,records,get auditChecks(){return auditChecks;},get state(){return {begins,commits,rollbacks,destroys,inserts};}};
}
test('one transaction checks every table is empty and records intent before commit',async()=>{
 const d=fake(),r=await Run.execute(d.c,{tag,hashes,record:d.record});
 assert.equal(r.status,'P4D_FOUNDATION_COMMITTED');
 assert.deepEqual(d.state,{begins:1,commits:1,rollbacks:0,destroys:1,inserts:4});
 assert.equal(d.calls.filter(sql=>sql.startsWith('SELECT COUNT(*)')).length,App.TABLES.length);
 assert.deepEqual(d.records.map(r=>r.status),['COMMITTING','ACK']);
 assert.ok(!JSON.stringify(d.records).includes(hash));
});
test('existing account is accepted only with the explicit reuse profile',async()=>{
 const allowed=fake({reuse:true}),result=await Run.execute(allowed.c,{tag,hashes,record:allowed.record,profile:'existing-foundation',auditOwner:allowed.auditOwner});
 assert.equal(result.status,'P4D_FOUNDATION_COMMITTED');assert.equal(allowed.state.inserts,4);assert.equal(allowed.auditChecks,2);
 const rejected=fake({reuse:true});await assert.rejects(Run.execute(rejected.c,{tag,hashes,record:rejected.record}),{code:'P4D_APP_IDENTITY_MISMATCH'});assert.equal(rejected.state.inserts,0);
 const invalid=fake();await assert.rejects(Run.execute(invalid.c,{tag,hashes,record:invalid.record,profile:'readonly'}),{code:'P4D_FOUNDATION_PROFILE_INVALID'});
 const missing=fake({reuse:true});await assert.rejects(Run.execute(missing.c,{tag,hashes,record:missing.record,profile:'existing-foundation'}),{code:'P4D_FOUNDATION_AUDIT_OWNER_REQUIRED'});
 const changed=fake({reuse:true,auditChanged:true});await assert.rejects(Run.execute(changed.c,{tag,hashes,record:changed.record,profile:'existing-foundation',auditOwner:changed.auditOwner}),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});assert.equal(changed.state.rollbacks,1);assert.equal(changed.state.commits,0);
});
test('owner metadata preflight rejects hidden trigger access, schema drift and fixture-table triggers',async()=>{
 const original=Ready.inspect;let verified=0;
 const grant='GRANT SELECT, TRIGGER ON `'+App.TARGET.schema.replace(/_/g,'\\_')+'`.* TO `cosmetic_p4d_schema_owner`@`127.0.0.1`';
 function owner({privilege=true,missing=false,trigger=false,nonempty=false}={}){
  return {async query(sql){
   if(sql==='SHOW GRANTS')return [[{grant:privilege?grant:grant.replace(', TRIGGER','')}]];
   if(sql.startsWith('SELECT TABLE_NAME'))return [[...App.TABLES.slice(missing?1:0).map(TABLE_NAME=>({TABLE_NAME,TABLE_TYPE:'BASE TABLE',ENGINE:'InnoDB'})),{TABLE_NAME:'commerce_audit_trigger_metadata',TABLE_TYPE:'VIEW',ENGINE:null}]];
   if(sql.startsWith('SELECT TRIGGER_NAME'))return [trigger?[{TRIGGER_NAME:'unexpected'}]:[]];
   if(sql.startsWith('SELECT COUNT(*)'))return [[{n:nonempty?1:0}]];
   throw Error('unexpected query');
  }};
 }
 try{
  Ready.inspect=async()=>{verified++;return {status:'P4D_READINESS_SCHEMA_VERIFIED'};};
  await Run.inspectOwner(owner(),{});assert.equal(verified,1);
  for(const [fault,code]of [[{privilege:false},'P4D_FOUNDATION_OWNER_TRIGGER_PRIVILEGE_REQUIRED'],[{missing:true},'P4D_FOUNDATION_OBJECTS_MISMATCH'],[{trigger:true},'P4D_FOUNDATION_UNEXPECTED_TRIGGER']])
   await assert.rejects(Run.inspectOwner(owner(fault),{}),{code});
  await Run.inspectOwner(owner(),{},{requireEmpty:true});
  await assert.rejects(Run.inspectOwner(owner({nonempty:true}),{},{requireEmpty:true}),{code:'P4D_FOUNDATION_DATABASE_NOT_EMPTY'});
 }finally{Ready.inspect=original;}
});
test('unexpected grants, disabled checks or isolation mismatch stop before transaction',async()=>{
 const usage='GRANT USAGE ON *.* TO `cosmetic_p4d_app`@`127.0.0.1`';
 for(const [fault,code]of [[{grants:[usage]},'P4D_APP_GRANTS_MISMATCH'],[{checksDisabled:true},'P4D_FOUNDATION_CHECKS_DISABLED'],[{isolation:'READ-COMMITTED'},'P4D_FOUNDATION_ISOLATION_REQUIRED']]){
  const d=fake(fault);await assert.rejects(Run.execute(d.c,{tag,hashes,record:d.record}),{code});assert.equal(d.state.begins,0);assert.equal(d.state.inserts,0);
 }
});
test('nonempty database or pre-commit record failure rolls back without committing',async()=>{
 for(const fault of [{nonempty:true},{record:'COMMITTING'}]){
  const d=fake(fault);await assert.rejects(Run.execute(d.c,{tag,hashes,record:d.record}));assert.equal(d.state.rollbacks,1);assert.equal(d.state.commits,0);assert.equal(d.state.destroys,1);
 }
});
test('unknown begin, commit and rollback outcomes are never retried',async()=>{
 for(const [fault,code]of [[{begin:true},'P4D_FOUNDATION_BEGIN_UNKNOWN'],[{commit:true},'P4D_FOUNDATION_COMMIT_UNKNOWN'],[{insert:true,rollback:true},'P4D_FOUNDATION_ROLLBACK_UNKNOWN']]){
  const d=fake(fault);await assert.rejects(Run.execute(d.c,{tag,hashes,record:d.record}),{code,outcome:'unknown',retryAllowed:false});
  assert.equal(d.state.commits,Number(!!fault.commit));assert.equal(d.state.rollbacks,Number(!!fault.rollback));assert.equal(d.state.destroys,1);
 }
});
test('record failure after acknowledged commit reports committed, never rollback or retry',async()=>{
 const d=fake({record:'ACK'});
 await assert.rejects(Run.execute(d.c,{tag,hashes,record:d.record}),{code:'P4D_FOUNDATION_REPORT_FAILED_AFTER_COMMIT',outcome:'committed',retryAllowed:false});
 assert.equal(d.state.commits,1);assert.equal(d.state.rollbacks,0);assert.deepEqual(d.records.map(r=>r.status),['COMMITTING']);
});
test('one-shot record persists the latest state and refuses reuse after close',()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p4d-foundation-test-')),file=path.join(dir,'foundation.lock');
 try{
  const record=Run.createRecord(file);
  try{record.write({status:'COMMITTING',tag});record.write({status:'ACK'});}finally{record.close();}
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{status:'ACK'});
  assert.throws(()=>Run.createRecord(file),{code:'EEXIST'});
 }finally{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(dir);}
});
test('CLI stays offline by default and rejects piped credentials',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-foundation-run.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--run','--run-tag',tag,'--confirm-empty-synthetic-exclusive'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_FOUNDATION_TTY_REQUIRED');
});
