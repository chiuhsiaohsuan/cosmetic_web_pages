'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Check=require('./p4d-existing-app-check.cjs'),Ready=require('./p4d-readiness.cjs');
const App=require('./p4d-app-readonly.cjs');
const usage='GRANT USAGE ON *.* TO `cosmetic_phase4_app`@`127.0.0.1`';
const old='GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_app`@`127.0.0.1`';
function fake({identity={},grants=[usage,old],databases=['information_schema','cosmetic_e2e_phase4_20261108']}={}){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{version:Ready.TARGET.version,uuid:Ready.TARGET.serverUuid,port:Ready.TARGET.port,host:Ready.TARGET.host,account:'cosmetic_phase4_app@127.0.0.1',activeRole:'NONE',readOnly:1,partialRevokes:0,...identity}]];
  if(sql==='SHOW GRANTS')return [grants.map(g=>({grant:g}))];
  if(sql==='SHOW DATABASES')return [databases.map(Database=>({Database}))];
  throw Error('unexpected query');
 }};
}
test('reports exact existing old-only scope without exposing other database names',async()=>{
 const c=fake(),r=await Check.inspect(c);
 assert.deepEqual(r,{status:'P4D_EXISTING_APP_GRANTS_INSPECTED',account:'cosmetic_phase4_app@127.0.0.1',oldSchemaOnlyExpectedDml:true,newSchemaVisible:false,otherSchemasVisible:false,exactNewFoundationProfile:false,grantRows:2,activeRole:'NONE',databaseWrites:false,websiteStarted:false});
 assert.equal(c.calls.length,3);assert.ok(c.calls.every(sql=>/^(SELECT|SHOW) /i.test(sql)));
});
test('does not classify wildcard, extra privileges or role grants as old-only',async()=>{
 for(const grants of [[usage,old.replace(/\\_/g,'_')],[usage,old.replace('DELETE','DROP')],[usage,old,'GRANT `role` TO `cosmetic_phase4_app`@`127.0.0.1`']])
  assert.equal((await Check.inspect(fake({grants}))).oldSchemaOnlyExpectedDml,false);
 assert.equal((await Check.inspect(fake({databases:[Ready.TARGET.schema]}))).newSchemaVisible,true);
 assert.equal((await Check.inspect(fake({databases:['unexpected']}))).otherSchemasVisible,true);
});
test('new foundation profile requires the exact grants and no old-schema access',async()=>{
 const recipient=' TO `cosmetic_phase4_app`@`127.0.0.1`';
 const grants=[usage,...Object.entries(App.expectedGrants('foundation')).map(([name,spec])=>'GRANT '+spec+' ON `'+Ready.TARGET.schema+'`.`'+name+'`'+recipient)];
 assert.equal((await Check.inspect(fake({grants}))).exactNewFoundationProfile,true);
 assert.equal((await Check.inspect(fake({grants:[...grants,old]}))).exactNewFoundationProfile,false);
});
test('rejects wrong instance, wrong account or active role before reading grants',async()=>{
 for(const identity of [{uuid:'wrong'},{port:3306},{account:'root@localhost'},{activeRole:'role'},{readOnly:0}]){
  const c=fake({identity});await assert.rejects(Check.inspect(c),{code:'P4D_EXISTING_APP_IDENTITY_MISMATCH'});assert.equal(c.calls.length,1);
 }
});
test('CLI is offline by default and rejects noninteractive password input',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-existing-app-check.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_EXISTING_APP_TTY_REQUIRED');
});
