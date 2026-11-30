'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Holds = require('../services/points-mall-hold-store');
const Evidence = require('../services/points-mall-refund-evidence-store');
const Store = require('../services/points-mall-refund-recovery-store');
const PointsRepository = require('../services/points-repository');

const now = new Date('2026-11-16T12:00:00.000Z');
const lots = [
  { id: '1', points: 100, allocated: 30, held: 20, effectiveAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-12-01T00:00:00.000Z', voidedAt: null },
  { id: '2', points: 100, allocated: 50, held: 0, effectiveAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-12-15T00:00:00.000Z', voidedAt: null },
];
const state = () => ({ ledger: { pending: 0, available: 120, debt: 0 }, lots,
  holds: [{ orderId: '30', total: 20, createdAt: '2026-11-10T00:00:00.000Z',
    allocations: [{ lotId: '1', points: 20 }] }], sourceRedeemedPoints: 30 });

function fakeConnection({ priorEvaluation = null, existingLedger = null, replayTxn = null,
  allocationPoints = 0, unresolvedPoints = null, sourceLot = {
    id: '1', sourceType: 'order_earn', sourceRef: '11',
    effectiveAt: '2026-01-01T00:00:00.000000Z', expiresAt: '2026-12-01T00:00:00.000000Z',
    voidedAt: null,
  } } = {}) {
  const calls = [];
  let ledger = existingLedger;
  return {
    calls,
    async query(sql, args = []) {
      calls.push({ sql, args });
      if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
      if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: 7 }]];
      if (sql.includes('FROM points_mall_refund_evaluations WHERE refund_id=?')) return [[priorEvaluation]];
      if (sql.includes('FROM points_lots WHERE user_id=? AND source_type')) return sourceLot ? [[sourceLot]] : [[]];
      if (sql.startsWith('SELECT CAST(COALESCE(SUM(a.points),0) AS SIGNED) AS points')) return [[{ points: 0 }]];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash AS requestHash')) return [[ledger]];
      if (sql.startsWith('SELECT type,CAST(user_id AS CHAR) AS userId,CAST(lot_id AS CHAR) AS lotId'))
        return [[replayTxn]];
      if (sql.startsWith('SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS points'))
        return [[{ points: allocationPoints }]];
      if (sql.startsWith('SELECT unresolved_points AS points'))
        return unresolvedPoints === null ? [[]] : [[{ points: unresolvedPoints }]];
      if (sql.startsWith('INSERT INTO points_transactions')) {
        ledger = { id: '900', requestHash: args[7] };
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO points_allocations')) return [{ affectedRows: 1 }];
      if (sql.startsWith('UPDATE points_accounts SET pending_points=')) return [{ affectedRows: 1 }];
      if (sql.startsWith('UPDATE points_accounts SET available_points=available_points-?')) return [{ affectedRows: 1 }];
      if (sql.startsWith('UPDATE points_lots SET voided_at=')) return [{ affectedRows: 1 }];
      if (sql.startsWith('UPDATE commerce_order_terms SET points_recovered=')) return [{ affectedRows: 1 }];
      if (sql.startsWith('INSERT INTO commerce_notifications') || sql.startsWith('INSERT INTO member_notifications'))
        return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL in test: ${sql}`);
    },
  };
}

test('posts refund clawback and its hold/evidence records through the caller transaction', async () => {
  const originalLoad = Holds.loadRefundRecoveryState, originalPersist = Evidence.persist;
  const recordedEvidence = [];
  Holds.loadRefundRecoveryState = async () => state();
  Evidence.persist = async (_connection, input) => recordedEvidence.push(input);
  try {
    const connection = fakeConnection();
    const result = await Store.recover(connection, {
      order: { id: 11, user_id: 7 }, terms: { goods_paid: '100.00', refunded_goods: '100.00',
        points_recovered: 0, refund_state: 'partial' },
      refundId: 55, actor: { id: 9 }, now,
    });

    assert.deepEqual(result, { recovered: 100, debt: 0, txnId: '900', unresolvedPoints: 0, replayed: false });
    const transaction = connection.calls.find(call => call.sql.startsWith('INSERT INTO points_transactions'));
    assert.equal(transaction.args[1], 0);
    assert.equal(transaction.args[2], -100);
    assert.equal(transaction.args[3], 0);
    assert.equal(transaction.args[7], PointsRepository.sha256(
      JSON.stringify([7, 11, '1', 'revoke', 'refund:55', 0, -100, 0])));
    assert.equal(connection.calls.filter(call => call.sql.startsWith('INSERT INTO points_allocations')).length, 2);
    assert.equal(connection.calls.find(call => call.sql.startsWith('UPDATE commerce_order_terms SET points_recovered=')).args[0], 100);
    assert.deepEqual(recordedEvidence[0].impacts, [
      { holdOrderId: '30', sourceLotId: '1', debtPoints: 0, substitutePoints: 20 },
    ]);
    assert.deepEqual(recordedEvidence[0].substitutes, [
      { holdOrderId: '30', sourceLotId: '1', substituteLotId: '2', points: 20 },
    ]);
    assert.equal(recordedEvidence[0].evaluation.revokeTxnId, '900');
  } finally {
    Holds.loadRefundRecoveryState = originalLoad;
    Evidence.persist = originalPersist;
  }
});

test('replays an already-recorded refund recovery without writing twice', async () => {
  const connection = fakeConnection({
    priorEvaluation: { refundId: '55', sourceOrderId: '11', userId: '7', sourceLotId: '1',
      revokeTxnId: '900', outcome: 'posted', recoveredPoints: 100, debtPoints: 0 },
    existingLedger: { id: '900', requestHash: 'stored-hash' },
    replayTxn: { type: 'revoke', userId: '7', lotId: '1', orderId: '11',
      pendingDelta: 0, availableDelta: -100, debtDelta: 0 },
    allocationPoints: 100,
  });
  const result = await Store.recover(connection, {
    order: { id: 11, user_id: 7 }, terms: { goods_paid: '100.00', refunded_goods: '100.00',
      points_recovered: 100, refund_state: 'full' },
    refundId: 55, actor: { id: 9 }, now,
  });

  assert.deepEqual(result, { recovered: 100, debt: 0, txnId: '900', unresolvedPoints: 0, replayed: true });
  assert.equal(connection.calls.some(call => call.sql.startsWith('INSERT INTO points_transactions')), false);
  assert.equal(connection.calls.some(call => call.sql.startsWith('INSERT INTO points_allocations')), false);
  assert.equal(connection.calls.some(call => call.sql.startsWith('INSERT INTO points_mall_refund_evaluations')), false);
});

test('records approved refunds without an earned lot or remaining point clawback', async () => {
  const originalLoad = Holds.loadRefundRecoveryState, originalPersist = Evidence.persist;
  const recorded = [];
  Holds.loadRefundRecoveryState = async () => state();
  Evidence.persist = async (_connection, input) => recorded.push(input);
  try {
    const noLotConnection = fakeConnection({ sourceLot: null });
    const noLot = await Store.recover(noLotConnection, {
      order: { id: 11, user_id: 7 }, terms: { goods_paid: '100.00', refunded_goods: '100.00',
        points_recovered: 0, refund_state: 'full' },
      refundId: 57, actor: { id: 9 }, now,
    });
    const noRecoveryConnection = fakeConnection();
    const noRecovery = await Store.recover(noRecoveryConnection, {
      order: { id: 11, user_id: 7 }, terms: { goods_paid: '100.00', refunded_goods: '100.00',
        points_recovered: 100, refund_state: 'full' },
      refundId: 58, actor: { id: 9 }, now,
    });

    assert.deepEqual(noLot, { recovered: 0, debt: 0 });
    assert.deepEqual(noRecovery, { recovered: 0, debt: 0 });
    assert.equal(recorded[0].evaluation.outcome, 'no_earned_lot');
    assert.equal(recorded[1].evaluation.outcome, 'no_recovery');
    assert.equal(noLotConnection.calls.some(call => call.sql.startsWith('INSERT INTO points_transactions')), false);
    assert.equal(noRecoveryConnection.calls.some(call => call.sql.startsWith('INSERT INTO points_transactions')), false);
  } finally {
    Holds.loadRefundRecoveryState = originalLoad;
    Evidence.persist = originalPersist;
  }
});

test('recovers pending points and voids the source lot on a full refund', async () => {
  const originalLoad = Holds.loadRefundRecoveryState, originalPersist = Evidence.persist;
  let evidence;
  Holds.loadRefundRecoveryState = async () => ({
    ledger: { pending: 100, available: 0, debt: 0 },
    lots: [{ id: '1', points: 100, allocated: 0, held: 0, effectiveAt: null,
      expiresAt: null, voidedAt: null }],
    holds: [], sourceRedeemedPoints: 0,
  });
  Evidence.persist = async (_connection, input) => { evidence = input; };
  try {
    const connection = fakeConnection({ sourceLot: {
      id: '1', sourceType: 'order_earn', sourceRef: '11',
      effectiveAt: null, expiresAt: null, voidedAt: null,
    } });
    const result = await Store.recover(connection, {
      order: { id: 11, user_id: 7 }, terms: { goods_paid: '100.00', refunded_goods: '100.00',
        points_recovered: 0, refund_state: 'full' },
      refundId: 59, actor: { id: 9 }, now,
    });

    assert.deepEqual(result, { recovered: 100, debt: 0, txnId: '900', unresolvedPoints: 0, replayed: false });
    assert.equal(connection.calls.some(call => call.sql.startsWith('UPDATE points_accounts SET pending_points=')), true);
    assert.equal(connection.calls.some(call => call.sql.startsWith('UPDATE points_lots SET voided_at=')), true);
    assert.equal(evidence.evaluation.outcome, 'posted');
    assert.equal(evidence.evaluation.recoveredPoints, 100);
  } finally {
    Holds.loadRefundRecoveryState = originalLoad;
    Evidence.persist = originalPersist;
  }
});

test('records irreconcilable source debt for later manual review instead of hiding it', async () => {
  const originalLoad = Holds.loadRefundRecoveryState, originalPersist = Evidence.persist;
  let evidence;
  Holds.loadRefundRecoveryState = async () => ({
    ledger: { pending: 0, available: 0, debt: 0 },
    lots: [{ id: '1', points: 100, allocated: 100, held: 0, effectiveAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-12-01T00:00:00.000Z', voidedAt: null }],
    holds: [], sourceRedeemedPoints: 0,
  });
  Evidence.persist = async (_connection, input) => { evidence = input; };
  try {
    const connection = fakeConnection();
    const result = await Store.recover(connection, {
      order: { id: 11, user_id: 7 }, terms: { goods_paid: '100.00', refunded_goods: '100.00',
        points_recovered: 0, refund_state: 'partial' },
      refundId: 56, actor: { id: 9 }, now,
    });

    assert.deepEqual(result, { recovered: 100, debt: 100, txnId: '900', unresolvedPoints: 100, replayed: false });
    assert.deepEqual(evidence.debtParts, []);
    assert.equal(evidence.unresolvedPoints, 100);
    const transaction = connection.calls.find(call => call.sql.startsWith('INSERT INTO points_transactions'));
    assert.equal(transaction.args[2], 0);
    assert.equal(transaction.args[3], 100);
    assert.equal(transaction.args[4], '1');
  } finally {
    Holds.loadRefundRecoveryState = originalLoad;
    Evidence.persist = originalPersist;
  }
});
