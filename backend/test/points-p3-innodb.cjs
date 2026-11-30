'use strict';
// P3 one-shot isolated InnoDB acceptance. Bootstrap adapted from the verified P2 runner; no P1/P2 scenarios.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const schema = require('../../verification/initialize-member-synthetic.cjs');
const P = require('../services/points-repository');
const life = require('../services/points-lifecycle');
const N = require('../services/in-app-notifications');
const { expiresAt, currentNoticeWindow } = require('../services/points-calendar');
const { calculateEarn } = require('../services/points-rules');
const checks = require('./points-innodb-checks.cjs');
const { createPointsRouters } = require('../routes/points');

const DIR = 'mysql8-points-p3-acceptance-33319', SUFFIX = 'a73d9c42';
const ROOT = path.resolve(__dirname, '../../tmp/' + DIR), DB = 'cosmetic_test_points_p3_20261023_' + SUFFIX, PORT = 33319;
const APP = 'p3_app_' + SUFFIX, RO = 'p3_ro_' + SUFFIX, PIPE = 'CosmeticPoints' + PORT + 'Bootstrap';
const HASH = 'd36b7c102702626511c96836a2cdf469fc62fb9959c768b47b87a3df189fb548';
const BINARY_HASH = 'b83561f885785133b79cfe53f225dffbdbdec160ea54b5245cfb30cc7a440fa7';
const POINTS_TABLES = ['points_rules', 'points_lots', 'points_transactions', 'points_allocations', 'points_accounts', 'points_redemption_items', 'points_redemption_orders', 'points_admin_audit'];
// Mirrors the documented grant plan (011) plus the tables P2 touches. orders / order_items / member_notifications
// stand in for the existing application grants; nothing beyond what the lifecycle code needs is granted.
const APP_GRANTS = {
  "users": "SELECT, UPDATE (name)",
  "products": "SELECT, UPDATE (stock)",
  "orders": "SELECT, INSERT, UPDATE (order_status, payment_status, paid_at, shipped_at, completed_at, customer_received_at, cancelled_at, cancel_reason)",
  "order_items": "SELECT, INSERT",
  "order_requests": "SELECT, INSERT, UPDATE (request_key, result_json)",
  "member_addresses": "SELECT, UPDATE (version)",
  "points_rules": "SELECT",
  "points_lots": "SELECT, UPDATE (effective_at, expires_at, voided_at)",
  "points_accounts": "SELECT, INSERT, UPDATE (pending_points, available_points, debt_points, version, updated_at)",
  "points_transactions": "SELECT, INSERT",
  "points_allocations": "SELECT, INSERT",
  "points_redemption_items": "SELECT, UPDATE (status)",
  "points_redemption_orders": "SELECT, INSERT",
  "member_notifications": "SELECT, INSERT",
  "payments": "SELECT",
  "shipments": "SELECT, INSERT, UPDATE (carrier_name, carrier_code, tracking_number, tracking_url, logistics_status, delivered_at, status_updated_at, source, shipped_at)",
  "line_bindings": "SELECT, UPDATE (notifications_enabled)",
  "notification_outbox": "SELECT, INSERT, UPDATE (event_key)"
};
const RO_TABLES = Object.keys(APP_GRANTS);
const names = require('./points-p3-innodb-cases.cjs').names;
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function selectCases(args = []) { assert.equal(args.length, 0, "all P3 cases, one shot; no retry/subset"); return [...names]; }

function validate(i) {
  assert.equal(i.approved, true); assert.equal(i.host, '127.0.0.1'); assert.equal(i.port, PORT); assert.equal(i.database, DB);
  assert.equal(path.resolve(i.datadir), path.join(ROOT, 'data')); assert.equal(i.seedUser, 'root');
  assert.ok(typeof i.seedPassword === 'string' && i.seedPassword.length >= 16);
  assert.ok([i.appPassword, i.roPassword].every(p => typeof p === 'string' && p.length >= 24));
  assert.equal(new Set([i.seedPassword, i.appPassword, i.roPassword]).size, 3);
}
async function freePort() { await new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(PORT, '127.0.0.1', () => s.close(res)); }); }
async function waitLog(file, offset, pattern) {
  for (let i = 0; i < 150; i++) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(offset) : '';
    if (/\[ERROR\]/.test(text)) throw Object.assign(Error('mysql startup failed'), { code: 'STARTUP_FAILED' });
    if (pattern.test(text)) return;
    await sleep(200);
  }
  throw Object.assign(Error('mysql startup timeout'), { code: 'STARTUP_UNCONFIRMED' });
}
// Other instances' server UUIDs, read from their (never modified) auto.cnf files.
function knownUuids(repo) {
  const out = [], tmp = path.join(repo, 'tmp');
  for (const d of fs.readdirSync(tmp)) {
    const f = path.join(tmp, d, 'data', 'auto.cnf');
    if (d.startsWith('mysql8') && fs.existsSync(f)) { const m = fs.readFileSync(f, 'utf8').match(/server-uuid=([a-f0-9-]+)/i); if (m) out.push(m[1]); }
  }
  return out;
}

async function run(input, selected) {
  const runId = crypto.randomUUID(), results = [], pools = [];
  let stage = 'preflight', connection, uuid, partial = false, environment, grantsEvidence, started = false, extra = {}, stopper = null;
  const out = path.join(ROOT, 'points-p3-result-' + runId + '.json');
  try {
    validate(input); assert.ok(!fs.existsSync(ROOT)); await freePort();
    extra.preflight = await preflight();
    const repo = path.resolve(__dirname, '../..'), alias = path.join(process.env.LOCALAPPDATA, 'Temp/cosmetic-p3-readonly-link').replaceAll('\\', '/');
    assert.equal(fs.realpathSync(alias), fs.realpathSync(path.join(repo, 'tmp')));
    const executable = alias + '/mysql8/mysql-8.4.11-winx64/bin/mysqld.exe'; assert.equal(hash(fs.readFileSync(executable)), BINARY_HASH);
    const text = fs.readFileSync(path.join(repo, 'tmp/mysql8-p3-recovery-work/member-schema.sql'), 'utf8'); assert.equal(hash(text), HASH);
    const original = JSON.parse(fs.readFileSync(path.join(repo, 'tmp/mysql8-p3-recovery-work/schema-export-before.json'), 'utf8'));
    const statements = schema.splitSQL(text); assert.equal(statements.length, 28);
    const tables = statements.filter(s => s.startsWith('CREATE TABLE ')); assert.equal(tables.length, 23);
    const others = knownUuids(repo);
    stage = 'private_directory';
    const safePath = ROOT.replaceAll("'", "''");
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop';$p='${safePath}';if(Test-Path -LiteralPath $p){throw 'Target exists'};$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($s in @($sid.Value,'S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($s)),'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};[void][IO.Directory]::CreateDirectory($p,$acl);$read=Get-Acl -LiteralPath $p;if(-not $read.AreAccessRulesProtected){throw 'ACL mismatch'}`], { windowsHide: true, stdio: 'pipe' }); partial = true;
    const target = alias + '/' + DIR, config = target + '/my.ini', log = path.join(ROOT, 'points.err.log');
    fs.writeFileSync(path.join(ROOT, 'my.ini'), `[mysqld]\nbasedir=${alias}/mysql8/mysql-8.4.11-winx64\ndatadir=${target}/data\nport=${PORT}\nbind-address=127.0.0.1\npid-file=${target}/points.pid\nlog-error=${target}/points.err.log\nmysqlx=OFF\nevent-scheduler=OFF\nskip-replica-start\npersisted-globals-load=OFF\nupgrade=NONE\nskip-log-bin\ngeneral-log=OFF\nslow-query-log=OFF\ntransaction-isolation=REPEATABLE-READ\ninnodb-deadlock-detect=ON\nsql-mode=STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION\nnamed-pipe=ON\nsocket=${PIPE}\n`, { flag: 'wx' });
    stage = 'initialize_new_datadir'; execFileSync(executable, ['--defaults-file=' + config, '--initialize-insecure'], { windowsHide: true, stdio: 'pipe', timeout: 60000 });
    uuid = fs.readFileSync(path.join(ROOT, 'data/auto.cnf'), 'utf8').match(/server-uuid=([a-f0-9-]+)/i)?.[1]; assert.match(uuid, /^[a-f0-9-]{36}$/);
    assert.ok(!others.includes(uuid), 'server uuid collides with an existing instance'); extra.comparedUuids = others.length;
    const start = (a = []) => { const child = spawn(executable, ['--defaults-file=' + config, ...a], { detached: true, windowsHide: true, stdio: 'ignore' }); child.on('error', () => {}); child.unref(); };
    stage = 'pipe_bootstrap'; let offset = fs.statSync(log).size; start(['--skip-networking=ON']); started = true; await waitLog(log, offset, /ready for connections.*port: 0/);
    const mysql = require('../node_modules/mysql2/promise');
    connection = await mysql.createConnection({ socketPath: '\\\\.\\pipe\\' + PIPE, user: 'root', password: '', connectTimeout: 5000, multipleStatements: false });
    let q = (sql, args) => connection.query({ sql, timeout: 15000 }, args);
    const [[pipe]] = await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@datadir AS datadir,@@skip_networking AS networking');
    assert.equal(pipe.version, '8.4.11'); assert.equal(pipe.uuid, uuid); assert.equal(Number(pipe.networking), 1);
    assert.equal(fs.realpathSync(pipe.datadir).replace(/[\\/]+$/, ''), fs.realpathSync(path.join(ROOT, 'data')));
    assert.equal((await q("SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('mysql','sys','information_schema','performance_schema')"))[0].length, 0);
    assert.equal((await q('SELECT User FROM mysql.user WHERE User IN (?,?)', [APP, RO]))[0].length, 0);
    await q("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [input.seedPassword]);
    stage = 'schema_import'; await q('CREATE DATABASE `' + DB + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); await q('USE `' + DB + '`'); await q('SET NAMES utf8mb4');
    await q('SET FOREIGN_KEY_CHECKS=0'); for (const sql of tables) await q(sql); await q('SET FOREIGN_KEY_CHECKS=1');
    assert.deepEqual(await schema.readAccountSchema(q, { db: DB }), original.schema);
    stage = 'migrations';
    const m010 = schema.splitSQL(fs.readFileSync(path.join(repo, 'backend/migrations/010_member_notifications.proposed.sql'), 'utf8')); assert.equal(m010.length, 1); await q(m010[0]);
    const m011Text = fs.readFileSync(path.join(repo, 'backend/migrations/011_member_points.proposed.sql'), 'utf8'), m011 = schema.splitSQL(m011Text);
    assert.equal(m011.filter(s => s.startsWith('CREATE TABLE')).length, 8); assert.equal(m011.filter(s => s.startsWith('CREATE TRIGGER')).length, 7); assert.equal(m011.length, 15);
    for (const sql of m011) await q(sql);
    extra.migration011Sha256 = hash(m011Text); extra.migration011Statements = m011.length;
    const before012 = await schema.readAccountSchema(q, { db: DB });
    const sql012 = fs.readFileSync(path.join(repo,'backend/migrations/012_points_redemption.proposed.sql'),'utf8');
    const m012 = schema.splitSQL(sql012); assert.equal(m012.length,2); for(const sql of m012) await q(sql);
    extra.schemaBefore012 = before012; extra.schemaAfter012 = await schema.readAccountSchema(q,{db:DB});
    extra.migration012Sha256=hash(sql012); extra.migration012Statements=m012.length;
    stage = 'accounts';
    await q("CREATE USER '" + APP + "'@'127.0.0.1' IDENTIFIED BY ?", [input.appPassword]); await q("CREATE USER '" + RO + "'@'127.0.0.1' IDENTIFIED BY ?", [input.roPassword]);
    for (const [t, spec] of Object.entries(APP_GRANTS)) await q('GRANT ' + spec + ' ON `' + DB + '`.' + t + " TO '" + APP + "'@'127.0.0.1'");
    for (const t of RO_TABLES) await q('GRANT SELECT ON `' + DB + '`.' + t + " TO '" + RO + "'@'127.0.0.1'");
    stage = 'tcp_start'; await q('SHUTDOWN'); connection.destroy(); connection = null; await waitLog(log, offset, /Shutdown complete/);
    for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
    assert.ok(!fs.existsSync(path.join(ROOT, 'points.pid'))); offset = fs.statSync(log).size; start(['--skip-networking=OFF']); await waitLog(log, offset, new RegExp('ready for connections.*port: ' + PORT));
    const make = (user, password, limit = 8) => { const pool = mysql.createPool({ host: '127.0.0.1', port: PORT, database: DB, user, password, connectTimeout: 5000, multipleStatements: false, connectionLimit: limit, timezone: 'Z', dateStrings: true, supportBigNumbers: true, bigNumberStrings: true }); pools.push(pool); return pool; };
    const admin = make('root', input.seedPassword), app = make(APP, input.appPassword), ro = make(RO, input.roPassword);
    q = (sql, args) => admin.query({ sql, timeout: 30000 }, args);
    const [[identity]] = await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,@@event_scheduler AS scheduler,@@log_bin AS binlog,@@transaction_isolation AS isolation,@@innodb_deadlock_detect AS dd,@@sql_mode AS sqlMode');
    assert.equal(identity.uuid, uuid); assert.equal(Number(identity.port), PORT); assert.equal(identity.host, '127.0.0.1'); assert.equal(identity.scheduler, 'OFF'); assert.equal(Number(identity.binlog), 0); assert.match(identity.sqlMode, /STRICT/);
    for (const [pool, user] of [[app, APP], [ro, RO]]) { const [[who]] = await pool.query('SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS roles'); assert.equal(who.account, user + '@127.0.0.1'); assert.equal(who.roles, 'NONE'); }
    environment = { version: identity.version, uuidMasked: uuid.slice(0, 8) + '...' + uuid.slice(-4), datadir: fs.realpathSync(path.join(ROOT, 'data')), port: PORT, database: DB, loopbackOnly: true, eventScheduler: identity.scheduler, binlog: identity.binlog, isolation: identity.isolation, deadlockDetect: identity.dd };
    stopper = async () => { for(const pool of [app,ro]) await pool.end(); await q('SHUTDOWN'); }; stage = 'fixtures';
    const ctx = { runId, admin, app, ro, q, results, selected, setStage: s => (stage = s), extra };
    await require('./points-p3-innodb-cases.cjs').execute({ ...ctx, APP_GRANTS, RO_TABLES, APP, RO, DB });
    grantsEvidence = extra.grants;
    stage = 'normal_shutdown'; await stopper(); await waitLog(log, offset, /Shutdown complete/);
    for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
    assert.ok(!fs.existsSync(path.join(ROOT, 'points.pid'))); started = false;
    const result = { status: 'PASS', runId, environment, grantsEvidence, extra, selected, tests: selected.length, pass: results.length, fail: 0, notRun: 0, results, shutdownConfirmed: true, automaticRetry: false, automaticCleanup: false, realMailSent: false, lineApiCalled: false };
    fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); return result;
  } catch (e) {
    const inTest = selected.includes(stage), failedAt = stage;
    if (started) {
      try {
        if (stopper) { await stopAndVerify(stopper); started = false; }
        else if (connection) await connection.query('SHUTDOWN');
        else {
          const mysql = require('../node_modules/mysql2/promise');
          const emergency = await mysql.createConnection({ ...(stage === 'pipe_bootstrap' ? { socketPath: '\\\\.\\pipe\\' + PIPE, password: '' } : { host: '127.0.0.1', port: PORT, password: input.seedPassword }), user: 'root', connectTimeout: 5000 });
          try { const [[id]] = await emergency.query('SELECT @@server_uuid AS uuid'); assert.equal(id.uuid, uuid); await emergency.query('SHUTDOWN'); } finally { emergency.destroy(); }
        }
        for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
        const shutdownLog = fs.readFileSync(path.join(ROOT, 'points.err.log'), 'utf8');
        started = fs.existsSync(path.join(ROOT, 'points.pid')) || !/Shutdown complete/.test(shutdownLog.slice(shutdownLog.lastIndexOf('ready for connections')));
      } catch (shutdownError) { extra.shutdownError = { code: shutdownError.code, message: shutdownError.message }; }
    }
    const result = { status: 'FAIL', runId, selected, failedStage: failedAt, errorClass: /^[A-Z0-9_]+$/.test(e.code || '') ? e.code : 'ASSERTION_FAILED', sqlErrno: e.errno, sqlState: e.sqlState, message: String(e.message).slice(0, 600), assertion: e.code === 'ERR_ASSERTION' ? { operator: e.operator, expected: String(e.expected).slice(0, 400), actual: String(e.actual).slice(0, 400) } : undefined, stack: String(e.stack).split('\n').slice(0, 8), environment, extra, pass: results.length, fail: inTest ? 1 : 0, notRun: selected.length - results.length - (inTest ? 1 : 0), results, artifactsPreserved: partial, shutdownConfirmed: !started, instanceMayBeRunning: started, automaticRetry: false, automaticCleanup: false, realMailSent: false, lineApiCalled: false };
    if (partial) try { fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); } catch {}
    return result;
  } finally {
    if (connection) connection.destroy();
    for (const pool of pools) try { await pool.end(); } catch {}
    for (const k of ['seedPassword', 'appPassword', 'roPassword']) input[k] = null;
  }
}

async function preflight() {
  assert.ok(!fs.existsSync(ROOT), 'target directory exists; never reuse'); await freePort();
  const repo=path.resolve(__dirname,'../..');
  const alias=path.join(process.env.LOCALAPPDATA,'Temp/cosmetic-p3-readonly-link');
  assert.equal(fs.realpathSync(alias),fs.realpathSync(path.join(repo,'tmp')));
  assert.equal(hash(fs.readFileSync(path.join(alias,'mysql8/mysql-8.4.11-winx64/bin/mysqld.exe'))),BINARY_HASH);
  const source=fs.readFileSync(path.join(repo,'tmp/mysql8-p3-recovery-work/member-schema.sql'),'utf8');
  assert.equal(hash(source),HASH); const ss=schema.splitSQL(source);
  assert.equal(ss.length,28); assert.equal(ss.filter(x=>x.startsWith('CREATE TABLE ')).length,23);
  assert.ok(ss.filter(x=>x.startsWith('CREATE TABLE ')).every(x=>/ENGINE=InnoDB/.test(x)));
  for(const [file,n] of [['010_member_notifications.proposed.sql',1],['011_member_points.proposed.sql',15],['012_points_redemption.proposed.sql',2]]) assert.equal(schema.splitSQL(fs.readFileSync(path.join(repo,'backend/migrations',file),'utf8')).length,n);
  const history={};
  for(const d of fs.readdirSync(path.join(repo,'tmp'))) {
    if(!d.startsWith('mysql8')) continue; const dir=path.join(repo,'tmp',d); if(!fs.statSync(dir).isDirectory()) continue;
    for(const relative of ['data/auto.cnf','my.ini',...fs.readdirSync(dir).filter(n=>/result.*\.json$/i.test(n))]) {
      const file=path.join(dir,relative); if(fs.existsSync(file)) history[path.relative(repo,file)]=hash(fs.readFileSync(file));
    }
    const ini=path.join(dir,'my.ini'); if(fs.existsSync(ini)) assert.ok(!new RegExp('^port\\s*=\\s*'+PORT+'\\s*$','m').test(fs.readFileSync(ini,'utf8')), 'port identity in another config');
  }
  return {schemaSha256:HASH,binarySha256:BINARY_HASH,portFree:true,datadirAbsent:true,knownUuids:knownUuids(repo),history};
}
function compareHistory(manifest) { const repo=path.resolve(__dirname,'../..'); return Object.entries(manifest).every(([f,h])=>hash(fs.readFileSync(path.join(repo,f)))===h); }
async function stopAndVerify(send, {pidExists=()=>fs.existsSync(path.join(ROOT,'points.pid')),readLog=()=>fs.readFileSync(path.join(ROOT,'points.err.log'),'utf8'),wait=sleep}={}) {
  await send();
  for(let i=0;i<150;i++) { const log=await readLog(); const ready=log.lastIndexOf('ready for connections'); if(!(await pidExists()) && ready>=0 && /Shutdown complete/.test(log.slice(ready))) return true; await wait(100); }
  throw Object.assign(Error('normal SHUTDOWN not confirmed by PID and final startup log segment'),{code:'SHUTDOWN_UNCONFIRMED'});
}
module.exports={run,preflight,compareHistory,stopAndVerify,names,APP_GRANTS,RO_TABLES,DB,PORT,DIR};
if(require.main===module) {
  if(process.argv[2]!=='--run') console.log(JSON.stringify({mode:'PLAN',port:PORT,database:DB,datadir:path.join(ROOT,'data'),names,ddlExecuted:false}));
  else {let source='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>source+=s);process.stdin.on('end',async()=>{try{const input=JSON.parse(source);source='';const r=await run(input,names);console.log(JSON.stringify(r));if(r.status!=='PASS')process.exitCode=1;}catch(e){console.log(JSON.stringify({status:'FAIL',errorClass:e.code||'INPUT_REJECTED',message:e.message}));process.exitCode=1;}});}
}
