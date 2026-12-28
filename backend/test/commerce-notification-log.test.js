'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { list } = require('../services/commerce-notification-log');
const P = require('../services/commerce-policy');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
test('notification log verifies both historical order formats and explicit delivery links without inventing delivery', async () => {
  const event = 'order:42:created', legacyKey = hash(JSON.stringify(['6', 'order_created', event]));
  const rows = [
    { id: '1', user_id: 6, kind: 'order_created', status: 'pending', event_key: hash(event), payload: {orderId: '42'} },
    { id: '2', user_id: 6, kind: 'payment_confirmed', status: 'pending', event_key: 'order:42:payment_confirmed', payload: {} },
    { id: '3', user_id: 6, kind: 'shipment_updated', status: 'pending', event_key: 'shipment-event', payload: JSON.stringify({inAppEventKey:'a'.repeat(64)}) },
    { id: '4', user_id: 7, kind: 'shipment_updated', status: 'pending', event_key: 'other-event', payload: {inAppEventKey:'a'.repeat(64)} },
  ];
  const c = { query: async (sql, keys) => {
    if (sql.includes('FROM commerce_notifications')) return [rows];
    assert.ok(keys.includes(legacyKey));
    return [[{user_id:6,event_key:legacyKey}, {user_id:6,event_key:hash(P.VERSION+':order:42:payment_confirmed')}, {user_id:6,event_key:'a'.repeat(64)}]];
  }};
  const result = await list(c, {});
  assert.deepEqual(result.map(n=>n.inAppDelivered), [true,true,true,false]);
  assert.ok(result.every(n=>n.lineEnabled===false && n.status==='pending' && !('payload' in n)));
});

test('notification log names the related order from the payload, digits only', async () => {
  const { list } = require('../services/commerce-notification-log');
  const rows = [
    { id: '1', user_id: 6, kind: 'order_created', status: 'pending', event_key: 'a'.repeat(64), payload: JSON.stringify({ orderId: '12' }) },
    { id: '2', user_id: 6, kind: 'points_available', status: 'pending', event_key: 'b'.repeat(64), payload: { orderId: '1; DROP' } },
  ];
  const c = { query: async (sql) => (sql.includes('FROM commerce_notifications') ? [rows] : [[]]) };
  const out = await list(c, {});
  assert.equal(out[0].order_id, '12');
  assert.equal(out[1].order_id, null);
});

test('通知紀錄 pages 50 at a time, newest first, and filters by member, order, kind, Taipei days and LINE state', async () => {
  const { page, filters, PAGE } = require('../services/commerce-notification-log');
  const seen = [];
  const rows = Array.from({ length: PAGE + 1 }, (_, i) => ({ id: String(500 - i), user_id: 6, kind: 'order_created', status: 'sent', event_key: 'e' + i, payload: {} }));
  const c = { query: async (sql, args) => { seen.push([sql, args]);
    if (sql.startsWith('SELECT id FROM users')) return [[args[0] === 'amy@example.test' ? { id: 6 } : undefined]];
    if (sql.includes('FROM commerce_notifications')) return [rows.slice(0, Number(/LIMIT (\d+)/.exec(sql)[1]))];
    return [[]]; } };
  const first = await page(c, {}, {});
  assert.equal(first.items.length, PAGE);
  assert.equal(first.nextBefore, first.items.at(-1).id); // more to read
  assert.match(seen[0][0], /ORDER BY n\.id DESC LIMIT 51$/);
  // Every filter together; values are parameters, never pasted into SQL.
  const f = await filters(c, { before: '451', member: 'Amy@Example.test', order: '#12', kind: 'shipment_dispatched', from: '2026-12-01', to: '2026-12-10', line: 'problem' });
  assert.equal(f.sql, " WHERE n.id<? AND n.user_id=? AND JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId'))=? AND n.kind=? AND n.not_before>=? AND n.not_before<? AND n.status IN (?)");
  assert.deepEqual(f.args, ['451', '6', '12', 'shipment_dispatched', '2026-11-30 16:00:00.000', '2026-12-10 16:00:00.000', ['failed', 'unknown']]);
  assert.deepEqual((await filters(c, { member: '#7' })).args, ['7']);
  // 會員編號 (085): looked up to the member's id; an unknown number lists nothing.
  const byMemberNo = { query: async (sql, args) => (sql.startsWith('SELECT id FROM users WHERE member_no=?') ? [[args[0] === 'CY260002' ? { id: 6 } : undefined]] : [[]]) };
  assert.deepEqual((await filters(byMemberNo, { member: 'cy260002' })).args, ['6']);
  assert.deepEqual((await filters(byMemberNo, { member: 'CY269999' })).args, ['0']);
  // 訂單編號 (schema 071): looked up to the order's id; an unknown number lists nothing.
  const byNo = { query: async (sql, args) => (sql.startsWith('SELECT id FROM orders WHERE order_no=?') ? [[args[0] === '261217K7Q4M2' ? { id: 42 } : undefined]] : [[]]) };
  assert.deepEqual((await filters(byNo, { order: '261217k7q4m2' })).args, ['42']);
  assert.deepEqual((await filters(byNo, { order: '261217NJUHZG' })).args, ['0']);
  assert.deepEqual((await filters(c, { member: 'nobody@example.test' })).args, ['0'], 'unknown e-mail: no rows, no error');
  for (const bad of [{ before: 'x' }, { member: 'not an email' }, { order: 'A12' }, { kind: 'x;DROP' }, { from: '2026-02-31' }, { from: '2026/12/01' },
    { from: '2026-12-10', to: '2026-12-01' }, { line: 'all' }])
    await assert.rejects(filters(c, bad), { status: 400, code: 'NOTIFICATION_FILTER_INVALID' }, JSON.stringify(bad));
  // The last page says there is nothing older.
  const short = { query: async (sql) => (sql.includes('FROM commerce_notifications') ? [rows.slice(0, 3)] : [[]]) };
  assert.equal((await page(short, {}, {})).nextBefore, null);
});
