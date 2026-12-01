'use strict';
// Unmounted admin transaction unit. The caller must authorize the request, use the commerce
// idempotency wrapper, and commit its audit entry with every appended classification.
const P = require('./commerce-policy');
const R = require('./points-repository');
const SV = require('./sku-validation');
const Plan = require('./points-mall-refund-case-resolution-plan');

const MAX = 2147483647;
function fail(code, message, status = 503) { P.fail(code, message, status); }
function count(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0 || result > MAX)
    fail('POINTS_REFUND_CASE_DATA_INVALID', '退款案件資料不一致');
  return result;
}
function currentTime(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    fail('POINTS_TIME_INVALID', '伺服器時間無效');
  return value;
}
function sumEntries(entries, classification, holdOrderId = null) {
  return entries.filter(entry => entry.classification === classification &&
    (holdOrderId === null || entry.holdOrderId === holdOrderId))
    .reduce((sum, entry) => sum + entry.points, 0);
}
async function listOpen(c, { actor, limit = 50 }) {
  if (!actor || actor.role !== 'admin') fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  SV.integer(limit, 1, 100);
  const [[invalid]] = await c.query(`SELECT c.refund_id
FROM points_mall_refund_reconciliation_cases c
LEFT JOIN points_mall_refund_case_resolutions r ON r.refund_id=c.refund_id
GROUP BY c.refund_id,c.unresolved_points
HAVING COALESCE(SUM(r.points),0)>c.unresolved_points LIMIT 1`);
  if (invalid) fail('POINTS_REFUND_CASE_DATA_INVALID', '退款案件分類總額不一致');
  const [rows] = await c.query(`SELECT CAST(c.refund_id AS CHAR) AS refundId,
CAST(e.source_order_id AS CHAR) AS orderId,CAST(e.user_id AS CHAR) AS userId,
CAST(c.source_lot_id AS CHAR) AS sourceLotId,c.unresolved_points AS unresolvedPoints,
CAST(c.unresolved_points-COALESCE((SELECT SUM(r.points) FROM points_mall_refund_case_resolutions r
WHERE r.refund_id=c.refund_id),0) AS SIGNED) AS remainingPoints,
DATE_FORMAT(c.created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt
FROM points_mall_refund_reconciliation_cases c
JOIN points_mall_refund_evaluations e ON e.refund_id=c.refund_id
WHERE c.unresolved_points>COALESCE((SELECT SUM(r.points) FROM points_mall_refund_case_resolutions r
WHERE r.refund_id=c.refund_id),0)
ORDER BY c.created_at,c.refund_id LIMIT ?`, [limit]);
  return rows.map(row => ({ refundId: SV.id(row.refundId), orderId: SV.id(row.orderId, 'sku'),
    userId: SV.id(row.userId, 'actor'), sourceLotId: SV.id(row.sourceLotId),
    unresolvedPoints: count(row.unresolvedPoints), remainingPoints: count(row.remainingPoints),
    createdAt: row.createdAt }));
}

async function redeemedCapacity(c, { userId, sourceLotId, newPoints }) {
  if (!newPoints) return;
  const [[usage]] = await c.query(`SELECT CAST(COALESCE(SUM(CASE
WHEN t.type='redeem' THEN a.points
WHEN t.type='reversal' AND t.reason='release' THEN a.points ELSE 0 END),0) AS SIGNED) AS points
FROM points_allocations a JOIN points_transactions t ON t.id=a.txn_id
WHERE a.lot_id=? AND t.user_id=? AND
(t.type='redeem' OR (t.type='reversal' AND t.reason='release'))`, [sourceLotId, userId]);
  const [[priorParts]] = await c.query(`SELECT CAST(COALESCE(SUM(p.original_points),0) AS SIGNED) AS points
FROM points_mall_refund_debt_parts p
JOIN points_mall_refund_evaluations e ON e.refund_id=p.refund_id
WHERE e.source_lot_id=? AND p.kind='redeemed'`, [sourceLotId]);
  const [[priorResolutions]] = await c.query(`SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS points
FROM points_mall_refund_case_resolutions WHERE source_lot_id=? AND classification='redeemed'`, [sourceLotId]);
  const used = count(usage.points), classified = count(priorParts.points) + count(priorResolutions.points);
  if (!Number.isSafeInteger(classified) || classified > used || newPoints > used - classified)
    fail('POINTS_REFUND_CASE_EVIDENCE_INSUFFICIENT', '來源批次無足夠已兌換證據，案件維持待處理', 409);
}

async function reservedCapacity(c, { userId, sourceLotId, entries }) {
  const groups = new Map();
  for (const entry of entries) {
    if (entry.classification !== 'reserved') continue;
    groups.set(entry.holdOrderId, (groups.get(entry.holdOrderId) || 0) + entry.points);
  }
  for (const [holdOrderId, newPoints] of groups) {
    const [[hold]] = await c.query(`SELECT CAST(h.user_id AS CHAR) AS userId,
CAST(d.user_id AS CHAR) AS lotUserId,d.points
FROM points_mall_point_holds h
JOIN points_mall_point_hold_lots d ON d.order_id=h.order_id
WHERE h.order_id=? AND d.lot_id=? FOR UPDATE`, [holdOrderId, sourceLotId]);
    if (!hold || hold.userId !== userId || hold.lotUserId !== userId)
      fail('POINTS_REFUND_CASE_HOLD_INVALID', '預留歸屬不一致，案件維持待處理', 409);
    const [[priorImpacts]] = await c.query(`SELECT CAST(COALESCE(SUM(debt_points),0) AS SIGNED) AS points
FROM points_mall_refund_hold_impacts WHERE hold_order_id=? AND source_lot_id=?`,
    [holdOrderId, sourceLotId]);
    const [[priorSubstitutes]] = await c.query(`SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS points
FROM points_mall_refund_substitutes WHERE hold_order_id=? AND source_lot_id=?`,
    [holdOrderId, sourceLotId]);
    const [[priorResolutions]] = await c.query(`SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS points
FROM points_mall_refund_case_resolutions
WHERE hold_order_id=? AND source_lot_id=? AND classification='reserved'`,
    [holdOrderId, sourceLotId]);
    const already = count(priorImpacts.points) + count(priorSubstitutes.points) + count(priorResolutions.points);
    if (!Number.isSafeInteger(already) || already + newPoints > count(hold.points))
      fail('POINTS_REFUND_CASE_EVIDENCE_INSUFFICIENT', '預留批次無足夠歸屬證據，案件維持待處理', 409);
  }
}

async function resolve(c, { refundId, actor, entries, now = new Date() }) {
  if (!actor || actor.role !== 'admin') fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  currentTime(now);
  const caseId = SV.id(String(refundId)), actorId = SV.id(String(actor.id), 'actor');
  const [[hint]] = await c.query(`SELECT CAST(e.user_id AS CHAR) AS userId
FROM points_mall_refund_reconciliation_cases c
JOIN points_mall_refund_evaluations e ON e.refund_id=c.refund_id
WHERE c.refund_id=?`, [caseId]);
  if (!hint) fail('POINTS_REFUND_CASE_NOT_FOUND', '找不到待處理退款案件', 404);
  const userId = SV.id(hint.userId, 'actor');
  await R.lockAccount(c, Number(userId));
  const [[caseRow]] = await c.query(`SELECT CAST(source_lot_id AS CHAR) AS sourceLotId,
unresolved_points AS unresolvedPoints FROM points_mall_refund_reconciliation_cases
WHERE refund_id=? FOR UPDATE`, [caseId]);
  if (!caseRow) fail('POINTS_REFUND_CASE_NOT_FOUND', '找不到待處理退款案件', 404);
  const sourceLotId = SV.id(caseRow.sourceLotId);
  const [[source]] = await c.query(`SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS userId
FROM points_lots WHERE id=? FOR UPDATE`, [sourceLotId]);
  if (!source || source.id !== sourceLotId || source.userId !== userId)
    fail('POINTS_REFUND_CASE_SOURCE_INVALID', '退款案件來源批次不一致');
  const [existing] = await c.query(`SELECT classification,CAST(hold_order_id AS CHAR) AS holdOrderId,points
FROM points_mall_refund_case_resolutions WHERE refund_id=? ORDER BY id FOR UPDATE`, [caseId]);
  const plan = Plan.plan({ unresolvedPoints: count(caseRow.unresolvedPoints), sourceLotId,
    existing, entries });
  await redeemedCapacity(c, { userId, sourceLotId, newPoints: sumEntries(plan.entries, 'redeemed') });
  await reservedCapacity(c, { userId, sourceLotId, entries: plan.entries });
  for (const entry of plan.entries) {
    const [inserted] = await c.query(`INSERT INTO points_mall_refund_case_resolutions
(refund_id,source_lot_id,classification,hold_order_id,points,actor_user_id,reason,created_at)
VALUES(?,?,?,?,?,?,?,?)`, [caseId, sourceLotId, entry.classification, entry.holdOrderId,
      entry.points, actorId, entry.reason, R.sqlUtc(now)]);
    if (!inserted || inserted.affectedRows !== 1)
      fail('POINTS_REFUND_CASE_WRITE_UNCONFIRMED', '退款案件結案紀錄尚未確認');
  }
  return { refundId: caseId, unresolvedPoints: count(caseRow.unresolvedPoints),
    classifiedPoints: plan.classifiedPoints, remainingPoints: plan.remainingPoints,
    status: plan.status, balanceChanged: false };
}

module.exports = { listOpen, resolve };
