'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../services/points-mall-refund-case-store');

const now = new Date('2026-11-17T00:00:00.000Z');
function connection({ unresolved = 10, existing = [], usage = 50, held = 10 } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, args = []) {
      calls.push({ sql, args });
      if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
      if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: 7 }]];
      if (sql.includes('FROM points_mall_refund_reconciliation_cases c') && !sql.includes('FOR UPDATE'))
        return [[{ userId: '7' }]];
      if (sql.includes('FROM points_mall_refund_reconciliation_cases') && sql.includes('FOR UPDATE'))
        return [[{ sourceLotId: '1', unresolvedPoints: unresolved }]];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS userId'))
        return [[{ id: '1', userId: '7' }]];
      if (sql.startsWith('SELECT classification,CAST(hold_order_id AS CHAR) AS holdOrderId'))
        return [existing];
      if (sql.includes('AS points') && sql.includes('FROM points_allocations a JOIN points_transactions'))
        return [[{ points: usage }]];
      if (sql.includes('FROM points_mall_refund_debt_parts p')) return [[{ points: 0 }]];
      if (sql.includes('FROM points_mall_refund_case_resolutions WHERE source_lot_id=?'))
        return [[{ points: 0 }]];
      if (sql.includes('JOIN points_mall_point_hold_lots d')) return [[{
        userId: '7', lotUserId: '7', points: held,
      }]];
      if (sql.includes('FROM points_mall_refund_hold_impacts WHERE')) return [[{ points: 0 }]];
      if (sql.includes('FROM points_mall_refund_substitutes WHERE')) return [[{ points: 0 }]];
      if (sql.includes('FROM points_mall_refund_case_resolutions') && sql.includes('hold_order_id=?'))
        return [[{ points: 0 }]];
      if (sql.startsWith('INSERT INTO points_mall_refund_case_resolutions'))
        return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL in test: ${sql}`);
    },
  };
}

test('classifies a refund case in the caller transaction without changing the debt balance', async () => {
  const c = connection();
  const result = await Store.resolve(c, { refundId: 55, actor: { id: 9, role: 'admin' }, now,
    entries: [
      { classification: 'redeemed', holdOrderId: null, points: 3, reason: 'Reviewed ledger entry' },
      { classification: 'reserved', holdOrderId: '10', points: 7, reason: 'Matched original hold' },
    ],
  });

  assert.deepEqual(result, { refundId: '55', unresolvedPoints: 10, classifiedPoints: 10,
    remainingPoints: 0, status: 'resolved', balanceChanged: false });
  const inserts = c.calls.filter(call => call.sql.startsWith('INSERT INTO points_mall_refund_case_resolutions'));
  assert.equal(inserts.length, 2);
  assert.equal(inserts[0].args[2], 'redeemed');
  assert.equal(inserts[0].args[3], null);
  assert.equal(inserts[1].args[2], 'reserved');
  assert.equal(inserts[1].args[3], '10');
  assert.equal(c.calls.some(call => call.sql.startsWith('INSERT INTO points_transactions')), false);
  assert.equal(c.calls.some(call => call.sql.startsWith('UPDATE points_accounts')), false);
});

test('lists only open cases to administrators with the remaining unclassified points', async () => {
  let queries = 0;
  const c = { async query(sql) {
    queries++;
    if (sql.startsWith('SELECT c.refund_id')) return [[]];
    assert.match(sql, /WHERE c\.unresolved_points>COALESCE/);
    return [[{ refundId: '55', orderId: '11', userId: '7', sourceLotId: '1',
      unresolvedPoints: 10, remainingPoints: 4, createdAt: '2026-11-16T12:00:00.000000Z' }]];
  } };
  assert.deepEqual(await Store.listOpen(c, { actor: { role: 'admin' }, limit: 20 }), [{
    refundId: '55', orderId: '11', userId: '7', sourceLotId: '1',
    unresolvedPoints: 10, remainingPoints: 4, createdAt: '2026-11-16T12:00:00.000000Z',
  }]);
  assert.equal(queries, 2);
  await assert.rejects(Store.listOpen(c, { actor: { role: 'member' } }), { code: 'ADMIN_REQUIRED' });
});

test('rejects case over-classification before inserting any resolution events', async () => {
  const c = connection({ unresolved: 5 });
  await assert.rejects(Store.resolve(c, { refundId: 55, actor: { id: 9, role: 'admin' }, now,
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 6, reason: 'Evidence' }],
  }), { code: 'POINTS_REFUND_CASE_RESOLUTION_INVALID' });
  assert.equal(c.calls.some(call => call.sql.startsWith('INSERT INTO points_mall_refund_case_resolutions')), false);
});

test('rejects classifications that exceed verified redemption or hold allocation evidence', async () => {
  const redemption = connection({ usage: 2 });
  await assert.rejects(Store.resolve(redemption, { refundId: 55, actor: { id: 9, role: 'admin' }, now,
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 3, reason: 'Evidence' }],
  }), { code: 'POINTS_REFUND_CASE_EVIDENCE_INSUFFICIENT' });

  const reserved = connection({ held: 4 });
  await assert.rejects(Store.resolve(reserved, { refundId: 55, actor: { id: 9, role: 'admin' }, now,
    entries: [{ classification: 'reserved', holdOrderId: '10', points: 5, reason: 'Evidence' }],
  }), { code: 'POINTS_REFUND_CASE_EVIDENCE_INSUFFICIENT' });
});
