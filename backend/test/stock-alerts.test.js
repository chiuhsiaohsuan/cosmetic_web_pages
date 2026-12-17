'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../services/stock-alerts');

function fake(handlers) {
  const sqls = [];
  return { sqls, async query(sql, args) { sqls.push({ sql, args }); for (const [m, r] of handlers) if (sql.includes(m)) return typeof r === 'function' ? r() : r; return [[]]; } };
}
const noTable = () => { throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); };

test('lists options at or below the threshold, sold out first, with members waiting for 到貨通知', async () => {
  const c = fake([
    ['FROM stock_alert_settings', [[{ threshold: 3 }]]],
    ['FROM products p', [[{ skuId: '1', familyId: '1', name: '精華液', label: '30ml', code: 'A', stock: 0 }, { skuId: '2', familyId: '1', name: '精華液', label: '50ml', code: 'B', stock: 2 }]]],
    ['FROM restock_requests', [[{ skuId: '1', n: 4 }]]],
  ]);
  const r = await A.list(c);
  assert.equal(r.threshold, 3);
  assert.deepEqual([r.low, r.soldOut, r.more], [1, 1, false]);
  assert.deepEqual(r.items.map((i) => [i.skuId, i.stock, i.waiting]), [['1', 0, 4], ['2', 2, 0]]);
  const q = c.sqls.find((s) => s.sql.includes('FROM products p'));
  assert.equal(q.args[0], 3);
  assert.match(q.sql, /p\.status='active' AND f\.status='active' AND p\.fulfillment_type='physical'/);
});

test('before schema 072 the default threshold is used and saving is refused', async () => {
  const c = fake([['FROM stock_alert_settings', noTable], ['FROM products p', [[]]]]);
  const r = await A.list(c);
  assert.deepEqual([r.threshold, r.saved, r.available], [A.DEFAULT_THRESHOLD, false, false]);
  await assert.rejects(A.save(fake([['INSERT INTO stock_alert_settings', noTable]]), { threshold: 3 }, 1), { status: 503 });
});

test('saving checks the number and records who changed it', async () => {
  for (const bad of [-1, 1.5, '3', 10000, null]) await assert.rejects(A.save(fake([]), { threshold: bad }, 1), { status: 400 });
  const c = fake([]);
  const now = new Date('2026-12-17T00:00:00Z');
  assert.deepEqual(await A.save(c, { threshold: 0 }, 7, now), { threshold: 0, saved: true, available: true });
  assert.deepEqual(c.sqls[0].args, [0, 7, now]);
});
