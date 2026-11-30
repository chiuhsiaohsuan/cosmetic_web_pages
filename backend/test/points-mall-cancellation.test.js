'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const C = require('../services/points-mall-cancellation');
const at = '2026-11-13T00:00:00.000Z';
const live = { lotId: '2', expiresAt: '2026-11-13T00:00:00.001Z', voidedAt: null, sourceReversed: false };
const expired = { ...live, lotId: '1', expiresAt: at };
function source() { return { allocations: [{ lotId: '2', points: 40 }, { lotId: '1', points: 60 }],
  lots: [live, expired], cancelledAt: at, debtPoints: 0 }; }
test('mixed lots restore only unexpired points and cancel-expiry allocations net to zero', () => {
  const input = source(), before = structuredClone(input), plan = C.plan(input);
  assert.equal(plan.originalPoints, 100); assert.equal(plan.restoredPoints, 40); assert.equal(plan.expiredPoints, 60);
  assert.equal(plan.availableDelta, 40); assert.equal(plan.graceDays, 0);
  assert.deepEqual(plan.entries.map(e => e.lotId), ['1', '2']);
  const e = plan.entries[0];
  assert.equal(e.releaseAllocation + e.expireAllocation, 0);
  assert.equal(e.reversalAvailableDelta + e.expiryAvailableDelta, 0);
  assert.equal(e.originalExpiresAt, at);
  assert.deepEqual(input, before);
});
test('malformed, duplicated or missing original allocations never produce a partial plan', () => {
  for (const patch of [{ allocations: [] }, { allocations: [{ lotId: '3', points: 1 }] },
    { allocations: [{ lotId: '1', points: 1 }, { lotId: '1', points: 2 }] },
    { allocations: [{ lotId: '1', points: -1 }] }, { allocations: [{ lotId: '1', points: 0.5 }] },
    { allocations: [{ lotId: '1', points: 2147483648 }] },
    { lots: [live, expired, expired] }, { lots: [] }, { cancelledAt: '2026-11-13' }])
    assert.throws(() => C.plan({ ...source(), ...patch }));
});
test('uncertain recovery, voided batches and debt block restoration explicitly', () => {
  for (const patch of [{ debtPoints: 1 }, { debtPoints: undefined },
    { lots: [live, { ...expired, sourceReversed: true }] },
    { lots: [live, { ...expired, sourceReversed: undefined }] },
    { lots: [live, { ...expired, voidedAt: at }] }])
    assert.throws(() => C.plan({ ...source(), ...patch }));
});
