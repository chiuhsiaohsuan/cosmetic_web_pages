'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluate, composeMail, checkApi, REMIND_MS } = require('../tools/site-watchdog.cjs');

const T0 = Date.parse('2026-12-30T08:00:00Z'), MIN5 = 5 * 60000;
const run = (prev, results, t) => evaluate(prev, results, t);

test('one failed run is not mailed; the second in a row is, once', () => {
  let r = run(null, { api: false, db: true, disk: true }, T0);
  assert.deepStrictEqual(r.mails, []);
  r = run(r.state, { api: false, db: true, disk: true }, T0 + MIN5);
  assert.deepStrictEqual(r.mails, [{ key: 'api', kind: 'down', since: '2026-12-30T08:00:00.000Z' }]);
  r = run(r.state, { api: false, db: true, disk: true }, T0 + 2 * MIN5);
  assert.deepStrictEqual(r.mails, []);
});

test('a single blip that clears is never mailed', () => {
  let r = run(null, { api: false, db: true, disk: true }, T0);
  r = run(r.state, { api: true, db: true, disk: true }, T0 + MIN5);
  assert.deepStrictEqual(r.mails, []);
  r = run(r.state, { api: false, db: true, disk: true }, T0 + 2 * MIN5);
  assert.deepStrictEqual(r.mails, []);
});

test('a lasting problem is reminded every 6 hours, and the recovery is mailed once', () => {
  let r = run(null, { api: true, db: false, disk: true }, T0);
  r = run(r.state, { api: true, db: false, disk: true }, T0 + MIN5);
  assert.strictEqual(r.mails[0].kind, 'down');
  r = run(r.state, { api: true, db: false, disk: true }, T0 + MIN5 + REMIND_MS - 1);
  assert.deepStrictEqual(r.mails, []);
  r = run(r.state, { api: true, db: false, disk: true }, T0 + MIN5 + REMIND_MS);
  assert.deepStrictEqual(r.mails.map((m) => m.kind), ['still']);
  r = run(r.state, { api: true, db: true, disk: true }, T0 + MIN5 + REMIND_MS + MIN5);
  assert.deepStrictEqual(r.mails, [{ key: 'db', kind: 'recovered', since: '2026-12-30T08:00:00.000Z' }]);
  r = run(r.state, { api: true, db: true, disk: true }, T0 + MIN5 + REMIND_MS + 2 * MIN5);
  assert.deepStrictEqual(r.mails, []);
});

test('a skipped check (null) keeps its state', () => {
  let r = run(null, { api: true, db: true, disk: false }, T0);
  r = run(r.state, { api: true, db: true, disk: null }, T0 + MIN5);
  assert.strictEqual(r.state.checks.disk.fails, 1);
});

test('the mail names each problem with its start time in Taiwan time, and recoveries', () => {
  const down = composeMail([{ key: 'api', kind: 'down', since: '2026-12-30T08:06:00.000Z' }, { key: 'db', kind: 'still', since: '2026-12-30T02:00:00.000Z' }], 'host1');
  assert.match(down.subject, /網站警示/);
  assert.match(down.text, /網站 API 沒有回應.*從 2026-12-30 16:06 開始）/);
  assert.match(down.text, /資料庫無法登入.*2026-12-30 10:00 開始，仍未恢復/);
  assert.match(down.text, /pm2 logs cosmetic-api/);
  const up = composeMail([{ key: 'api', kind: 'recovered', since: '2026-12-30T08:06:00.000Z' }], 'host1');
  assert.match(up.subject, /已恢復/);
  assert.match(up.text, /已恢復：網站 API（2026-12-30 16:06 開始的問題已排除）/);
  assert.doesNotMatch(up.text, /pm2 logs/);
});

test('the API check asks 127.0.0.1 on PORT and treats errors and non-200 as down', async () => {
  let asked;
  assert.strictEqual(await checkApi({ PORT: '3456' }, async (url) => { asked = url; return { ok: true }; }), true);
  assert.strictEqual(asked, 'http://127.0.0.1:3456/api/commerce/capabilities');
  assert.strictEqual(await checkApi({}, async () => ({ ok: false })), false);
  assert.strictEqual(await checkApi({}, async () => { throw Error('ECONNREFUSED'); }), false);
});
