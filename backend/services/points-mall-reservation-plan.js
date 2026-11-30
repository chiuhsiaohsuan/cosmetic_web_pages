'use strict';
// Plans only: callers must lock the account and lots, verify hold ownership, source recovery,
// debt and ledger consistency, and persist all changes atomically. Never apply a partial plan.
const { planFefo } = require('./points-allocation');
const { id } = require('./sku-validation');

const MAX_POINTS = 2147483647;
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    fail('POINTS_RESERVATION_TIME_INVALID');
  return Date.parse(value);
}
function amount(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > MAX_POINTS)
    fail('POINTS_RESERVATION_DATA_INVALID');
  return value;
}
function checkedLots(lots, now) {
  if (!Array.isArray(lots)) fail('POINTS_RESERVATION_DATA_INVALID');
  const at = instant(now), seen = new Set();
  return lots.map(lot => {
    if (!lot || typeof lot !== 'object' || Array.isArray(lot)) fail('POINTS_RESERVATION_DATA_INVALID');
    id(lot.id);
    if (seen.has(lot.id)) fail('POINTS_RESERVATION_DATA_INVALID');
    seen.add(lot.id);
    const points = amount(lot.points, 1), allocated = amount(lot.allocated), held = amount(lot.held);
    if (allocated + held > points) fail('POINTS_RESERVATION_DATA_INVALID');
    const effective = lot.effectiveAt === null ? null : instant(lot.effectiveAt);
    const expires = lot.expiresAt === null ? null : instant(lot.expiresAt);
    const voided = lot.voidedAt === null ? null : instant(lot.voidedAt);
    if ((effective === null) !== (expires === null) || (effective !== null && expires <= effective) ||
        (held > 0 && (effective === null || effective > at || voided !== null)))
      fail('POINTS_RESERVATION_DATA_INVALID');
    return { ...lot, points, allocated, held };
  });
}

function reserve({ lots, points, debtPoints, now }) {
  amount(points, 1);
  amount(debtPoints);
  if (debtPoints !== 0) fail('POINTS_DEBT');
  const checked = checkedLots(lots, now);
  const plan = planFefo({
    lots: checked.map(lot => ({ ...lot, allocated: lot.allocated + lot.held })),
    need: points,
    now,
  });
  if (plan.shortfall > 0) fail('POINTS_INSUFFICIENT');
  return plan;
}

function expireUnheld({ lot, now }) {
  const [checked] = checkedLots([lot], now);
  if (checked.effectiveAt === null || checked.voidedAt !== null)
    fail('POINTS_RESERVATION_DATA_INVALID');
  return {
    lotId: checked.id,
    expirePoints: instant(now) >= instant(checked.expiresAt)
      ? checked.points - checked.allocated - checked.held : 0,
    heldPoints: checked.held,
  };
}

function release({ lots, allocations, now }) {
  const checked = checkedLots(lots, now);
  if (!Array.isArray(allocations) || allocations.length === 0)
    fail('POINTS_RESERVATION_DATA_INVALID');
  const index = new Map(checked.map(lot => [lot.id, lot])), seen = new Set();
  let releasedPoints = 0, expiredPoints = 0;
  const entries = allocations.map(allocation => {
    if (!allocation || typeof allocation !== 'object' || seen.has(allocation.lotId))
      fail('POINTS_RESERVATION_DATA_INVALID');
    const lot = index.get(allocation.lotId), points = amount(allocation.points, 1);
    if (!lot || points > lot.held || lot.voidedAt !== null)
      fail('POINTS_RESERVATION_DATA_INVALID');
    seen.add(allocation.lotId);
    releasedPoints += points;
    if (releasedPoints > MAX_POINTS) fail('POINTS_RESERVATION_DATA_INVALID');
    const expired = instant(now) >= instant(lot.expiresAt);
    if (expired) expiredPoints += points;
    return { lotId: lot.id, points, originalExpiresAt: lot.expiresAt,
      expirePoints: expired ? points : 0 };
  });
  return { entries, releasedPoints, expiredPoints, unexpiredPoints: releasedPoints - expiredPoints };
}

module.exports = { reserve, expireUnheld, release };
