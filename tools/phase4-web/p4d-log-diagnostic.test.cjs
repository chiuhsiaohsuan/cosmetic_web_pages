'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Diagnostic=require('./p4d-log-diagnostic.cjs'),Ready=require('./p4d-readiness.cjs');
function fake({identity={},rows}={}){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT VERSION()'))return [[{version:Ready.TARGET.version,uuid:Ready.TARGET.serverUuid,port:Ready.TARGET.port,host:Ready.TARGET.host,db:Ready.TARGET.schema,account:Ready.TARGET.account,activeRole:'NONE',readOnly:1,...identity}]];
  if(sql.startsWith('SHOW GLOBAL VARIABLES'))return [rows||[
   {Variable_name:'general_log',Value:'OFF'},{Variable_name:'slow_query_log',Value:'OFF'},
   {Variable_name:'log_bin',Value:'ON'},{Variable_name:'log_raw',Value:'OFF'},
   {Variable_name:'log_slow_admin_statements',Value:'OFF'},
  ]];
  if(sql==='SHOW PLUGINS')return [[{Name:'audit_log',Status:'ACTIVE',Type:'AUDIT'},{Name:'InnoDB',Status:'ACTIVE',Type:'STORAGE ENGINE'}]];
  throw Error('unexpected query');
 }};
}
test('reports individual log settings without accessing account or application data',async()=>{
 const c=fake(),r=await Diagnostic.inspect(c);
 assert.deepEqual(r,{status:'P4D_LOG_SETTINGS_READ',general_log:false,slow_query_log:false,log_bin:true,log_raw:false,log_slow_admin_statements:false,relevantPlugins:[{name:'audit_log',status:'ACTIVE',type:'AUDIT'}],componentCoverage:'not_checked',databaseWrites:false,websiteStarted:false});
 assert.equal(c.calls.length,3);assert.ok(c.calls.every(sql=>/^(SELECT|SHOW) /i.test(sql)));
});
test('rejects wrong identity, non-read-only session and missing or invalid settings',async()=>{
 for(const identity of [{db:'other'},{account:'root@localhost'},{uuid:'wrong'},{readOnly:0}])
  await assert.rejects(Diagnostic.inspect(fake({identity})),{code:'P4D_LOG_IDENTITY_MISMATCH'});
 await assert.rejects(Diagnostic.inspect(fake({rows:[]})),{code:'P4D_LOG_VARIABLE_UNAVAILABLE'});
});
test('CLI stays offline by default and rejects piped passwords',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-log-diagnostic.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const child=spawnSync(process.execPath,[file,'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'P4D_LOG_TTY_REQUIRED');
});
