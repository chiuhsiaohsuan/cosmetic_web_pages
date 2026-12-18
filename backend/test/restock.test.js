'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/restock');

function fake(handlers) {
  const sqls = [];
  return {
    sqls,
    async query(sql, args) {
      sqls.push({ sql, args });
      for (const [match, reply] of handlers) if (sql.includes(match)) return typeof reply === 'function' ? reply(sql, args) : reply;
      return [[]];
    },
  };
}
const noTable = () => { throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); };

test('mine lists waiting SKUs and is empty before schema 072', async () => {
  assert.deepEqual(await R.mine(fake([['FROM restock_requests', [[{ skuId: '7' }, { skuId: '9' }]]]]), 3), { skuIds: ['7', '9'] });
  assert.deepEqual(await R.mine(fake([['FROM restock_requests', noTable]]), 3), { skuIds: [], unavailable: true });
});

test('subscribe refuses unknown, in-stock and over-limit SKUs', async () => {
  await assert.rejects(R.subscribe(fake([]), 3, 'abc'), { code: 'RESTOCK_SKU_NOT_FOUND', status: 404 });
  await assert.rejects(R.subscribe(fake([['SELECT p.stock', [[]]]]), 3, '7'), { code: 'RESTOCK_SKU_NOT_FOUND' });
  await assert.rejects(R.subscribe(fake([['SELECT p.stock', [[{ stock: 2 }]]]]), 3, '7'), { code: 'RESTOCK_IN_STOCK', status: 409 });
  await assert.rejects(R.subscribe(fake([['SELECT p.stock', [[{ stock: 0 }]]], ['COUNT(*)', [[{ n: R.MAX_OPEN }]]]]), 3, '7'),
    { code: 'RESTOCK_LIMIT', status: 409 });
  await assert.rejects(R.subscribe(fake([['SELECT p.stock', [[{ stock: 0 }]]], ['COUNT(*)', noTable]]), 3, '7'), { code: 'RESTOCK_UNAVAILABLE', status: 503 });
});

test('subscribe stores the request and reopens a notified one', async () => {
  const c = fake([['SELECT p.stock', [[{ stock: 0 }]]], ['COUNT(*)', [[{ n: 1 }]]]]);
  assert.deepEqual(await R.subscribe(c, 3, '7'), { skuId: '7', subscribed: true });
  const insert = c.sqls.find((q) => q.sql.startsWith('INSERT INTO restock_requests'));
  assert.ok(insert);
  assert.deepEqual(insert.args.slice(0, 2), [3, 7]);
  assert.match(insert.sql, /notified_at=NULL/);
  // The SKU must be on sale: public, active, physical, in an active family.
  assert.match(c.sqls[0].sql, /catalog_visibility='public'/);
  assert.match(c.sqls[0].sql, /f\.status='active'/);
});

test('unsubscribe deletes only the member\'s own request', async () => {
  const c = fake([]);
  assert.deepEqual(await R.unsubscribe(c, 3, '7'), { skuId: '7', subscribed: false });
  assert.match(c.sqls[0].sql, /DELETE FROM restock_requests WHERE user_id=\? AND sku_id=\?/);
  assert.deepEqual(c.sqls[0].args, [3, 7]);
});

test('notifyBack sends one notice per request back in stock and marks it notified', async () => {
  const now = new Date('2026-12-17T03:00:00Z');
  const c = fake([
    ['FROM restock_requests r', [[{ id: 5, userId: 3, familyId: '12', name: '保濕霜', label: '50ml', stamp: '20261216010203000000' },
      { id: 6, userId: 4, familyId: '13', name: '化妝水', label: null, stamp: '20261216010204000000' }]]],
  ]);
  assert.equal(await R.notifyBack(c, { now }), 2);
  const notices = c.sqls.filter((q) => q.sql.startsWith('INSERT INTO commerce_notifications'));
  assert.equal(notices.length, 2);
  assert.equal(notices[0].args[1], 'restock:5:20261216010203000000');
  assert.equal(notices[0].args[2], 'restock_available');
  const payload = JSON.parse(notices[0].args[3]);
  assert.equal(payload.familyId, '12');
  assert.equal(payload.text, '您登記到貨通知的「保濕霜（50ml）」已補貨，數量有限，歡迎選購。');
  assert.equal(JSON.parse(notices[1].args[3]).productName, '化妝水');
  const inApp = c.sqls.filter((q) => q.sql.startsWith('INSERT INTO member_notifications'));
  assert.equal(inApp[0].args[4], '12');
  assert.equal(inApp[0].args[5], '到貨通知：商品已補貨');
  const marks = c.sqls.filter((q) => q.sql.startsWith('UPDATE restock_requests SET notified_at'));
  assert.deepEqual(marks.map((q) => q.args), [[now, 5], [now, 6]]);
});

test('notifyBack does nothing before schema 072', async () => {
  assert.equal(await R.notifyBack(fake([['FROM restock_requests r', noTable]])), 0);
});
