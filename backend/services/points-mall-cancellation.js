'use strict';
// Caller must lock account/lots and prove these are the original debit allocations.
const P = require('./points-mall-policy');
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function plan({ allocations, lots, cancelledAt, debtPoints }) {
  if (debtPoints !== 0) fail('POINTS_CANCELLATION_DEBT_UNRESOLVED');
  if (!Array.isArray(allocations) || !allocations.length || !Array.isArray(lots))
    fail('POINTS_CANCELLATION_DATA_INVALID');
  const index = new Map();
  for (const lot of lots) {
    if (!lot || typeof lot.lotId !== 'string' || !/^[1-9]\d*$/.test(lot.lotId) || index.has(lot.lotId))
      fail('POINTS_CANCELLATION_DATA_INVALID');
    require('./sku-validation').id(lot.lotId);
    index.set(lot.lotId, lot);
  }
  const seen = new Set(), entries = [];
  let restoredPoints = 0, expiredPoints = 0;
  for (const allocation of allocations) {
    const lot = index.get(allocation.lotId);
    if (!lot || seen.has(allocation.lotId) || !Number.isSafeInteger(allocation.points) || allocation.points < 1)
      fail('POINTS_CANCELLATION_DATA_INVALID');
    seen.add(allocation.lotId);
    if (lot.voidedAt !== null || lot.sourceReversed !== false)
      fail('POINTS_CANCELLATION_SOURCE_UNRESOLVED');
    const decision = P.cancellationLot({ originalExpiresAt: lot.expiresAt, cancelledAt, points: allocation.points });
    entries.push({ lotId: lot.lotId, originalExpiresAt: lot.expiresAt, points: allocation.points,
      releaseAllocation: -allocation.points, expireAllocation: decision.expiredPoints,
      reversalAvailableDelta: allocation.points, expiryAvailableDelta: -decision.expiredPoints,
      restoredPoints: decision.spendablePoints, expiredPoints: decision.expiredPoints });
    restoredPoints += decision.spendablePoints; expiredPoints += decision.expiredPoints;
    if (!Number.isSafeInteger(restoredPoints + expiredPoints) || restoredPoints + expiredPoints > 2147483647)
      fail('POINTS_CANCELLATION_DATA_INVALID');
  }
  entries.sort((a, b) => a.originalExpiresAt.localeCompare(b.originalExpiresAt) ||
    (BigInt(a.lotId) < BigInt(b.lotId) ? -1 : 1));
  return { entries, originalPoints: restoredPoints + expiredPoints, restoredPoints, expiredPoints,
    availableDelta: restoredPoints, graceDays: 0 };
}
module.exports = { plan };
