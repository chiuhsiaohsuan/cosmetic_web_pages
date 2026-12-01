'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../services/points-mall-reservation-plan');

const now = '2026-11-15T00:00:00.000Z';
const lot = (id, values = {}) => ({
  id, points: 100, allocated: 0, held: 0,
  effectiveAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z',
  voidedAt: null, ...values,
});

test('reservation excludes existing holds and uses FEFO without mutating lots', () => {
  const lots = [lot('2'), lot('1', { allocated: 20, held: 50, expiresAt: '2026-11-20T00:00:00.000Z' })];
  const original = structuredClone(lots);
  assert.deepEqual(P.reserve({ lots, points: 60, debtPoints: 0, now }), {
    allocations: [{ lotId: '1', points: 30 }, { lotId: '2', points: 30 }], shortfall: 0,
  });
  assert.deepEqual(lots, original);
  assert.throws(() => P.reserve({ lots, points: 150, debtPoints: 0, now }), { code: 'POINTS_INSUFFICIENT' });
  assert.throws(() => P.reserve({ lots, points: 1, debtPoints: 1, now }), { code: 'POINTS_DEBT' });
});

test('expiry writes off only unheld remainder at the exclusive expiry boundary', () => {
  const batch = lot('1', { allocated: 20, held: 50, expiresAt: now });
  assert.deepEqual(P.expireUnheld({ lot: batch, now }), { lotId: '1', expirePoints: 30, heldPoints: 50 });
  assert.equal(P.expireUnheld({ lot: batch, now: '2026-11-14T23:59:59.999Z' }).expirePoints, 0);
  assert.equal(P.expireUnheld({ lot: { ...batch, allocated: 50 }, now }).expirePoints, 0);
});

test('release preserves original expiry and immediately expires held points at or after expiry', () => {
  const lots = [lot('1', { allocated: 50, held: 50, expiresAt: now }), lot('2', { held: 30 })];
  const allocations = [{ lotId: '1', points: 20 }, { lotId: '2', points: 30 }];
  assert.deepEqual(P.release({ lots, allocations, now }), {
    entries: [
      { lotId: '1', points: 20, originalExpiresAt: now, expirePoints: 20 },
      { lotId: '2', points: 30, originalExpiresAt: '2026-12-01T00:00:00.000Z', expirePoints: 0 },
    ],
    releasedPoints: 50, expiredPoints: 20, unexpiredPoints: 30,
  });
});

test('separate releases of an expired lot write off their portions even after initial expiry', () => {
  const first = lot('1', { allocated: 50, held: 50, expiresAt: now });
  assert.equal(P.expireUnheld({ lot: first, now }).expirePoints, 0);
  assert.equal(P.release({ lots: [first], allocations: [{ lotId: '1', points: 20 }], now }).expiredPoints, 20);
  const afterFirst = { ...first, allocated: 70, held: 30 };
  assert.equal(P.release({ lots: [afterFirst], allocations: [{ lotId: '1', points: 30 }], now }).expiredPoints, 30);
});

test('incomplete or inconsistent holds are rejected rather than treated as zero', () => {
  for (const invalid of [
    lot('1', { held: undefined }), lot('1', { held: -1 }), lot('1', { held: 101 }),
    lot('1', { held: 80, allocated: 21 }), lot('1', { held: 1, voidedAt: now }),
    lot('1', { held: 1, effectiveAt: null, expiresAt: null }),
    lot('1', { held: 1, effectiveAt: '2026-11-16T00:00:00.000Z' }),
  ]) assert.throws(() => P.reserve({ lots: [invalid], points: 1, debtPoints: 0, now }));
  assert.throws(() => P.reserve({ lots: [lot('1'), lot('1')], points: 1, debtPoints: 0, now }));
  assert.throws(() => P.reserve({ lots: [lot('1')], points: 1, now }));
  assert.throws(() => P.release({ lots: [lot('1', { held: 10 })], allocations: [{ lotId: '1', points: 11 }], now }));
  assert.throws(() => P.release({ lots: [lot('1', { held: 10 })], allocations: [{ lotId: '1', points: 5 }, { lotId: '1', points: 5 }], now }));
});
