'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Plan = require('../services/points-mall-refund-case-resolution-plan');

test('classifies a case incrementally and marks it resolved only at the exact case total', () => {
  const partial = Plan.plan({ unresolvedPoints: 10, sourceLotId: '4', existing: [],
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 3, reason: 'Reviewed ledger' }] });
  assert.deepEqual(partial, { entries: [{ classification: 'redeemed', holdOrderId: null,
    sourceLotId: '4', points: 3, reason: 'Reviewed ledger' }], classifiedPoints: 3,
    remainingPoints: 7, status: 'open' });

  const complete = Plan.plan({ unresolvedPoints: 10, sourceLotId: '4',
    existing: [{ classification: 'redeemed', holdOrderId: null, points: 3 }],
    entries: [{ classification: 'reserved', holdOrderId: '12', points: 7, reason: 'Matched hold' }] });
  assert.equal(complete.classifiedPoints, 10);
  assert.equal(complete.remainingPoints, 0);
  assert.equal(complete.status, 'resolved');
});

test('rejects over-classification and invalid redeemed or reserved links', () => {
  const entries = [
    [{ classification: 'redeemed', holdOrderId: null, points: 6, reason: 'Evidence' }],
    [{ classification: 'reserved', holdOrderId: '12', points: 6, reason: 'Evidence' }],
    [{ classification: 'redeemed', holdOrderId: '12', points: 1, reason: 'Evidence' }],
    [{ classification: 'reserved', holdOrderId: null, points: 1, reason: 'Evidence' }],
    [{ classification: 'reserved', holdOrderId: '12', points: 1, reason: ' ' }],
  ];
  for (const value of entries) assert.throws(() => Plan.plan({
    unresolvedPoints: 5, sourceLotId: '4', existing: [], entries: value,
  }), error => ['POINTS_REFUND_CASE_RESOLUTION_INVALID', 'SKU_TEXT_INVALID'].includes(error.code));
});

test('rejects invalid prior resolution totals and empty submissions', () => {
  assert.throws(() => Plan.plan({ unresolvedPoints: 5, sourceLotId: '4',
    existing: [{ classification: 'redeemed', holdOrderId: null, points: 6 }],
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 1, reason: 'Evidence' }],
  }), { code: 'POINTS_REFUND_CASE_RESOLUTION_INVALID' });
  assert.throws(() => Plan.plan({ unresolvedPoints: 5, sourceLotId: '4', existing: [], entries: [] }),
    { code: 'POINTS_REFUND_CASE_RESOLUTION_INVALID' });
});
