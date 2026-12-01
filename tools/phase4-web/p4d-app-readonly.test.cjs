'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const App=require('./p4d-app-readonly.cjs'),Release=require('./release-checks.cjs'),Store=require('../../backend/services/commerce-store');
const recipient=' TO `cosmetic_p4d_app`@`127.0.0.1`';
function fake({identity={},grants,databases,checks,triggers}={}){
 const calls=[];
 const base={version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,db:App.TARGET.schema,account:App.TARGET.account,activeRole:'NONE',fk:1,mode:'STRICT_TRANS_TABLES',readOnly:1};
 const defaultGrants=['GRANT USAGE ON *.*'+recipient,...App.OBJECTS.map(t=>'GRANT SELECT ON `'+App.TARGET.schema+'`.`'+t+'`'+recipient)];
 const defaultTriggers=[['commerce_audit_no_update','UPDATE'],['commerce_audit_no_delete','DELETE']].map(([TRIGGER_NAME,EVENT_MANIPULATION])=>({TRIGGER_NAME,EVENT_MANIPULATION,ACTION_TIMING:'BEFORE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY}));
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{...base,...identity}]];
  if(sql==='SHOW GRANTS')return [(grants||defaultGrants).map(g=>({grant:g}))];
  if(sql==='SELECT @@GLOBAL.partial_revokes AS partialRevokes')return [[{partialRevokes:0}]];
  if(sql==='SHOW DATABASES')return [(databases||['information_schema','performance_schema',App.TARGET.schema]).map(Database=>({Database}))];
  if(sql.startsWith('SELECT CONSTRAINT_NAME'))return [(checks||Release.expectedChecks({booking:true,mall:true}).map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})))];
  if(sql.startsWith('SELECT TRIGGER_NAME'))return [triggers||defaultTriggers];
  throw Error('unexpected query');
 }};
}
test('plan is offline and the read-only app profile verifies identity, grants, checks and audit',async()=>{
 const plan=await App.main([]);assert.equal(plan.databaseConnected,false);assert.equal(plan.databaseWrites,false);
 assert.ok(App.TABLES.includes('commerce_refund_items'));assert.ok(App.TABLES.includes('points_mall_fulfillment'));
 assert.equal(new Set(App.OBJECTS).size,App.OBJECTS.length);
 const c=fake(),r=await App.inspect(c);
 assert.equal(r.status,'P4D_APP_READ_ONLY_VERIFIED');assert.equal(r.checks,75);assert.equal(r.tableSelect,64);
 assert.equal(r.writePrivilegesVerified,false);assert.equal(r.websiteStarted,false);
 assert.ok(c.calls.every(sql=>/^(SELECT|SHOW) /i.test(sql)));
});
test('existing account profile accepts only the approved old and new grants',async()=>{
 const oldRecipient=' TO `cosmetic_phase4_app`@`127.0.0.1`';
 const old='GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.*'+oldRecipient;
 const grants=['GRANT USAGE ON *.*'+oldRecipient,old,...Object.entries(App.expectedGrants('foundation')).map(([name,spec])=>'GRANT '+spec+' ON `'+App.TARGET.schema+'`.`'+name+'`'+oldRecipient)];
 const identity={account:'cosmetic_phase4_app@127.0.0.1'},databases=['information_schema','cosmetic_e2e_phase4_20261108',App.TARGET.schema];
 const result=await App.inspect(fake({identity,grants,databases}),{profile:'existing-readonly'});
 assert.equal(result.account,identity.account);assert.equal(result.writePrivilegesVerified,true);assert.equal(result.databaseWrites,false);
 for(const bad of [grants.slice(0,-1),[...grants,'GRANT DELETE ON `'+App.TARGET.schema+'`.`users`'+oldRecipient],grants.filter(g=>g!==old)])
  await assert.rejects(App.inspect(fake({identity,grants:bad,databases}),{profile:'existing-readonly'}),{code:'P4D_APP_GRANTS_MISMATCH'});
 await assert.rejects(App.inspect(fake({identity,grants,databases:[...databases,'mysql']}),{profile:'existing-readonly'}),{code:'P4D_APP_VISIBLE_DATABASES_MISMATCH'});
 await assert.rejects(App.inspect(fake({identity,grants,databases}),{profile:'foundation'}),{code:'P4D_APP_IDENTITY_MISMATCH'});
});
test('empty existing-app audit view requires an independently checked owner',async()=>{
 const oldRecipient=' TO `cosmetic_phase4_app`@`127.0.0.1`';
 const old='GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.*'+oldRecipient;
 const grants=['GRANT USAGE ON *.*'+oldRecipient,old,...Object.entries(App.expectedGrants('foundation')).map(([name,spec])=>'GRANT '+spec+' ON `'+App.TARGET.schema+'`.`'+name+'`'+oldRecipient)];
 const identity={account:'cosmetic_phase4_app@127.0.0.1'},databases=['information_schema','cosmetic_e2e_phase4_20261108',App.TARGET.schema];
 const options={identity,grants,databases,triggers:[]};
 await assert.rejects(App.inspect(fake(options),{profile:'existing-readonly'}),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
 const owner={async query(sql){
  if(sql.startsWith('SELECT VERSION()'))return [[{version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,db:App.TARGET.schema,account:require('./p4d-readiness.cjs').TARGET.account,activeRole:'NONE',readOnly:1}]];
  if(sql.includes('information_schema.TRIGGERS'))return [['UPDATE','DELETE'].map(EVENT_MANIPULATION=>({TRIGGER_SCHEMA:App.TARGET.schema,TRIGGER_NAME:'commerce_audit_no_'+EVENT_MANIPULATION.toLowerCase(),EVENT_MANIPULATION,ACTION_TIMING:'BEFORE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY,DEFINER:require('./p4d-readiness.cjs').TARGET.account}))];
  if(sql==='SHOW WARNINGS')return [[]];throw Error('unexpected query');
 }};
 assert.equal((await App.inspect(fake(options),{profile:'existing-readonly',auditOwner:owner})).auditMode,'LOCAL_OWNER_REVIEW');
 await assert.rejects(App.inspect(fake({...options,triggers:[{}]}),{profile:'existing-readonly',auditOwner:owner}),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
});
test('real check refuses non-interactive credentials before connecting',()=>{
 const child=require('node:child_process').spawnSync(process.execPath,[require.resolve('./p4d-app-readonly.cjs'),'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env),timeout:5000});
 assert.ifError(child.error);assert.equal(child.status,1);assert.deepEqual(JSON.parse(child.stderr.trim()),{status:'STOPPED',code:'P4D_APP_TTY_REQUIRED'});
});
test('wrong server, schema, account, role or session settings fail before examining grants',async()=>{
 for(const identity of [{uuid:'wrong'},{port:3306},{host:'0.0.0.0'},{db:'other'},{account:'cosmetic_p4d_schema_owner@127.0.0.1'},{activeRole:'admin'},{fk:0},{mode:''},{readOnly:0},{version:'other'}]){
  const c=fake({identity});await assert.rejects(App.inspect(c),{code:'P4D_APP_IDENTITY_MISMATCH'});assert.equal(c.calls.length,1);
 }
});
test('missing, broader, foreign or delegated grants and extra schemas are rejected',async()=>{
 const base=['GRANT USAGE ON *.*'+recipient,...App.OBJECTS.map(t=>'GRANT SELECT ON `'+App.TARGET.schema+'`.`'+t+'`'+recipient)];
 for(const grants of [base.slice(0,-1),[...base,'GRANT UPDATE ON `'+App.TARGET.schema+'`.`users`'+recipient],
  [...base,'GRANT SELECT ON `'+App.TARGET.schema+'`.*'+recipient],[...base,'GRANT SELECT ON `other`.`users`'+recipient],
  [...base,'GRANT SELECT ON *.*'+recipient],[...base,'GRANT SELECT ON `'+App.TARGET.schema+'`.`users`'+recipient+' WITH GRANT OPTION'],
  base.map(s=>s.replace(recipient,' TO `other`@`127.0.0.1`'))]){
  await assert.rejects(App.inspect(fake({grants})),{code:'P4D_APP_GRANTS_MISMATCH'});
 }
 await assert.rejects(App.inspect(fake({databases:[App.TARGET.schema,'mysql']})),{code:'P4D_APP_VISIBLE_DATABASES_MISMATCH'});
});
test('missing checks or invalid audit view contents fail closed',async()=>{
 await assert.rejects(App.inspect(fake({checks:[]})),{code:'P4D_APP_CHECKS_MISMATCH'});
 await assert.rejects(App.inspect(fake({triggers:[]})),{code:'COMMERCE_AUDIT_NOT_PROTECTED'});
});
