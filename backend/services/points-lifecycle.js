'use strict';
// P2 lifecycle: earn (order events), activation, expiry and reminders. It reuses the P1
// repository's posting primitives and the existing in-app notification service. Nothing here
// starts by itself: every entry point is invoked by a caller (order transaction hook or an
// explicitly triggered admin/manual run), and each unit of work commits or rolls back as one.
const repo = require('./points-repository');
const { calculateEarn } = require('./points-rules');
const { expiresAt, currentNoticeWindow } = require('./points-calendar');
const { enqueueNotification } = require('./in-app-notifications');

const DAY_MS = 86400000;
const MAX_BATCH = 200;
const REMINDER_KINDS = { 30: 'points_expiring_30', 7: 'points_expiring_7' };

const enabled = (env) => env.POINTS_ENABLED === 'true';
const batchSize = (limit) => {
  const n = limit === undefined ? 50 : Number(limit);
  if (!Number.isInteger(n) || n < 1 || n > MAX_BATCH) repo.fail(400, 'POINTS_BATCH_INVALID', '批次大小無效');
  return n;
};

// ---- Earn: runs inside the order's own transaction ------------------------------------------
// Returns a status instead of throwing for every "no points due" case. A thrown error means the
// ledger could not be written and the caller's order transaction must roll back with it.
async function grantForOrderEvent(c, { orderId, event }, { env = process.env, now = new Date() } = {}) {
  if (!enabled(env)) return { status: 'disabled' };
  const id = repo.parseIntId(orderId);
  const [[order]] = await c.query('SELECT * FROM orders WHERE id=? FOR UPDATE', [id]);
  if (!order || order.user_id == null) return { status: 'skipped', reason: 'NO_MEMBER' };
  if(require('./commerce-policy').enabled(env)){
    const [[terms]]=await c.query('SELECT t.*'+require('./commerce-store').dateColumns('t',['completed_at'])+' FROM commerce_order_terms t WHERE order_id=? FOR UPDATE',[id]);
    if(terms){
      if(event!=='order_completed'||order.order_status!=='已完成'||order.payment_status!=='已付款')return {status:'skipped',reason:'ORDER_EVENT_NOT_ELIGIBLE'};
      if(!terms.completed_at){terms.completed_at=repo.sqlUtc(now);await c.query('UPDATE commerce_order_terms SET completed_at=?,version=version+1 WHERE order_id=?',[terms.completed_at,id]);}
      const value=await require('./commerce-points').postCompletion(c,order,terms,now);
      if(value.status==='posted')await require('./commerce-notifications').enqueue(c,{userId:order.user_id,kind:'points_pending',eventKey:'order:'+id+':points_pending'});
      return value;
    }
    return {status:'skipped',reason:'LEGACY_ORDER_PRESERVED'};
  }
  // Lock first: under REPEATABLE READ the snapshot must be taken after the account lock, otherwise a
  // racing delivery of the same event commits a row this transaction can no longer see.
  await repo.lockAccount(c, order.user_id);
  if (order.order_status === '已取消') return { status: 'skipped', reason: 'ORDER_CANCELLED' };
  const [[redemption]] = await c.query('SELECT order_id FROM points_redemption_orders WHERE order_id=?', [id]);
  if (redemption) return { status: 'skipped', reason: 'REDEMPTION_ORDER' };
  // A re-delivered event (retry after an unknown COMMIT, repeated confirmation) must not recompute
  // against a newer rule or clock: the first grant is final, and it must never fail the order.
  const prior = await repo.findLedger(c, repo.ledgerKey('earn', order.user_id, id));
  if (prior) return { status: 'replayed', txnId: prior.id };
  const earnPolicy = require('./points-earn-policy');
  let rule, pinned = null;
  if (order.points_earn_policy != null) {
    if (!earnPolicy.testPolicyApproved(env)) return { status: 'skipped', reason: 'POLICY_PENDING' };
    pinned = earnPolicy.validateSnapshot(order.points_earn_policy);
    rule = { id: pinned.ruleId, grantEvent: pinned.grantEvent, maturityDays: pinned.maturityDays, minOrderAmount: pinned.minOrderAmount };
    if (event === 'payment_confirmed' && order.payment_status !== '已付款' ||
        event === 'order_completed' && order.order_status !== '已完成') return { status: 'skipped', reason: 'ORDER_EVENT_NOT_ELIGIBLE' };
  } else {
    [[rule]] = await c.query(
      `SELECT CAST(id AS CHAR) AS id,earn_points AS earnPoints,per_amount AS perAmount,min_order_amount AS minOrderAmount,
 grant_event AS grantEvent,maturity_days AS maturityDays FROM points_rules WHERE status='active'`,
    );
  }
  if (!rule) return { status: 'skipped', reason: 'NO_ACTIVE_RULE' };
  if (rule.grantEvent !== event) return { status: 'skipped', reason: 'EVENT_MISMATCH' };
  const [[basis]] = await c.query(
    'SELECT CAST(COALESCE(SUM(ROUND(quantity*price*100)),0) AS SIGNED) AS cents FROM order_items WHERE order_id=?',
    [id],
  );
  if (!/^(0|[1-9]\d*)$/.test(String(basis.cents))) repo.fail(400, 'POINTS_AMOUNT_INVALID', 'Invalid cents');
  const cents = BigInt(basis.cents);
  const points = pinned
    ? (cents < BigInt(rule.minOrderAmount) * 100n ? 0 : earnPolicy.calculateEarnedPoints(cents))
    : calculateEarn(rule, cents);
  if (points === 0) return { status: 'skipped', reason: 'BELOW_THRESHOLD' };
  const maturesAt = pinned?.version === earnPolicy.VERSION
    ? new Date(require('./points-completion-policy').timeline(now).effectiveAt)
    : new Date(now.getTime() + rule.maturityDays * DAY_MS);
  const posted = await repo.postEarn(c, {
    userId: order.user_id,
    orderId: id,
    points,
    ruleId: rule.id,
    maturesAt,
    now,
    reason: `${pinned ? pinned.version + ";" : ""}rule:${rule.id};event:${event};basis_cents:${cents}`,
  });
  if (posted.status === 'posted')
    await enqueueNotification(
      c,
      { userId: order.user_id, kind: 'points_pending', reference: posted.lotId, eventKey: `points:lot:${posted.lotId}:pending` },
      env,
    );
  return { ...posted, points, ruleId: rule.id };
}

// ---- Shared batch driver ---------------------------------------------------------------------
// Each lot is its own transaction. A failure or an unknown COMMIT on one lot never blocks the
// others, and nothing is retried here: the next run re-reads the persisted state.
async function runBatch(pool, candidates, unit) {
  const result = { processed: [], failed: [], unknown: [] };
  for (const cand of candidates) {
    try {
      const { value } = await repo.runTransaction(pool, (c) => unit(c, cand));
      result.processed.push({ lotId: cand.lotId, status: value.status });
    } catch (e) {
      const entry = { lotId: cand.lotId, code: e.code ?? 'POINTS_UNIT_FAILED' };
      if (e.pointsOutcome === 'unknown') result.unknown.push(entry);
      else result.failed.push(entry);
    }
  }
  return result;
}

// ---- Activation ------------------------------------------------------------------------------
// effective_at is the lot's matures_at (not the scheduler's clock), so a late run never shifts
// the 12-month expiry. A lot whose source order was cancelled is never promoted or revoked here;
// it is listed for the unresolved cancel/refund policy instead.
const CANCELLED_SOURCE =
  "(l.source_type='order_earn' AND EXISTS (SELECT 1 FROM orders o WHERE o.id=CAST(l.source_ref AS UNSIGNED) AND o.order_status='已取消'))";

async function dueForActivation(pool, { now, limit }) {
  const [rows] = await pool.query(
    `SELECT CAST(l.id AS CHAR) AS lotId,l.user_id AS userId FROM points_lots l
WHERE l.effective_at IS NULL AND l.voided_at IS NULL AND l.matures_at<=? AND NOT ${CANCELLED_SOURCE}
ORDER BY l.matures_at,l.id LIMIT ?`,
    [repo.sqlUtc(now), limit],
  );
  return rows;
}

async function activateLot(c, { lotId, userId }, { env, now }) {
  if(require('./commerce-policy').enabled(env)){const value=await require('./commerce-points').activate(c,{lotId,userId},{now});if(value)return value;}
  await repo.lockAccount(c, userId);
  const key = repo.ledgerKey('activate', userId, lotId);
  const [[lot]] = await c.query(
    `SELECT CAST(id AS CHAR) AS id,source_type AS sourceType,source_ref AS sourceRef,points,
DATE_FORMAT(matures_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS maturesAt,effective_at AS effectiveAt,voided_at AS voidedAt
FROM points_lots WHERE id=? AND user_id=? FOR UPDATE`,
    [lotId, userId],
  );
  if (!lot) repo.fail(404, 'POINTS_LOT_NOT_FOUND', '找不到點數批次');
  const hash = repo.sha256(JSON.stringify(['activate', userId, lotId, lot.points]));
  const existing = await repo.findLedger(c, key);
  if (existing) {
    if (lot.effectiveAt == null) repo.fail(503, 'POINTS_LEDGER_INCONSISTENT', '批次已有生效紀錄但尚未生效');
    return repo.replayOrConflict(existing, hash);
  }
  if (lot.effectiveAt != null || lot.voidedAt != null) return { status: 'skipped' };
  if (new Date(lot.maturesAt).getTime() > now.getTime()) return { status: 'not_due' };
  if (lot.sourceType === 'order_earn') {
    const [[order]] = await c.query('SELECT order_status FROM orders WHERE id=?', [lot.sourceRef]);
    if (!order || order.order_status === '已取消') return { status: 'held_cancelled' };
  }
  const effective = new Date(lot.maturesAt);
  await c.query(
    'UPDATE points_lots SET effective_at=?,expires_at=? WHERE id=? AND effective_at IS NULL',
    [repo.sqlUtc(effective), repo.sqlUtc(expiresAt(effective, 12)), lotId],
  );
  const txnId = await repo.insertLedger(c, {
    userId,
    type: 'activate',
    pendingDelta: -lot.points,
    availableDelta: lot.points,
    lotId,
    key,
    hash,
    reason: 'matured',
  });
  await c.query(
    'UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points+?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',
    [lot.points, lot.points, userId],
  );
  // A very late run can find the 12-month window already over. The lot is then activated and expired
  // in this same transaction, so it never shows as spendable and no "available" notice is sent.
  const expiry = expiresAt(effective, 12);
  if (expiry.getTime() <= now.getTime()) {
    const expired = await expireLot(c, { lotId, userId }, { now });
    return { status: 'activated_expired', txnId, expireStatus: expired.status };
  }
  await enqueueNotification(
    c,
    { userId, kind: 'points_available', reference: lotId, eventKey: `points:lot:${lotId}:available` },
    env,
  );
  return { status: 'activated', txnId };
}

async function activateDueLots(pool, { env = process.env, now = new Date(), limit } = {}) {
  if (!enabled(env)) return { enabled: false };
  const candidates = await dueForActivation(pool, { now, limit: batchSize(limit) });
  return { enabled: true, ...(await runBatch(pool, candidates, (c, cand) => activateLot(c, cand, { env, now }))) };
}

// ---- Expiry ----------------------------------------------------------------------------------
// Only the unused remainder expires: an `expire` ledger row plus one allocation of that remainder
// against the lot. The lot and all earlier ledger rows stay untouched. The account lock taken
// first serialises this with redemption debits, whose FEFO filter already excludes expired lots.
async function dueForExpiry(pool, { now, limit }) {
  const [rows] = await pool.query(
    `SELECT CAST(l.id AS CHAR) AS lotId,l.user_id AS userId FROM points_lots l
WHERE l.expires_at IS NOT NULL AND l.expires_at<=? AND l.voided_at IS NULL
AND l.points > COALESCE((SELECT SUM(a.points) FROM points_allocations a WHERE a.lot_id=l.id),0)
ORDER BY l.expires_at,l.id LIMIT ?`,
    [repo.sqlUtc(now), limit],
  );
  return rows;
}

async function expireLot(c, { lotId, userId }, { now }) {
  await repo.lockAccount(c, userId);
  if ((await require('./points-hold-compatibility').inspect(c, userId)).installed)
    return require('./points-mall-hold-store').expireUnheld(c,
      { userId: String(userId), lotId: String(lotId) }, { clock: () => now });
  const [[lot]] = await c.query(
    `SELECT points,DATE_FORMAT(expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,voided_at AS voidedAt,effective_at AS effectiveAt
FROM points_lots WHERE id=? AND user_id=? FOR UPDATE`,
    [lotId, userId],
  );
  if (!lot) repo.fail(404, 'POINTS_LOT_NOT_FOUND', '找不到點數批次');
  const [[used]] = await c.query('SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS used FROM points_allocations WHERE lot_id=?', [lotId]);
  const left = lot.points - Number(used.used);
  const key = repo.ledgerKey('expire', userId, lotId);
  const hash = repo.sha256(JSON.stringify(['expire', userId, lotId, lot.points]));
  const existing = await repo.findLedger(c, key);
  if (existing) return repo.replayOrConflict(existing, hash);
  if (left < 0) repo.fail(503, 'POINTS_LEDGER_INCONSISTENT', '批次分配超過點數');
  if (left === 0 || lot.voidedAt != null) return { status: 'nothing_to_expire' };
  if (lot.expiresAt == null || new Date(lot.expiresAt).getTime() > now.getTime()) return { status: 'not_due' };
  const txnId = await repo.insertLedger(c, {
    userId,
    type: 'expire',
    pendingDelta: 0,
    availableDelta: -left,
    lotId,
    key,
    hash,
    reason: 'expired',
  });
  await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,UTC_TIMESTAMP(3))', [txnId, lotId, left]);
  await c.query(
    'UPDATE points_accounts SET available_points=available_points-?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',
    [left, userId],
  );
  return { status: 'expired', txnId, points: left };
}

async function expireDueLots(pool, { env = process.env, now = new Date(), limit } = {}) {
  if (!enabled(env)) return { enabled: false };
  const candidates = await dueForExpiry(pool, { now, limit: batchSize(limit) });
  return { enabled: true, ...(await runBatch(pool, candidates, (c, cand) => expireLot(c, cand, { now }))) };
}

// ---- Expiry reminders (30 / 7 days) -----------------------------------------------------------
// One notification per lot per window (the notification event key is the dedupe). A window that
// was missed is not back-filled; only the tightest window that is due now is sent. Lots are
// walked by id cursor so already-notified lots can never starve later ones.
async function remindExpiring(pool, { env = process.env, now = new Date(), limit, after = null } = {}) {
  if (!enabled(env)) return { enabled: false };
  const size = batchSize(limit);
  const cursor = after == null ? '0' : String(repo.parseId(after));
  const [rows] = await pool.query(
    `SELECT CAST(l.id AS CHAR) AS lotId,l.user_id AS userId,DATE_FORMAT(l.expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
FROM points_lots l
WHERE l.id>CAST(? AS UNSIGNED) AND l.effective_at IS NOT NULL AND l.voided_at IS NULL AND l.expires_at>? AND l.expires_at<=?
AND l.points > COALESCE((SELECT SUM(a.points) FROM points_allocations a WHERE a.lot_id=l.id),0)
ORDER BY l.id LIMIT ?`,
    [cursor, repo.sqlUtc(now), repo.sqlUtc(new Date(now.getTime() + 30 * DAY_MS)), size + 1],
  );
  const page = rows.slice(0, size);
  const due = page
    .map((r) => ({ ...r, window: currentNoticeWindow(r.expiresAt, now) }))
    .filter((r) => r.window !== null);
  const result = await runBatch(pool, due, async (c, r) => {
    await enqueueNotification(
      c,
      {
        userId: r.userId,
        kind: REMINDER_KINDS[r.window],
        reference: r.lotId,
        eventKey: `points:lot:${r.lotId}:exp${r.window}`,
      },
      env,
    );
    return { status: `window_${r.window}` };
  });
  return {
    enabled: true,
    ...result,
    nextCursor: rows.length > size ? page[page.length - 1].lotId : null,
  };
}

// ---- Recovery view ---------------------------------------------------------------------------
async function lifecycleStatus(pool, { env = process.env, now = new Date() } = {}) {
  if (!enabled(env)) return { enabled: false };
  const at = repo.sqlUtc(now);
  const [[row]] = await pool.query(
    `SELECT
(SELECT COUNT(*) FROM points_lots l WHERE l.effective_at IS NULL AND l.voided_at IS NULL AND l.matures_at<=? AND NOT ${CANCELLED_SOURCE}) AS dueForActivation,
(SELECT COUNT(*) FROM points_lots l WHERE l.effective_at IS NULL AND l.voided_at IS NULL AND ${CANCELLED_SOURCE}) AS heldCancelledSource,
(SELECT COUNT(*) FROM points_lots l WHERE l.expires_at IS NOT NULL AND l.expires_at<=? AND l.voided_at IS NULL
 AND l.points > COALESCE((SELECT SUM(a.points) FROM points_allocations a WHERE a.lot_id=l.id),0)) AS dueForExpiry`,
    [at, at],
  );
  return {
    enabled: true,
    dueForActivation: Number(row.dueForActivation),
    heldCancelledSource: Number(row.heldCancelledSource),
    dueForExpiry: Number(row.dueForExpiry),
  };
}

module.exports = {
  grantForOrderEvent,
  activateDueLots,
  expireDueLots,
  remindExpiring,
  lifecycleStatus,
  activateLot,
  expireLot,
};
