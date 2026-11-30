'use strict';
// One-shot dedicated fixture for the points foundation (P1). Real SQL repository and routes against a
// brand-new synthetic MySQL 8.4.11 instance on 127.0.0.1:33316. It never opens an existing instance,
// never retries, and never cleans up a failed run.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const schema = require('../../verification/initialize-member-synthetic.cjs');
const P = require('../services/points-repository');
const checks = require('./points-innodb-checks.cjs');
const { createPointsRouters } = require('../routes/points');

const DIR = 'mysql8-points-innodb-4', SUFFIX = '7b3d1e60';
const ROOT = path.resolve(__dirname, '../../tmp/' + DIR), DB = 'cosmetic_test_points_20261022_' + SUFFIX, PORT = 33316;
const APP = 'pt_app_' + SUFFIX, RO = 'pt_ro_' + SUFFIX, PIPE = 'CosmeticPoints' + PORT + 'Bootstrap';
const HASH = 'd36b7c102702626511c96836a2cdf469fc62fb9959c768b47b87a3df189fb548';
const BINARY_HASH = 'b83561f885785133b79cfe53f225dffbdbdec160ea54b5245cfb30cc7a440fa7';
const POINTS_TABLES = ['points_rules', 'points_lots', 'points_transactions', 'points_allocations', 'points_accounts', 'points_redemption_items', 'points_redemption_orders', 'points_admin_audit'];
const names = ['schema_011_objects', 'earn_idempotent', 'earn_conflict', 'pending_not_spendable', 'fefo_cross_lot', 'insufficient_no_partial', 'concurrent_debits', 'allocation_ledger_consistent', 'inconsistency_detected', 'rollback_atomic', 'commit_unknown', 'bigint_cursor', 'owner_scope', 'admin_and_mall_sql', 'least_privilege_immutability', 'explain_indexes'];
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

async function run(input, only = null) {
  const plan = only ?? names;
  const runId = crypto.randomUUID(), results = [], pools = [];
  let stage = 'preflight', connection, uuid, partial = false, environment, schemaEvidence, grantsEvidence, started = false, extra = {}, stopper = null;
  const out = path.join(ROOT, 'points-result-' + runId + '.json');
  try {
    validate(input); assert.ok(!fs.existsSync(ROOT)); await freePort();
    const repo = path.resolve(__dirname, '../..'), alias = path.join(process.env.LOCALAPPDATA, 'Temp/cosmetic-p3-readonly-link').replaceAll('\\', '/');
    assert.equal(fs.realpathSync(alias), fs.realpathSync(path.join(repo, 'tmp')));
    const executable = alias + '/mysql8/mysql-8.4.11-winx64/bin/mysqld.exe'; assert.equal(hash(fs.readFileSync(executable)), BINARY_HASH);
    const text = fs.readFileSync(path.join(repo, 'tmp/mysql8-p3-recovery-work/member-schema.sql'), 'utf8'); assert.equal(hash(text), HASH);
    const original = JSON.parse(fs.readFileSync(path.join(repo, 'tmp/mysql8-p3-recovery-work/schema-export-before.json'), 'utf8'));
    const statements = schema.splitSQL(text); assert.equal(statements.length, 28);
    const tables = statements.filter(s => s.startsWith('CREATE TABLE ')); assert.equal(tables.length, 23);
    stage = 'private_directory';
    const safePath = ROOT.replaceAll("'", "''");
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop';$p='${safePath}';if(Test-Path -LiteralPath $p){throw 'Target exists'};$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($s in @($sid.Value,'S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($s)),'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};[void][IO.Directory]::CreateDirectory($p,$acl);$read=Get-Acl -LiteralPath $p;if(-not $read.AreAccessRulesProtected){throw 'ACL mismatch'}`], { windowsHide: true, stdio: 'pipe' }); partial = true;
    const target = alias + '/' + DIR, config = target + '/my.ini', log = path.join(ROOT, 'points.err.log');
    fs.writeFileSync(path.join(ROOT, 'my.ini'), `[mysqld]\nbasedir=${alias}/mysql8/mysql-8.4.11-winx64\ndatadir=${target}/data\nport=${PORT}\nbind-address=127.0.0.1\npid-file=${target}/points.pid\nlog-error=${target}/points.err.log\nmysqlx=OFF\nevent-scheduler=OFF\nskip-replica-start\npersisted-globals-load=OFF\nupgrade=NONE\nskip-log-bin\ngeneral-log=OFF\nslow-query-log=OFF\ntransaction-isolation=REPEATABLE-READ\ninnodb-deadlock-detect=ON\nsql-mode=STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION\nnamed-pipe=ON\nsocket=${PIPE}\n`, { flag: 'wx' });
    stage = 'initialize_new_datadir'; execFileSync(executable, ['--defaults-file=' + config, '--initialize-insecure'], { windowsHide: true, stdio: 'pipe', timeout: 60000 });
    uuid = fs.readFileSync(path.join(ROOT, 'data/auto.cnf'), 'utf8').match(/server-uuid=([a-f0-9-]+)/i)?.[1]; assert.match(uuid, /^[a-f0-9-]{36}$/);
    assert.ok(!['ec5a8106-cc6d-11f1-9085-bcfce7f2591c', '0226672a-ce18-11f1-8815-bcfce7f2591c'].includes(uuid));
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
    const grantSql = [];
    for (const [t, spec] of Object.entries(APP_GRANTS)) grantSql.push('GRANT ' + spec + ' ON `' + DB + '`.' + t + " TO '" + APP + "'@'127.0.0.1'");
    for (const t of POINTS_TABLES) grantSql.push('GRANT SELECT ON `' + DB + '`.' + t + " TO '" + RO + "'@'127.0.0.1'");
    for (const sql of grantSql) await q(sql);
    stage = 'tcp_start'; await q('SHUTDOWN'); connection.destroy(); connection = null; await waitLog(log, offset, /Shutdown complete/);
    for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
    assert.ok(!fs.existsSync(path.join(ROOT, 'points.pid'))); offset = fs.statSync(log).size; start(['--skip-networking=OFF']); await waitLog(log, offset, new RegExp('ready for connections.*port: ' + PORT));
    const make = (user, password, limit = 6) => { const pool = mysql.createPool({ host: '127.0.0.1', port: PORT, database: DB, user, password, connectTimeout: 5000, multipleStatements: false, connectionLimit: limit, timezone: 'Z', dateStrings: true }); pools.push(pool); return pool; };
    const admin = make('root', input.seedPassword), app = make(APP, input.appPassword), ro = make(RO, input.roPassword);
    q = (sql, args) => admin.query({ sql, timeout: 30000 }, args);
    const [[identity]] = await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS host,@@event_scheduler AS scheduler,@@log_bin AS binlog,@@transaction_isolation AS isolation,@@innodb_deadlock_detect AS dd,@@sql_mode AS sqlMode');
    assert.equal(identity.uuid, uuid); assert.equal(Number(identity.port), PORT); assert.equal(identity.host, '127.0.0.1'); assert.equal(identity.scheduler, 'OFF'); assert.equal(Number(identity.binlog), 0); assert.match(identity.sqlMode, /STRICT/);
    for (const [pool, user] of [[app, APP], [ro, RO]]) { const [[who]] = await pool.query('SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS roles'); assert.equal(who.account, user + '@127.0.0.1'); assert.equal(who.roles, 'NONE'); }
    environment = { version: identity.version, uuidMasked: uuid.slice(0, 8) + '...' + uuid.slice(-4), datadir: fs.realpathSync(path.join(ROOT, 'data')), port: PORT, database: DB, loopbackOnly: true, eventScheduler: identity.scheduler, binlog: identity.binlog, isolation: identity.isolation, deadlockDetect: identity.dd };
    stopper = () => q('SHUTDOWN'); stage = 'fixtures';
    const ctx = { runId, admin, app, ro, q, results, setStage: s => (stage = s), extra, grantSql, only };
    await executeTests(ctx);
    grantsEvidence = ctx.grants; schemaEvidence = ctx.schemaEvidence;
    stage = 'normal_shutdown'; await q('SHUTDOWN'); await waitLog(log, offset, /Shutdown complete/);
    for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100);
    assert.ok(!fs.existsSync(path.join(ROOT, 'points.pid'))); started = false;
    const result = { status: 'PASS', runId, environment, schemaEvidence, grantsEvidence, extra, mode: only ? 'ONLY' : 'FULL', selected: plan, tests: plan.length, pass: results.length, fail: 0, notRun: 0, results, shutdownConfirmed: true, automaticRetry: false, automaticCleanup: false, realMailSent: false, lineApiCalled: false };
    fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); return result;
  } catch (e) {
    const inTest = plan.includes(stage), failedAt = stage;
    if (stopper) { try { await stopper(); for (let i = 0; fs.existsSync(path.join(ROOT, 'points.pid')) && i < 100; i++) await sleep(100); started = fs.existsSync(path.join(ROOT, 'points.pid')); } catch {} }
    const result = { status: 'FAIL', runId, failedStage: failedAt, errorClass: /^[A-Z0-9_]+$/.test(e.code || '') ? e.code : 'ASSERTION_FAILED', message: String(e.message).slice(0, 400), assertion: e.code === 'ERR_ASSERTION' ? { operator: e.operator, expected: String(e.expected).slice(0, 300), actual: String(e.actual).slice(0, 300) } : undefined, stack: String(e.stack).split('\n').slice(0, 6), environment, extra, pass: results.length, fail: inTest ? 1 : 0, notRun: plan.length - results.length - (inTest ? 1 : 0), results, artifactsPreserved: partial, instanceMayBeRunning: started, automaticRetry: false, automaticCleanup: false, realMailSent: false, lineApiCalled: false };
    if (partial) try { fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); } catch {}
    return result;
  } finally {
    if (connection) connection.destroy();
    for (const pool of pools) try { await pool.end(); } catch {}
    for (const k of ['seedPassword', 'appPassword', 'roPassword']) input[k] = null;
  }
}

// Mirrors the grant plan documented at the end of 011_member_points.proposed.sql. products is the
// stand-in for the existing application grant (read only here: P1 never changes stock).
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
};
const DENIED = ['ER_TABLEACCESS_DENIED_ERROR', 'ER_COLUMNACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_ERROR'];
const denied = e => DENIED.includes(e.code);

async function executeTests(ctx) {
  const { runId, admin, app, ro, q, results, setStage, extra, grantSql, only } = ctx;
  const DAY = 86400000;
  let keyN = 0; const key = () => 'k-' + runId + '-' + String(++keyN).padStart(4, '0');
  async function scenario(name, fn) { if (only && !only.includes(name)) return; setStage(name); await fn(); results.push({ name, status: 'PASS' }); }
  async function mkUser() { const [r] = await q("INSERT INTO users(name,email,password,phone,role,status,is_deleted) VALUES(?,?,?,?,'member','active',0)", ['Synthetic ' + runId, runId + '-' + (++keyN) + '@example.test', 'x'.repeat(60), '0912345678']); return r.insertId; }
  async function mkOrder(userId) { const [r] = await q("INSERT INTO orders(user_id,receiver_name,total_amount,order_status,payment_status,payment_method) VALUES(?,'Synthetic',100,'已成立','未付款','bank_transfer')", [userId]); return r.insertId; }
  const tx = work => P.runTransaction(app, work);
  // Fixture helper: P2 will own real activation; this mimics its writes under the same grants.
  async function lot(userId, points, { active = true, expDays = 100 } = {}) {
    const orderId = await mkOrder(userId);
    const { value } = await tx(c => P.postEarn(c, { userId, orderId, points, ruleId: null, maturesAt: new Date() }));
    if (active) await tx(async c => {
      const eff = new Date(Date.now() - 10 * DAY), exp = new Date(Date.now() + expDays * DAY);
      const [u] = await c.query('UPDATE points_lots SET effective_at=?,expires_at=? WHERE id=? AND effective_at IS NULL', [P.sqlUtc(eff), P.sqlUtc(exp), value.lotId]);
      assert.equal(u.affectedRows, 1);
      const k = P.ledgerKey('activate', userId, value.lotId);
      await c.query("INSERT INTO points_transactions(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,created_at) VALUES(?,'activate',?,?,0,?,?,?,?,UTC_TIMESTAMP(3))", [userId, -points, points, value.lotId, orderId, k, P.sha256('activate' + value.lotId)]);
      await c.query('UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points+?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?', [points, points, userId]);
    });
    return { orderId, lotId: value.lotId };
  }
  const debit = (userId, need, k = key(), orderId = null) => tx(c => P.postRedemptionDebit(c, { userId, need, requestKey: k, orderId }));
  const count = async (sql, a) => Number((await q(sql, a))[0][0].n);
  const snapshotCounts = async userId => ({
    txns: await count('SELECT COUNT(*) AS n FROM points_transactions WHERE user_id=?', [userId]),
    allocs: await count('SELECT COUNT(*) AS n FROM points_allocations a JOIN points_transactions t ON t.id=a.txn_id WHERE t.user_id=?', [userId]),
    lots: await count('SELECT COUNT(*) AS n FROM points_lots WHERE user_id=?', [userId]),
    cache: (await q('SELECT pending_points AS p,available_points AS a,debt_points AS d,version AS v FROM points_accounts WHERE user_id=?', [userId]))[0][0],
  });
  const summary = userId => P.readSnapshot(app, c => P.getSummary(c, userId));
  const audit = userId => P.readSnapshot(app, c => P.reconcileMember(c, userId));
  async function serve(env, pool, role) {
    const express = require('express');
    const { member, mall, admin: adminRouter } = createPointsRouters({
      pool, env,
      verifyToken(req, res, next) { const id = Number(req.get('X-Mock-Member')); if (!id) return res.sendStatus(401); req.user = { id, role: req.get('X-Mock-Role') ?? 'member' }; next(); },
      verifyAdmin: (req, res, next) => (req.user.role === 'admin' ? next() : res.sendStatus(403)),
    });
    const a = express(); a.use(express.json());
    a.use('/api/member/points', member); a.use('/api/points-mall', mall); a.use('/api/admin/points', adminRouter);
    const server = a.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    return {
      call: (p, { method = 'GET', body, user, role: r } = {}) => fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Mock-Member': String(user) } : {}), ...(r ? { 'X-Mock-Role': r } : {}) }, body: body ? JSON.stringify(body) : undefined }),
      close: () => new Promise(r => server.close(r)),
    };
  }
  const on = { POINTS_ENABLED: 'true', POINTS_MALL_ENABLED: 'true' };
  // The two last scenarios need an allocation row, a FEFO debit and an audit row. A full run already
  // has them; with --only this builds the minimum synthetic equivalent and records it in the result.
  async function ensureDependencies() {
    const made = [];
    if (!fefoTxn) {
      fefoUser = await mkUser();
      await lot(fefoUser, 50, { expDays: 300 }); await lot(fefoUser, 30, { expDays: 40 }); await lot(fefoUser, 20, { expDays: 100 });
      fefoTxn = (await debit(fefoUser, 60, key(), await mkOrder(fefoUser))).value.txnId; made.push('fefo_member_3_lots_one_debit_60');
    }
    if (await count('SELECT COUNT(*) AS n FROM points_admin_audit') === 0) {
      await app.query("INSERT INTO points_admin_audit(actor_user_id,action,target_type,target_ref,created_at) VALUES(?,'fixture','synthetic',?,UTC_TIMESTAMP(3))", [fefoUser, runId.slice(0, 8)]); made.push('one_audit_row');
    }
    extra.dependencies = made;
    assert.ok(await count('SELECT COUNT(*) AS n FROM points_allocations') > 0 && await count('SELECT COUNT(*) AS n FROM points_admin_audit') > 0);
  }

  // Stress the 2^53 boundary for every later scenario: ids cross 9007199254740992 during the run.
  await q('ALTER TABLE points_transactions AUTO_INCREMENT=9007199254740985');
  await q('ALTER TABLE points_lots AUTO_INCREMENT=9007199254740985');

  await scenario('schema_011_objects', async () => {
    const DBN = (await q('SELECT DATABASE() AS d'))[0][0].d;
    const [cols] = await q('SELECT table_name AS t,column_name AS c,column_type AS ct,is_nullable AS n,extra AS x,collation_name AS co FROM information_schema.columns WHERE table_schema=?', [DBN]);
    const col = (t, c) => cols.find(r => r.t === t && r.c === c);
    const parent = { users: col('users', 'id').ct, products: col('products', 'id').ct, orders: col('orders', 'id').ct };
    assert.deepEqual(parent, { users: 'int', products: 'int', orders: 'int' });
    for (const [t, c, p] of [['points_rules', 'created_by', 'users'], ['points_lots', 'user_id', 'users'], ['points_transactions', 'user_id', 'users'], ['points_transactions', 'actor_user_id', 'users'], ['points_transactions', 'order_id', 'orders'], ['points_accounts', 'user_id', 'users'], ['points_redemption_items', 'product_id', 'products'], ['points_redemption_items', 'updated_by', 'users'], ['points_redemption_orders', 'order_id', 'orders'], ['points_redemption_orders', 'user_id', 'users'], ['points_redemption_orders', 'product_id', 'products'], ['points_admin_audit', 'actor_user_id', 'users']])
      assert.equal(col(t, c).ct, parent[p], t + '.' + c);
    for (const [t, c] of [['points_lots', 'id'], ['points_transactions', 'id'], ['points_allocations', 'id'], ['points_allocations', 'txn_id'], ['points_allocations', 'lot_id'], ['points_transactions', 'lot_id'], ['points_redemption_orders', 'debit_txn_id']]) assert.equal(col(t, c).ct, 'bigint unsigned', t + '.' + c);
    for (const [t, c] of [['points_lots', 'effective_at'], ['points_lots', 'expires_at'], ['points_lots', 'matures_at'], ['points_lots', 'voided_at'], ['points_transactions', 'created_at'], ['points_allocations', 'created_at'], ['points_accounts', 'updated_at'], ['points_rules', 'created_at']]) assert.equal(col(t, c).ct, 'datetime(3)', t + '.' + c);
    assert.match(col('points_rules', 'active_slot').x, /STORED GENERATED/);
    const [tabs] = await q('SELECT table_name AS t,engine AS e,table_collation AS co FROM information_schema.tables WHERE table_schema=?', [DBN]);
    assert.equal(tabs.length, 32); assert.ok(tabs.every(r => r.e === 'InnoDB'));
    for (const t of POINTS_TABLES) assert.equal(tabs.find(r => r.t === t).co, 'utf8mb4_0900_ai_ci', t);
    assert.equal(col('points_transactions', 'idem_key').co, 'ascii_bin'); assert.equal(col('points_lots', 'source_ref').co, 'ascii_bin');
    const [idx] = await q('SELECT table_name AS t,index_name AS i,non_unique AS nu,GROUP_CONCAT(column_name ORDER BY seq_in_index) AS c FROM information_schema.statistics WHERE table_schema=? AND table_name LIKE ? GROUP BY table_name,index_name,non_unique', [DBN, 'points\\_%']);
    const has = (t, i, nu, c) => assert.ok(idx.some(r => r.t === t && r.i === i && Number(r.nu) === nu && r.c === c), t + '.' + i);
    has('points_rules', 'uq_points_rule_active', 0, 'active_slot'); has('points_lots', 'uq_points_lot_source', 0, 'source_type,source_ref'); has('points_lots', 'idx_points_lot_fefo', 1, 'user_id,expires_at,id');
    has('points_transactions', 'uq_points_txn_idem', 0, 'idem_key'); has('points_transactions', 'idx_points_txn_user', 1, 'user_id,id'); has('points_allocations', 'uq_points_alloc', 0, 'txn_id,lot_id'); has('points_allocations', 'idx_points_alloc_lot', 1, 'lot_id');
    const [fks] = await q('SELECT constraint_name AS n,table_name AS t,referenced_table_name AS r FROM information_schema.key_column_usage WHERE table_schema=? AND referenced_table_name IS NOT NULL AND table_name LIKE ?', [DBN, 'points\\_%']);
    assert.equal(fks.length, 17);
    const [trg] = await q('SELECT trigger_name AS n,event_object_table AS t,action_timing AS tm,event_manipulation AS e FROM information_schema.triggers WHERE trigger_schema=? ORDER BY trigger_name', [DBN]);
    assert.deepEqual(trg.map(r => r.n), ['trg_points_alloc_no_delete', 'trg_points_alloc_no_update', 'trg_points_audit_no_delete', 'trg_points_audit_no_update', 'trg_points_lot_pin', 'trg_points_txn_no_delete', 'trg_points_txn_no_update']);
    assert.ok(trg.every(r => r.tm === 'BEFORE'));
    const [chk2] = await q("SELECT cc.constraint_name AS n,tc.table_name AS t,tc.enforced AS e FROM information_schema.check_constraints cc JOIN information_schema.table_constraints tc ON tc.constraint_schema=cc.constraint_schema AND tc.constraint_name=cc.constraint_name WHERE cc.constraint_schema=? AND tc.table_name LIKE 'points\\_%'", [DBN]);
    assert.ok(chk2.length === 14 && chk2.every(r => r.e === 'YES'), 'check constraints enforced: ' + chk2.length);
    extra.schemaChecks = { fkCount: fks.length, triggers: trg.length, checks: chk2.length, tables: tabs.length };
  });

  let u1, ord1;
  await scenario('earn_idempotent', async () => {
    u1 = await mkUser(); ord1 = await mkOrder(u1);
    const input = { userId: u1, orderId: ord1, points: 120, ruleId: null, maturesAt: new Date() };
    const a = await tx(c => P.postEarn(c, input)), b = await tx(c => P.postEarn(c, input));
    assert.equal(a.value.status, 'posted'); assert.equal(b.value.status, 'replayed'); assert.equal(b.value.txnId, a.value.txnId);
    const s = await snapshotCounts(u1); assert.equal(s.lots, 1); assert.equal(s.txns, 1); assert.equal(s.cache.p, 120); assert.equal(s.cache.v, 1);
    const [r1, r2] = await Promise.allSettled([tx(c => P.postEarn(c, input)), tx(c => P.postEarn(c, input))]);
    assert.deepEqual([r1.status, r2.status], ['fulfilled', 'fulfilled']); assert.equal((await snapshotCounts(u1)).lots, 1);
    const o2 = await mkOrder(u1), twin = { userId: u1, orderId: o2, points: 5, ruleId: null, maturesAt: new Date() };
    const both = await Promise.allSettled([tx(c => P.postEarn(c, twin)), tx(c => P.postEarn(c, twin))]);
    assert.ok(both.every(r => r.status === 'fulfilled')); assert.deepEqual(both.map(r => r.value.value.status).sort(), ['posted', 'replayed']);
    assert.equal((await snapshotCounts(u1)).lots, 2);
  });
  await scenario('earn_conflict', async () => {
    const before = await snapshotCounts(u1);
    await assert.rejects(tx(c => P.postEarn(c, { userId: u1, orderId: ord1, points: 121, ruleId: null, maturesAt: new Date() })), e => e.code === 'POINTS_IDEMPOTENCY_CONFLICT' && e.status === 409 && e.pointsOutcome === 'rolled_back');
    assert.deepEqual(await snapshotCounts(u1), before);
  });
  await scenario('pending_not_spendable', async () => {
    const u = await mkUser(); await lot(u, 100, { active: false });
    const before = await snapshotCounts(u);
    await assert.rejects(debit(u, 1), { code: 'POINTS_INSUFFICIENT' });
    assert.deepEqual(await snapshotCounts(u), before);
    let s = await summary(u); assert.deepEqual([s.pending, s.available], [100, 0]);
    const v = await mkUser(); await lot(v, 40, { expDays: -0.05 });
    s = await summary(v); assert.deepEqual([s.pending, s.available, s.expiredAwaitingWriteOff], [0, 0, 40]);
    await assert.rejects(debit(v, 1), { code: 'POINTS_INSUFFICIENT' });
    assert.equal((await audit(v)).ok, true);
  });
  let fefoUser, fefoTxn;
  await scenario('fefo_cross_lot', async () => {
    fefoUser = await mkUser();
    const a = await lot(fefoUser, 50, { expDays: 300 }), b = await lot(fefoUser, 30, { expDays: 40 }), c = await lot(fefoUser, 20, { expDays: 100 });
    const order = await mkOrder(fefoUser);
    const r = (await debit(fefoUser, 60, key(), order)).value; fefoTxn = r.txnId;
    assert.deepEqual(r.allocations, [{ lotId: b.lotId, points: 30 }, { lotId: c.lotId, points: 20 }, { lotId: a.lotId, points: 10 }]);
    const stored = await P.readSnapshot(app, cn => P.listAllocations(cn, fefoUser, fefoTxn));
    assert.deepEqual(stored.map(x => [x.lotId, x.points]), [[b.lotId, 30], [c.lotId, 20], [a.lotId, 10]]);
    const s = await summary(fefoUser); assert.deepEqual([s.available, s.lifetime.redeemed], [40, 60]);
    const left = (await q('SELECT CAST(l.id AS CHAR) AS id,l.points-COALESCE(SUM(a.points),0) AS rem FROM points_lots l LEFT JOIN points_allocations a ON a.lot_id=l.id WHERE l.user_id=? GROUP BY l.id', [fefoUser]))[0];
    assert.deepEqual(Object.fromEntries(left.map(x => [x.id, Number(x.rem)])), { [a.lotId]: 40, [b.lotId]: 0, [c.lotId]: 0 });
    assert.equal((await q('SELECT order_id FROM points_transactions WHERE id=?', [fefoTxn]))[0][0].order_id, order);
  });
  await scenario('insufficient_no_partial', async () => {
    const before = await snapshotCounts(fefoUser);
    await assert.rejects(debit(fefoUser, 41), e => e.code === 'POINTS_INSUFFICIENT' && e.status === 409 && e.pointsOutcome === 'rolled_back');
    assert.deepEqual(await snapshotCounts(fefoUser), before);
    await assert.rejects(debit(fefoUser, 0), { code: 'POINTS_AMOUNT_INVALID' });
    await assert.rejects(tx(c => P.postRedemptionDebit(c, { userId: fefoUser, need: 1, requestKey: 'short' })), { code: 'POINTS_IDEMPOTENCY_INVALID' });
    assert.deepEqual(await snapshotCounts(fefoUser), before);
  });
  await scenario('concurrent_debits', async () => {
    const u = await mkUser(); await lot(u, 100);
    const two = await Promise.allSettled([debit(u, 60), debit(u, 60)]);
    assert.deepEqual(two.map(r => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(two.find(r => r.status === 'rejected').reason.code, 'POINTS_INSUFFICIENT');
    let s = await summary(u); assert.equal(s.available, 40); assert.equal((await audit(u)).ok, true);
    const v = await mkUser(); await lot(v, 100);
    const four = await Promise.allSettled([1, 2, 3, 4].map(() => debit(v, 30)));
    assert.equal(four.filter(r => r.status === 'fulfilled').length, 3);
    assert.ok(four.filter(r => r.status === 'rejected').every(r => r.reason.code === 'POINTS_INSUFFICIENT'), 'no deadlock/timeout errors');
    s = await summary(v); assert.equal(s.available, 10); assert.equal((await audit(v)).ok, true);
    const w = await mkUser(); await lot(w, 100); const same = key();
    const dup = await Promise.allSettled([debit(w, 30, same), debit(w, 30, same)]);
    assert.ok(dup.every(r => r.status === 'fulfilled')); assert.deepEqual(dup.map(r => r.value.value.status).sort(), ['posted', 'replayed']);
    assert.equal((await snapshotCounts(w)).allocs, 1); assert.equal((await summary(w)).available, 70);
    await assert.rejects(debit(w, 31, same), { code: 'POINTS_IDEMPOTENCY_CONFLICT' });
    const x = await mkUser(), y = await mkUser(); await lot(x, 50); await lot(y, 50);
    const cross = await Promise.allSettled([debit(x, 50), debit(y, 50), debit(x, 1), debit(y, 1)]);
    assert.equal(cross.filter(r => r.status === 'fulfilled').length, 2);
    assert.ok(cross.filter(r => r.status === 'rejected').every(r => r.reason.code === 'POINTS_INSUFFICIENT'));
  });
  await scenario('allocation_ledger_consistent', async () => {
    for (const u of [u1, fefoUser]) { const r = await audit(u); assert.equal(r.ok, true, JSON.stringify(r.issues)); }
    const all = await q("SELECT t.id FROM points_transactions t LEFT JOIN (SELECT txn_id,SUM(points) s FROM points_allocations GROUP BY txn_id) a ON a.txn_id=t.id WHERE t.type='redeem' AND COALESCE(a.s,0)<>-t.available_delta");
    assert.equal(all[0].length, 0);
  });
  await scenario('inconsistency_detected', async () => {
    const g = await mkUser(), g2 = await lot(g, 100);
    const earnTxn = (await q("SELECT CAST(id AS CHAR) AS id FROM points_transactions WHERE user_id=? AND type='earn'", [g]))[0][0].id;
    await q('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,10,UTC_TIMESTAMP(3))', [earnTxn, g2.lotId]);
    await assert.rejects(summary(g), e => e.code === 'POINTS_LEDGER_INCONSISTENT' && e.status === 503);
    const rep = await audit(g); assert.equal(rep.ok, false); assert.ok(rep.issues.some(i => i.code === 'TXN_ALLOCATION_MISMATCH')); assert.ok(rep.issues.some(i => i.code === 'LOTS_LEDGER_MISMATCH'));
    const srv = await serve(on, app);
    try {
      const res = await srv.call('/api/member/points/summary', { user: g });
      assert.equal(res.status, 503); const body = await res.json(); assert.equal(body.code, 'POINTS_LEDGER_INCONSISTENT'); assert.equal(body.available, undefined);
    } finally { await srv.close(); }
    const h = await mkUser(); await lot(h, 100);
    await app.query('UPDATE points_accounts SET available_points=999 WHERE user_id=?', [h]);
    assert.equal((await summary(h)).available, 100);
    assert.ok((await audit(h)).issues.some(i => i.code === 'ACCOUNT_LEDGER_MISMATCH'));
  });
  await scenario('rollback_atomic', async () => {
    const u = await mkUser(); await lot(u, 100); const before = await snapshotCounts(u);
    await assert.rejects(tx(async c => { await P.postRedemptionDebit(c, { userId: u, need: 10, requestKey: key() }); throw new Error('stock update failed'); }), e => e.pointsOutcome === 'rolled_back' && e.message === 'stock update failed');
    assert.deepEqual(await snapshotCounts(u), before);
    const k = key();
    await assert.rejects(tx(async c => { await P.postRedemptionDebit(c, { userId: u, need: 10, requestKey: k }); await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(1,1,1,UTC_TIMESTAMP(3))'); }), e => e.pointsOutcome === 'rolled_back');
    assert.deepEqual(await snapshotCounts(u), before);
    assert.equal((await debit(u, 10, k)).value.status, 'posted');
  });
  await scenario('commit_unknown', async () => {
    const u = await mkUser(); await lot(u, 100); let commits = 0, works = 0;
    const faulty = { getConnection: async () => { const c = await app.getConnection(); return { query: c.query.bind(c), beginTransaction: c.beginTransaction.bind(c), release: c.release.bind(c), rollback: c.rollback.bind(c), commit: async () => { await c.commit(); commits++; throw Object.assign(Error('synthetic ack loss'), { code: 'PROTOCOL_CONNECTION_LOST' }); } }; } };
    const k = key();
    await assert.rejects(P.runTransaction(faulty, async c => { works++; return P.postRedemptionDebit(c, { userId: u, need: 25, requestKey: k }); }), e => e.code === 'POINTS_COMMIT_UNKNOWN' && e.status === 503 && e.pointsOutcome === 'unknown');
    assert.equal(commits, 1); assert.equal(works, 1);
    assert.equal((await snapshotCounts(u)).allocs, 1); assert.equal((await summary(u)).available, 75);
    assert.equal((await debit(u, 25, k)).value.status, 'replayed'); assert.equal((await summary(u)).available, 75);
  });
  await scenario('bigint_cursor', async () => {
    const u = await mkUser(), ids = [];
    for (let i = 0; i < 45; i++) await tx(c => c.query("INSERT INTO points_transactions(user_id,type,idem_key,request_hash,created_at) VALUES(?,'adjust',?,?,UTC_TIMESTAMP(3))", [u, P.sha256('adj' + runId + u + i), P.sha256('h' + i)]));
    const want = (await q('SELECT CAST(id AS CHAR) AS id FROM points_transactions WHERE user_id=? ORDER BY id DESC', [u]))[0].map(r => r.id);
    assert.equal(want.length, 45); assert.ok(BigInt(want[0]) > 9007199254740993n, 'ids beyond 2^53: ' + want[0]);
    let cursor; const pages = [];
    do { const pg = await P.readSnapshot(app, c => P.listTransactions(c, u, { before: cursor })); pages.push(pg.items.length); ids.push(...pg.items.map(x => x.id)); cursor = pg.nextCursor ?? undefined; } while (cursor);
    assert.deepEqual(pages, [20, 20, 5]); assert.deepEqual(ids, want); assert.equal(new Set(ids).size, 45);
    for (let i = 1; i < ids.length; i++) assert.ok(BigInt(ids[i - 1]) - BigInt(ids[i]) >= 1n);
    const exact = await P.readSnapshot(app, c => P.listTransactions(c, u, { before: want[10] }));
    assert.equal(exact.items[0].id, want[11]);
    const near = (await q('SELECT COUNT(*) AS n FROM points_transactions WHERE user_id=? AND id<?', [u, want[10]]))[0][0].n; assert.equal(Number(near), 34);
    extra.bigintRange = [want[44], want[0]];
  });
  await scenario('owner_scope', async () => {
    const other = await mkUser(), srv = await serve(on, app);
    try {
      const mine = await (await srv.call('/api/member/points/summary?user_id=' + other + '&userId=' + other, { user: fefoUser })).json();
      assert.equal(mine.available, 40); assert.equal(mine.lifetime.redeemed, 60);
      const none = await (await srv.call('/api/member/points/summary', { user: other })).json(); assert.deepEqual([none.pending, none.available, none.debt], [0, 0, 0]);
      assert.equal((await (await srv.call('/api/member/points/transactions', { user: other })).json()).items.length, 0);
      assert.deepEqual((await (await srv.call('/api/member/points/expiring', { user: other })).json()).items, []);
      const theirs = await (await srv.call('/api/member/points/transactions', { user: fefoUser })).json();
      assert.ok(theirs.items.some(t => t.id === fefoTxn));
      for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await srv.call('/api/member/points/summary', { method: m, user: fefoUser, body: { points: 5 } })).status, 404);
    } finally { await srv.close(); }
    assert.deepEqual(await P.readSnapshot(app, c => P.listAllocations(c, other, fefoTxn)), []);
    assert.equal((await P.readSnapshot(app, c => P.listAllocations(c, fefoUser, fefoTxn))).length, 3);
    assert.equal((await summary(fefoUser)).available, 40);
  });
  await scenario('admin_and_mall_sql', async () => {
    const adminId = await mkUser(), memberId = await mkUser(), rich = await mkUser(); await lot(rich, 500);
    const [p1] = await q("INSERT INTO products(name,price,stock,status,image,category) VALUES('Synthetic mall A',100,5,'active','a.png','c')");
    const [p2] = await q("INSERT INTO products(name,price,stock,status) VALUES('Synthetic mall B',100,0,'active')");
    const [p3] = await q("INSERT INTO products(name,price,stock,status) VALUES('Synthetic hidden',100,9,'inactive')");
    const srv = await serve(on, app), A = { user: adminId, role: 'admin' };
    try {
      assert.equal((await srv.call('/api/admin/points/rules')).status, 401); assert.equal((await srv.call('/api/admin/points/rules', { user: memberId })).status, 403);
      const rule = { name: 'Synthetic rule', earnPoints: 1, perAmount: 100, minOrderAmount: 0, grantEvent: 'payment_confirmed', maturityDays: 7 };
      assert.equal((await srv.call('/api/admin/points/rules', { method: 'POST', body: rule, user: memberId })).status, 403);
      const made = await srv.call('/api/admin/points/rules', { method: 'POST', body: rule, ...A }); assert.equal(made.status, 200);
      const created = (await made.json()).rule; assert.equal(created.status, 'draft');
      assert.equal((await q('SELECT status,active_slot FROM points_rules WHERE id=?', [created.id]))[0][0].status, 'draft');
      assert.equal((await srv.call('/api/admin/points/rules', { method: 'POST', body: { ...rule, status: 'active' }, ...A })).status, 400);
      assert.equal((await srv.call('/api/admin/points/rules/' + created.id + '/activate', { method: 'POST', ...A })).status, 404);
      assert.equal((await (await srv.call('/api/admin/points/rules', A)).json()).items.length, 1);
      const body = (o = {}) => ({ pointsCost: 200, status: 'active', perOrderLimit: 2, shippingMode: 'free', ...o });
      const put = (id, b, who = A) => srv.call('/api/admin/points/items/' + id, { method: 'PUT', body: b, ...who });
      assert.equal((await put(p1.insertId, body(), { user: memberId })).status, 403);
      assert.equal((await put(p1.insertId, body())).status, 200); assert.equal((await put(p1.insertId, body({ pointsCost: 210 }))).status, 200);
      assert.equal((await put(p2.insertId, body({ shippingMode: 'restricted' }))).status, 200); assert.equal((await put(p3.insertId, body())).status, 200);
      assert.equal((await put(p1.insertId, body({ shippingMode: 'fixed' }))).status, 400); assert.equal((await put(p1.insertId, body({ stock: 1 }))).status, 400);
      assert.equal((await put(999999, body())).status, 404);
      assert.equal((await q('SELECT points_cost FROM points_redemption_items WHERE product_id=?', [p1.insertId]))[0][0].points_cost, 210);
      assert.deepEqual((await q('SELECT stock FROM products WHERE id IN (?,?) ORDER BY id', [p1.insertId, p2.insertId]))[0].map(r => r.stock), [5, 0]);
      assert.equal(Number((await q("SELECT COUNT(*) AS n FROM points_admin_audit WHERE action='item_upsert'"))[0][0].n), 4);
      assert.equal(Number((await q("SELECT COUNT(*) AS n FROM points_admin_audit WHERE action='rule_create_draft'"))[0][0].n), 1);
      const anon = await srv.call('/api/points-mall/items'); assert.equal(anon.status, 200);
      const list = await anon.json(); assert.ok(list.items.every(x => x.eligibility.reason === 'LOGIN_REQUIRED'));
      assert.deepEqual(list.items.map(x => x.productId).sort(), [String(p1.insertId), String(p2.insertId)].sort());
      assert.ok(list.items.every(x => !('stock' in x))); assert.equal(list.items.find(x => x.productId === String(p2.insertId)).inStock, false);
      assert.equal((await srv.call('/api/points-mall/items/' + p3.insertId)).status, 404);
      assert.equal((await srv.call('/api/points-mall/items/' + p1.insertId)).status, 200);
      const asRich = await (await srv.call('/api/points-mall/items', { user: rich })).json();
      assert.deepEqual([asRich.member.status, asRich.member.available], ['ok', 500]);
      assert.equal((await q('SELECT stock FROM products WHERE id=?', [p1.insertId]))[0][0].stock, 5);
      const dup = await q("INSERT INTO points_rules(name,status,earn_points,per_amount,grant_event,created_by,created_at,activated_at) VALUES('a','active',1,1,'payment_confirmed',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))", [adminId]);
      assert.ok(dup[0].insertId);
      await assert.rejects(q("INSERT INTO points_rules(name,status,earn_points,per_amount,grant_event,created_by,created_at,activated_at) VALUES('b','active',1,1,'payment_confirmed',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))", [adminId]), { code: 'ER_DUP_ENTRY' });
    } finally { await srv.close(); }
  });
  await scenario('least_privilege_immutability', async () => {
    const grants = {};
    for (const user of [APP, RO]) grants[user] = (await q("SHOW GRANTS FOR '" + user + "'@'127.0.0.1'"))[0].map(r => Object.values(r)[0]);
    assert.deepEqual(checks.compareGrants(grants[APP], APP_GRANTS, DB), [], 'app grants equal the documented plan');
    assert.deepEqual(checks.compareReadonlyGrants(grants[RO], POINTS_TABLES, DB), [], 'readonly grants are SELECT on the points tables only');
    assert.deepEqual(checks.checkVisibleDatabases((await app.query('SHOW DATABASES'))[0], DB), [], 'no schema other than the default system ones is visible');
    for (const pool of [app, ro]) for (const sql of ['SELECT * FROM mysql.user', 'SELECT * FROM mysql.db', 'SELECT * FROM sys.version', "INSERT INTO performance_schema.setup_actors(HOST,USER,ROLE) VALUES('%','x','%')", 'DELETE FROM performance_schema.setup_actors', 'CREATE TABLE performance_schema.x(a INT)', 'CREATE TABLE mysql.x(a INT)']) await assert.rejects(pool.query(sql), denied, sql);
    await ensureDependencies();
    const u = await mkUser(); const base = await lot(u, 10);
    const tryDeny = async (pool, sql, a = []) => assert.rejects(pool.query(sql, a), denied, sql);
    for (const t of POINTS_TABLES) await tryDeny(app, 'DELETE FROM ' + t + ' LIMIT 1');
    await tryDeny(app, 'UPDATE points_transactions SET reason=? WHERE id>0', ['x']); await tryDeny(app, 'UPDATE points_allocations SET points=points WHERE id>0');
    await tryDeny(app, 'UPDATE points_admin_audit SET reason=? WHERE id>0', ['x']); await tryDeny(app, 'UPDATE points_lots SET points=points+1 WHERE user_id=?', [u]);
    await tryDeny(app, 'UPDATE points_lots SET user_id=user_id WHERE user_id=?', [u]); await tryDeny(app, 'UPDATE points_accounts SET user_id=user_id WHERE user_id=?', [u]);
    await tryDeny(app, 'UPDATE points_rules SET earn_points=earn_points+1 WHERE id>0');
    for (const sql of ['CREATE TABLE points_x(a INT)', 'DROP TABLE points_lots', 'ALTER TABLE points_lots ADD COLUMN z INT', 'TRUNCATE TABLE points_transactions', 'DROP TRIGGER trg_points_txn_no_update', 'CREATE TRIGGER trg_x BEFORE INSERT ON points_lots FOR EACH ROW SET NEW.points=NEW.points', 'CREATE DATABASE evil', 'CREATE USER evil@localhost', "GRANT SELECT ON *.* TO 'x'@'localhost'", 'SELECT * FROM mysql.user', 'SELECT * FROM users', 'SELECT * FROM orders', 'UPDATE products SET stock=0', 'INSERT INTO points_lots SELECT * FROM mysql.user']) await tryDeny(app, sql);
    for (const t of POINTS_TABLES) { await tryDeny(ro, 'DELETE FROM ' + t + ' LIMIT 1'); }
    await tryDeny(ro, 'UPDATE points_accounts SET version=version WHERE user_id=?', [u]); await tryDeny(ro, "INSERT INTO points_admin_audit(actor_user_id,action,target_type,target_ref,created_at) VALUES(1,'a','b','c',NOW())");
    assert.ok((await ro.query('SELECT COUNT(*) AS n FROM points_lots'))[0][0].n >= 1); await tryDeny(ro, 'SELECT * FROM users');
    const trigger = e => e.errno === 1644;
    const t1 = (await q('SELECT CAST(MIN(id) AS CHAR) AS id FROM points_transactions'))[0][0].id;
    await assert.rejects(q('UPDATE points_transactions SET reason=? WHERE id=?', ['x', t1]), trigger);
    await assert.rejects(q('DELETE FROM points_transactions WHERE id=?', [t1]), trigger);
    await assert.rejects(q('UPDATE points_allocations SET points=points WHERE id>0'), trigger); await assert.rejects(q('DELETE FROM points_allocations WHERE id>0'), trigger);
    await assert.rejects(q("UPDATE points_admin_audit SET reason='x' WHERE id>0"), trigger); await assert.rejects(q('DELETE FROM points_admin_audit WHERE id>0'), trigger);
    const before = (await q('SELECT points,user_id,source_ref,CAST(effective_at AS CHAR) AS e,CAST(expires_at AS CHAR) AS x,CAST(matures_at AS CHAR) AS m FROM points_lots WHERE id=?', [base.lotId]))[0][0];
    await q("UPDATE points_lots SET points=999,user_id=user_id+0,source_ref='tampered',effective_at='2000-01-01',expires_at='2001-01-01',matures_at='2000-01-01',voided_at=NULL WHERE id=?", [base.lotId]);
    const after = (await q('SELECT points,user_id,source_ref,CAST(effective_at AS CHAR) AS e,CAST(expires_at AS CHAR) AS x,CAST(matures_at AS CHAR) AS m FROM points_lots WHERE id=?', [base.lotId]))[0][0];
    assert.deepEqual(after, before, 'lot identity and activation are pinned by trigger even for root');
    const pend = await lot(u, 7, { active: false });
    await app.query('UPDATE points_lots SET voided_at=UTC_TIMESTAMP(3) WHERE id=?', [pend.lotId]);
    const v1 = (await q('SELECT CAST(voided_at AS CHAR) AS v FROM points_lots WHERE id=?', [pend.lotId]))[0][0].v; await sleep(20);
    await app.query('UPDATE points_lots SET voided_at=UTC_TIMESTAMP(3) WHERE id=?', [pend.lotId]);
    assert.equal((await q('SELECT CAST(voided_at AS CHAR) AS v FROM points_lots WHERE id=?', [pend.lotId]))[0][0].v, v1, 'voided_at is write-once');
    await assert.rejects(q('INSERT INTO points_transactions(user_id,type,pending_delta,available_delta,idem_key,request_hash,created_at) VALUES(?,?,?,?,?,?,NOW(3))', [u, 'earn', 0, 0, 'c'.repeat(64), 'd'.repeat(64)]), e => e.code === 'ER_CHECK_CONSTRAINT_VIOLATED');
    await assert.rejects(q("INSERT INTO points_transactions(user_id,type,available_delta,idem_key,request_hash,created_at) VALUES(?,'redeem',5,?,?,NOW(3))", [u, 'e'.repeat(64), 'f'.repeat(64)]), e => e.code === 'ER_CHECK_CONSTRAINT_VIOLATED');
    const acct = async () => (await q('SELECT pending_points AS p,available_points AS a,debt_points AS d,version AS v FROM points_accounts WHERE user_id=?', [u]))[0][0];
    const beforeAcct = await acct();
    await assert.rejects(app.query('UPDATE points_accounts SET available_points=available_points-1000000 WHERE user_id=?', [u]), e => e.errno === 1690 && /out of range/i.test(e.message));
    assert.deepEqual(await acct(), beforeAcct, 'a failed underflow leaves the balance untouched');
    const conn = await app.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('UPDATE points_accounts SET pending_points=pending_points+1,version=version+1 WHERE user_id=?', [u]);
      await assert.rejects(conn.query('UPDATE points_accounts SET available_points=available_points-1000000 WHERE user_id=?', [u]), e => e.errno === 1690);
      await conn.rollback();
    } finally { conn.release(); }
    assert.deepEqual(await acct(), beforeAcct, 'rollback after underflow leaves no partial write');
    ctx.grants = grants;
  });
  await scenario('explain_indexes', async () => {
    await ensureDependencies();
    const fill = [];
    for (let i = 0; i < 20; i++) fill.push(await mkUser());
    const lo = Math.min(...fill), n = fill.length;
    await q('SET SESSION cte_max_recursion_depth=5000');
    await q("INSERT INTO points_lots(user_id,source_type,source_ref,points,matures_at,effective_at,expires_at,created_at) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?+(i%?),'admin_grant',CONCAT('fill-',i),10,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)-INTERVAL 1 DAY,UTC_TIMESTAMP(3)+INTERVAL (i%700) DAY,UTC_TIMESTAMP(3) FROM s", [lo, n]);
    await q("INSERT INTO points_transactions(user_id,type,idem_key,request_hash,created_at) WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM s WHERE i<3000) SELECT ?+(i%?),'adjust',SHA2(CONCAT('f',i),256),SHA2('x',256),UTC_TIMESTAMP(3) FROM s", [lo, n]);
    for (const t of ['points_lots', 'points_transactions', 'points_allocations', 'points_accounts']) await q('ANALYZE TABLE ' + t);
    const seen = [], rec = { query: (s, a) => { seen.push({ sql: s, args: a }); return app.query(s, a); }, getConnection: async () => { const c = await app.getConnection(); return { query: (s, a) => { seen.push({ sql: s, args: a }); return c.query(s, a); }, beginTransaction: () => c.beginTransaction(), commit: () => c.commit(), rollback: () => c.rollback(), release: () => c.release() }; } };
    const target = fill[0], cons = fefoUser, explainErrors = [];
    for (const who of [target, cons]) {
      for (const fn of [c => P.getSummary(c, who), c => P.listExpiring(c, who), c => P.listTransactions(c, who), c => P.listAllocations(c, who, fefoTxn), c => P.reconcileMember(c, who)]) await P.runTransaction(rec, fn, { readOnly: true }).catch(e => { if (!(who === target && e.code === 'POINTS_LEDGER_INCONSISTENT')) explainErrors.push(String(e.code || e.message)); });
    }
    const probe = await mkUser(); await lot(probe, 100); for (let i = 0; i < 3; i++) await P.runTransaction(rec, c => P.postRedemptionDebit(c, { userId: probe, need: 1, requestKey: key() }));
    const srv = await serve(on, rec); try { await srv.call('/api/points-mall/items'); await srv.call('/api/points-mall/items/1'); } finally { await srv.close(); }
    const unique = new Map(); for (const s of seen) if (/^\s*SELECT/i.test(s.sql) && !unique.has(s.sql.replace(/\s+/g, ' '))) unique.set(s.sql.replace(/\s+/g, ' '), s);
    const report = [];
    for (const [sql, s] of unique) {
      const [plan] = await q('EXPLAIN ' + s.sql, s.args);
      report.push({ sql: sql.slice(0, 90), access: plan.map(r => ({ table: r.table, type: r.type, key: r.key, possible: r.possible_keys, rows: Number(r.rows), filtered: Number(r.filtered) })) });
    }
    extra.explain = report;
    // Judge by estimated rows, not by index presence alone: a scan of a tiny table is fine; a scan that the
    // optimizer expects to read hundreds of rows for a one-member predicate is reported with its numbers.
    extra.tableRows = { points_lots: await count('SELECT COUNT(*) AS n FROM points_lots'), points_transactions: await count('SELECT COUNT(*) AS n FROM points_transactions'), points_allocations: await count('SELECT COUNT(*) AS n FROM points_allocations') };
    const bad = report.flatMap(r => r.access.filter(a => a.type === 'ALL' && a.rows > 200).map(a => ({ sql: r.sql, ...a })));
    extra.explainFullScans = bad; extra.explainErrors = explainErrors;
    assert.deepEqual(explainErrors, [], 'every captured repository call succeeded');
    assert.ok(report.length >= 8, 'captured ' + report.length);
    assert.ok(extra.tableRows.points_lots > 2500 && extra.tableRows.points_transactions > 2500, 'filler volume present');
    assert.deepEqual(bad, [], 'queries must not scan large tables: ' + JSON.stringify(bad));
  });  ctx.schemaEvidence = extra.schemaChecks;
}

if (require.main === module) {
  let only = null, bad = false;
  try { only = checks.parseOnly(process.argv.slice(2), names); } catch (e) { bad = true; console.log(JSON.stringify({ status: 'FAIL', errorClass: 'SELECTION_REJECTED', message: e.message, automaticRetry: false })); process.exitCode = 1; }
  if (bad) { /* nothing was started */ }
  else if (process.argv[2] !== '--run') console.log(JSON.stringify({ mode: 'PLAN', host: '127.0.0.1', port: PORT, database: DB, datadir: path.join(ROOT, 'data'), accounts: [APP, RO], tests: only ?? names, ddlExecuted: false }));
  else {
    let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', s => (text += s));
    process.stdin.on('end', async () => {
      try { const input = JSON.parse(text); text = ''; const result = await run(input, only); console.log(JSON.stringify(result)); if (result.status !== 'PASS') process.exitCode = 1; }
      catch { console.log('{"status":"FAIL","errorClass":"INPUT_REJECTED","automaticRetry":false}'); process.exitCode = 1; }
    });
  }
}
