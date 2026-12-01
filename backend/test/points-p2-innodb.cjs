'use strict';
// One-shot dedicated fixture for points P2 (earn / activate / expire / remind). Real SQL lifecycle service
// and repository against a brand-new synthetic MySQL 8.4.11 instance on 127.0.0.1:33318. It never opens an
// existing instance, never retries, never cleans up a failed run, and always tries a normal SHUTDOWN.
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

const DIR = 'mysql8-points-p2-remaining-33318', SUFFIX = 'b917ea62';
const ROOT = path.resolve(__dirname, '../../tmp/' + DIR), DB = 'cosmetic_test_points_p2_20261023_' + SUFFIX, PORT = 33318;
const APP = 'p2_app_' + SUFFIX, RO = 'p2_ro_' + SUFFIX, PIPE = 'CosmeticPoints' + PORT + 'Bootstrap';
const HASH = 'd36b7c102702626511c96836a2cdf469fc62fb9959c768b47b87a3df189fb548';
const BINARY_HASH = 'b83561f885785133b79cfe53f225dffbdbdec160ea54b5245cfb30cc7a440fa7';
const POINTS_TABLES = ['points_rules', 'points_lots', 'points_transactions', 'points_allocations', 'points_accounts', 'points_redemption_items', 'points_redemption_orders', 'points_admin_audit'];
// Mirrors the documented grant plan (011) plus the tables P2 touches. orders / order_items / member_notifications
// stand in for the existing application grants; nothing beyond what the lifecycle code needs is granted.
const APP_GRANTS = {
  points_rules: 'SELECT, INSERT, UPDATE (status, activated_at, retired_at)',
  points_lots: 'SELECT, INSERT, UPDATE (effective_at, expires_at, voided_at)',
  points_transactions: 'SELECT, INSERT',
  points_allocations: 'SELECT, INSERT',
  points_accounts: 'SELECT, INSERT, UPDATE (pending_points, available_points, debt_points, version, updated_at)',
  points_redemption_items: 'SELECT, INSERT, UPDATE (points_cost, status, per_order_limit, shipping_mode, shipping_fee, free_shipping_min_points, starts_at, ends_at, updated_by, updated_at)',
  points_redemption_orders: 'SELECT, INSERT, UPDATE (shipping_payment_status)',
  points_admin_audit: 'SELECT, INSERT',
  products: 'SELECT',
  orders: 'SELECT, UPDATE (order_status)',
  order_items: 'SELECT',
  member_notifications: 'SELECT, INSERT, UPDATE (read_at)',
};
const RO_TABLES = [...POINTS_TABLES, 'member_notifications'];
const names = ['p2_schema_and_grants', 'earn_on_payment_confirmed', 'earn_on_completion_and_rule_snapshot', 'earn_skips_and_flag_gates', 'activation_and_notification', 'cancelled_source_held', 'late_activation_and_boundaries', 'partial_use_then_expiry', 'activation_and_expiry_races', 'interrupted_batch_and_commit_unknown', 'reminders_30_7_dedupe', 'rollback_with_notification_and_commit_unknown', 'owner_scope_http_and_notifications', 'explain_lifecycle'];
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function selectCases(args) {
  assert.equal(args.length, 2, 'require --only 9-14 (numbers or exact names)');
  assert.equal(args[0], '--only');
  const selected = args[1] === '9-14' ? names.slice(8) : args[1].split(',').map(v => /^\d+$/.test(v) ? names[Number(v) - 1] : v);
  assert.ok(selected.length && selected.every(n => names.slice(8).includes(n)), 'only remaining cases 9-14 are authorized');
  assert.equal(new Set(selected).size, selected.length, 'duplicate case');
  return names.filter(n => selected.includes(n));
}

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
  const out = path.join(ROOT, 'points-p2-result-' + runId + '.json');
  try {
    validate(input); assert.ok(!fs.existsSync(ROOT)); await freePort();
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
    stage = 'accounts';
    await q("CREATE USER '" + APP + "'@'127.0.0.1' IDENTIFIED BY ?", [input.appPassword]); await q("CREATE USER '" + RO + "'@'127.0.0.1' IDENTIFIED BY ?", [input.roPassword]);
    for (const [t, spec] of Object.entries(APP_GRANTS)) await q('GRANT ' + spec + ' ON `' + DB + '`.' + t + " TO '" + APP + "'@'127.0.0.1'");
    for (const t of RO_TABLES) await q('GRANT SELECT ON `' + DB + '`.' + t + " TO '" + RO + "'@'127.0.0.1'");
    stage = 'tcp_start'; await q('SHUTDOWN'); connection.destroy(); connection = null; await waitLog(log, offset, /Shutdown complete/);
    for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
    assert.ok(!fs.existsSync(path.join(ROOT, 'points.pid'))); offset = fs.statSync(log).size; start(['--skip-networking=OFF']); await waitLog(log, offset, new RegExp('ready for connections.*port: ' + PORT));
    const make = (user, password, limit = 8) => { const pool = mysql.createPool({ host: '127.0.0.1', port: PORT, database: DB, user, password, connectTimeout: 5000, multipleStatements: false, connectionLimit: limit, timezone: 'Z', dateStrings: true }); pools.push(pool); return pool; };
    const admin = make('root', input.seedPassword), app = make(APP, input.appPassword), ro = make(RO, input.roPassword);
    q = (sql, args) => admin.query({ sql, timeout: 30000 }, args);
    const [[identity]] = await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,@@event_scheduler AS scheduler,@@log_bin AS binlog,@@transaction_isolation AS isolation,@@innodb_deadlock_detect AS dd,@@sql_mode AS sqlMode');
    assert.equal(identity.uuid, uuid); assert.equal(Number(identity.port), PORT); assert.equal(identity.host, '127.0.0.1'); assert.equal(identity.scheduler, 'OFF'); assert.equal(Number(identity.binlog), 0); assert.match(identity.sqlMode, /STRICT/);
    for (const [pool, user] of [[app, APP], [ro, RO]]) { const [[who]] = await pool.query('SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS roles'); assert.equal(who.account, user + '@127.0.0.1'); assert.equal(who.roles, 'NONE'); }
    environment = { version: identity.version, uuidMasked: uuid.slice(0, 8) + '...' + uuid.slice(-4), datadir: fs.realpathSync(path.join(ROOT, 'data')), port: PORT, database: DB, loopbackOnly: true, eventScheduler: identity.scheduler, binlog: identity.binlog, isolation: identity.isolation, deadlockDetect: identity.dd };
    stopper = () => q('SHUTDOWN'); stage = 'fixtures';
    const ctx = { runId, admin, app, ro, q, results, selected, setStage: s => (stage = s), extra };
    await executeTests(ctx);
    grantsEvidence = ctx.grants;
    stage = 'normal_shutdown'; await q('SHUTDOWN'); await waitLog(log, offset, /Shutdown complete/);
    for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
    assert.ok(!fs.existsSync(path.join(ROOT, 'points.pid'))); started = false;
    const result = { status: 'PASS', runId, environment, grantsEvidence, extra, selected, tests: selected.length, pass: results.length, fail: 0, notRun: 0, results, shutdownConfirmed: true, automaticRetry: false, automaticCleanup: false, realMailSent: false, lineApiCalled: false };
    fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); return result;
  } catch (e) {
    const inTest = selected.includes(stage), failedAt = stage;
    if (started) {
      try {
        if (stopper) await stopper();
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

const DENIED = ['ER_TABLEACCESS_DENIED_ERROR', 'ER_COLUMNACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_ERROR'];
const denied = e => DENIED.includes(e.code);
const F = "'%Y-%m-%dT%H:%i:%s.%fZ'";
const ms = s => (s == null ? null : new Date(s).getTime());

async function executeTests(ctx) {
  const { runId, admin, app, ro, q, results, setStage, extra } = ctx;
  const DAY = 86400000;
  const ENV = { POINTS_ENABLED: 'true', IN_APP_NOTIFICATIONS_ENABLED: 'true' };
  let keyN = 0; const key = () => 'k-' + runId + '-' + String(++keyN).padStart(4, '0');
  extra.fixtures = [];
  async function scenario(name, fn) {
    if (!ctx.selected.includes(name)) return;
    setStage(name);
    const fixture = { name, users: [], orders: [] }; extra.fixtures.push(fixture);
    currentFixture = fixture;
    await fn();
    for (const table of ['points_lots', 'points_transactions', 'member_notifications']) {
      fixture[table] = fixture.users.length ? (await q('SELECT * FROM ' + table + ' WHERE user_id IN (' + fixture.users.map(() => '?').join(',') + ') ORDER BY id', fixture.users))[0] : [];
    }
    results.push({ name, status: 'PASS' });
  }
  let currentFixture = { name: 'shared_synthetic_actor', users: [], orders: [] };
  extra.fixtures.push(currentFixture);
  const count = async (sql, a) => Number((await q(sql, a))[0][0].n);
  async function mkUser() { const [r] = await q("INSERT INTO users(name,email,password,phone,role,status,is_deleted) VALUES(?,?,?,?,'member','active',0)", ['Synthetic ' + runId, runId + '-' + (++keyN) + '@example.test', 'x'.repeat(60), '0912345678']); currentFixture.users.push(r.insertId); return r.insertId; }
  async function mkOrder(userId, { status = '已成立', items = [[1, 100]] } = {}) {
    const total = items.reduce((n, [qty, price]) => n + qty * price, 0);
    const [r] = await q("INSERT INTO orders(user_id,receiver_name,total_amount,order_status,payment_status,payment_method) VALUES(?,'Synthetic',?,?,'未付款','bank_transfer')", [userId, total, status]);
    for (const [qty, price] of items) await q('INSERT INTO order_items(order_id,product_id,quantity,price) VALUES(?,NULL,?,?)', [r.insertId, qty, price]);
    currentFixture.orders.push(r.insertId); return r.insertId;
  }
  const tx = work => P.runTransaction(app, work);
  const hook = (orderId, event, now = new Date(), env = ENV, pool = app) => P.runTransaction(pool, c => life.grantForOrderEvent(c, { orderId, event }, { env, now }));
  const lotRow = async id => (await q(`SELECT CAST(id AS CHAR) AS id,user_id AS userId,CAST(rule_id AS CHAR) AS ruleId,points,DATE_FORMAT(matures_at,${F}) AS m,DATE_FORMAT(effective_at,${F}) AS e,DATE_FORMAT(expires_at,${F}) AS x,voided_at AS v FROM points_lots WHERE id=?`, [id]))[0][0];
  const ledger = async u => (await q('SELECT CAST(id AS CHAR) AS id,type,pending_delta AS pd,available_delta AS ad,reason FROM points_transactions WHERE user_id=? ORDER BY id', [u]))[0];
  const types = async u => (await ledger(u)).map(r => r.type);
  const notes = async u => (await q('SELECT kind,COUNT(*) AS n FROM member_notifications WHERE user_id=? GROUP BY kind ORDER BY kind', [u]))[0].map(r => [r.kind, Number(r.n)]);
  const acct = async u => { const r = (await q('SELECT pending_points AS p,available_points AS a,debt_points AS d FROM points_accounts WHERE user_id=?', [u]))[0][0]; return r ? { p: Number(r.p), a: Number(r.a), d: Number(r.d) } : null; };
  const lotCount = u => count('SELECT COUNT(*) AS n FROM points_lots WHERE user_id=?', [u]);
  const audit = async (u, now = new Date()) => { const r = await P.readSnapshot(app, c => P.reconcileMember(c, u, { now })); assert.equal(r.ok, true, 'reconcile ' + JSON.stringify(r).slice(0, 300)); return r; };
  const summary = (u, now = new Date()) => P.readSnapshot(app, c => P.getSummary(c, u, { now }));
  const debit = (userId, need, now = new Date(), k = key()) => tx(c => P.postRedemptionDebit(c, { userId, need, requestKey: k, now }));
  const mkLot = async (userId, points, maturesAt, now = new Date()) => { const orderId = await mkOrder(userId); const { value } = await tx(c => P.postEarn(c, { userId, orderId, points, ruleId: null, maturesAt, now })); return { orderId, lotId: value.lotId }; };
  const activateTx = (userId, lotId, now = new Date()) => tx(c => life.activateLot(c, { lotId, userId }, { env: ENV, now }));
  const activeLot = async (userId, points, ageDays = 60, now = new Date()) => { const l = await mkLot(userId, points, new Date(now.getTime() - ageDays * DAY), now); assert.equal((await activateTx(userId, l.lotId, now)).value.status, 'activated'); return l; };
  const hold = (work, wait = 600) => P.runTransaction(app, async c => { const r = await work(c); await sleep(wait); return r; });
  let adminId;
  async function setRule({ earn = 1, per = 100, min = 0, event = 'payment_confirmed', days = 7, name = 'p2 rule' } = {}) {
    await app.query("UPDATE points_rules SET status='retired',retired_at=UTC_TIMESTAMP(3) WHERE status='active'");
    const [r] = await app.query("INSERT INTO points_rules(name,status,earn_points,per_amount,min_order_amount,grant_event,maturity_days,created_by,created_at,activated_at) VALUES(?,'active',?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))", [name, earn, per, min, event, days, adminId]);
    return String(r.insertId);
  }
  const wrap = (pool, { throwOn, touchOn } = {}) => ({
    query: (s, a) => pool.query(s, a),
    getConnection: async () => {
      const c = await pool.getConnection(); let touched = false;
      return {
        query: (s, a) => { if (throwOn?.(s, a)) return Promise.reject(Object.assign(new Error('synthetic failure'), { code: 'SYNTH_FAIL' })); if (touchOn?.(s, a)) touched = true; return c.query(s, a); },
        beginTransaction: () => c.beginTransaction(), rollback: () => c.rollback(), release: () => c.release(),
        commit: async () => { await c.commit(); if (touched) throw Object.assign(new Error('synthetic ack loss'), { code: 'PROTOCOL_CONNECTION_LOST' }); },
      };
    },
  });
  const R = new Date();
  adminId = await mkUser();

  await scenario('p2_schema_and_grants', async () => {
    assert.equal(await count('SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE()'), 32);
    assert.equal(await count("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema=DATABASE() AND engine<>'InnoDB'"), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM information_schema.triggers WHERE trigger_schema=DATABASE()'), 7);
    const idx = (await q("SELECT index_name AS i,GROUP_CONCAT(column_name ORDER BY seq_in_index) AS c FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='points_lots' GROUP BY index_name"))[0];
    for (const [i, c] of [['idx_points_lot_due', 'effective_at,matures_at'], ['idx_points_lot_expiry', 'expires_at,id'], ['idx_points_lot_fefo', 'user_id,expires_at,id'], ['uq_points_lot_source', 'source_type,source_ref']]) assert.ok(idx.some(r => r.i === i && r.c === c), i);
    assert.equal((await q("SELECT column_type AS t FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='member_notifications' AND column_name='user_id'"))[0][0].t, 'int');
    const grants = {};
    for (const user of [APP, RO]) grants[user] = (await q("SHOW GRANTS FOR '" + user + "'@'127.0.0.1'"))[0].map(r => Object.values(r)[0]);
    assert.deepEqual(checks.compareGrants(grants[APP], APP_GRANTS, DB), [], 'app grants equal the plan');
    assert.deepEqual(checks.compareReadonlyGrants(grants[RO], RO_TABLES, DB), [], 'readonly grants');
    assert.deepEqual(checks.checkVisibleDatabases((await app.query('SHOW DATABASES'))[0], DB), []);
    const deny = (pool, sql, a = []) => assert.rejects(pool.query(sql, a), denied, sql);
    for (const sql of ['DELETE FROM orders LIMIT 1', 'UPDATE orders SET total_amount=0', 'DELETE FROM order_items LIMIT 1', 'UPDATE order_items SET quantity=1', "INSERT INTO order_items(order_id,quantity,price) VALUES(1,1,1)", 'DELETE FROM member_notifications LIMIT 1', "UPDATE member_notifications SET title='x'", 'DELETE FROM points_lots LIMIT 1', 'UPDATE points_lots SET points=points+1', 'UPDATE points_lots SET matures_at=matures_at', 'UPDATE points_transactions SET reason=reason', 'DROP TABLE member_notifications', 'ALTER TABLE points_lots ADD COLUMN z INT', 'SELECT * FROM mysql.user', 'SELECT * FROM users']) await deny(app, sql);
    for (const sql of ['DELETE FROM member_notifications LIMIT 1', 'UPDATE member_notifications SET read_at=NOW()', "INSERT INTO member_notifications(user_id,event_key,kind,category,reference_id,title,summary,created_at) VALUES(1,'a','b','points','1','t','s',NOW())", 'DELETE FROM points_lots LIMIT 1']) await deny(ro, sql);
    assert.equal((await ro.query('SELECT COUNT(*) AS n FROM member_notifications'))[0][0].n, 0);
    ctx.grants = grants;
  });

  let u1, ord1, ruleA, lot1;
  const NOW1 = new Date();
  await scenario('earn_on_payment_confirmed', async () => {
    ruleA = await setRule({ earn: 1, per: 100, event: 'payment_confirmed', days: 7, name: 'p2 A' });
    u1 = await mkUser(); ord1 = await mkOrder(u1, { items: [[2, 617.25]] });
    const expected = calculateEarn({ earnPoints: 1, perAmount: 100, minOrderAmount: 0 }, 123450); assert.ok(expected > 0); extra.earnPointsForFixture = expected;
    const res = (await hook(ord1, 'payment_confirmed', NOW1)).value;
    assert.equal(res.status, 'posted'); assert.equal(res.points, expected); assert.equal(res.ruleId, ruleA);
    lot1 = await lotRow(res.lotId);
    assert.deepEqual([lot1.ruleId, lot1.points, ms(lot1.m), lot1.e, lot1.x], [ruleA, expected, NOW1.getTime() + 7 * DAY, null, null]);
    const led = await ledger(u1); assert.equal(led.length, 1);
    assert.deepEqual([led[0].type, led[0].pd, led[0].ad, led[0].reason], ['earn', expected, 0, `rule:${ruleA};event:payment_confirmed;basis_cents:123450`]);
    assert.deepEqual(await acct(u1), { p: expected, a: 0, d: 0 }); assert.deepEqual(await notes(u1), [['points_pending', 1]]); await audit(u1);
    // Re-delivery much later, with a changed active rule: the first grant is final and nothing is added.
    const again = (await hook(ord1, 'payment_confirmed', new Date(NOW1.getTime() + 40 * DAY))).value; assert.equal(again.status, 'replayed');
    assert.equal((await ledger(u1)).length, 1); assert.equal(await lotCount(u1), 1); assert.deepEqual(await notes(u1), [['points_pending', 1]]);
    // Two connections deliver the same event at once: exactly one posts, the other replays.
    const uc = await mkUser(), oc = await mkOrder(uc, { items: [[1, 500]] });
    const two = await Promise.allSettled([hook(oc, 'payment_confirmed'), hook(oc, 'payment_confirmed')]);
    assert.deepEqual(two.map(r => r.status), ['fulfilled', 'fulfilled'], JSON.stringify(two.map(r => r.reason?.code)));
    assert.deepEqual(two.map(r => r.value.value.status).sort(), ['posted', 'replayed']);
    assert.equal(await lotCount(uc), 1); assert.equal((await ledger(uc)).length, 1); assert.deepEqual(await notes(uc), [['points_pending', 1]]); await audit(uc);
    extra.concurrentEarnUser = uc;
  });

  let ruleB, u3;
  await scenario('earn_on_completion_and_rule_snapshot', async () => {
    ruleB = await setRule({ earn: 1, per: 100, event: 'order_completed', days: 3, name: 'p2 B' });
    assert.equal((await q('SELECT status FROM points_rules WHERE id=?', [ruleA]))[0][0].status, 'retired');
    u3 = await mkUser(); const ord3 = await mkOrder(u3, { items: [[1, 300]] });
    const early = (await hook(ord3, 'payment_confirmed')).value; assert.deepEqual([early.status, early.reason], ['skipped', 'EVENT_MISMATCH']);
    assert.equal(await lotCount(u3), 0); assert.equal((await ledger(u3)).length, 0);
    const done = (await hook(ord3, 'order_completed')).value; assert.equal(done.status, 'posted'); assert.equal(done.points, 3);
    const l = await lotRow(done.lotId); assert.equal(l.ruleId, ruleB);
    assert.match((await ledger(u3))[0].reason, new RegExp(`^rule:${ruleB};event:order_completed;basis_cents:30000$`));
    // Order 1 was granted under rule A; a completion event under rule B does not change or duplicate it.
    assert.equal((await hook(ord1, 'order_completed')).value.status, 'replayed');
    assert.equal((await lotRow(lot1.id)).ruleId, ruleA); assert.equal(await lotCount(u1), 1); assert.equal((await ledger(u1)).length, 1);
    // The repository still rejects different content under the same event key.
    await assert.rejects(tx(c => P.postEarn(c, { userId: u1, orderId: ord1, points: 99, ruleId: ruleB, maturesAt: new Date(NOW1.getTime() + 7 * DAY), now: NOW1 })), e => e.code === 'POINTS_IDEMPOTENCY_CONFLICT' && e.pointsOutcome === 'rolled_back');
    assert.equal((await lotRow(lot1.id)).points, lot1.points); assert.equal((await ledger(u1)).length, 1);
    await audit(u3);
  });

  await scenario('earn_skips_and_flag_gates', async () => {
    await setRule({ earn: 1, per: 100, min: 5000, event: 'payment_confirmed', days: 7, name: 'p2 min' });
    const u = await mkUser(), snap = async () => [await lotCount(u), (await ledger(u)).length, (await notes(u)).length];
    const small = await mkOrder(u, { items: [[1, 100]] }), cancelled = await mkOrder(u, { status: '已取消', items: [[10, 1000]] });
    const guest = await mkOrder(null, { items: [[10, 1000]] });
    assert.deepEqual([(await hook(small, 'payment_confirmed')).value.reason, (await hook(cancelled, 'payment_confirmed')).value.reason, (await hook(guest, 'payment_confirmed')).value.reason], ['BELOW_THRESHOLD', 'ORDER_CANCELLED', 'NO_MEMBER']);
    assert.deepEqual(await snap(), [0, 0, 0]);
    await app.query("UPDATE points_rules SET status='retired',retired_at=UTC_TIMESTAMP(3) WHERE status='active'");
    const big = await mkOrder(u, { items: [[10, 1000]] });
    assert.equal((await hook(big, 'payment_confirmed')).value.reason, 'NO_ACTIVE_RULE'); assert.deepEqual(await snap(), [0, 0, 0]);
    // Flag gates: with the flag off no SQL runs at all.
    const dead = { query() { throw new Error('SQL touched'); }, getConnection() { throw new Error('SQL touched'); } };
    assert.equal((await life.grantForOrderEvent(dead, { orderId: big, event: 'payment_confirmed' }, { env: {} })).status, 'disabled');
    for (const fn of ['activateDueLots', 'expireDueLots', 'remindExpiring', 'lifecycleStatus']) assert.deepEqual(await life[fn](dead, { env: {} }), { enabled: false });
    // Points flag on, notification flag off: points post, no notification row is written.
    await setRule({ earn: 1, per: 100, event: 'payment_confirmed', days: 7, name: 'p2 plain' });
    const res = (await hook(big, 'payment_confirmed', new Date(), { POINTS_ENABLED: 'true' })).value; assert.equal(res.status, 'posted');
    assert.equal((await notes(u)).length, 0); assert.equal(await lotCount(u), 1); await audit(u);
  });

  await scenario('activation_and_notification', async () => {
    const m1 = ms(lot1.m);
    const early = await life.activateDueLots(app, { env: ENV, now: new Date(m1 - 1), limit: 200 });
    assert.ok(!early.processed.some(x => x.lotId === lot1.id)); assert.equal((await lotRow(lot1.id)).e, null);
    assert.deepEqual(await acct(u1), { p: lot1.points, a: 0, d: 0 });
    const now = new Date(m1 + 3 * DAY);
    const run = await life.activateDueLots(app, { env: ENV, now, limit: 200 });
    assert.deepEqual(run.failed, []); assert.deepEqual(run.unknown, []);
    assert.deepEqual(run.processed.find(x => x.lotId === lot1.id), { lotId: lot1.id, status: 'activated' });
    const l = await lotRow(lot1.id);
    assert.equal(ms(l.e), m1, 'effective_at is matures_at, not the run time'); assert.equal(ms(l.x), expiresAt(new Date(m1), 12).getTime());
    assert.deepEqual(await types(u1), ['earn', 'activate']); assert.deepEqual(await acct(u1), { p: 0, a: lot1.points, d: 0 });
    assert.deepEqual(await notes(u1), [['points_available', 1], ['points_pending', 1]]);
    const s = await summary(u1, now); assert.deepEqual([s.available, s.pending], [lot1.points, 0]); await audit(u1, now);
    const again = await life.activateDueLots(app, { env: ENV, now, limit: 200 });
    assert.equal(again.processed.length, 0); assert.deepEqual(await types(u1), ['earn', 'activate']); assert.deepEqual(await notes(u1), [['points_available', 1], ['points_pending', 1]]);
    const st = await life.lifecycleStatus(app, { env: ENV, now }); assert.equal(st.dueForActivation, 0);
  });

  await scenario('cancelled_source_held', async () => {
    await setRule({ earn: 1, per: 100, event: 'payment_confirmed', days: 7, name: 'p2 cancel' });
    const uc = await mkUser(), ud = await mkUser(), oc = await mkOrder(uc, { items: [[5, 1000]] }), od = await mkOrder(ud, { items: [[5, 1000]] });
    const t0 = new Date(); const lc = (await hook(oc, 'payment_confirmed', t0)).value.lotId, ld = (await hook(od, 'payment_confirmed', t0)).value.lotId;
    await app.query("UPDATE orders SET order_status='已取消' WHERE id=?", [oc]);
    const now = new Date(t0.getTime() + 8 * DAY);
    const run = await life.activateDueLots(app, { env: ENV, now, limit: 200 });
    assert.ok(!run.processed.some(x => x.lotId === lc), 'cancelled source is not promoted'); assert.equal(run.processed.find(x => x.lotId === ld)?.status, 'activated');
    assert.equal((await lotRow(lc)).e, null); assert.deepEqual(await types(uc), ['earn']);
    assert.ok((await life.lifecycleStatus(app, { env: ENV, now })).heldCancelledSource >= 1);
    const unit = (await activateTx(uc, lc, now)).value; assert.equal(unit.status, 'held_cancelled'); assert.deepEqual(await types(uc), ['earn']);
    assert.equal((await acct(uc)).a, 0); await assert.rejects(debit(uc, 1, now), { code: 'POINTS_INSUFFICIENT' });
    assert.equal((await summary(uc, now)).pending, (await lotRow(lc)).points); await audit(uc, now);
    assert.deepEqual(await types(ud), ['earn', 'activate']); await audit(ud, now);
  });

  await scenario('late_activation_and_boundaries', async () => {
    const now = new Date();
    const a = await mkUser(), la = await mkLot(a, 25, new Date(now.getTime() - 400 * DAY), now);
    const run = await life.activateDueLots(app, { env: ENV, now, limit: 200 });
    assert.equal(run.processed.find(x => x.lotId === la.lotId)?.status, 'activated_expired');
    const l = await lotRow(la.lotId); assert.equal(ms(l.x), expiresAt(new Date(ms(l.m)), 12).getTime()); assert.ok(ms(l.x) <= now.getTime());
    assert.deepEqual(await types(a), ['earn', 'activate', 'expire']); assert.deepEqual(await acct(a), { p: 0, a: 0, d: 0 }); assert.deepEqual(await notes(a), []);
    const s = await summary(a, now); assert.deepEqual([s.available, s.pending, s.expiredAwaitingWriteOff], [0, 0, 0]); await audit(a, now);
    const ex = await life.expireDueLots(app, { env: ENV, now, limit: 200 }); assert.ok(!ex.processed.some(x => x.lotId === la.lotId)); assert.equal((await ledger(a)).length, 3);
    // Leap day and month-end boundaries; the 12 calendar months are computed in Asia/Taipei.
    const M = new Date('2024-02-29T10:00:00Z'), X = expiresAt(M, 12), b = await mkUser(), lb = await mkLot(b, 30, M, M);
    assert.equal(X.toISOString(), '2025-02-27T16:00:00.000Z');
    const act = await life.activateDueLots(app, { env: ENV, now: new Date(X.getTime() - 1), limit: 200 }); assert.equal(act.processed.find(x => x.lotId === lb.lotId)?.status, 'activated');
    assert.equal((await lotRow(lb.lotId)).x, '2025-02-27T16:00:00.000000Z'); assert.equal((await summary(b, new Date(X.getTime() - 1))).available, 30);
    const before = await life.expireDueLots(app, { env: ENV, now: new Date(X.getTime() - 1), limit: 200 }); assert.ok(!before.processed.some(x => x.lotId === lb.lotId));
    const at = await life.expireDueLots(app, { env: ENV, now: X, limit: 200 }); assert.equal(at.processed.find(x => x.lotId === lb.lotId)?.status, 'expired');
    assert.deepEqual(await types(b), ['earn', 'activate', 'expire']); assert.equal((await summary(b, X)).available, 0); await audit(b, X);
    const M2 = new Date('2026-08-31T10:00:00Z'), c = await mkUser(), lc = await mkLot(c, 5, M2, M2);
    assert.equal((await life.activateDueLots(app, { env: ENV, now: new Date(M2.getTime() + 3600000), limit: 200 })).processed.find(x => x.lotId === lc.lotId)?.status, 'activated');
    assert.equal((await lotRow(lc.lotId)).x, '2027-08-30T16:00:00.000000Z');
  });

  await scenario('partial_use_then_expiry', async () => {
    const now = new Date(), u = await mkUser(), l = await activeLot(u, 100, 180, now);
    assert.equal((await debit(u, 30, now)).value.status, 'posted'); const E = ms((await lotRow(l.lotId)).x), after = new Date(E + 1000);
    const run = await life.expireDueLots(app, { env: ENV, now: after, limit: 200 });
    assert.deepEqual(run.processed.find(x => x.lotId === l.lotId), { lotId: l.lotId, status: 'expired' });
    const led = await ledger(u); assert.deepEqual(led.map(r => [r.type, r.pd, r.ad]), [['earn', 100, 0], ['activate', -100, 100], ['redeem', 0, -30], ['expire', 0, -70]]);
    assert.equal(await count('SELECT CAST(SUM(points) AS SIGNED) AS n FROM points_allocations WHERE lot_id=?', [l.lotId]), 100);
    assert.deepEqual(await acct(u), { p: 0, a: 0, d: 0 }); const s = await summary(u, after); assert.deepEqual([s.available, s.lifetime.redeemed, s.lifetime.expired], [0, 30, 70]); await audit(u, after);
    await assert.rejects(debit(u, 1, after), { code: 'POINTS_INSUFFICIENT' });
    assert.ok(!(await life.expireDueLots(app, { env: ENV, now: after, limit: 200 })).processed.some(x => x.lotId === l.lotId)); assert.equal((await ledger(u)).length, 4);
  });

  await scenario('activation_and_expiry_races', async () => {
    const now = new Date(), elapsed = t => Date.now() - t;
    // Activation holds the account lock, a debit from a second connection waits and then sees the activated lot.
    const a = await mkUser(); await activeLot(a, 100, 60, now); const lb = await mkLot(a, 50, new Date(now.getTime() - DAY), now);
    const h1 = hold(c => life.activateLot(c, { lotId: lb.lotId, userId: a }, { env: ENV, now: new Date() })); await sleep(200); const t1 = Date.now();
    const [r1, d1] = await Promise.all([h1, debit(a, 120)]);
    assert.equal(r1.value.status, 'activated'); assert.equal(d1.value.status, 'posted'); assert.ok(elapsed(t1) >= 250, 'debit waited for the activation transaction');
    assert.equal(d1.value.allocations.reduce((n, x) => n + x.points, 0), 120); assert.deepEqual(await acct(a), { p: 0, a: 30, d: 0 }); await audit(a);
    // A debit holds the lock, activation waits: the pending lot is still not spendable by that debit.
    const b = await mkUser(); await activeLot(b, 100, 60, now); const lc = await mkLot(b, 40, new Date(now.getTime() - DAY), now);
    const h2 = hold(c => P.postRedemptionDebit(c, { userId: b, need: 60, requestKey: key() })); await sleep(200); const t2 = Date.now();
    const [d2, r2] = await Promise.all([h2, activateTx(b, lc.lotId)]);
    assert.equal(d2.value.status, 'posted'); assert.equal(r2.value.status, 'activated'); assert.ok(elapsed(t2) >= 250); assert.deepEqual(await acct(b), { p: 0, a: 80, d: 0 }); await audit(b);
    // Expiry holds the lock, a debit (clock just before expiry) waits and finds nothing left to take.
    const c0 = await mkUser(), lc0 = await activeLot(c0, 100, 60, now), E = ms((await lotRow(lc0.lotId)).x);
    const h3 = hold(c => life.expireLot(c, { lotId: lc0.lotId, userId: c0 }, { now: new Date(E + 1000) })); await sleep(200);
    const [e3, d3] = await Promise.allSettled([h3, debit(c0, 10, new Date(E - 1000))]);
    assert.equal(e3.status, 'fulfilled'); assert.equal(e3.value.value.status, 'expired'); assert.equal(d3.status, 'rejected'); assert.equal(d3.reason.code, 'POINTS_INSUFFICIENT');
    assert.deepEqual(await types(c0), ['earn', 'activate', 'expire']); assert.equal(await count('SELECT CAST(SUM(points) AS SIGNED) AS n FROM points_allocations WHERE lot_id=?', [lc0.lotId]), 100); await audit(c0, new Date(E + 1000));
    // A debit holds the lock first, expiry then removes only the remainder.
    const d0 = await mkUser(), ld = await activeLot(d0, 100, 60, now), E2 = ms((await lotRow(ld.lotId)).x);
    const h4 = hold(c => P.postRedemptionDebit(c, { userId: d0, need: 30, requestKey: key(), now: new Date(E2 - 1000) })); await sleep(200);
    const [d4, e4] = await Promise.all([h4, tx(c => life.expireLot(c, { lotId: ld.lotId, userId: d0 }, { now: new Date(E2 + 1000) }))]);
    assert.equal(d4.value.status, 'posted'); assert.deepEqual([e4.value.status, e4.value.points], ['expired', 70]);
    assert.deepEqual(await types(d0), ['earn', 'activate', 'redeem', 'expire']); assert.deepEqual(await acct(d0), { p: 0, a: 0, d: 0 }); await audit(d0, new Date(E2 + 1000));
  });

  await scenario('interrupted_batch_and_commit_unknown', async () => {
    const now = new Date(), us = [await mkUser(), await mkUser(), await mkUser()], past = new Date(now.getTime() - 2 * DAY);
    const lots = []; for (const u of us) lots.push((await mkLot(u, 10, past, now)).lotId);
    const faulty = wrap(app, { throwOn: (s, a) => s.startsWith('UPDATE points_lots SET effective_at') && String(a[2]) === lots[1] });
    const run = await life.activateDueLots(faulty, { env: ENV, now, limit: 200 });
    assert.deepEqual(run.failed, [{ lotId: lots[1], code: 'SYNTH_FAIL' }]); assert.deepEqual(run.unknown, []);
    assert.deepEqual(run.failed.filter(x => x.lotId === lots[1]), [{ lotId: lots[1], code: 'SYNTH_FAIL' }]);
    assert.deepEqual([lots[0], lots[2]].map(id => run.processed.find(x => x.lotId === id)?.status), ['activated', 'activated']);
    assert.equal((await lotRow(lots[1])).e, null); assert.deepEqual(await types(us[1]), ['earn']); assert.deepEqual(await acct(us[1]), { p: 10, a: 0, d: 0 }); assert.deepEqual(await notes(us[1]), []); await audit(us[1], now);
    const resume = await life.activateDueLots(app, { env: ENV, now, limit: 200 });
    assert.deepEqual([resume.failed, resume.unknown], [[], []]);
    assert.equal(resume.processed.find(x => x.lotId === lots[1])?.status, 'activated'); assert.ok(!resume.processed.some(x => x.lotId === lots[0] || x.lotId === lots[2]));
    for (const u of us) { assert.deepEqual(await types(u), ['earn', 'activate']); await audit(u, now); }
    // The COMMIT of one unit is acknowledged lost after it really committed: reported unknown, never retried.
    const uu = await mkUser(), lu = (await mkLot(uu, 10, past, now)).lotId; let commits = 0;
    const lossy = wrap(app, { touchOn: (s, a) => { if (s.startsWith('UPDATE points_lots SET effective_at') && String(a[2]) === lu) { commits++; return true; } return false; } });
    const lost = await life.activateDueLots(lossy, { env: ENV, now, limit: 200 });
    assert.deepEqual(lost.failed, []); assert.deepEqual(lost.unknown, [{ lotId: lu, code: 'POINTS_COMMIT_UNKNOWN' }]);
    assert.deepEqual(lost.unknown.filter(x => x.lotId === lu), [{ lotId: lu, code: 'POINTS_COMMIT_UNKNOWN' }]); assert.equal(commits, 1);
    assert.deepEqual(await types(uu), ['earn', 'activate']); assert.ok((await lotRow(lu)).e);
    assert.ok(!(await life.activateDueLots(app, { env: ENV, now, limit: 200 })).processed.some(x => x.lotId === lu)); assert.equal((await ledger(uu)).length, 2); await audit(uu, now);
  });

  await scenario('reminders_30_7_dedupe', async () => {
    const now = new Date(), us = [await mkUser(), await mkUser(), await mkUser(), await mkUser()], lots = [];
    for (const u of us) lots.push((await mkLot(u, 10, new Date(now.getTime() - 345 * DAY), now)).lotId);
    await life.activateDueLots(app, { env: ENV, now, limit: 200 });
    assert.equal((await debit(us[3], 10, now)).value.status, 'posted'); // fully used: nothing left to expire
    const X = ms((await lotRow(lots[0])).x); assert.equal(currentNoticeWindow(new Date(X).toISOString(), new Date(now.getTime() + 14 * DAY)), 7); assert.equal(currentNoticeWindow(new Date(X).toISOString(), now), 30);
    const sweep = async at => { const seen = []; let after = null; for (let i = 0; i < 400; i++) { const r = await life.remindExpiring(app, { env: ENV, now: at, limit: 2, after }); assert.deepEqual([r.failed, r.unknown], [[], []]); seen.push(...r.processed.map(x => x.lotId)); if (!r.nextCursor) return seen; after = r.nextCursor; } throw new Error('cursor did not terminate'); };
    const kinds = async u => (await notes(u)).filter(([k]) => k.startsWith('points_expiring'));
    await sweep(new Date(now.getTime() - 20 * DAY)); for (const u of us) assert.deepEqual(await kinds(u), [], 'no reminder before the 30 day mark');
    const s1 = await sweep(now); for (const id of lots.slice(0, 3)) assert.equal(s1.filter(x => x === id).length, 1, 'each lot visited once'); assert.ok(!s1.includes(lots[3]));
    for (const u of us.slice(0, 3)) assert.deepEqual(await kinds(u), [['points_expiring_30', 1]]); assert.deepEqual(await kinds(us[3]), []);
    await sweep(now); for (const u of us.slice(0, 3)) assert.deepEqual(await kinds(u), [['points_expiring_30', 1]], 'same stage is not repeated');
    const later = new Date(now.getTime() + 14 * DAY); await sweep(later); await sweep(later);
    for (const u of us.slice(0, 3)) assert.deepEqual(await kinds(u), [['points_expiring_30', 1], ['points_expiring_7', 1]]);
    assert.deepEqual(await kinds(us[3]), []);
    for (const u of us.slice(0, 3)) assert.equal(await count("SELECT COUNT(*) AS n FROM member_notifications WHERE user_id=? AND category='points'", [u]), 3);
  });

  await scenario('rollback_with_notification_and_commit_unknown', async () => {
    await setRule({ earn: 1, per: 100, event: 'order_completed', days: 2, name: 'p2 completed' });
    const u = await mkUser(), o = await mkOrder(u, { status: '已出貨', items: [[3, 400]] }), state = async () => [await lotCount(u), (await ledger(u)).length, (await notes(u)).length, await acct(u), (await q('SELECT order_status AS s FROM orders WHERE id=?', [o]))[0][0].s];
    await assert.rejects(tx(async c => { await c.query("UPDATE orders SET order_status='已完成' WHERE id=?", [o]); await life.grantForOrderEvent(c, { orderId: o, event: 'order_completed' }, { env: ENV, now: new Date() }); throw new Error('later order step failed'); }), e => e.pointsOutcome === 'rolled_back');
    assert.deepEqual(await state(), [0, 0, 0, null, '已出貨']);
    const failNote = wrap(app, { throwOn: s => s.startsWith('INSERT INTO member_notifications') });
    await assert.rejects(P.runTransaction(failNote, async c => { await c.query("UPDATE orders SET order_status='已完成' WHERE id=?", [o]); return life.grantForOrderEvent(c, { orderId: o, event: 'order_completed' }, { env: ENV, now: new Date() }); }), e => e.code === 'SYNTH_FAIL' && e.pointsOutcome === 'rolled_back');
    assert.deepEqual(await state(), [0, 0, 0, null, '已出貨'], 'a failing notification rolls back points and the order change');
    // The commit really happens but its acknowledgement is lost: reported unknown, not retried, exactly one grant exists.
    let works = 0, commits = 0;
    const lossy = wrap(app, { touchOn: s => { if (s.startsWith('INSERT INTO points_lots')) { commits++; return true; } return false; } });
    await assert.rejects(P.runTransaction(lossy, async c => { works++; await c.query("UPDATE orders SET order_status='已完成' WHERE id=?", [o]); return life.grantForOrderEvent(c, { orderId: o, event: 'order_completed' }, { env: ENV, now: new Date() }); }), e => e.code === 'POINTS_COMMIT_UNKNOWN' && e.pointsOutcome === 'unknown');
    assert.deepEqual([works, commits], [1, 1]); const st = await state(); assert.deepEqual([st[0], st[1], st[2], st[4]], [1, 1, 1, '已完成']);
    assert.equal((await hook(o, 'order_completed')).value.status, 'replayed'); assert.deepEqual((await state()).slice(0, 3), [1, 1, 1]); await audit(u);
  });

  await scenario('owner_scope_http_and_notifications', async () => {
    const express = require('express'), now = new Date();
    const a = await mkUser(), b = await mkUser(); await activeLot(a, 40, 60, now); await mkLot(b, 5, new Date(now.getTime() + 5 * DAY), now);
    const serve = async env => {
      const { member, mall, admin: adminRouter } = createPointsRouters({ pool: app, env, verifyToken(req, res, next) { const id = Number(req.get('X-Mock-Member')); if (!id) return res.sendStatus(401); req.user = { id, role: req.get('X-Mock-Role') ?? 'member' }; next(); }, verifyAdmin: (req, res, next) => (req.user.role === 'admin' ? next() : res.sendStatus(403)) });
      const ap = express(); ap.use(express.json()); ap.use('/api/member/points', member); ap.use('/api/points-mall', mall); ap.use('/api/admin/points', adminRouter);
      const server = ap.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); const base = 'http://127.0.0.1:' + server.address().port;
      return { call: (p, { method = 'GET', body, user, role } = {}) => fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Mock-Member': String(user) } : {}), ...(role ? { 'X-Mock-Role': role } : {}) }, body: body ? JSON.stringify(body) : undefined }), close: () => new Promise(r => server.close(r)) };
    };
    const off = await serve({}), on = await serve({ POINTS_ENABLED: 'true', POINTS_MALL_ENABLED: 'true' }), lifeOn = await serve({ POINTS_ENABLED: 'true', POINTS_LIFECYCLE_ENABLED: 'true' });
    try {
      const disabled = await off.call('/api/member/points/summary', { user: a }); assert.equal(disabled.status, 503); assert.equal((await disabled.json()).enabled, false);
      assert.equal((await on.call('/api/member/points/summary')).status, 401);
      const sa = await (await on.call('/api/member/points/summary', { user: a })).json(), sb = await (await on.call('/api/member/points/summary', { user: b })).json();
      assert.deepEqual([sa.available, sa.pending, sb.available, sb.pending], [40, 0, 0, 5]);
      const ta = await (await on.call('/api/member/points/transactions', { user: a })).json(), tb = await (await on.call('/api/member/points/transactions', { user: b })).json();
      assert.deepEqual(ta.items.map(x => x.type).sort(), ['activate', 'earn']); assert.deepEqual(tb.items.map(x => x.type), ['earn']);
      assert.ok(ta.items.every(x => !tb.items.some(y => y.id === x.id)));
      const cross = await (await on.call('/api/member/points/transactions?before=' + ta.items[0].id, { user: b })).json(); assert.ok(cross.items.every(x => tb.items.some(y => y.id === x.id)));
      assert.equal((await (await on.call('/api/member/points/expiring?days=365', { user: a })).json()).items.length, 1); assert.equal((await (await on.call('/api/member/points/expiring?days=365', { user: b })).json()).items.length, 0);
      assert.equal((await lifeOn.call('/api/admin/points/lifecycle/status')).status, 401); assert.equal((await lifeOn.call('/api/admin/points/lifecycle/status', { user: a })).status, 403);
      assert.equal((await on.call('/api/admin/points/lifecycle/status', { user: adminId, role: 'admin' })).status, 503);
      const st = await lifeOn.call('/api/admin/points/lifecycle/status', { user: adminId, role: 'admin' }); assert.equal(st.status, 200); assert.equal((await st.json()).enabled, true);
      assert.equal((await lifeOn.call('/api/admin/points/lifecycle/activate', { method: 'POST', body: { limit: 0 }, user: adminId, role: 'admin' })).status, 400);
      assert.equal((await lifeOn.call('/api/admin/points/lifecycle/bogus', { method: 'POST', body: {}, user: adminId, role: 'admin' })).status, 404);
      const ok = await lifeOn.call('/api/admin/points/lifecycle/activate', { method: 'POST', body: { limit: 5 }, user: adminId, role: 'admin' }); assert.equal(ok.status, 200); assert.equal((await ok.json()).enabled, true);
    } finally { await off.close(); await on.close(); await lifeOn.close(); }
    const na = await P.readSnapshot(app, c => N.snapshot(c, a, { category: 'points' })), nb = await P.readSnapshot(app, c => N.snapshot(c, b, { category: 'points' }));
    assert.deepEqual(na.items.map(x => x.kind), ['points_available']); assert.deepEqual(nb.items, []); assert.equal(na.items[0].orderId, null);
    assert.ok(await count('SELECT COUNT(*) AS n FROM member_notifications WHERE user_id=? AND category=?', [a, 'points']) === 1);
  });

  await scenario('explain_lifecycle', async () => {
    const fill = []; for (let i = 0; i < 20; i++) fill.push(await mkUser());
    const lo = Math.min(...fill), n = fill.length;
    await q('SET SESSION cte_max_recursion_depth=5000');
    await q("INSERT INTO points_lots(user_id,source_type,source_ref,points,matures_at,effective_at,expires_at,created_at) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?+(i%?),'admin_grant',CONCAT('fill-',i),10,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)-INTERVAL 1 DAY,UTC_TIMESTAMP(3)+INTERVAL (i%700+1) DAY,UTC_TIMESTAMP(3) FROM s", [lo, n]);
    await q("INSERT INTO points_transactions(user_id,type,idem_key,request_hash,created_at) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?+(i%?),'adjust',SHA2(CONCAT('f',i),256),SHA2('x',256),UTC_TIMESTAMP(3) FROM s", [lo, n]);
    for (const t of ['points_lots', 'points_transactions', 'points_allocations', 'points_accounts', 'orders', 'order_items']) await q('ANALYZE TABLE ' + t);
    const seen = [], rec = { query: (s, a) => { seen.push({ sql: s, args: a }); return app.query(s, a); }, getConnection: async () => { const c = await app.getConnection(); return { query: (s, a) => { seen.push({ sql: s, args: a }); return c.query(s, a); }, beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => c.release() }; } };
    const now = new Date(), probe = await mkUser(), po = await mkOrder(probe, { items: [[2, 700]] });
    await setRule({ earn: 1, per: 100, event: 'payment_confirmed', days: 1, name: 'p2 explain' });
    const calls = [() => hook(po, 'payment_confirmed', now, ENV, rec), () => life.activateDueLots(rec, { env: ENV, now: new Date(now.getTime() + 3 * DAY), limit: 50 }), () => life.expireDueLots(rec, { env: ENV, now, limit: 50 }), () => life.remindExpiring(rec, { env: ENV, now, limit: 50 }), () => life.lifecycleStatus(rec, { env: ENV, now })];
    for (const fn of calls) { const result = await fn(); if (result.failed) assert.deepEqual([result.failed, result.unknown], [[], []], 'captured lifecycle call succeeded'); }
    const unique = new Map(); for (const s of seen) { const k = s.sql.replace(/\s+/g, ' '); if (/^\s*SELECT/i.test(s.sql) && !unique.has(k)) unique.set(k, s); }
    const report = [];
    for (const [sql, s] of unique) {
      const [plan] = await q('EXPLAIN ' + s.sql, s.args);
      report.push({ scope: /user_id=\?/.test(sql) || /FROM orders|FROM order_items|FROM points_redemption_orders|FROM points_rules/.test(sql) || /FROM points_transactions WHERE idem_key/.test(sql) ? 'member_or_key' : 'scheduler', sql: sql.slice(0, 110), access: plan.map(r => ({ table: r.table, type: r.type, key: r.key, possible: r.possible_keys, rows: Number(r.rows), filtered: Number(r.filtered) })) });
    }
    extra.explain = report;
    extra.tableRows = { points_lots: await count('SELECT COUNT(*) AS n FROM points_lots'), points_transactions: await count('SELECT COUNT(*) AS n FROM points_transactions'), points_allocations: await count('SELECT COUNT(*) AS n FROM points_allocations') };
    extra.schedulerScans = report.filter(r => r.scope === 'scheduler').flatMap(r => r.access.filter(a => a.type === 'ALL').map(a => ({ sql: r.sql, ...a })));
    const bad = report.filter(r => r.scope === 'member_or_key').flatMap(r => r.access.filter(a => a.type === 'ALL' && a.rows > 200).map(a => ({ sql: r.sql, ...a })));
    extra.explainMemberFullScans = bad;
    assert.ok(report.length >= 8, 'captured ' + report.length); assert.ok(extra.tableRows.points_lots > 2500 && extra.tableRows.points_transactions > 2500);
    assert.deepEqual(bad, [], 'per-member / key queries must not scan large tables: ' + JSON.stringify(bad));
  });
}

module.exports = { names, selectCases, APP_GRANTS, RO_TABLES, DB, PORT, DIR };

if (require.main === module) {
  if (process.argv[2] !== '--run') console.log(JSON.stringify({ mode: 'PLAN', host: '127.0.0.1', port: PORT, database: DB, datadir: path.join(ROOT, 'data'), accounts: [APP, RO], tests: selectCases(process.argv.slice(2).length ? process.argv.slice(2) : ['--only', '9-14']), ddlExecuted: false }));
  else {
    let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', s => (text += s));
    process.stdin.on('end', async () => {
      try { const selected = selectCases(process.argv.slice(3)); const input = JSON.parse(text); text = ''; const result = await run(input, selected); console.log(JSON.stringify(result)); if (result.status !== 'PASS') process.exitCode = 1; }
      catch { console.log('{"status":"FAIL","errorClass":"INPUT_REJECTED","automaticRetry":false}'); process.exitCode = 1; }
    });
  }
}
