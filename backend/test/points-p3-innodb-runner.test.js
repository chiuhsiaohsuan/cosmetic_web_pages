'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const R = require('./points-p3-innodb.cjs'), C = require('./points-innodb-checks.cjs');
const { wrap } = require('./points-p3-innodb-cases.cjs');
const P = require('../services/points-repository');
test('P3 runner PLAN starts nothing and isolates 33319 identity', () => {
  const p = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'points-p3-innodb.cjs')], { encoding: 'utf8' }));
  assert.equal(p.port, 33319); assert.equal(p.ddlExecuted, false); assert.equal(p.names.length, 14); assert.equal(new Set(p.names).size, 14);
  assert.ok(p.datadir.endsWith('mysql8-points-p3-acceptance-33319' + path.sep + 'data'));
  assert.ok(!p.names.some(n => /^p2_|earn_on_|activation_and_/.test(n)));
});
test('P3 runner grant plan has only exact table/column rights and no delete/DDL/global grant', () => {
  assert.ok(Object.values(R.APP_GRANTS).every(s => !/DELETE|DROP|ALTER|GRANT|ALL|LOCK TABLES/.test(s)));
  const grants = ['GRANT USAGE ON *.* TO `app`@`127.0.0.1`', ...Object.entries(R.APP_GRANTS).map(([t, v]) => `GRANT ${v} ON \`${R.DB}\`.\`${t}\` TO \`app\`@\`127.0.0.1\``)];
  assert.deepEqual(C.compareGrants(grants.reverse(), R.APP_GRANTS, R.DB), []);
  assert.ok(C.compareGrants([...grants, `GRANT UPDATE (price) ON \`${R.DB}\`.products TO \`app\`@\`127.0.0.1\``], R.APP_GRANTS, R.DB).length);
});
test('P3 runner fault wrapper preserves mysql2/transaction/allSettled layers and releases on injected failure', async () => {
  let commits = 0, rollbacks = 0, releases = 0;
  const raw = { query: async () => [[{ id: '9007199254740993' }], []], beginTransaction: async () => {}, commit: async () => { commits++; }, rollback: async () => { rollbacks++; }, release: () => { releases++; } };
  const pool = { query: raw.query, getConnection: async () => raw };
  const [settled] = await Promise.allSettled([P.runTransaction(wrap(pool), async c => { const [[row]] = await c.query('SELECT id'); return { status: 'posted', id: row.id }; })]);
  assert.equal(settled.value.value.status, 'posted'); assert.equal(settled.value.value.id, '9007199254740993');
  await assert.rejects(P.runTransaction(wrap(pool, { before() { throw Object.assign(Error('synthetic'), { code: 'SYNTH_FAIL' }); } }), c => c.query('SELECT id')), { code: 'SYNTH_FAIL' });
  await assert.rejects(P.runTransaction(wrap(pool, { lostCommit: true }), async () => ({ status: 'posted' })), { code: 'POINTS_COMMIT_UNKNOWN' });
  assert.deepEqual([commits, rollbacks, releases], [2, 2, 3]);
});
test('P3 runner normal SHUTDOWN requires both current-startup log confirmation and absent PID', async () => {
  let sends = 0;
  assert.equal(await R.stopAndVerify(async () => { sends++; }, { pidExists: () => false, readLog: () => 'ready for connections\nShutdown complete', wait: async () => {} }), true);
  assert.equal(sends, 1);
  for (const [pid, log] of [[true, 'ready for connections\nShutdown complete'], [false, 'ready for connections\n'], [false, 'ready for connections\nShutdown complete\nready for connections']])
    await assert.rejects(R.stopAndVerify(async () => {}, { pidExists: () => pid, readLog: () => log, wait: async () => {} }), { code: 'SHUTDOWN_UNCONFIRMED' });
  await assert.rejects(R.stopAndVerify(async () => { throw Error('shutdown denied'); }), /shutdown denied/);
});
test('P3 runner failures stop scenarios and always include normal shutdown path, with no automatic retry/cleanup', () => {
  const s = fs.readFileSync(path.join(__dirname, 'points-p3-innodb.cjs'), 'utf8');
  assert.match(s, /if \(started\)/); assert.match(s, /await stopAndVerify\(stopper\)/);
  assert.match(s, /automaticRetry: false/); assert.match(s, /automaticCleanup: false/);
  assert.doesNotMatch(s, /taskkill|rmSync|rmdirSync|kill\(/);
  const cases = fs.readFileSync(path.join(__dirname, 'points-p3-innodb-cases.cjs'), 'utf8');
  assert.equal((cases.match(/await scenario\(names\[/g) || []).length, 14);
  assert.match(cases, /await work\(\); results\.push/);
  assert.doesNotMatch(cases, /process\.env\.POINTS_REDEMPTION_ENABLED\s*=/);
});
