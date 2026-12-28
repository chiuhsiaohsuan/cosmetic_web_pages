'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../services/service-followups');

/** A fake connection: the first handler whose pattern matches answers the query. */
function fake(handlers) {
  const log = [];
  return { log, query: async (sql, args) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 90));
  } };
}
const SETTINGS = [/FROM service_followup_settings/, () => [[{ package_idle_days: 60, version: '4' }]]];
const NOTICES = [/INSERT INTO (commerce|member)_notifications/, () => [{ affectedRows: 1 }]];
const now = new Date('2026-12-28T04:00:00.000Z');

test('before 088 nothing is reminded', async () => {
  const c = fake([[/./, () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); }]]);
  assert.deepEqual(await F.run(c, { now }), { packageReminders: 0, revisitReminders: 0 });
  assert.equal(c.log.length, 1);
});

test('包堂剩餘堂數提醒 and 回訪提醒 are queued once each, with the treatment name', async () => {
  const c = fake([
    SETTINGS,
    [/e.sessions_total>1 AND e.status='available'/, (sql, args) => {
      assert.match(sql, /NOT EXISTS\(SELECT 1 FROM service_booking_requests r WHERE r.order_id=e.order_id AND r.status='pending'\)/);
      assert.match(sql, /CONCAT\('service:',e.order_id,':idle:',e.sessions_used\)/);
      assert.equal(args[0], '2026-10-29 04:00:00.000'); // 60 days before now
      return [[{ orderId: '50', userId: 6, productId: '3', name: '水光', total: 6, used: 2 }]];
    }],
    [/JOIN service_revisit_settings s/, (sql) => { assert.match(sql, /x.status IN \('available','booked'\)/); return [[{ orderId: '41', userId: 6, name: '淨膚', days: 30 }]]; }],
    NOTICES,
  ]);
  assert.deepEqual(await F.run(c, { now }), { packageReminders: 1, revisitReminders: 1 });
  const queued = c.log.filter((q) => /INSERT INTO commerce_notifications/.test(q.sql)).map((q) => [q.args[1], q.args[2], JSON.parse(q.args[3]).text]);
  assert.deepEqual(queued, [
    ['service:50:idle:2', 'package_sessions_left', '您的「水光」還有 4 堂可以使用，歡迎至會員中心「療程預約」選擇方便的時段。'],
    ['service:41:revisit', 'service_revisit', '距離您上次體驗「淨膚」已經 30 天，歡迎再次預約，我們很期待再為您服務。'],
  ]);
});

test('包堂提醒 0 天 = off (回訪 still checked)', async () => {
  const c = fake([[/FROM service_followup_settings/, () => [[{ package_idle_days: 0, version: '1' }]]], [/JOIN service_revisit_settings s/, () => [[]]]]);
  assert.deepEqual(await F.run(c, { now }), { packageReminders: 0, revisitReminders: 0 });
  assert.equal(c.log.length, 2);
});

test('後台設定: 包堂天數 0-365 and the version; 回訪天數 7-365 or blank (不提醒)', async () => {
  const pool = fake([
    [/^UPDATE service_followup_settings/, (_sql, args) => { assert.deepEqual(args, [45, 1, '4']); return [{ affectedRows: 1 }]; }],
    SETTINGS,
    [/FROM products p JOIN product_families f ON f.id=p.family_id\s+LEFT JOIN service_revisit_settings/, () => [[{ productId: '3', name: '水光', status: 'active', days: 30 }]]],
    [/FROM commerce_notifications/, () => [[{ packages: '2', revisits: null }]]],
  ]);
  const r = await F.saveSettings(pool, 1, { packageIdleDays: 45, expectedVersion: '4' });
  assert.deepEqual(r.treatments, [{ productId: '3', name: '水光', active: true, revisitDays: 30 }]);
  assert.deepEqual(r.sent, { packages: 2, revisits: 0 });
  for (const bad of [366, -1, 1.5, ''])
    await assert.rejects(F.saveSettings(pool, 1, { packageIdleDays: bad, expectedVersion: '4' }), (e) => e.status === 400);
  const conflict = fake([[/^UPDATE service_followup_settings/, () => [{ affectedRows: 0 }]]]);
  await assert.rejects(F.saveSettings(conflict, 1, { packageIdleDays: 45, expectedVersion: '3' }), (e) => e.status === 409);

  const saved = [];
  const p2 = fake([
    [/SELECT p.id FROM products p/, () => [[{ id: 3 }]]],
    [/INSERT INTO service_revisit_settings/, (_sql, args) => { saved.push(args[1]); return [{ affectedRows: 1 }]; }],
  ]);
  assert.deepEqual(await F.saveRevisit(p2, 1, '3', { revisitDays: 28 }), { productId: '3', revisitDays: 28 });
  assert.deepEqual(await F.saveRevisit(p2, 1, '3', { revisitDays: '' }), { productId: '3', revisitDays: null });
  assert.deepEqual(saved, [28, null]);
  for (const days of [6, 366, 1.5]) await assert.rejects(F.saveRevisit(p2, 1, '3', { revisitDays: days }), (e) => e.status === 400);
});
