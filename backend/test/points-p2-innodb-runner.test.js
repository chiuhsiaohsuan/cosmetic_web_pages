'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('./points-innodb-checks.cjs');
const R = require('./points-p2-innodb.cjs');

const U = "TO `app`@`127.0.0.1`";
const sql = f => fs.readFileSync(path.join(__dirname, '../migrations', f), 'utf8');
const planGrants = () => {
  const out = ['GRANT USAGE ON *.* ' + U];
  for (const [t, spec] of Object.entries(R.APP_GRANTS)) out.push(`GRANT ${spec.replace(/\(([^)]*)\)/, (_, c) => '(' + c.split(',').reverse().map(x => '`' + x.trim() + '`').join(', ') + ')')} ON \`${R.DB}\`.\`${t}\` ${U}`);
  return out;
};

test('p2 runner: scenario names unique, identity outside existing ports', () => {
  assert.equal(new Set(R.names).size, R.names.length);
  assert.ok(R.PORT > 33316);
  assert.ok(R.names.includes('explain_lifecycle') && R.names.includes('p2_schema_and_grants'));
});

test('p2 runner: PLAN mode starts nothing and executes no DDL', () => {
  const out = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'points-p2-innodb.cjs')], { encoding: 'utf8' }));
  assert.equal(out.mode, 'PLAN'); assert.equal(out.ddlExecuted, false); assert.equal(out.port, R.PORT);
  assert.deepEqual(out.tests, R.names.slice(8));
});

test('p2 runner: selection is explicit, authorized, unique and ordered', () => {
  assert.deepEqual(R.selectCases(['--only', '9-14']), R.names.slice(8));
  for (let n = 9; n <= 14; n++) assert.deepEqual(R.selectCases(['--only', String(n)]), [R.names[n - 1]]);
  assert.deepEqual(R.selectCases(['--only', '14,9']), [R.names[8], R.names[13]]);
  assert.deepEqual(R.selectCases(['--only', R.names[12]]), [R.names[12]]);
  for (const args of [[], ['--only', '8'], ['--only', '15'], ['--only', '9,9'], ['--only', 'bogus'], ['--only', ''], ['--all', '9-14']]) assert.throws(() => R.selectCases(args));
});

test('p2 runner: real transaction wrapper and allSettled layers retain the work value', async () => {
  const P = require('../services/points-repository');
  let commits = 0, releases = 0;
  const pool = { getConnection: async () => ({ query: async () => {}, beginTransaction: async () => {}, commit: async () => { commits++; }, rollback: async () => {}, release: () => { releases++; } }) };
  const hold = work => P.runTransaction(pool, async c => { const value = await work(c); await Promise.resolve(); return value; });
  const [d2, d4] = await Promise.all([hold(async () => ({ status: 'posted' })), hold(async () => ({ status: 'posted' }))]);
  assert.deepEqual(d2, { outcome: 'committed', value: { status: 'posted' } });
  assert.equal(d2.value.status, 'posted'); assert.equal(d4.value.status, 'posted');
  const [settled] = await Promise.allSettled([hold(async () => ({ status: 'expired' }))]);
  assert.equal(settled.status, 'fulfilled'); assert.equal(settled.value.value.status, 'expired');
  assert.equal(commits, 3); assert.equal(releases, 3);
  const source = fs.readFileSync(path.join(__dirname, 'points-p2-innodb.cjs'), 'utf8');
  assert.doesNotMatch(source, /\b(?:d1|d2|d4|r1|r2)\.status\b/);
  assert.match(source, /if \(!ctx\.selected\.includes\(name\)\) return;/);
});

test('p2 runner: dedicated identity does not reuse historical directories or ports', () => {
  assert.equal(R.PORT, 33318); assert.equal(R.DIR, 'mysql8-points-p2-remaining-33318');
  // A fresh checkout has no ignored historical MySQL data directory.
  const history=path.join(__dirname, '../../tmp');
  let directories;
  try { directories=fs.readdirSync(history); }
  catch(e) { if(e.code!=='ENOENT')throw e; directories=[]; }
  for (const d of directories) {
    if (d === R.DIR) continue;
    const ini = path.join(__dirname, '../../tmp', d, 'my.ini');
    if (fs.existsSync(ini)) assert.ok(!new RegExp('^port=' + R.PORT + '$', 'm').test(fs.readFileSync(ini, 'utf8')), d);
  }
});

test('p2 runner: every granted table exists in schema or 010/011', () => {
  const all = sql('010_member_notifications.proposed.sql') + sql('011_member_points.proposed.sql');
  for (const t of ['points_rules', 'points_lots', 'points_transactions', 'points_allocations', 'points_accounts', 'points_redemption_items', 'points_redemption_orders', 'points_admin_audit', 'member_notifications']) assert.match(all, new RegExp('CREATE TABLE (IF NOT EXISTS )?`?' + t + '`?'));
  for (const t of R.RO_TABLES) assert.ok(t in R.APP_GRANTS || t.startsWith('points_'));
  assert.ok(!Object.values(R.APP_GRANTS).some(v => /DELETE|DROP|ALTER|GRANT OPTION|ALL/.test(v)));
});

test('p2 runner: plan grants pass; missing, extra, option and cross-db grants fail', () => {
  assert.deepEqual(C.compareGrants(planGrants(), R.APP_GRANTS, R.DB), []);
  const miss = planGrants().filter(g => !g.includes('`order_items`')); assert.ok(C.compareGrants(miss, R.APP_GRANTS, R.DB).length > 0);
  const extra = [...planGrants(), `GRANT DELETE ON \`${R.DB}\`.\`orders\` ${U}`]; assert.ok(C.compareGrants(extra, R.APP_GRANTS, R.DB).length > 0);
  const opt = planGrants(); opt[1] += ' WITH GRANT OPTION'; assert.ok(C.compareGrants(opt, R.APP_GRANTS, R.DB).length > 0);
  assert.ok(C.compareGrants([...planGrants(), 'GRANT SELECT ON `other`.* ' + U], R.APP_GRANTS, R.DB).length > 0);
  const ro = ['GRANT USAGE ON *.* TO `ro`@`h`', ...R.RO_TABLES.map(t => `GRANT SELECT ON \`${R.DB}\`.\`${t}\` TO \`ro\`@\`h\``)];
  assert.deepEqual(C.compareReadonlyGrants(ro, R.RO_TABLES, R.DB), []);
  assert.ok(C.compareReadonlyGrants([...ro, `GRANT INSERT ON \`${R.DB}\`.\`orders\` TO \`ro\`@\`h\``], R.RO_TABLES, R.DB).length > 0);
});
