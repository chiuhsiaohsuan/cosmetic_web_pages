'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Diagnostic=require('./p4d-audit-diagnostic.cjs'),Ready=require('./p4d-readiness.cjs'),Store=require('../../backend/services/commerce-store');
const triggers=['UPDATE','DELETE'].map(EVENT_MANIPULATION=>({TRIGGER_NAME:'commerce_audit_no_'+EVENT_MANIPULATION.toLowerCase(),EVENT_MANIPULATION,ACTION_TIMING:'BEFORE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:Store.AUDIT_BODY}));
function fake(account,{direct=triggers,view=triggers,identity={}}={}){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{version:Ready.TARGET.version,uuid:Ready.TARGET.serverUuid,port:Ready.TARGET.port,host:Ready.TARGET.host,db:Ready.TARGET.schema,account,activeRole:'NONE',readOnly:1,...identity}]];
  if(sql.includes('FROM information_schema.TRIGGERS'))return [direct];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [view];
  if(sql.includes('FROM information_schema.VIEWS'))return [[{SECURITY_TYPE:'DEFINER',IS_UPDATABLE:'NO',DEFINER:Ready.TARGET.account}]];
  throw Error('unexpected query');
 }};
}
test('compares owner and app audit metadata without exposing definitions or reading app trigger metadata directly',async()=>{
 const owner=fake(Ready.TARGET.account),app=fake('cosmetic_phase4_app@127.0.0.1',{view:[]});
 const result=await Diagnostic.inspect(owner,app);
 assert.equal(result.ownerDirect.rows,2);assert.equal(result.ownerDirect.triggers.every(x=>x.definitionMatches),true);
 assert.equal(result.ownerView.rows,2);assert.equal(result.appView.rows,0);assert.equal(result.viewDefinerIsOwner,true);
 assert.ok(!JSON.stringify(result).includes(Store.AUDIT_BODY));assert.ok(!app.calls.some(sql=>sql.includes('information_schema.TRIGGERS')));
});
test('identity mismatch stops before metadata reads and unexpected body is reported',async()=>{
 const owner=fake(Ready.TARGET.account,{identity:{uuid:'wrong'}}),app=fake('cosmetic_phase4_app@127.0.0.1');
 await assert.rejects(Diagnostic.inspect(owner,app),{code:'P4D_AUDIT_IDENTITY_MISMATCH'});assert.equal(owner.calls.length,1);assert.equal(app.calls.length,0);
 assert.equal(Diagnostic.describe([{...triggers[0],ACTION_STATEMENT:'unexpected'}]).triggers[0].definitionMatches,false);
});
test('CLI is offline by default and rejects noninteractive credentials',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-audit-diagnostic.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const check=spawnSync(process.execPath,[file,'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(check.status,1);assert.equal(JSON.parse(check.stderr).code,'P4D_AUDIT_DIAGNOSTIC_TTY_REQUIRED');
});
