'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Recovery = require('../services/points-mall-refund-recovery-plan');

const at = '2026-11-16T12:00:00.000Z';
const lot = (id, values = {}) => ({ id, points: 100, allocated: 0, held: 0,
  effectiveAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z',
  voidedAt: null, ...values });
const hold = (orderId, allocations, createdAt = '2026-11-10T00:00:00.000Z') =>
  ({ orderId, total: allocations.reduce((n, item) => n + item.points, 0), createdAt, allocations });

test('recovers only unheld points and attributes residual debt redeemed-first, then to source holds', () => {
  const result = Recovery.plan({
    needPoints: 100, sourceLotId: '1', sourceRedeemedPoints: 30, at,
    lots: [lot('1', { allocated: 50, held: 20 }), lot('2')],
    holds: [hold('20', [{ lotId: '1', points: 12 }]), hold('10', [{ lotId: '1', points: 8 }])],
  });
  assert.deepEqual(result, {
    allocations: [{ lotId: '1', points: 30 }, { lotId: '2', points: 70 }],
    recoveredPoints: 100, debtPoints: 0, redeemedDebtPoints: 0, reservedDebtPoints: 0,
    classifiedDebtPoints: 0, unresolvedPoints: 0,
    impacts: [
      { holdOrderId: '10', sourceLotId: '1', debtPoints: 0, substitutePoints: 8 },
      { holdOrderId: '20', sourceLotId: '1', debtPoints: 0, substitutePoints: 12 },
    ],
    substitutes: [
      { holdOrderId: '10', sourceLotId: '1', substituteLotId: '2', points: 8 },
      { holdOrderId: '20', sourceLotId: '1', substituteLotId: '2', points: 12 },
    ],
    debtParts: [],
  });
});

test('partial recovery splits remaining debt redeemed-first and records exact reserved hold links', () => {
  const result = Recovery.plan({
    needPoints: 100, sourceLotId: '1', sourceRedeemedPoints: 30, at,
    lots: [lot('1', { allocated: 30, held: 20 }), lot('2', { allocated: 80 })],
    holds: [hold('20', [{ lotId: '1', points: 12 }]), hold('10', [{ lotId: '1', points: 8 }])],
  });
  assert.deepEqual(result, {
    allocations: [{ lotId: '1', points: 50 }, { lotId: '2', points: 20 }],
    recoveredPoints: 70, debtPoints: 30, redeemedDebtPoints: 30, reservedDebtPoints: 0,
    classifiedDebtPoints: 30, unresolvedPoints: 0,
    impacts: [{ holdOrderId: '10', sourceLotId: '1', debtPoints: 0, substitutePoints: 8 },
      { holdOrderId: '20', sourceLotId: '1', debtPoints: 0, substitutePoints: 12 }],
    substitutes: [{ holdOrderId: '10', sourceLotId: '1', substituteLotId: '2', points: 8 },
      { holdOrderId: '20', sourceLotId: '1', substituteLotId: '2', points: 12 }],
    debtParts: [{ kind: 'redeemed', holdOrderId: null, sourceLotId: null, points: 30 }],
  });
});

test('debt beyond redeemed source points is assigned by hold creation time then order ID', () => {
  const result = Recovery.plan({
    needPoints: 100, sourceLotId: '1', sourceRedeemedPoints: 10, at,
    lots: [lot('1', { allocated: 10, held: 20 }), lot('2', { allocated: 100 })],
    holds: [hold('20', [{ lotId: '1', points: 12 }], '2026-11-01T00:00:00.000Z'),
      hold('10', [{ lotId: '1', points: 8 }], '2026-11-02T00:00:00.000Z')],
  });
  assert.equal(result.recoveredPoints, 70);
  assert.equal(result.redeemedDebtPoints, 10);
  assert.equal(result.reservedDebtPoints, 20);
  assert.deepEqual(result.impacts, [
    { holdOrderId: '20', sourceLotId: '1', debtPoints: 12, substitutePoints: 0 },
    { holdOrderId: '10', sourceLotId: '1', debtPoints: 8, substitutePoints: 0 },
  ]);
  assert.deepEqual(result.substitutes, []);
  assert.deepEqual(result.debtParts, [
    { kind: 'redeemed', holdOrderId: null, sourceLotId: null, points: 10 },
    { kind: 'reserved', holdOrderId: '20', sourceLotId: '1', points: 12 },
    { kind: 'reserved', holdOrderId: '10', sourceLotId: '1', points: 8 },
  ]);
});

test('reports source debt that cannot be attributed from locked allocation evidence', () => {
  const result = Recovery.plan({
    needPoints: 100, sourceLotId: '1', sourceRedeemedPoints: 0, at,
    lots: [lot('1', { allocated: 100, held: 0 }), lot('2', { allocated: 100 })],
    holds: [],
  });
  assert.equal(result.debtPoints, 100);
  assert.equal(result.classifiedDebtPoints, 0);
  assert.equal(result.unresolvedPoints, 100);
  assert.deepEqual(result.impacts, []);
  assert.deepEqual(result.substitutes, []);
  assert.deepEqual(result.debtParts, []);
});

test('rejects mismatched active holds, overallocated lots and invalid source usage', () => {
  const cases = [
    { lots: [lot('1', { held: 8 })], holds: [hold('10', [{ lotId: '1', points: 7 }])] },
    { lots: [lot('1', { allocated: 95, held: 10 })], holds: [hold('10', [{ lotId: '1', points: 10 }])] },
    { lots: [lot('1', { allocated: 5 })], holds: [], sourceRedeemedPoints: 6 },
  ];
  for (const value of cases) assert.throws(() => Recovery.plan({
    needPoints: 10, sourceLotId: '1', sourceRedeemedPoints: 0, at,
    lots: [lot('1')], holds: [], ...value,
  }));
});

test('expired and not-yet-effective lots are not clawback candidates', () => {
  const result = Recovery.plan({
    needPoints: 10, sourceLotId: '1', sourceRedeemedPoints: 0, at,
    lots: [lot('1', { expiresAt: '2026-11-16T12:00:00.000Z' }),
      lot('2', { effectiveAt: '2026-11-17T00:00:00.000Z' })],
    holds: [],
  });
  assert.equal(result.recoveredPoints, 0);
  assert.equal(result.unresolvedPoints, 10);
});
