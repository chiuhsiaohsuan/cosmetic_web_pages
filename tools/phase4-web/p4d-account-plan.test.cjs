'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Account=require('./p4d-account-plan.cjs'),App=require('./p4d-app-readonly.cjs');
const Grants=require('../../backend/test/points-innodb-checks.cjs');
test('account preview exactly matches the isolated foundation grant profile',()=>{
 const plan=Account.plan(),recipient=' TO `cosmetic_p4d_app`@`127.0.0.1`';
 assert.equal(plan.databaseConnected,false);assert.equal(plan.databaseWrites,false);assert.equal(plan.websiteStarted,false);
 assert.equal(plan.grants.length,App.TABLES.length+1);
 assert.deepEqual(Grants.compareGrants(['GRANT USAGE ON *.*'+recipient,...plan.grants.map(g=>g.sql)],App.expectedGrants('foundation'),App.TARGET.schema),[]);
 for(const grant of plan.grants){
  assert.ok(App.OBJECTS.includes(grant.object));assert.ok(grant.sql.endsWith(recipient));
  assert.doesNotMatch(grant.privileges,/\b(?:UPDATE|DELETE|CREATE|GRANT)\b/);
 }
});
test('preview CLI never accepts execution flags',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-account-plan.cjs');
 const preview=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(preview.status,0);assert.equal(JSON.parse(preview.stdout).databaseConnected,false);
 const execute=spawnSync(process.execPath,[file,'--run'],{encoding:'utf8'});assert.equal(execute.status,1);assert.deepEqual(JSON.parse(execute.stderr),{status:'STOPPED',code:'P4D_ACCOUNT_PLAN_ONLY'});
});
