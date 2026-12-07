'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { initialize, plan, renderPreview, splitSQL, SQL, DB, tables } = require('../../verification/initialize-member-synthetic.cjs');
const credentials = () => ({ admin: 'synthetic-admin', adminPassword: '', ro: 'r'.repeat(24), app: 'a'.repeat(24), reviewedPreview: renderPreview() });
function mock({ collision = false, identity = false, ddlFailure = false, lostSet = false,
  restoreDisconnect = false, readbackDisconnect = false, restoreMismatch = false, readonlyDrift = false, complete = false } = {}) {
  const sql = [], calls = { connect: 0, destroy: 0, database: null };
  let restoring = false, sro = 1;
  const c = {
    async query(statement, args) {
      if (typeof statement === 'object') { assert.equal(statement.timeout, 10000); statement = statement.sql; }
      sql.push(statement);
      if (statement.startsWith('SELECT VERSION')) return [[{
        version: identity ? '8.0.0' : '8.4.11', uuid: 'ec5a8106-cc6d-11f1-9085-bcfce7f2591c',
        datadir: path.resolve(__dirname, '../../tmp/mysql8-p3/data'), port: 33307, bind_address: '127.0.0.1',
        ro: 1, sro: 1, scheduler: 'OFF', general_log: 0, slow_log: 0,
      }]];
      if (statement.startsWith('SELECT SCHEMA_NAME')) return [collision ? [{}] : []];
      if (statement.startsWith('SELECT User,Host')) return [[]];
      if (statement === SQL.readonly) {
        if (restoring && readbackDisconnect) throw Object.assign(Error('synthetic readback disconnect'), { code: 'PROTOCOL_CONNECTION_LOST' });
        return [[{ ro: readonlyDrift && !restoring ? 0 : 1, sro: restoring && restoreMismatch ? 0 : sro }]];
      }
      if (statement === SQL.disable) { sro = 0; if (lostSet) throw Error('synthetic lost SET acknowledgement'); return [{}]; }
      if (statement === SQL.restore) {
        restoring = true;
        if (restoreDisconnect) throw Object.assign(Error('synthetic restore disconnect'), { code: 'PROTOCOL_CONNECTION_LOST' });
        sro = 1; return [{}];
      }
      if (statement.startsWith('CREATE DATABASE') && ddlFailure) throw Object.assign(Error('sensitive SQL must not escape'), { code: 'ER_TEST_FAILURE' });
      if (complete) {
        if (statement.startsWith('SELECT table_name')) {
          // INFORMATION_SCHEMA source column labels are uppercase unless explicitly
          // aliased. The old mock always returned lowercase and hid this mismatch.
          const engineLabel = /engine AS engine/.test(statement) ? 'engine' : 'ENGINE';
          return [tables.map(name => ({ name, [engineLabel]: 'InnoDB' }))];
        }
        if (statement.startsWith('SELECT COUNT(*) n')) return [[{ n: 0 }]];
        if (/SELECT privilege_type p FROM information_schema\.(user|schema)_privileges/.test(statement)) return [[]];
        if (statement.includes('FROM information_schema.table_privileges')) {
          const user = args[0].split("'")[1];
          return [plan().grants.flatMap(grant => {
            const m = /^GRANT ([A-Z,]+) ON (\w+)\.(\w+) TO '([^']+)'/.exec(grant);
            return m && m[4] === user ? m[1].split(',').map(p => ({ db: m[2], t: m[3], p, g: 'NO' })) : [];
          })];
        }
        if (statement.includes('FROM information_schema.column_privileges')) {
          const user = args[0].split("'")[1];
          return [plan().grants.flatMap(grant => {
            const m = /^GRANT UPDATE \(([^)]+)\) ON (\w+)\.(\w+) TO '([^']+)'/.exec(grant);
            return m && m[4] === user ? m[1].split(',').map(c => ({ db: m[2], t: m[3], c, p: 'UPDATE', g: 'NO' })) : [];
          })];
        }
        if (!statement.startsWith('SELECT')) return [{}];
      }
      throw Error('Unexpected SQL');
    },
    async changeUser({ database }) { calls.database = database; },
    destroy() { calls.destroy++; },
  };
  return { sql, calls, mysql: { async createConnection(options) {
    calls.connect++;
    if (calls.connect === 1) return c;
    return { async query(s) { assert.equal(s, 'SELECT CURRENT_USER() account,CURRENT_ROLE() roles'); return [[{ account: options.user + '@127.0.0.1', roles: 'NONE' }]]; }, destroy() { calls.destroy++; } };
  } } };
}
test('initializer preview preserves the exact member-only script order and grants without broad or LINE sender rights', () => {
  const p = plan();
  assert.equal(p.scripts.length, 8);
  assert.deepEqual(p.scripts.slice(1).map(s => path.basename(s.file).slice(0, 3)), ['001', '003', '004', '005', '006', '007', '008']);
  assert.equal(splitSQL(p.scripts[0].text).length, 6);
  for (const s of p.scripts) assert.ok(splitSQL(s.text).length);
  assert.equal(tables.length, 23);
  for (const grant of p.grants) {
    assert.ok(grant.includes(' ON ' + DB + '.'));
    assert.doesNotMatch(grant, /GRANT OPTION|ALL PRIVILEGES|\*\.\*/);
    if (grant.includes("TO 'mem_app_")) assert.doesNotMatch(grant, /notification_|line_bindings/);
  }
  assert.ok(p.grants.some(s => /UPDATE \(name,phone,email,email_verified_at,password,reset_token,reset_token_expiry,auth_version\)/.test(s)));
});
test('invalid credentials cannot connect or appear in initializer output', async () => {
  let connected = false;
  const result = await initialize({ admin: 'synthetic', adminPassword: 'do-not-print', ro: 'short', app: 'short' }, {
    async createConnection() { connected = true; throw Error('must not connect'); },
  });
  assert.equal(connected, false); assert.equal(result.status, 'FAIL');
  assert.doesNotMatch(JSON.stringify(result), /do-not-print|short/);
});
test('wrong server identity stops before target queries or any SET/DDL', async () => {
  const f = mock({ identity: true }); const result = await initialize(credentials(), f.mysql);
  assert.equal(result.failedStage, 'identity'); assert.equal(f.sql.length, 1);
});
// No local datadir is necessary for these synthetic identity tests.
// Substitute only realpath resolution in the test, never start or connect MySQL.
test('collision, DDL failure, and unknown SET outcomes never retry; readonly restoration is attempted', async () => {
  const original = fs.realpathSync;
  fs.realpathSync = p => String(p).includes('mysql8-p3') ? 'synthetic-datadir' : original(p);
  try {
    for (const [options, expected] of [[{ collision: true }, 'collision'], [{ ddlFailure: true }, 'database'], [{ lostSet: true }, 'super_read_only_off']]) {
      const f = mock(options), result = await initialize(credentials(), f.mysql);
      assert.equal(result.failedStage, expected); assert.equal(result.automaticRetry, false);
      assert.equal(f.sql.filter(s => s.startsWith('CREATE DATABASE')).length, expected === 'database' ? 1 : 0);
      assert.equal(f.sql.filter(s => s === 'SET GLOBAL super_read_only=ON').length, expected === 'collision' ? 0 : 1);
      assert.ok(!f.sql.some(s => /read_only=OFF/.test(s) && !/super_read_only/.test(s)));
      assert.equal(result.partialArtifactsMayExist, expected === 'database');
      assert.doesNotMatch(JSON.stringify(result), /sensitive SQL|synthetic lost/);
    }
  } finally { fs.realpathSync = original; }
});

test('stale reviewed preview rejects all connections before any credential is used', async () => {
  const input = credentials(); input.reviewedPreview += '\n-- changed after review';
  const f = mock(), result = await initialize(input, f.mysql);
  assert.equal(result.failedStage, 'preview_consistency'); assert.equal(f.calls.connect, 0);
});

for (const [name, fault] of [
  ['restore SET acknowledgement lost / connection closed', { restoreDisconnect: true }],
  ['restore readback connection closed', { readbackDisconnect: true }],
  ['restore readback still OFF', { restoreMismatch: true }],
  ['disable SET lost and restore also disconnected', { lostSet: true, restoreDisconnect: true }],
]) test(name + ' reports READ_ONLY_RESTORE_UNVERIFIED without reconnect or DDL replay', async () => {
  const original = fs.realpathSync;
  fs.realpathSync = p => String(p).includes('mysql8-p3') ? 'synthetic-datadir' : original(p);
  try {
    const f = mock({ ddlFailure: true, ...fault }), result = await initialize(credentials(), f.mysql);
    assert.equal(result.status, 'READ_ONLY_RESTORE_UNVERIFIED');
    assert.equal(result.errorClass, 'READ_ONLY_RESTORE_UNVERIFIED');
    assert.equal(result.manualReadOnlyCheckRequired, true); assert.equal(result.readOnlyRestored, false);
    assert.equal(result.previousStatus, 'FAIL'); assert.equal(result.automaticRetry, false);
    assert.equal(f.calls.connect, 1); assert.equal(f.calls.destroy, 1);
    assert.equal(f.sql.filter(s => s === SQL.restore).length, 1);
    assert.ok(f.sql.filter(s => s.startsWith('CREATE DATABASE')).length <= 1);
    assert.ok(!f.sql.some(s => /DROP (?:DATABASE|TABLE)|ROLLBACK|TRUNCATE/.test(s)));
    assert.doesNotMatch(JSON.stringify(result), /synthetic restore|sensitive SQL/);
  } finally { fs.realpathSync = original; }
});

test('read_only drift after disabling super_read_only stops before database creation and never sets read_only OFF', async () => {
  const original = fs.realpathSync;
  fs.realpathSync = p => String(p).includes('mysql8-p3') ? 'synthetic-datadir' : original(p);
  try {
    const f = mock({ readonlyDrift: true }), result = await initialize(credentials(), f.mysql);
    assert.equal(result.status, 'FAIL'); assert.equal(result.readOnlyRestored, true);
    assert.equal(result.partialArtifactsMayExist, false);
    assert.ok(!f.sql.some(s => s.startsWith('CREATE DATABASE') || /^SET GLOBAL read_only/.test(s)));
  } finally { fs.realpathSync = original; }
});

test('successful Mock execution uses exactly previewed DDL and grants, then confirms readonly restoration', async () => {
  const schema = require('../services/line-push-schema');
  const originalCheck = schema.assertLineSchema, original = fs.realpathSync;
  schema.assertLineSchema = async () => {}; // Schema readiness itself has its own test suite.
  fs.realpathSync = p => String(p).includes('mysql8-p3') ? 'synthetic-datadir' : original(p);
  try {
    const f = mock({ complete: true }), result = await initialize(credentials(), f.mysql);
    assert.equal(result.status, 'PASS'); assert.equal(result.readOnlyRestored, true);
    assert.equal(f.calls.database, DB); assert.equal(f.calls.connect, 3); assert.equal(f.calls.destroy, 3);
    const executed = f.sql.filter(s => !s.startsWith('SELECT'));
    const reviewed = splitSQL(renderPreview()).filter(s => !s.startsWith('USE ') && !s.startsWith('SELECT'));
    assert.deepEqual(executed, reviewed);
    assert.deepEqual(f.sql.filter(s => s.startsWith('GRANT ')), plan().grants);
    assert.equal(fs.readFileSync(path.join(__dirname, '../../verification/MEMBER_SYNTHETIC_DDL.preview.sql'), 'utf8'), renderPreview());
    assert.ok(!executed.some(s => /^DROP (?:TABLE|DATABASE)|ROLLBACK|TRUNCATE|SET GLOBAL read_only/.test(s)));
    assert.doesNotMatch(JSON.stringify(result), new RegExp('r'.repeat(24) + '|' + 'a'.repeat(24)));
  } finally { schema.assertLineSchema = originalCheck; fs.realpathSync = original; }
});

test('PowerShell credentials only cross stdin and unverified capture cannot report PASS', () => {
  const ps = fs.readFileSync(path.join(__dirname, '../../verification/initialize-member-synthetic.ps1'), 'utf8');
  assert.match(ps, /Read-Host 'Administrator password' -AsSecureString/);
  assert.match(ps, /StandardInput\.BaseStream\.Write\(\$bytes,0,\$bytes.Length\)/);
  assert.match(ps, /WriteUtf8Input \$child \$payload/);
  assert.match(ps, /READ_ONLY_RESTORE_UNVERIFIED/);
  assert.match(ps, /\$summary\.readOnlyRestored -eq \$true/);
  assert.doesNotMatch(ps, /\$env:|SetEnvironmentVariable|Set-Content|WriteAllText|Start-Transcript/i);
  assert.doesNotMatch(ps.match(/\$start.Arguments=[^\r\n]+/)[0], /password|payload|reviewedPreview/);
});

for (const fault of [{ restoreDisconnect: true }, { readbackDisconnect: true }])
test('completed Mock schema/accounts cannot return PASS when readonly restoration is unverified: ' + Object.keys(fault)[0], async () => {
  const schema = require('../services/line-push-schema');
  const originalCheck = schema.assertLineSchema, original = fs.realpathSync;
  schema.assertLineSchema = async () => {};
  fs.realpathSync = p => String(p).includes('mysql8-p3') ? 'synthetic-datadir' : original(p);
  try {
    const f = mock({ complete: true, ...fault }), result = await initialize(credentials(), f.mysql);
    assert.equal(result.status, 'READ_ONLY_RESTORE_UNVERIFIED');
    assert.equal(result.previousStatus, 'PASS'); assert.equal(result.readOnlyRestored, false);
    assert.equal(result.partialArtifactsMayExist, true); assert.equal(f.calls.connect, 3);
    assert.equal(f.sql.filter(s => s.startsWith('CREATE DATABASE')).length, 1);
    assert.equal(f.sql.filter(s => s === SQL.restore).length, 1);
    assert.equal(f.calls.destroy, 3);
  } finally { schema.assertLineSchema = originalCheck; fs.realpathSync = original; }
});

test('Windows PowerShell 5.1 actual stdin transport preserves reviewed Chinese SQL and Unicode without a DB connection', { skip: process.platform !== 'win32' }, () => {
  const { spawnSync } = require('node:child_process');
  const ps = fs.readFileSync(path.join(__dirname, '../../verification/initialize-member-synthetic.ps1'), 'utf8');
  // Execute the production transport function, not a rewritten test substitute.
  const transport = ps.match(/^function WriteUtf8Input\([^]*?^\}/m)[0];
  const diagnostic = `let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>{
    const p=JSON.parse(text), fs=require('fs'), m=require('./verification/initialize-member-synthetic.cjs');
    const norm=s=>s.replace(/\\r\\n/g,'\\n').trimEnd();
    console.log(JSON.stringify({previewMatches:norm(p.reviewedPreview)===norm(m.renderPreview()),
      fileMatches:norm(p.reviewedPreview)===norm(fs.readFileSync('verification/MEMBER_SYNTHETIC_DDL.preview.sql','utf8')),
      unicodeMatches:p.probe==='合成傳輸-é-🙂',databaseConnected:false}));
  });`;
  const encodedDiagnostic = Buffer.from(diagnostic, 'utf8').toString('base64');
  const command = `
$ErrorActionPreference='Stop'
${transport}
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$reviewedPreview=(& node.exe verification/initialize-member-synthetic.cjs --preview | Out-String)
if ($LASTEXITCODE -ne 0) { throw 'Preview failed' }
$payload=@{reviewedPreview=$reviewedPreview;probe='合成傳輸-é-🙂'} | ConvertTo-Json -Compress
$start=New-Object Diagnostics.ProcessStartInfo
$start.FileName=(Get-Command node.exe).Source
$start.Arguments='-e "eval(Buffer.from(process.argv[1],''base64'').toString(''utf8''))" ${encodedDiagnostic}'
$start.UseShellExecute=$false; $start.CreateNoWindow=$true
$start.RedirectStandardInput=$true; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
$start.StandardOutputEncoding=[Text.Encoding]::UTF8
$child=New-Object Diagnostics.Process; $child.StartInfo=$start
try {
  [void]$child.Start()
  $stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.ReadToEndAsync()
  WriteUtf8Input $child $payload
  $payload=$null
  $child.WaitForExit()
  if ($child.ExitCode -ne 0) { throw 'Transport diagnostic failed' }
  Write-Output $stdout.Result
} finally { $child.Dispose() }
`;
  const child = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', timeout: 20000, windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout.replace(/^\uFEFF/, '').trim()), {
    previewMatches: true, fileMatches: true, unicodeMatches: true, databaseConnected: false,
  });
});

const accountTool = require('../../verification/initialize-member-synthetic.cjs');
// The account tool only runs against the local synthetic MySQL whose data folder is tmp/mysql8-p3/data (git-ignored, removed
// after the member setup was done); without it these checks cannot run, so they say why instead of failing.
const NO_P3_MYSQL=fs.existsSync(path.resolve(__dirname,'../../tmp/mysql8-p3/data'))?false:'needs the local synthetic MySQL (tmp/mysql8-p3/data, not in git)';
function accountSchemaFixture() {
  const columns=Object.entries(accountTool.memberColumns).flatMap(([t,cs]) => Object.entries(cs).map(([n,type]) => ({
    t,n,type,nullable:'NO',collation:t==='users' && n==='email'?'utf8mb4_0900_ai_ci':n==='email_canonical'?'utf8mb4_bin':null,
    extra:n==='email_canonical'?'STORED GENERATED':'',expression:n==='email_canonical'?'lower(trim(`email`))':'',default_value:n==='auth_version'?'0':null,
  })));
  const indexes=[];
  const addIndex=(t,cols,name,unique=true) => cols.split(',').forEach((n,i) => indexes.push({t,n,name,non_unique:unique?0:1,position:i+1,sub_part:null}));
  for(const [t,keys] of Object.entries(accountTool.memberKeys)) keys.forEach((cols,i) => addIndex(t,cols,i===0?'PRIMARY':'unique_'+i));
  for(const t of ['products','cart_item','orders','order_items','payments','shipments']) addIndex(t,'id','PRIMARY');
  for(const [t,key] of [['line_link_requests','state_hash'],['line_webhook_receipts','event_id'],['notification_mock_receipts','retry_key']]) addIndex(t,key,'PRIMARY');
  for(const [t,keys] of Object.entries(accountTool.migrationIndexes)) keys.forEach((cols,i) => addIndex(t,cols,'index_'+i,false));
  const foreignKeys=[];
  for(const [t,n,ref,rn] of [['shipments','order_id','orders','id'],['line_bindings','user_id','users','id'],['line_link_requests','user_id','users','id'],['notification_outbox','order_id','orders','id'],['notification_outbox','user_id','users','id'],
    ...['member_addresses','member_address_requests','member_email_change_requests','member_security_audit','member_mail_jobs'].map(t => [t,'user_id','users','id']),['member_mail_jobs','challenge_id','member_email_change_requests','id'],
    ['member_address_defaults','user_id','member_addresses','user_id'],['member_address_defaults','address_id','member_addresses','id']])
    foreignKeys.push({t,n,ref,rn,constraint_name:t==='member_address_defaults'?'owner':'fk_'+n,position:t==='member_address_defaults' && n==='address_id'?2:1,delete_rule:'RESTRICT'});
  return {tables:tables.map(name=>({name,engine:'InnoDB'})),columns,indexes,foreignKeys,
    checks:[{t:'users',clause:'((email is not null) and (char_length(trim(email)) > 0))'},{t:'member_addresses',clause:'(version > 0)'}],
    line:{ready:true,errors:[]},counts:Object.fromEntries(tables.map(t=>[t,0]))};
}
function accountMock({existing=[],failure=null,busy=false,extraPrivilege=false,restoreFailure=false,restoreReadbackFailure=false}={}) {
  const statements=[];let connections=0,sro=1,restoring=false;
  const authority=accountTool.accountPlan();
  const admin={
    async query(query,args=[]) {
      const sql=typeof query==='string'?query:query.sql;statements.push(sql);
      if(sql.startsWith('SELECT VERSION()')) return [[{version:'8.4.11',uuid:'ec5a8106-cc6d-11f1-9085-bcfce7f2591c',datadir:path.resolve(__dirname,'../../tmp/mysql8-p3/data'),port:33307,bind_address:'127.0.0.1',ro:1,sro:1,scheduler:'OFF',general_log:0,slow_log:0}]];
      if(sql.startsWith('SELECT SCHEMA_NAME')) return [[{name:DB}]];
      if(sql.startsWith('SELECT User AS user')) return [existing];
      if(sql.includes('AS n') && sql.includes('processlist')) return [[{n:busy?1:0}]];
      if(sql===SQL.readonly) {if(restoring && restoreReadbackFailure)throw Error('synthetic readback disconnect');return [[{ro:1,sro}]];}
      if(sql===SQL.disable) {sro=0;return [{}];}
      if(sql===SQL.restore) {restoring=true;if(restoreFailure)throw Error('synthetic restore disconnect');sro=1;return [{}];}
      if(sql.startsWith('CREATE USER ')) {if(failure==='create')throw Error('synthetic unknown create result');return [{}];}
      if(sql.startsWith('GRANT ')) {assert.ok(authority.grants.includes(sql));if(failure==='grant')throw Error('synthetic unknown grant result');return [{}];}
      if(sql.includes('information_schema.user_privileges')) return [extraPrivilege?[{privilege:'SUPER',grantable:'NO'}]:[]];
      if(sql.includes('information_schema.schema_privileges') || sql.includes('mysql.procs_priv') || sql.includes('mysql.role_edges')) return [[]];
      if(sql.includes('information_schema.table_privileges') || sql.includes('information_schema.column_privileges')) {
        if(existing.length)return [[]];
        const user=args[0].split("'")[1],wantColumns=sql.includes('column_privileges');
        return [authority.grants.flatMap(grant=>{
          const m=/^GRANT ([A-Z,]+)(?: \(([^)]+)\))? ON (\w+)\.(\w+) TO '([^']+)'/.exec(grant);
          if(m[5]!==user || Boolean(m[2])!==wantColumns)return [];
          return m[1].split(',').flatMap(privilege=>(m[2]?m[2].split(','):['']).map(column_name=>({db:m[3],name:m[4],column_name,privilege,grantable:'NO'})));
        })];
      }
      throw Error('Unexpected account mock SQL');
    },destroy(){},
  };
  return {statements,get connections(){return connections;},get restoring(){return restoring;},mysql:{async createConnection(options){
    connections++;if(connections===1)return admin;
    return {async query(sql){assert.ok(sql.sql.startsWith('SELECT CURRENT_USER()'));return [[{account:options.user+'@127.0.0.1',roles:'NONE'}]];},destroy(){}};
  }}};
}
function accountInput(){return {...credentials(),reviewedPreview:accountTool.renderAccountsPreview(),exclusiveAdminConfirmed:true};}
test('account-only preflight executes SELECT exclusively and does not require new passwords',{skip:NO_P3_MYSQL},async()=>{
  const f=accountMock(),input={admin:'synthetic-admin',adminPassword:''};
  const result=await accountTool.completeAccounts(input,f.mysql,{inspectSchema:async()=>accountSchemaFixture()});
  assert.equal(result.status,'PASS');assert.equal(result.readOnlyConfirmed,true);
  assert.ok(f.statements.every(s=>/^SELECT /.test(s)));assert.equal(f.connections,1);
});
test('partially existing account at any host reports privilege differences without GRANT, reset or repair',{skip:NO_P3_MYSQL},async()=>{
  const f=accountMock({existing:[{user:'mem_app_64c9ab31',host:'%'}],extraPrivilege:true});
  const result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>accountSchemaFixture()});
  assert.equal(result.errorClass,'ACCOUNT_ALREADY_EXISTS_STOP');assert.equal(result.accounts[0].differences.forbidden,true);
  assert.ok(result.accounts[0].differences.missing.length>0);assert.ok(f.statements.every(s=>/^SELECT /.test(s)));
});
test('account completion rejects schema/index/FK/zero-data changes before any mutation',{skip:NO_P3_MYSQL},async()=>{
  for(const mutate of [s=>s.tables.pop(),s=>s.columns.shift(),s=>s.indexes.pop(),s=>s.foreignKeys.pop(),s=>s.counts.users=1]){
    const f=accountMock(),schema=accountSchemaFixture();mutate(schema);
    const result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>schema});
    assert.equal(result.errorClass,'MEMBER_SCHEMA_NOT_READY');assert.ok(f.statements.every(s=>/^SELECT /.test(s)));
  }
});
test('account-only path executes exactly two source CREATE USER and 38 source GRANT, preserves schema, and verifies logins',{skip:NO_P3_MYSQL},async()=>{
  const f=accountMock(),p=accountTool.accountPlan();
  const result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>accountSchemaFixture()});
  assert.equal(result.status,'PASS');assert.equal(result.readOnlyRestored,true);assert.equal(result.schemaUnchanged,true);assert.equal(f.connections,3);
  assert.deepEqual(f.statements.filter(s=>!s.startsWith('SELECT ')),[SQL.disable,...p.creates,...p.grants,SQL.restore]);
  assert.equal(p.grants.length,38);assert.ok(!f.statements.some(s=>/CREATE DATABASE|CREATE TABLE|ALTER |DROP |REVOKE|CALL |ROLLBACK|INSERT |DELETE |UPDATE /.test(s) && !s.startsWith('GRANT ')));
});
test('account completion stops for concurrent administrator work, unknown CREATE/GRANT, or extra privileges; never retries',{skip:NO_P3_MYSQL},async()=>{
  for(const options of [{busy:true},{failure:'create'},{failure:'grant'},{extraPrivilege:true}]){
    const f=accountMock(options),result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>accountSchemaFixture()});
    assert.equal(result.status,'FAIL');assert.equal(result.automaticRetry,false);
    assert.ok(f.statements.filter(s=>s===SQL.disable).length<=1);assert.ok(f.statements.filter(s=>s===SQL.createReadonly).length<=1);
    if(options.busy)assert.ok(f.statements.every(s=>s.startsWith('SELECT ')));else assert.equal(result.readOnlyRestored,true);
  }
});
test('account completion restoration disconnect reports READ_ONLY_RESTORE_UNVERIFIED without reconnect',{skip:NO_P3_MYSQL},async()=>{
  const f=accountMock({failure:'grant',restoreFailure:true}),result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>accountSchemaFixture()});
  assert.equal(result.status,'READ_ONLY_RESTORE_UNVERIFIED');assert.equal(result.readOnlyRestored,false);assert.equal(f.connections,1);
  assert.equal(f.statements.filter(s=>s===SQL.restore).length,1);assert.equal(result.partialArtifactsMayExist,true);
});

test('account completion rejects a changed approval snapshot before connecting',async()=>{
  const f=accountMock(),input=accountInput();input.reviewedPreview+='\n-- changed';
  const result=await accountTool.completeAccounts(input,f.mysql,{apply:true,inspectSchema:async()=>accountSchemaFixture()});
  assert.equal(result.errorClass,'ACCOUNT_PREVIEW_MISMATCH');assert.equal(f.connections,0);
});
test('completed accounts with lost readonly readback remain unverified, never successful',{skip:NO_P3_MYSQL},async()=>{
  const f=accountMock({restoreReadbackFailure:true});
  const result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>accountSchemaFixture()});
  assert.equal(result.status,'READ_ONLY_RESTORE_UNVERIFIED');assert.equal(result.readOnlyRestored,false);assert.equal(f.connections,3);
  assert.equal(f.statements.filter(s=>s===SQL.restore).length,1);
});
test('account verification detects schema/data drift without repairing or rerunning migrations',{skip:NO_P3_MYSQL},async()=>{
  const f=accountMock();let reads=0;
  const result=await accountTool.completeAccounts(accountInput(),f.mysql,{apply:true,inspectSchema:async()=>{const s=accountSchemaFixture();if(reads++)s.counts.users=1;return s;}});
  assert.equal(result.errorClass,'MEMBER_SCHEMA_OR_DATA_CHANGED');assert.equal(result.readOnlyRestored,true);
  assert.ok(!f.statements.some(s=>/^CREATE DATABASE|^CREATE TABLE|^ALTER |^DROP |^CALL |^ROLLBACK/.test(s)));
});
