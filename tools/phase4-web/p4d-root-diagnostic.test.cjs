'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Diagnostic=require('./p4d-root-diagnostic.cjs'),App=require('./p4d-app-readonly.cjs');
function fake(change={},components=[]){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql==='SELECT component_urn FROM mysql.component ORDER BY component_urn')return [components];
  return [[{version:App.TARGET.version,uuid:App.TARGET.serverUuid,port:App.TARGET.port,host:App.TARGET.host,account:'root@localhost',activeRole:'NONE',readOnly:1,...change}]];
 }};
}
test('diagnostic verifies only the exact local root identity in a read-only session',async()=>{
 const c=fake(),r=await Diagnostic.inspect(c);
 assert.equal(r.status,'P4D_ROOT_LOGIN_VERIFIED');assert.equal(r.databaseWrites,false);
 assert.equal(c.calls.length,1);assert.match(c.calls[0],/^SELECT /);
 for(const change of [{uuid:'wrong'},{port:3306},{host:'0.0.0.0'},{account:'root@%'},{activeRole:'admin'},{readOnly:0},{version:'other'}])
  await assert.rejects(Diagnostic.inspect(fake(change)),{code:'P4D_ROOT_IDENTITY_MISMATCH'});
});
test('component check requires verified root identity and reads only registered component names',async()=>{
 const c=fake({},[{component_urn:'file://component_validate_password'},{component_urn:'other-private-value'}]);
 assert.deepEqual(await Diagnostic.inspectComponents(c),{status:'P4D_REGISTERED_COMPONENTS_READ',registered:['component_validate_password'],otherCount:1,coverage:'mysql.component only',databaseWrites:false,websiteStarted:false});
 assert.equal(c.calls.length,2);
 const wrong=fake({uuid:'wrong'});await assert.rejects(Diagnostic.inspectComponents(wrong),{code:'P4D_ROOT_IDENTITY_MISMATCH'});assert.equal(wrong.calls.length,1);
 await assert.rejects(Diagnostic.inspectComponents(fake({},[{component_urn:null}])),{code:'P4D_COMPONENT_METADATA_UNAVAILABLE'});
});
test('CLI is offline by default and rejects noninteractive password input',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-root-diagnostic.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_ROOT_DIAGNOSTIC_TTY_REQUIRED');
 const components=spawnSync(process.execPath,[file,'--components'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(components.status,1);assert.equal(JSON.parse(components.stderr).code,'P4D_ROOT_DIAGNOSTIC_TTY_REQUIRED');
});
