'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/review-invites');
const N = require('../services/commerce-notifications');

test('評論邀請: completed 3–10 days ago, physical goods, not yet reviewed or invited; once per order', async () => {
  const now = new Date('2026-12-31T04:00:00Z');
  const seen = [];
  const c = {
    async query(sql, p) {
      if (/FROM orders o JOIN commerce_order_terms t/.test(sql)) { seen.push({ sql, p }); return [[{ orderId: '41', userId: 6 }, { orderId: '42', userId: 8 }]]; }
      throw Error('unexpected ' + sql);
    },
  };
  const enqueued = [];
  const real = N.enqueue;
  N.enqueue = async (_c, n) => { enqueued.push(n); };
  try {
    assert.equal(await R.run(c, { now }), 2);
  } finally { N.enqueue = real; }
  const { sql, p } = seen[0];
  assert.match(sql, /o\.order_status='已完成'/);
  assert.match(sql, /o\.payment_method<>'points'/);
  assert.match(sql, /t\.refund_state<>'full'/);
  assert.match(sql, /product_kind='fixed_physical'/);
  assert.match(sql, /NOT EXISTS\(SELECT 1 FROM product_reviews r WHERE r\.order_id=o\.id/);
  assert.match(sql, /n\.event_key=CONCAT\('review:',o\.id,':invite'\)/);
  assert.deepEqual(p, ['2026-12-28 04:00:00.000', '2026-12-21 04:00:00.000', 100], 'completed 3 to 10 days ago');
  assert.deepEqual(enqueued, [
    { userId: 6, kind: 'review_invite', eventKey: 'review:41:invite', details: { orderId: '41' } },
    { userId: 8, kind: 'review_invite', eventKey: 'review:42:invite', details: { orderId: '42' } },
  ]);
});

test('評論邀請 text and title', () => {
  assert.ok(Object.hasOwn(N.TEMPLATES, 'review_invite'));
  assert.equal(N.TITLES.review_invite, '歡迎分享商品使用心得');
});

test('評論邀請 on an older schema does nothing', async () => {
  const c = { query: async () => { throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.equal(await R.run(c), 0);
});
