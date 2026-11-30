'use strict';
// Unmounted transaction unit. The caller must lock and authorize the order/refund and commit
// or roll back this entire operation together with the refund decision.
const M = require('./money');
const P = require('./commerce-policy');
const C = require('./points-completion-policy');
const R = require('./points-repository');
const N = require('./commerce-notifications');
const SV = require('./sku-validation');
const Holds = require('./points-mall-hold-store');
const Recovery = require('./points-mall-refund-recovery-plan');
const Evidence = require('./points-mall-refund-evidence-store');

const MAX = 2147483647;
function count(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0 || result > MAX)
    P.fail('POINTS_DATA_INVALID', '點數資料不一致', 503);
  return result;
}
function signed(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || Math.abs(result) > MAX)
    P.fail('POINTS_DATA_INVALID', '點數資料不一致', 503);
  return result;
}
function nowDate(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    P.fail('POINTS_TIME_INVALID', '伺服器時間無效', 503);
  return value;
}
function sqlTime(value) { return R.sqlUtc(value); }
function emptyEvidence({ refundId, orderId, userId, sourceLotId = null, now, outcome }) {
  return { evaluation: { refundId, sourceOrderId: orderId, userId, sourceLotId, revokeTxnId: null,
    outcome, recoveredPoints: 0, debtPoints: 0, evaluatedAt: now.toISOString() },
    impacts: [], substitutes: [], debtParts: [], unresolvedPoints: 0 };
}
async function post(c, { order, refundId, sourceLotId, actorId, now, pending, available, debt, recoveredPoints }) {
  const userId = order.user_id, orderId = order.id, type = 'revoke', ref = `refund:${refundId}`;
  const key = R.ledgerKey(type, userId, ref);
  const hash = R.sha256(JSON.stringify([
    order.user_id, order.id, sourceLotId, type, ref, pending, available, debt,
  ]));
  const existing = await R.findLedger(c, key);
  if (existing) {
    R.replayOrConflict(existing, hash);
    const [[evaluation]] = await c.query(`SELECT CAST(source_lot_id AS CHAR) AS sourceLotId,
CAST(revoke_txn_id AS CHAR) AS revokeTxnId,outcome,recovered_points AS recoveredPoints,debt_points AS debtPoints
FROM points_mall_refund_evaluations WHERE refund_id=? FOR UPDATE`, [refundId]);
    if (!evaluation || evaluation.sourceLotId !== sourceLotId || evaluation.revokeTxnId !== existing.id ||
        evaluation.outcome !== 'posted' || count(evaluation.recoveredPoints) !== recoveredPoints ||
        count(evaluation.debtPoints) !== debt)
      P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '退款點數證據不一致，需人工處理', 503);
    return { id: existing.id, replayed: true, recovered: recoveredPoints, debt };
  }
  const [inserted] = await c.query(`INSERT INTO points_transactions
(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,reason,actor_user_id,created_at)
VALUES(?,'revoke',?,?,?,?,?,?,?,?,?,?)`,
  [userId, pending, available, debt, sourceLotId, orderId, key, hash,
    'Approved refund; unused expired points excluded', actorId, sqlTime(now)]);
  if (!inserted || inserted.affectedRows !== 1)
    P.fail('POINTS_POST_UNCONFIRMED', '點數流水尚未確認', 503);
  const ledger = await R.findLedger(c, key);
  if (!ledger || ledger.requestHash !== hash)
    P.fail('POINTS_POST_UNCONFIRMED', '點數流水尚未確認', 503);
  return { id: ledger.id, replayed: false, recovered: recoveredPoints, debt };
}
async function saveZeroEvidence(c, input) {
  await Evidence.persist(c, emptyEvidence(input));
  return { recovered: 0, debt: 0 };
}

async function replayEvaluation(c, { evaluation, orderId, userId, order }) {
  const recovered = count(evaluation.recoveredPoints), debt = count(evaluation.debtPoints);
  if (evaluation.sourceOrderId !== orderId || evaluation.userId !== userId)
    P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '退款點數證據不一致，需人工處理', 503);
  if (evaluation.outcome === 'no_earned_lot' || evaluation.outcome === 'no_recovery') {
    if (evaluation.revokeTxnId !== null || recovered !== 0 || debt !== 0 ||
        (evaluation.outcome === 'no_earned_lot' && evaluation.sourceLotId !== null) ||
        (evaluation.outcome === 'no_recovery' && evaluation.sourceLotId === null))
      P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '退款點數證據不一致，需人工處理', 503);
    if (await R.findLedger(c, R.ledgerKey('revoke', order.user_id, `refund:${evaluation.refundId}`)))
      P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '無回收評估卻存在退款點數流水', 503);
    return { recovered: 0, debt: 0, replayed: true };
  }
  if (evaluation.outcome !== 'posted' || evaluation.sourceLotId === null ||
      evaluation.revokeTxnId === null || recovered < 1 || debt > recovered)
    P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '退款點數證據不一致，需人工處理', 503);
  const key = R.ledgerKey('revoke', order.user_id, `refund:${evaluation.refundId}`);
  const ledger = await R.findLedger(c, key);
  if (!ledger || ledger.id !== evaluation.revokeTxnId)
    P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '退款點數流水不一致，需人工處理', 503);
  const [[txn]] = await c.query(`SELECT type,CAST(user_id AS CHAR) AS userId,CAST(lot_id AS CHAR) AS lotId,
CAST(order_id AS CHAR) AS orderId,pending_delta AS pendingDelta,available_delta AS availableDelta,
debt_delta AS debtDelta FROM points_transactions WHERE id=? FOR UPDATE`, [ledger.id]);
  const [[allocation]] = await c.query(`SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS points
FROM points_allocations WHERE txn_id=?`, [ledger.id]);
  const pendingDelta = txn ? signed(txn.pendingDelta) : null;
  const availableDelta = txn ? signed(txn.availableDelta) : null;
  const validDeltas = debt === 0 && pendingDelta === -recovered && availableDelta === 0 ||
    pendingDelta === 0 && availableDelta === -(recovered - debt);
  if (!txn || txn.type !== 'revoke' || txn.userId !== userId || txn.lotId !== evaluation.sourceLotId ||
      txn.orderId !== orderId || count(txn.debtDelta) !== debt ||
      !validDeltas ||
      count(allocation.points) !== recovered - debt)
    P.fail('POINTS_REFUND_EVIDENCE_INCONSISTENT', '退款點數流水不一致，需人工處理', 503);
  const [[caseRow]] = await c.query(`SELECT unresolved_points AS points
FROM points_mall_refund_reconciliation_cases WHERE refund_id=? FOR UPDATE`, [evaluation.refundId]);
  return { recovered, debt, txnId: ledger.id, unresolvedPoints: caseRow ? count(caseRow.points) : 0,
    replayed: true };
}

async function recover(c, { order, terms, refundId, actor, now = new Date() }) {
  nowDate(now);
  const userId = String(order.user_id), orderId = String(order.id);
  SV.id(userId, 'actor'); SV.id(orderId, 'sku'); SV.id(String(refundId)); SV.id(String(actor.id), 'actor');
  const refundKey = String(refundId), at = now.toISOString();
  await R.lockAccount(c, order.user_id);
  const [[priorEvaluation]] = await c.query(`SELECT CAST(refund_id AS CHAR) AS refundId,
CAST(source_order_id AS CHAR) AS sourceOrderId,CAST(user_id AS CHAR) AS userId,
CAST(source_lot_id AS CHAR) AS sourceLotId,CAST(revoke_txn_id AS CHAR) AS revokeTxnId,
outcome,recovered_points AS recoveredPoints,debt_points AS debtPoints
FROM points_mall_refund_evaluations WHERE refund_id=? FOR UPDATE`, [refundKey]);
  if (priorEvaluation)
    return replayEvaluation(c, { evaluation: priorEvaluation, orderId, userId, order });
  const [[sourceRow]] = await c.query(`SELECT CAST(id AS CHAR) AS id,points,source_type AS sourceType,
source_ref AS sourceRef,DATE_FORMAT(effective_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS effectiveAt,
DATE_FORMAT(expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,
DATE_FORMAT(voided_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS voidedAt
FROM points_lots WHERE user_id=? AND source_type='order_earn' AND source_ref=? FOR UPDATE`,
  [order.user_id, orderId]);
  if (!sourceRow) {
    if (count(terms.points_recovered) !== 0)
      P.fail('POINTS_DATA_INVALID', '退款點數回收紀錄缺少來源批次', 503);
    return saveZeroEvidence(c, { refundId: refundKey, orderId, userId, now, outcome: 'no_earned_lot' });
  }
  const sourceLotId = SV.id(sourceRow.id);
  let state = await Holds.loadRefundRecoveryState(c, userId, sourceLotId);
  let source = state.lots.find(lot => lot.id === sourceLotId);
  if (!source || sourceRow.sourceType !== 'order_earn' || sourceRow.sourceRef !== orderId ||
      source.voidedAt !== null)
    P.fail('POINTS_REFUND_SOURCE_INVALID', '退款點數來源批次不一致', 503);
  if (source.effectiveAt !== null && source.expiresAt <= at) {
    await Holds.expireUnheld(c, { userId, lotId: sourceLotId }, { clock: () => now });
    state = await Holds.loadRefundRecoveryState(c, userId, sourceLotId);
    source = state.lots.find(lot => lot.id === sourceLotId);
  }

  const paidCents = M.parseMoneyToCents(String(terms.goods_paid));
  const refundedCents = M.parseMoneyToCents(String(terms.refunded_goods));
  if (refundedCents > paidCents)
    P.fail('POINTS_DATA_INVALID', '商品退款金額超過實付金額', 503);
  const retained = C.earnedPoints(((paidCents - refundedCents) / 100n) * 100n);
  const [[expired]] = await c.query(`SELECT CAST(COALESCE(SUM(a.points),0) AS SIGNED) AS points
FROM points_allocations a JOIN points_transactions t ON t.id=a.txn_id
WHERE a.lot_id=? AND t.type='expire'`, [sourceLotId]);
  const target = Math.max(0, source.points - retained - count(expired.points));
  const previouslyRecovered = count(terms.points_recovered);
  if (previouslyRecovered > target)
    P.fail('POINTS_DATA_INVALID', '退款點數回收紀錄超出應回收金額', 503);
  const need = target - previouslyRecovered;
  if (!need) return saveZeroEvidence(c, { refundId: refundKey, orderId, userId, sourceLotId, now, outcome: 'no_recovery' });

  let pending = 0, available = 0, debt = 0, allocations = [];
  let recovery = { impacts: [], substitutes: [], debtParts: [], unresolvedPoints: 0 };
  if (source.effectiveAt === null) {
    const unallocated = source.points - source.allocated;
    if (source.held !== 0 || need > unallocated || need > state.ledger.pending)
      P.fail('POINTS_LEDGER_INCONSISTENT', '待生效點數回收額不一致', 503);
    pending = need;
    allocations = [{ lotId: sourceLotId, points: need }];
  } else {
    recovery = Recovery.plan({ needPoints: need, sourceLotId,
      sourceRedeemedPoints: state.sourceRedeemedPoints, lots: state.lots, holds: state.holds, at });
    allocations = recovery.allocations;
    available = recovery.recoveredPoints;
    debt = recovery.debtPoints;
    if (available > state.ledger.available || state.ledger.debt + debt > MAX)
      P.fail('POINTS_LEDGER_INCONSISTENT', '點數帳戶餘額不一致', 503);
  }

  const txn = await post(c, { order, refundId: refundKey, sourceLotId, actorId: actor.id, now,
    pending: pending ? -pending : 0, available: available ? -available : 0, debt, recoveredPoints: need });
  if (!txn.replayed) {
    for (const allocation of allocations) {
      const [result] = await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,?)',
        [txn.id, allocation.lotId, allocation.points, sqlTime(now)]);
      if (!result || result.affectedRows !== 1)
        P.fail('POINTS_POST_UNCONFIRMED', '點數批次分配尚未確認', 503);
    }
    if (pending) {
      const [updated] = await c.query(`UPDATE points_accounts SET pending_points=pending_points-?,version=version+1,updated_at=?
WHERE user_id=? AND pending_points>=?`, [pending, sqlTime(now), order.user_id, pending]);
      if (!updated || updated.affectedRows !== 1)
        P.fail('POINTS_LEDGER_INCONSISTENT', '待生效點數餘額不足', 503);
    } else {
      const [updated] = await c.query(`UPDATE points_accounts SET available_points=available_points-?,
debt_points=debt_points+?,version=version+1,updated_at=?
WHERE user_id=? AND available_points>=? AND debt_points=?`,
      [available, debt, sqlTime(now), order.user_id, available, state.ledger.debt]);
      if (!updated || updated.affectedRows !== 1)
        P.fail('POINTS_LEDGER_INCONSISTENT', '點數帳戶餘額不一致', 503);
    }
    const [termsUpdated] = await c.query(`UPDATE commerce_order_terms SET points_recovered=points_recovered+?
WHERE order_id=? AND points_recovered=?`, [need, order.id, previouslyRecovered]);
    if (!termsUpdated || termsUpdated.affectedRows !== 1)
      P.fail('POINTS_DATA_INVALID', '退款點數回收紀錄已變更', 409);
    if (pending && terms.refund_state === 'full') {
      const [voided] = await c.query('UPDATE points_lots SET voided_at=? WHERE id=? AND voided_at IS NULL',
        [sqlTime(now), sourceLotId]);
      if (!voided || voided.affectedRows !== 1)
        P.fail('POINTS_DATA_INVALID', '待生效批次狀態已變更', 409);
    }
  }

  await Evidence.persist(c, { evaluation: { refundId: refundKey, sourceOrderId: orderId, userId,
    sourceLotId, revokeTxnId: txn.id, outcome: 'posted', recoveredPoints: need,
    debtPoints: debt, evaluatedAt: at },
    impacts: recovery.impacts,
    substitutes: recovery.substitutes,
    debtParts: recovery.debtParts.map(part => ({ kind: part.kind, holdOrderId: part.holdOrderId,
      sourceLotId: part.sourceLotId, originalPoints: part.points, createdAt: at, settlements: [] })),
    unresolvedPoints: recovery.unresolvedPoints });
  if (!txn.replayed)
    await N.enqueue(c, { userId: order.user_id, kind: 'points_recovered',
      eventKey: `refund:${refundKey}:points`, details: { recovered: need, debt } });
  return { recovered: need, debt, txnId: txn.id, unresolvedPoints: recovery.unresolvedPoints,
    replayed: txn.replayed };
}

module.exports = { recover };
