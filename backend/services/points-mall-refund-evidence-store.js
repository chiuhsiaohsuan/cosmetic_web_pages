'use strict';
// Insert-only persistence. The caller owns the transaction and must lock and prove every
// refund, hold, lot, allocation and settlement relationship before writing these rows.
const SV = require('./sku-validation');
const lastId = require('./sku-repository').lastId;

const MAX = 2147483647;
function fail() { throw Object.assign(Error('POINTS_REFUND_EVIDENCE_INVALID'), {
  code: 'POINTS_REFUND_EVIDENCE_INVALID', status: 409,
}); }
function points(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > MAX) fail();
  return value;
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail();
  return value;
}
function sqlTime(value) { return instant(value).replace('T', ' ').replace('Z', ''); }
function id(value, kind) {
  const max = kind === 'sku' || kind === 'actor' ? 2147483647n : 18446744073709551615n;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || value.length > 20 || BigInt(value) > max)
    fail();
  return value;
}
function sum(total, value) {
  const result = total + value;
  if (!Number.isSafeInteger(result) || result > MAX) fail();
  return result;
}
function rows(value) {
  if (!Array.isArray(value)) fail();
  return value;
}
function validate(input) {
  SV.fields(input, ['evaluation', 'impacts', 'substitutes', 'debtParts', 'unresolvedPoints']);
  const evaluation = input.evaluation;
  SV.fields(evaluation, ['refundId', 'sourceOrderId', 'userId', 'sourceLotId', 'revokeTxnId',
    'outcome', 'recoveredPoints', 'debtPoints', 'evaluatedAt']);
  const e = {
    refundId: id(evaluation.refundId), sourceOrderId: id(evaluation.sourceOrderId, 'sku'),
    userId: id(evaluation.userId, 'actor'),
    sourceLotId: evaluation.sourceLotId === null ? null : id(evaluation.sourceLotId),
    revokeTxnId: evaluation.revokeTxnId === null ? null : id(evaluation.revokeTxnId),
    outcome: evaluation.outcome, recoveredPoints: points(evaluation.recoveredPoints),
    debtPoints: points(evaluation.debtPoints), evaluatedAt: instant(evaluation.evaluatedAt),
  };
  const unresolvedPoints = points(input.unresolvedPoints);
  if (!['no_earned_lot', 'no_recovery', 'posted'].includes(e.outcome) ||
      (e.outcome === 'no_earned_lot' && (e.sourceLotId !== null || e.revokeTxnId !== null ||
        e.recoveredPoints !== 0 || e.debtPoints !== 0)) ||
      (e.outcome === 'no_recovery' && (e.sourceLotId === null || e.revokeTxnId !== null ||
        e.recoveredPoints !== 0 || e.debtPoints !== 0)) ||
      (e.outcome === 'posted' && (e.sourceLotId === null || e.revokeTxnId === null ||
        e.recoveredPoints === 0 || e.debtPoints > e.recoveredPoints)) ||
      (e.outcome !== 'posted' && unresolvedPoints !== 0)) fail();

  const impacts = rows(input.impacts).map(value => {
    SV.fields(value, ['holdOrderId', 'sourceLotId', 'debtPoints', 'substitutePoints']);
    const impact = { holdOrderId: id(value.holdOrderId, 'sku'), sourceLotId: id(value.sourceLotId),
      debtPoints: points(value.debtPoints), substitutePoints: points(value.substitutePoints) };
    if (!impact.debtPoints && !impact.substitutePoints) fail();
    return impact;
  });
  const impactByKey = new Map();
  for (const impact of impacts) {
    const key = `${impact.holdOrderId}:${impact.sourceLotId}`;
    if (impactByKey.has(key)) fail();
    impactByKey.set(key, { ...impact, debtRecorded: 0, substituteRecorded: 0 });
  }

  const substituteKeys = new Set();
  const substitutes = rows(input.substitutes).map(value => {
    SV.fields(value, ['holdOrderId', 'sourceLotId', 'substituteLotId', 'points']);
    const substitute = { holdOrderId: id(value.holdOrderId, 'sku'), sourceLotId: id(value.sourceLotId),
      substituteLotId: id(value.substituteLotId), points: points(value.points, 1) };
    const impactKey = `${substitute.holdOrderId}:${substitute.sourceLotId}`;
    const uniqueKey = `${impactKey}:${substitute.substituteLotId}`;
    const impact = impactByKey.get(impactKey);
    if (substituteKeys.has(uniqueKey)) fail();
    substituteKeys.add(uniqueKey);
    if (!impact) fail();
    impact.substituteRecorded = sum(impact.substituteRecorded, substitute.points);
    return substitute;
  });

  const reservedPartKeys = new Set();
  const debtParts = rows(input.debtParts).map(value => {
    SV.fields(value, ['kind', 'holdOrderId', 'sourceLotId', 'originalPoints', 'createdAt', 'settlements']);
    if (!['redeemed', 'reserved'].includes(value.kind)) fail();
    const part = { kind: value.kind, holdOrderId: value.holdOrderId === null ? null : id(value.holdOrderId, 'sku'),
      sourceLotId: value.sourceLotId === null ? null : id(value.sourceLotId),
      originalPoints: points(value.originalPoints, 1), createdAt: instant(value.createdAt), settlements: [] };
    if ((part.kind === 'redeemed' && (part.holdOrderId !== null || part.sourceLotId !== null)) ||
        (part.kind === 'reserved' && (part.holdOrderId === null || part.sourceLotId === null))) fail();
    const seen = new Set();
    let settled = 0;
    part.settlements = rows(value.settlements).map(item => {
      SV.fields(item, ['txnId', 'lotId', 'points']);
      const settlement = { txnId: id(item.txnId), lotId: id(item.lotId), points: points(item.points, 1) };
      const key = `${settlement.txnId}:${settlement.lotId}`;
      if (seen.has(key)) fail();
      seen.add(key);
      settled = sum(settled, settlement.points);
      return settlement;
    });
    if (settled > part.originalPoints) fail();
    if (part.kind === 'reserved') {
      const impactKey = `${part.holdOrderId}:${part.sourceLotId}`;
      const impact = impactByKey.get(impactKey);
      if (reservedPartKeys.has(impactKey)) fail();
      reservedPartKeys.add(impactKey);
      if (!impact) fail();
      impact.debtRecorded = sum(impact.debtRecorded, part.originalPoints);
    }
    return part;
  });
  let debtTotal = 0;
  const redeemed = debtParts.filter(part => part.kind === 'redeemed');
  if (redeemed.length > 1) fail();
  for (const part of debtParts) debtTotal = sum(debtTotal, part.originalPoints);
  if (sum(debtTotal, unresolvedPoints) !== e.debtPoints ||
      [...impactByKey.values()].some(impact =>
        impact.debtPoints !== impact.debtRecorded || impact.substitutePoints !== impact.substituteRecorded) ||
      (e.outcome !== 'posted' && (impacts.length || substitutes.length || debtParts.length))) fail();
  return { evaluation: e, impacts, substitutes, debtParts, unresolvedPoints };
}
async function insert(c, sql, args) {
  const [result] = await c.query(sql, args);
  if (!result || result.affectedRows !== 1) fail();
}

async function persist(c, input) {
  const evidence = validate(input), { evaluation: e } = evidence;
  await insert(c, `INSERT INTO points_mall_refund_evaluations
(refund_id,source_order_id,user_id,source_lot_id,revoke_txn_id,outcome,recovered_points,debt_points,evaluated_at)
VALUES(?,?,?,?,?,?,?,?,?)`,
  [e.refundId, e.sourceOrderId, e.userId, e.sourceLotId, e.revokeTxnId, e.outcome,
    e.recoveredPoints, e.debtPoints, sqlTime(e.evaluatedAt)]);
  if (evidence.unresolvedPoints) {
    await insert(c, `INSERT INTO points_mall_refund_reconciliation_cases
(refund_id,source_lot_id,revoke_txn_id,unresolved_points,reason,created_at) VALUES(?,?,?,?,'source_allocation_unclassified',?)`,
    [e.refundId, e.sourceLotId, e.revokeTxnId, evidence.unresolvedPoints, sqlTime(e.evaluatedAt)]);
  }
  for (const impact of evidence.impacts)
    await insert(c, `INSERT INTO points_mall_refund_hold_impacts
(refund_id,hold_order_id,source_lot_id,debt_points,substitute_points) VALUES(?,?,?,?,?)`,
    [e.refundId, impact.holdOrderId, impact.sourceLotId, impact.debtPoints, impact.substitutePoints]);
  for (const substitute of evidence.substitutes)
    await insert(c, `INSERT INTO points_mall_refund_substitutes
(refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id,points) VALUES(?,?,?,?,?,?)`,
    [e.refundId, substitute.holdOrderId, substitute.sourceLotId, e.revokeTxnId,
      substitute.substituteLotId, substitute.points]);
  const parts = [];
  for (const part of evidence.debtParts) {
    await insert(c, `INSERT INTO points_mall_refund_debt_parts
(refund_id,kind,hold_order_id,source_lot_id,original_points,created_at) VALUES(?,?,?,?,?,?)`,
    [e.refundId, part.kind, part.holdOrderId, part.sourceLotId, part.originalPoints, sqlTime(part.createdAt)]);
    const partId = await lastId(c);
    for (const settlement of part.settlements)
      await insert(c, `INSERT INTO points_mall_debt_settlements
(part_id,settlement_txn_id,settlement_lot_id,points) VALUES(?,?,?,?)`,
      [partId, settlement.txnId, settlement.lotId, settlement.points]);
    parts.push({ id: partId, kind: part.kind, originalPoints: part.originalPoints });
  }
  return { refundId: e.refundId, impacts: evidence.impacts.length, unresolvedPoints: evidence.unresolvedPoints,
    substitutes: evidence.substitutes.length, debtParts: parts };
}

module.exports = { persist };
