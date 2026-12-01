'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Plan=require('./p4d-existing-app-plan.cjs'),App=require('./p4d-app-readonly.cjs');
const Grants=require('../../backend/test/points-innodb-checks.cjs');
test('previews only the existing account foundation grants without account or old-schema changes',()=>{
 const plan=Plan.plan(),recipient=' TO `cosmetic_phase4_app`@`127.0.0.1`';
 assert.equal(plan.createsAccount,false);assert.equal(plan.databaseConnected,false);assert.equal(plan.retainsOldSchemaDml,true);
 assert.equal(plan.grants.length,App.TABLES.length+1);
 assert.deepEqual(Grants.compareGrants(['GRANT USAGE ON *.*'+recipient,...plan.grants.map(g=>g.sql)],App.expectedGrants('foundation'),App.TARGET.schema),[]);
 for(const grant of plan.grants){
  assert.ok(App.OBJECTS.includes(grant.object));assert.ok(grant.sql.endsWith(recipient));
  assert.doesNotMatch(grant.privileges,/\b(?:UPDATE|DELETE|CREATE|GRANT)\b/);
 }
});
test('preview rejects execution flags',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-existing-app-plan.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const execute=spawnSync(process.execPath,[file,'--run'],{encoding:'utf8'});assert.equal(execute.status,1);assert.deepEqual(JSON.parse(execute.stderr),{status:'STOPPED',code:'P4D_EXISTING_APP_PLAN_ONLY'});
});
