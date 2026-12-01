'use strict';
// Plans refund recovery from unheld balances only. The caller must lock and verify account,
// lots, active holds and source-redemption evidence in the same transaction.
const SV = require('./sku-validation');
const MAX = 2147483647;
function fail(code = 'POINTS_REFUND_RECOVERY_INVALID') {
  throw Object.assign(Error(code), { code, status: 409 });
}
function amount(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX) fail();
  return value;
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail();
  return Date.parse(value);
}
function compareId(a, b) { return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0; }
function checkedSum(total, value) {
  const result = total + value;
  if (!Number.isSafeInteger(result) || result > MAX) fail();
  return result;
}
function plan({ needPoints, sourceLotId, sourceRedeemedPoints, lots, holds, at }) {
  SV.id(sourceLotId);
  if (!Array.isArray(lots) || !Array.isArray(holds) || needPoints < 1 || amount(needPoints) !== needPoints)
    fail();
  const now = instant(at), byLot = new Map(), heldByLot = new Map();
  for (const value of lots) {
    SV.fields(value, ['id', 'points', 'allocated', 'held', 'effectiveAt', 'expiresAt', 'voidedAt']);
    const lot = { id: SV.id(value.id), points: amount(value.points), allocated: amount(value.allocated),
      held: amount(value.held), effectiveAt: value.effectiveAt === null ? null : instant(value.effectiveAt),
      expiresAt: value.expiresAt === null ? null : instant(value.expiresAt),
      voidedAt: value.voidedAt === null ? null : instant(value.voidedAt) };
    if (byLot.has(lot.id) || lot.allocated + lot.held > lot.points ||
        (lot.effectiveAt === null) !== (lot.expiresAt === null) ||
        (lot.effectiveAt !== null && lot.expiresAt <= lot.effectiveAt)) fail();
    byLot.set(lot.id, lot);
  }
  const source = byLot.get(sourceLotId);
  if (!source) fail();
  const redeemed = amount(sourceRedeemedPoints);
  if (redeemed > source.allocated) fail();

  const seenHolds = new Set(), normalizedHolds = [];
  for (const value of holds) {
    SV.fields(value, ['orderId', 'total', 'createdAt', 'allocations']);
    const orderId = SV.id(value.orderId, 'sku'), total = amount(value.total), createdAt = instant(value.createdAt);
    if (!total || createdAt > now || seenHolds.has(orderId) || !Array.isArray(value.allocations)) fail();
    seenHolds.add(orderId);
    const seenLots = new Set();
    let sum = 0;
    for (const allocation of value.allocations) {
      SV.fields(allocation, ['lotId', 'points']);
      const lotId = SV.id(allocation.lotId), points = amount(allocation.points);
      if (!points || !byLot.has(lotId) || seenLots.has(lotId)) fail();
      seenLots.add(lotId);
      sum = checkedSum(sum, points);
      heldByLot.set(lotId, checkedSum(heldByLot.get(lotId) || 0, points));
    }
    if (sum !== total) fail();
    normalizedHolds.push({ orderId, total, createdAt, allocations: value.allocations });
  }
  for (const lot of byLot.values())
    if (lot.held !== (heldByLot.get(lot.id) || 0)) fail();

  const candidates = [...byLot.values()].filter(lot => lot.voidedAt === null &&
    lot.effectiveAt !== null && lot.effectiveAt <= now && lot.expiresAt > now)
    .sort((a, b) => (a.id === sourceLotId ? -1 : b.id === sourceLotId ? 1 :
      a.expiresAt - b.expiresAt || compareId(a.id, b.id)));
  let remaining = needPoints, recoveredPoints = 0;
  const allocations = [];
  for (const lot of candidates) {
    const available = lot.points - lot.allocated - lot.held;
    const points = Math.min(remaining, available);
    if (points) {
      allocations.push({ lotId: lot.id, points });
      recoveredPoints = checkedSum(recoveredPoints, points);
      remaining -= points;
    }
    if (!remaining) break;
  }

  const sourceHolds = normalizedHolds.map(hold => {
    const allocation = hold.allocations.find(entry => entry.lotId === sourceLotId);
    return allocation ? { orderId: hold.orderId, createdAt: hold.createdAt, points: allocation.points,
      substitutePoints: 0 } : null;
  }).filter(Boolean).sort((a, b) => a.createdAt === b.createdAt ? compareId(a.orderId, b.orderId) :
    a.createdAt < b.createdAt ? -1 : 1);
  const substituteByKey = new Map();
  for (const allocation of allocations) {
    if (allocation.lotId === sourceLotId) continue;
    let remainingSubstitute = allocation.points;
    for (const hold of sourceHolds) {
      const points = Math.min(remainingSubstitute, hold.points - hold.substitutePoints);
      if (points) {
        hold.substitutePoints += points;
        const key = `${hold.orderId}:${allocation.lotId}`;
        substituteByKey.set(key, (substituteByKey.get(key) || 0) + points);
        remainingSubstitute -= points;
      }
      if (!remainingSubstitute) break;
    }
  }
  const substitutes = [...substituteByKey].map(([key, points]) => {
    const [holdOrderId, substituteLotId] = key.split(':');
    return { holdOrderId, sourceLotId, substituteLotId, points };
  });

  const redeemedDebtPoints = Math.min(remaining, redeemed);
  let reservedRemaining = remaining - redeemedDebtPoints;
  const debtParts = [];
  if (redeemedDebtPoints)
    debtParts.push({ kind: 'redeemed', holdOrderId: null, sourceLotId: null, points: redeemedDebtPoints });
  for (const hold of sourceHolds) {
    const points = Math.min(reservedRemaining, hold.points - hold.substitutePoints);
    if (points) {
      debtParts.push({ kind: 'reserved', holdOrderId: hold.orderId, sourceLotId, points });
      reservedRemaining -= points;
    }
    if (!reservedRemaining) break;
  }
  const impacts = sourceHolds.map(hold => {
    const debtPart = debtParts.find(part => part.kind === 'reserved' && part.holdOrderId === hold.orderId);
    return { holdOrderId: hold.orderId, sourceLotId, debtPoints: debtPart ? debtPart.points : 0,
      substitutePoints: hold.substitutePoints };
  }).filter(impact => impact.debtPoints || impact.substitutePoints);
  return { allocations, recoveredPoints, debtPoints: remaining,
    redeemedDebtPoints, reservedDebtPoints: remaining - redeemedDebtPoints,
    classifiedDebtPoints: remaining - reservedRemaining, unresolvedPoints: reservedRemaining,
    impacts, substitutes, debtParts };
}
module.exports = { plan };
