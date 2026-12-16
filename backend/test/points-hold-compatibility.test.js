'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const Guard = require('../services/points-hold-compatibility');
const R = require('../services/points-repository');
test('only absent pre-035 tables permit legacy fallback; permission and connection errors propagate', async () => {
  const c = code => ({ query: async () => { throw Object.assign(Error(code), { code, errno: code === 'ER_NO_SUCH_TABLE' ? 1146 : 1142 }); } });
  assert.equal((await Guard.inspect(c('ER_NO_SUCH_TABLE'), 1)).installed, false);
  for (const code of ['ER_TABLEACCESS_DENIED_ERROR', 'ECONNRESET']) await assert.rejects(Guard.inspect(c(code), 1), { code });
  await assert.rejects(Guard.assertLegacyWrite({ query: async () => [[{ order_id: 10 }]] }, 1), { code: 'POINTS_ACTIVE_HOLD_LEGACY_WRITE_BLOCKED' });
});
test('legacy expiry delegates to unheld expiry on installed schema, including no active holds', async () => {
  const Holds = require('../services/points-mall-hold-store');
  const original = Holds.expireUnheld;
  const now = new Date('2026-11-19T00:00:00.000Z');
  let delegated = 0;
  Holds.expireUnheld = async (_c, input, options) => {
    assert.deepEqual(input, { userId: '1', lotId: '5' }); assert.equal(options.clock(), now);
    delegated++; return { status: 'nothing_to_expire' };
  };
  try {
    for (const active of [false, true]) {
      const c = { async query(sql) {
        if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
        if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: 1 }]];
        if (sql.includes('point_holds')) return [active ? [{ order_id: 10 }] : []];
        throw Error('Legacy expiry must not write: ' + sql);
      } };
      await require('../services/points-lifecycle').expireLot(c, { userId: 1, lotId: '5' }, { now });
    }
    assert.equal(delegated, 2);
  } finally { Holds.expireUnheld = original; }
});
test('refund recovery: an active hold blocks only a refund that changes points, before any write', async () => {
  const run = async (lot) => {
    const calls = [];
    const c = { async query(sql) {
      calls.push(sql);
      if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
      if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: 1 }]];
      if (sql.includes('FROM points_lots l WHERE user_id=?')) return [lot ? [lot] : []];
      if (sql.includes('t.type=\'expire\'')) return [[{ n: 0 }]];
      if (sql.includes('point_holds')) return [[{ order_id: 10 }]];
      throw Error('Refund should stop before writes: ' + sql);
    } };
    const result = await require('../services/commerce-points').recover(c, { order: { id: 5, user_id: 1, total_amount: '1000.00', points_earned: 10 },
      terms: { goods_paid: '1000.00', refunded_goods: '1000.00', points_recovered: 0 }, refundId: '7', actor: { id: 2 } });
    return { result, calls };
  };
  // No points earned yet (refund before the order completed): nothing to recover, the hold does not matter.
  const none = await run(null);
  assert.deepEqual(none.result, { recovered: 0, debt: 0 });
  assert.equal(none.calls.some((s) => s.includes('point_holds')), false);
  // Points to take back: refused with the reason, after the account lock and before any ledger or allocation write.
  await assert.rejects(run({ id: '9', points: 10, effective_at: null, expires_at: null, voided_at: null }),
    (e) => e.code === 'POINTS_ACTIVE_HOLD_LEGACY_WRITE_BLOCKED' && /點數商城兌換正在處理中/.test(e.message));
});
test('real legacy debit locks account then rejects active hold before allocation or ledger writes', async () => {
  const calls = [];
  const c = { async query(sql) {
    calls.push(sql);
    if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
    if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: 1 }]];
    if (sql.includes('request_hash AS requestHash')) return [[]];
    if (sql.startsWith('SELECT order_id FROM points_mall_point_holds')) return [[{ order_id: 10 }]];
    throw Error('Unexpected query ' + sql);
  } };
  await assert.rejects(R.postRedemptionDebit(c, { userId: 1, need: 10, requestKey: '1234567890123456' }), { code: 'POINTS_ACTIVE_HOLD_LEGACY_WRITE_BLOCKED' });
  assert.ok(calls.findIndex(s => s.includes('FOR UPDATE')) < calls.findIndex(s => s.includes('point_holds')));
  assert.equal(calls.some(s => s.includes('INSERT INTO points_transactions')), false);
});
