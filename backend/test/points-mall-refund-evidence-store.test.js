'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Evidence = require('../services/points-mall-refund-evidence-store');

const at = '2026-11-16T12:00:00.000Z';
function sample() {
  return {
    evaluation: { refundId: '100', sourceOrderId: '200', userId: '300', sourceLotId: '400',
      revokeTxnId: '500', outcome: 'posted', recoveredPoints: 40, debtPoints: 30, evaluatedAt: at },
    impacts: [
      { holdOrderId: '600', sourceLotId: '601', debtPoints: 20, substitutePoints: 8 },
      { holdOrderId: '602', sourceLotId: '603', debtPoints: 0, substitutePoints: 7 },
    ],
    substitutes: [
      { holdOrderId: '600', sourceLotId: '601', substituteLotId: '701', points: 8 },
      { holdOrderId: '602', sourceLotId: '603', substituteLotId: '702', points: 7 },
    ],
    unresolvedPoints: 0,
    debtParts: [
      { kind: 'redeemed', holdOrderId: null, sourceLotId: null, originalPoints: 10, createdAt: at, settlements: [] },
      { kind: 'reserved', holdOrderId: '600', sourceLotId: '601', originalPoints: 20, createdAt: at,
        settlements: [{ txnId: '800', lotId: '801', points: 5 }] },
    ],
  };
}
function connection({ failAt } = {}) {
  const calls = [];
  let partId = 900;
  return {
    calls,
    async query(sql, args) {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), args });
      if (failAt && sql.includes(failAt)) throw Error('write failed');
      if (sql.startsWith('SELECT CAST(LAST_INSERT_ID()')) return [[{ id: String(++partId) }]];
      return [{ affectedRows: 1 }];
    },
  };
}

test('persists refund evidence as caller-owned, ordered, linked inserts', async () => {
  const c = connection();
  const result = await Evidence.persist(c, sample());
  assert.deepEqual(result, { refundId: '100', impacts: 2, unresolvedPoints: 0, substitutes: 2,
    debtParts: [{ id: '901', kind: 'redeemed', originalPoints: 10 },
      { id: '902', kind: 'reserved', originalPoints: 20 }] });
  assert.match(c.calls[0].sql, /^INSERT INTO points_mall_refund_evaluations/);
  assert.deepEqual(c.calls[0].args, ['100', '200', '300', '400', '500', 'posted', 40, 30, '2026-11-16 12:00:00.000']);
  assert.equal(c.calls.filter(call => call.sql.startsWith('INSERT INTO points_mall_refund_hold_impacts')).length, 2);
  assert.equal(c.calls.filter(call => call.sql.startsWith('INSERT INTO points_mall_refund_substitutes')).length, 2);
  assert.equal(c.calls.filter(call => call.sql.startsWith('INSERT INTO points_mall_refund_debt_parts')).length, 2);
  assert.equal(c.calls.filter(call => call.sql.startsWith('INSERT INTO points_mall_debt_settlements')).length, 1);
});

test('validates evidence totals and hold links before writing anything', async () => {
  for (const mutate of [
    input => { input.evaluation.debtPoints = 29; },
    input => { input.impacts[0].sourceLotId = '999'; },
    input => { input.substitutes[0].points = 9; },
    input => { input.substitutes.push({ ...input.substitutes[0], points: 1 }); },
    input => { input.debtParts[1].sourceLotId = '999'; },
    input => { input.debtParts.push({ ...input.debtParts[1], originalPoints: 1 }); },
    input => { input.unresolvedPoints = 1; },
    input => { input.debtParts[0].settlements = [{ txnId: '800', lotId: '801', points: 11 }]; },
  ]) {
    const input = sample(), c = connection();
    mutate(input);
    await assert.rejects(Evidence.persist(c, input), { code: 'POINTS_REFUND_EVIDENCE_INVALID' });
    assert.deepEqual(c.calls, []);
  }
});

test('no-recovery evaluations are recorded without child rows', async () => {
  const input = sample();
  input.evaluation.sourceLotId = '400';
  input.evaluation.revokeTxnId = null;
  input.evaluation.outcome = 'no_recovery';
  input.evaluation.recoveredPoints = 0;
  input.evaluation.debtPoints = 0;
  input.impacts = [];
  input.substitutes = [];
  input.debtParts = [];
  const c = connection();
  assert.deepEqual(await Evidence.persist(c, input),
    { refundId: '100', impacts: 0, unresolvedPoints: 0, substitutes: 0, debtParts: [] });
  assert.equal(c.calls.length, 1);
});

test('refunds without an earned lot retain explicit zero-recovery evidence', async () => {
  const input = sample();
  input.evaluation.sourceLotId = null;
  input.evaluation.revokeTxnId = null;
  input.evaluation.outcome = 'no_earned_lot';
  input.evaluation.recoveredPoints = 0;
  input.evaluation.debtPoints = 0;
  input.impacts = [];
  input.substitutes = [];
  input.debtParts = [];
  const c = connection();
  await Evidence.persist(c, input);
  assert.equal(c.calls.length, 1);
  assert.deepEqual(c.calls[0].args.slice(3, 8), [null, null, 'no_earned_lot', 0, 0]);
});

test('persists unattributed debt as a separate manual-review case', async () => {
  const input = sample();
  input.evaluation.debtPoints = 35;
  input.unresolvedPoints = 5;
  const c = connection();
  const result = await Evidence.persist(c, input);
  const caseWrite = c.calls.find(call => call.sql.startsWith('INSERT INTO points_mall_refund_reconciliation_cases'));
  assert.deepEqual(caseWrite.args, ['100', '400', '500', 5, '2026-11-16 12:00:00.000']);
  assert.equal(result.unresolvedPoints, 5);
});

test('propagates database failures for the caller to roll back', async () => {
  const c = connection({ failAt: 'points_mall_refund_hold_impacts' });
  await assert.rejects(Evidence.persist(c, sample()), /write failed/);
  assert.equal(c.calls.length, 2, 'the writer stops and never owns rollback');
});
