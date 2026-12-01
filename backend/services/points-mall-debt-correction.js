'use strict';
// Plans one proven refund/debt link only. The caller must lock and verify reservation ownership,
// refund attribution, outstanding case debt and unreversed settlement allocations before applying.
const SV = require('./sku-validation');
const Reservation = require('./points-mall-reservation-plan');
const MAX = 2147483647;
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function points(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
  return value;
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    fail('POINTS_DEBT_CORRECTION_TIME_INVALID');
  return Date.parse(value);
}
function compareId(a, b) { return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0; }
function plan({ linkedPoints, outstandingPoints, accountDebtPoints, settlements, at }) {
  points(linkedPoints, 1); points(outstandingPoints); points(accountDebtPoints);
  const now = instant(at);
  if (outstandingPoints > accountDebtPoints || !Array.isArray(settlements))
    fail('POINTS_DEBT_CORRECTION_INVALID');
  const seen = new Set(), entries = [];
  let settledPoints = 0, expiredPoints = 0;
  for (const settlement of settlements) {
    const fields = ['txnId', 'lotId', 'points', 'reversiblePoints', 'settledAt', 'expiresAt', 'sourceValid'];
    if (settlement && Object.prototype.hasOwnProperty.call(settlement, 'partId')) fields.push('partId');
    SV.fields(settlement, fields);
    const txnId = SV.id(settlement.txnId), lotId = SV.id(settlement.lotId);
    const partId = settlement.partId === undefined ? null : SV.id(settlement.partId);
    const key = `${partId ?? ''}:${txnId}:${lotId}`, amount = points(settlement.points, 1);
    if (seen.has(key) || amount > points(settlement.reversiblePoints))
      fail('POINTS_DEBT_CORRECTION_INVALID');
    seen.add(key);
    if (settlement.sourceValid !== true) fail('POINTS_DEBT_CORRECTION_SOURCE_UNRESOLVED');
    const settledAt = instant(settlement.settledAt), expiresAt = instant(settlement.expiresAt);
    if (settledAt > now || settledAt >= expiresAt) fail('POINTS_DEBT_CORRECTION_TIME_INVALID');
    settledPoints += amount;
    if (settledPoints > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
    const expired = now >= expiresAt;
    if (expired) expiredPoints += amount;
    entries.push({ ...(partId === null ? {} : { partId }), txnId, lotId, points: amount, originalExpiresAt: settlement.expiresAt,
      reversalAvailableDelta: amount, reversalDebtDelta: amount, reversalAllocation: -amount,
      expiryAvailableDelta: expired ? -amount : 0, expiryAllocation: expired ? amount : 0 });
  }
  if (outstandingPoints + settledPoints !== linkedPoints) fail('POINTS_DEBT_CORRECTION_INVALID');
  return {
    entries, linkedPoints, outstandingPoints, settledPoints, expiredPoints,
    undoSettlementsDebtDelta: settledPoints,
    correctLinkedDebtDelta: -linkedPoints,
    netDebtDelta: outstandingPoints ? -outstandingPoints : 0,
    netAvailableDelta: settledPoints - expiredPoints,
  };
}

// One refund only. Remaining amounts and ownership must come from locked case evidence.
function allocateRepayment({ refundId, parts, pointsToSettle, at }) {
  SV.id(refundId);
  const now = instant(at);
  points(pointsToSettle);
  if (!Array.isArray(parts)) fail('POINTS_DEBT_CORRECTION_INVALID');
  const seen = new Set();
  const ordered = parts.map(part => {
    SV.fields(part, ['id', 'refundId', 'kind', 'createdAt', 'remainingPoints']);
    SV.id(part.id); SV.id(part.refundId);
    if (part.refundId !== refundId || seen.has(part.id) ||
        !['redeemed', 'reserved'].includes(part.kind))
      fail('POINTS_DEBT_CORRECTION_INVALID');
    seen.add(part.id);
    if (instant(part.createdAt) > now) fail('POINTS_DEBT_CORRECTION_TIME_INVALID');
    points(part.remainingPoints);
    return part;
  }).sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'redeemed' ? -1 : 1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return compareId(a.id, b.id);
  });
  let remainingPoints = pointsToSettle;
  const allocations = [];
  for (const part of ordered) {
    const amount = Math.min(remainingPoints, part.remainingPoints);
    if (amount) allocations.push({ partId: part.id, points: amount });
    remainingPoints -= amount;
    if (!remainingPoints) break;
  }
  return { allocations, settledPoints: pointsToSettle - remainingPoints, remainingPoints };
}

// All refunds and parts must be complete, locked and reconciled with the account by the caller.
function allocateRepayments({ refunds, pointsToSettle, at }) {
  const now = instant(at);
  points(pointsToSettle);
  if (!Array.isArray(refunds)) fail('POINTS_DEBT_CORRECTION_INVALID');
  const seenRefunds = new Set(), seenParts = new Set();
  const ordered = refunds.map(refund => {
    SV.fields(refund, ['id', 'createdAt', 'parts']);
    SV.id(refund.id);
    const created = instant(refund.createdAt);
    if (created > now || seenRefunds.has(refund.id) || !Array.isArray(refund.parts))
      fail('POINTS_DEBT_CORRECTION_INVALID');
    seenRefunds.add(refund.id);
    for (const part of refund.parts) {
      SV.fields(part, ['id', 'refundId', 'kind', 'createdAt', 'remainingPoints']);
      SV.id(part.id);
      if (seenParts.has(part.id) || instant(part.createdAt) < created)
        fail('POINTS_DEBT_CORRECTION_INVALID');
      seenParts.add(part.id);
    }
    // Validate every refund even when an earlier refund consumes the entire payment.
    allocateRepayment({ refundId: refund.id, parts: refund.parts, pointsToSettle: 0, at });
    return refund;
  }).sort((a, b) => a.createdAt === b.createdAt ? compareId(a.id, b.id) :
    a.createdAt < b.createdAt ? -1 : 1);
  let remainingPoints = pointsToSettle;
  const allocations = [];
  for (const refund of ordered) {
    const result = allocateRepayment({ refundId: refund.id, parts: refund.parts, pointsToSettle: remainingPoints, at });
    allocations.push(...result.allocations.map(entry => ({ refundId: refund.id, ...entry })));
    remainingPoints = result.remainingPoints;
    if (!remainingPoints) break;
  }
  return { allocations, settledPoints: pointsToSettle - remainingPoints, remainingPoints };
}

// All links and reversible amounts must be established from locked, persistent transaction
// evidence by the caller. This calculation is not itself proof of refund attribution.
function planRelease({ lots, allocations, createdAt, accountDebtPoints, recoveries, at }) {
  const created = instant(createdAt), now = instant(at);
  if (created > now || !Array.isArray(recoveries)) fail('POINTS_DEBT_CORRECTION_INVALID');
  points(accountDebtPoints);
  const release = Reservation.release({ lots, allocations, now: at });
  const byLot = new Map(lots.map(lot => [lot.id, lot]));
  const releaseByLot = new Map(release.entries.map(entry => [entry.lotId, entry]));
  for (const entry of release.entries) {
    const lot = byLot.get(entry.lotId);
    if (instant(lot.effectiveAt) > created || instant(lot.expiresAt) <= created)
      fail('POINTS_DEBT_CORRECTION_TIME_INVALID');
  }
  const links = new Set(), reversed = new Map(), recovered = new Map(), corrections = [], unresolved = [];
  let outstandingTotal = 0, sourceRecoveryPoints = 0;
  function recordReversal(txnId, entry, kind, eventAt) {
    const key = `${txnId}:${entry.lotId}`;
    const previous = reversed.get(key) || { points: 0, reversiblePoints: entry.reversiblePoints,
      expiresAt: entry.expiresAt, kind, eventAt };
    if (previous.reversiblePoints !== entry.reversiblePoints || previous.expiresAt !== entry.expiresAt ||
        previous.kind !== kind || previous.eventAt !== eventAt)
      fail('POINTS_DEBT_CORRECTION_INVALID');
    previous.points += entry.points;
    if (!Number.isSafeInteger(previous.points) || previous.points > entry.reversiblePoints)
      fail('POINTS_DEBT_CORRECTION_INVALID');
    reversed.set(key, previous);
  }
  for (const recovery of recoveries) {
    SV.fields(recovery, ['refundTxnId', 'sourceLotId', 'recoveredAt', 'outstandingPoints', 'settlements', 'substitutes']);
    const refundTxnId = SV.id(recovery.refundTxnId), sourceLotId = SV.id(recovery.sourceLotId);
    const key = `${refundTxnId}:${sourceLotId}`, source = releaseByLot.get(sourceLotId);
    if (!source || links.has(key) || instant(recovery.recoveredAt) < created ||
        instant(recovery.recoveredAt) > now || !Array.isArray(recovery.settlements) ||
        !Array.isArray(recovery.substitutes)) fail('POINTS_DEBT_CORRECTION_INVALID');
    links.add(key);
    const outstanding = points(recovery.outstandingPoints);
    let settled = 0, reversibleSettled = 0, substituted = 0, reversibleSubstituted = 0;
    const reversibleSettlements = [], recoveryIssues = [];
    for (const entry of recovery.settlements) {
      SV.fields(entry, ['partId', 'txnId', 'lotId', 'points', 'reversiblePoints', 'settledAt', 'expiresAt', 'sourceValid']);
      const partId = SV.id(entry.partId), txnId = SV.id(entry.txnId), lotId = SV.id(entry.lotId);
      const amount = points(entry.points, 1), reversiblePoints = points(entry.reversiblePoints);
      const settledAt = instant(entry.settledAt), expiresAt = instant(entry.expiresAt);
      if (reversiblePoints < amount || ![true, false].includes(entry.sourceValid))
        fail('POINTS_DEBT_CORRECTION_INVALID');
      if (settledAt < instant(recovery.recoveredAt) || settledAt > now || settledAt >= expiresAt)
        fail('POINTS_DEBT_CORRECTION_TIME_INVALID');
      settled += amount;
      if (settled > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
      if (entry.sourceValid) {
        reversibleSettled += amount;
        if (reversibleSettled > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
        reversibleSettlements.push({ ...entry, partId });
        recordReversal(txnId, entry, 'settlement', entry.settledAt);
      } else {
        recoveryIssues.push({ kind: 'debt_settlement', partId, txnId, lotId, points: amount, reason: 'source_invalid' });
      }
    }
    const debtPoints = outstanding + settled, correctableDebtPoints = outstanding + reversibleSettled;
    if (debtPoints > MAX || correctableDebtPoints > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
    const debt = correctableDebtPoints ? plan({ linkedPoints: correctableDebtPoints, outstandingPoints: outstanding,
      accountDebtPoints, settlements: reversibleSettlements, at }) : null;
    const substitutes = [];
    for (const entry of recovery.substitutes) {
      SV.fields(entry, ['substituteId', 'txnId', 'lotId', 'points', 'reversiblePoints', 'recoveredAt', 'expiresAt', 'sourceValid']);
      const substituteId = SV.id(entry.substituteId), txnId = SV.id(entry.txnId), lotId = SV.id(entry.lotId);
      const amount = points(entry.points, 1), reversiblePoints = points(entry.reversiblePoints);
      const recoveredAt = instant(entry.recoveredAt), expiresAt = instant(entry.expiresAt);
      if (reversiblePoints < amount || ![true, false].includes(entry.sourceValid))
        fail('POINTS_DEBT_CORRECTION_INVALID');
      if (recoveredAt !== instant(recovery.recoveredAt) || recoveredAt > now || recoveredAt >= expiresAt)
        fail('POINTS_DEBT_CORRECTION_TIME_INVALID');
      substituted += amount;
      if (substituted > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
      if (!entry.sourceValid) {
        recoveryIssues.push({ kind: 'substitute_recovery', substituteId, txnId, lotId, points: amount, reason: 'source_invalid' });
        continue;
      }
      reversibleSubstituted += amount;
      if (reversibleSubstituted > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
      recordReversal(txnId, { ...entry, lotId }, 'refund', entry.recoveredAt);
      const expired = now >= expiresAt;
      substitutes.push({ substituteId, txnId, lotId, points: amount,
        originalExpiresAt: entry.expiresAt, reversalAllocation: -entry.points,
        reversalAvailableDelta: entry.points, expiryAllocation: expired ? entry.points : 0,
        expiryAvailableDelta: expired ? -entry.points : 0 });
    }
    const linkedPoints = debtPoints + substituted;
    const sourceRecovery = debtPoints + reversibleSubstituted;
    if (!linkedPoints || linkedPoints > MAX || sourceRecovery > MAX) fail('POINTS_DEBT_CORRECTION_INVALID');
    const lotTotal = (recovered.get(sourceLotId) || 0) + sourceRecovery;
    if (lotTotal > source.points) fail('POINTS_DEBT_CORRECTION_INVALID');
    recovered.set(sourceLotId, lotTotal);
    sourceRecoveryPoints += sourceRecovery; outstandingTotal += outstanding;
    if (sourceRecoveryPoints > MAX || outstandingTotal > accountDebtPoints)
      fail('POINTS_DEBT_CORRECTION_INVALID');
    unresolved.push(...recoveryIssues.map(issue => ({ refundTxnId, sourceLotId, ...issue })));
    corrections.push({ refundTxnId, sourceLotId, linkedPoints, sourceRecoveryPoints: sourceRecovery,
      correctedDebtPoints: correctableDebtPoints, debt, substitutes, unresolved: recoveryIssues });
  }
  const entries = release.entries.map(entry => {
    const recoveryPoints = recovered.get(entry.lotId) || 0;
    const expirePoints = entry.expirePoints ? entry.points - recoveryPoints : 0;
    return { lotId: entry.lotId, points: entry.points, originalExpiresAt: entry.originalExpiresAt,
      recoveryPoints, expirePoints, unexpiredUnrecoveredPoints: entry.points - recoveryPoints - expirePoints };
  });
  return { entries, corrections, releasedPoints: release.releasedPoints, sourceRecoveryPoints,
    expiredPoints: entries.reduce((sum, entry) => sum + entry.expirePoints, 0), outstandingPoints: outstandingTotal,
    unresolved };
}
module.exports = { plan, allocateRepayment, allocateRepayments, planRelease };
