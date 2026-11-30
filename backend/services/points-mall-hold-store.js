'use strict';
// Unmounted transaction unit. The caller must use READ COMMITTED, validate schema and order
// ownership, and atomically create the order, reserve stock, audit and persist idempotency.
// All point writers must honor the same account lock and active holds before this can be enabled.
const R = require('./points-repository');
const SV = require('./sku-validation');
const Read = require('./points-mall-mysql-read-store');
const Plan = require('./points-mall-reservation-plan');
const Cancellation = require('./points-mall-cancellation');

const MAX = 2147483647;
function fail(code, status = 503) { throw Object.assign(Error(code), { code, status }); }
function count(value) {
  if (!/^(0|[1-9]\d*)$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > MAX)
    fail('POINTS_HOLD_DATA_INVALID');
  return Number(value);
}
function instant(value) { return Read.instant(value); }
async function postReleaseLedger(c, row, at) {
  const [written] = await c.query(`INSERT INTO points_transactions
(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,reason,actor_user_id,created_at)
VALUES(?,?,?,?,0,?,?,?,?,?,?,?)`, [row.userId, row.type, row.pendingDelta, row.availableDelta,
    row.lotId, row.orderId, row.key, row.hash, row.reason, row.actorUserId ?? null, R.sqlUtc(at)]);
  const found = await R.findLedger(c, row.key);
  if (written.affectedRows !== 1 || !found || found.requestHash !== row.hash) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  return SV.id(found.id);
}
function dateColumns(alias) {
  return ['effective_at', 'expires_at', 'voided_at'].map(name =>
    `DATE_FORMAT(${alias}.${name},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${name}`).join(',');
}

async function lockOrderAccount(c, userId, orderId) {
  const [[order]] = await c.query('SELECT CAST(user_id AS CHAR) AS userId,payment_method FROM orders WHERE id=? FOR UPDATE', [orderId]);
  if (!order || order.userId !== userId || order.payment_method !== 'points') fail('POINTS_HOLD_ORDER_INVALID');
  await R.lockAccount(c, Number(userId));
}
function clockTime(clock) {
  if (typeof clock !== 'function') fail('POINTS_HOLD_CLOCK_INVALID');
  const at = clock();
  if (!(at instanceof Date) || !Number.isFinite(at.getTime()) || at.getUTCFullYear() < 1000 || at.getUTCFullYear() > 9999)
    fail('POINTS_HOLD_CLOCK_INVALID');
  return at;
}
async function loadLocked(c, userId) {
  const [[account]] = await c.query('SELECT pending_points,available_points,debt_points FROM points_accounts WHERE user_id=? FOR UPDATE', [userId]);
  const ledger = await R.ledgerTotals(c, Number(userId));
  if (!account || count(account.pending_points) !== ledger.pending || count(account.available_points) !== ledger.available ||
      count(account.debt_points) !== ledger.debt) fail('POINTS_LEDGER_INCONSISTENT');

  const [rows] = await c.query(`SELECT CAST(l.id AS CHAR) AS id,l.points,${dateColumns('l')}
FROM points_lots l WHERE l.user_id=? ORDER BY l.id FOR UPDATE`, [userId]);
  const [allocations] = await c.query(`SELECT CAST(a.lot_id AS CHAR) AS lotId,CAST(SUM(a.points) AS SIGNED) AS points
FROM points_allocations a JOIN points_lots l ON l.id=a.lot_id WHERE l.user_id=? GROUP BY a.lot_id`, [userId]);
  // Keep mutable headers/lots exclusively locked; immutable hold details need only shared locks.
  const [holds] = await c.query(`SELECT CAST(h.order_id AS CHAR) AS orderId,CAST(h.user_id AS CHAR) AS userId,
h.points AS total,DATE_FORMAT(h.created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,
CAST(a.lot_id AS CHAR) AS lotId,a.points,CAST(l.user_id AS CHAR) AS lotOwner
FROM points_mall_point_holds h LEFT JOIN points_mall_point_hold_lots a ON a.order_id=h.order_id
LEFT JOIN points_lots l ON l.id=a.lot_id WHERE (h.user_id=? OR l.user_id=?) AND h.state='active'
ORDER BY h.order_id,a.lot_id FOR UPDATE OF h,l FOR SHARE OF a`, [userId, userId]);

  const used = new Map(), held = new Map(), groups = new Map();
  for (const row of allocations) {
    SV.id(row.lotId);
    if (used.has(row.lotId)) fail('POINTS_HOLD_DATA_INVALID');
    used.set(row.lotId, count(row.points));
  }
  for (const row of holds) {
    SV.id(row.orderId, 'sku'); SV.id(row.lotId);
    if (row.userId !== userId || row.lotOwner !== userId) fail('POINTS_HOLD_DATA_INVALID');
    const total = count(row.total), amount = count(row.points), createdAt = instant(row.createdAt);
    if (!total || !amount || createdAt === null) fail('POINTS_HOLD_DATA_INVALID');
    const group = groups.get(row.orderId) || { total, createdAt, sum: 0, lots: new Set(), allocations: [] };
    if (group.total !== total || group.createdAt !== createdAt || group.lots.has(row.lotId))
      fail('POINTS_HOLD_DATA_INVALID');
    group.lots.add(row.lotId); group.sum += amount;
    group.allocations.push({ lotId: row.lotId, points: amount });
    groups.set(row.orderId, group);
    held.set(row.lotId, (held.get(row.lotId) || 0) + amount);
    if (group.sum > MAX || held.get(row.lotId) > MAX) fail('POINTS_HOLD_DATA_INVALID');
  }
  if ([...groups.values()].some(group => group.sum !== group.total)) fail('POINTS_HOLD_DATA_INVALID');
  const lots = rows.map(row => {
    SV.id(row.id);
    return { id: row.id, points: count(row.points), allocated: used.get(row.id) || 0,
      held: held.get(row.id) || 0, effectiveAt: instant(row.effective_at),
      expiresAt: instant(row.expires_at), voidedAt: instant(row.voided_at) };
  });
  const ids = new Set(lots.map(lot => lot.id));
  if (ids.size !== lots.length || [...used.keys(), ...held.keys()].some(id => !ids.has(id)))
    fail('POINTS_HOLD_DATA_INVALID');
  let pending = 0, available = 0;
  for (const lot of lots) {
    const left = lot.points - lot.allocated;
    if (left < 0 || (lot.voidedAt !== null && left !== 0)) fail('POINTS_LEDGER_INCONSISTENT');
    if (lot.voidedAt === null) {
      if (lot.effectiveAt === null) pending += left;
      else available += left;
    }
  }
  if (pending !== ledger.pending || available !== ledger.available) fail('POINTS_LEDGER_INCONSISTENT');
  return { ledger, lots, groups };
}
async function loadRefundRecoveryState(c, userId, sourceLotId) {
  SV.id(userId, 'actor'); SV.id(sourceLotId);
  await R.lockAccount(c, Number(userId));
  const { ledger, lots, groups } = await loadLocked(c, userId);
  const source = lots.find(lot => lot.id === sourceLotId);
  if (!source) fail('POINTS_LOT_NOT_FOUND', 404);
  const [[usage]] = await c.query(`SELECT CAST(COALESCE(SUM(CASE
WHEN t.type='redeem' THEN a.points
WHEN t.type='reversal' AND t.reason='release' THEN a.points ELSE 0 END),0) AS SIGNED) AS redeemedPoints
FROM points_allocations a JOIN points_transactions t ON t.id=a.txn_id
WHERE a.lot_id=? AND t.user_id=? AND
(t.type='redeem' OR (t.type='reversal' AND t.reason='release'))`, [sourceLotId, userId]);
  const sourceRedeemedPoints = count(usage.redeemedPoints);
  if (sourceRedeemedPoints > source.allocated) fail('POINTS_LEDGER_INCONSISTENT');
  const holds = [...groups].map(([orderId, group]) => ({ orderId, total: group.total, createdAt: group.createdAt,
    allocations: group.allocations }));
  return { ledger, lots, holds, sourceRedeemedPoints };
}
async function reserve(c, { userId, orderId, points }, { clock = () => new Date() } = {}) {
  SV.id(userId, 'actor'); SV.id(orderId, 'sku'); SV.integer(points, 1);
  if (typeof clock !== 'function') fail('POINTS_HOLD_CLOCK_INVALID');
  await lockOrderAccount(c, userId, orderId);
  const [[prior]] = await c.query('SELECT order_id FROM points_mall_point_holds WHERE order_id=? FOR UPDATE', [orderId]);
  if (prior) fail('POINTS_HOLD_ALREADY_EXISTS', 409);
  const { ledger, lots } = await loadLocked(c, userId);
  const at = clockTime(clock);
  const now = at.toISOString();
  const plan = Plan.reserve({ lots, points, debtPoints: ledger.debt, now });
  const [header] = await c.query(`INSERT INTO points_mall_point_holds
(order_id,user_id,points,state,created_at,finalized_at) VALUES(?,?,?,'active',?,NULL)`,
  [orderId, userId, points, R.sqlUtc(at)]);
  if (header.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  for (const entry of plan.allocations) {
    const [detail] = await c.query('INSERT INTO points_mall_point_hold_lots(order_id,user_id,lot_id,points) VALUES(?,?,?,?)',
      [orderId, userId, entry.lotId, entry.points]);
    if (detail.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  }
  return { orderId, points, allocations: plan.allocations, createdAt: now };
}

// Caller must validate the report, authorized receipt, calendar snapshot and active stock hold,
// and atomically persist all payment/order/audit/idempotency state with this debit.
async function consume(c, { userId, orderId }, { clock = () => new Date() } = {}) {
  SV.id(userId, 'actor'); SV.id(orderId, 'sku');
  if (typeof clock !== 'function') fail('POINTS_HOLD_CLOCK_INVALID');
  await lockOrderAccount(c, userId, orderId);
  const [[hold]] = await c.query(`SELECT CAST(user_id AS CHAR) AS userId,points,state,
DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt
FROM points_mall_point_holds WHERE order_id=? FOR UPDATE`, [orderId]);
  if (!hold || hold.userId !== userId || hold.state !== 'active') fail('POINTS_HOLD_NOT_ACTIVE', 409);
  const points = count(hold.points), createdAt = instant(hold.createdAt);
  if (!points || !createdAt) fail('POINTS_HOLD_DATA_INVALID');
  const { ledger, lots, groups } = await loadLocked(c, userId);
  if (ledger.debt > 0) fail('POINTS_MALL_DEBT_MANUAL_REVIEW_REQUIRED', 409);
  const group = groups.get(orderId);
  if (!group || group.total !== points || ledger.available < points) fail('POINTS_LEDGER_INCONSISTENT');
  const at = clockTime(clock), now = at.toISOString();
  if (now < createdAt) fail('POINTS_HOLD_CLOCK_INVALID');
  Plan.release({ lots, allocations: group.allocations, now });
  const lotsById = new Map(lots.map(lot => [lot.id, lot]));
  for (const entry of group.allocations) {
    const lot = lotsById.get(entry.lotId);
    if (!lot || lot.effectiveAt > createdAt || lot.expiresAt <= createdAt)
      fail('POINTS_HOLD_DATA_INVALID');
  }
  const key = R.ledgerKey('redeem', userId, `points-mall-hold-consume:${orderId}`);
  const hash = R.sha256(JSON.stringify(['points-mall-hold-consume-v1', userId, orderId, points, group.allocations]));
  if (await R.findLedger(c, key)) fail('POINTS_HOLD_DEBIT_ALREADY_EXISTS');
  const [inserted] = await c.query(`INSERT INTO points_transactions
(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,reason,actor_user_id,created_at)
VALUES(?,'redeem',0,?,0,NULL,?,?,?,?,NULL,?)`,
  [userId, -points, orderId, key, hash, 'Points mall reserved redemption', R.sqlUtc(at)]);
  if (inserted.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  const debit = await R.findLedger(c, key);
  if (!debit || debit.requestHash !== hash) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  const txnId = SV.id(debit.id);
  for (const entry of group.allocations) {
    const [allocation] = await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,?)',
      [txnId, entry.lotId, entry.points, R.sqlUtc(at)]);
    if (allocation.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  }
  const [account] = await c.query(`UPDATE points_accounts SET available_points=available_points-?,version=version+1,updated_at=?
WHERE user_id=? AND available_points>=? AND debt_points=0`, [points, R.sqlUtc(at), userId, points]);
  if (account.affectedRows !== 1) fail('POINTS_LEDGER_INCONSISTENT');
  const [changed] = await c.query(`UPDATE points_mall_point_holds SET state='consumed',finalized_at=?,debit_txn_id=?
WHERE order_id=? AND user_id=? AND state='active' AND debit_txn_id IS NULL`,
  [R.sqlUtc(at), txnId, orderId, userId]);
  if (changed.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  return { orderId, points, txnId, allocations: group.allocations, consumedAt: now };
}

// Unmounted lifecycle unit. Every expiry caller and candidate query must be migrated together;
// release of an already-expired hold needs its own order-and-lot-specific expiry event.
async function expireUnheld(c, { userId, lotId }, { clock = () => new Date() } = {}) {
  SV.id(userId, 'actor'); SV.id(lotId);
  if (typeof clock !== 'function') fail('POINTS_HOLD_CLOCK_INVALID');
  await R.lockAccount(c, Number(userId));
  const { ledger, lots } = await loadLocked(c, userId);
  const lot = lots.find(item => item.id === lotId);
  if (!lot) fail('POINTS_LOT_NOT_FOUND', 404);
  const at = clockTime(clock), now = at.toISOString();
  if (lot.voidedAt !== null || lot.effectiveAt === null) {
    if (lot.held !== 0 || (lot.effectiveAt === null && lot.expiresAt !== null))
      fail('POINTS_HOLD_DATA_INVALID');
    return { status: lot.voidedAt !== null ? 'nothing_to_expire' : 'not_due' };
  }
  const plan = Plan.expireUnheld({ lot, now });
  const key = R.ledgerKey('expire', userId, lotId);
  // Match the existing lifecycle event when its user ID is the numeric MySQL user ID.
  const hash = R.sha256(JSON.stringify(['expire', Number(userId), lotId, lot.points]));
  const existing = await R.findLedger(c, key);
  if (existing) {
    R.replayOrConflict(existing, hash);
    if (now < lot.expiresAt || plan.expirePoints !== 0) fail('POINTS_HOLD_EXPIRY_INCONSISTENT');
    const [[txn]] = await c.query(`SELECT t.type,CAST(t.user_id AS CHAR) AS userId,CAST(t.lot_id AS CHAR) AS lotId,
t.pending_delta AS pendingDelta,t.available_delta AS availableDelta,t.debt_delta AS debtDelta
FROM points_transactions t WHERE t.id=? FOR SHARE`, [existing.id]);
    const [allocations] = await c.query('SELECT CAST(lot_id AS CHAR) AS lotId,points FROM points_allocations WHERE txn_id=? ORDER BY lot_id', [existing.id]);
    if (!txn || txn.type !== 'expire' || txn.userId !== userId || txn.lotId !== lotId ||
        Number(txn.pendingDelta) !== 0 || Number(txn.debtDelta) !== 0 ||
        !Number.isSafeInteger(Number(txn.availableDelta)) || Number(txn.availableDelta) >= 0 ||
        allocations.length !== 1 || allocations[0].lotId !== lotId ||
        count(allocations[0].points) !== -Number(txn.availableDelta))
      fail('POINTS_HOLD_EXPIRY_INCONSISTENT');
    return { status: 'replayed', txnId: SV.id(existing.id) };
  }
  if (now < lot.expiresAt) return { status: 'not_due' };
  if (plan.expirePoints === 0) return { status: 'nothing_to_expire' };
  if (ledger.available < plan.expirePoints) fail('POINTS_LEDGER_INCONSISTENT');
  const [inserted] = await c.query(`INSERT INTO points_transactions
(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,reason,actor_user_id,created_at)
VALUES(?,'expire',0,?,0,?,NULL,?,?,?,NULL,?)`,
  [userId, -plan.expirePoints, lotId, key, hash, 'expired', R.sqlUtc(at)]);
  if (inserted.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  const posted = await R.findLedger(c, key);
  if (!posted || posted.requestHash !== hash) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  const txnId = SV.id(posted.id);
  const [allocation] = await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,?)',
    [txnId, lotId, plan.expirePoints, R.sqlUtc(at)]);
  if (allocation.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  const [account] = await c.query(`UPDATE points_accounts SET available_points=available_points-?,version=version+1,updated_at=?
WHERE user_id=? AND available_points>=?`, [plan.expirePoints, R.sqlUtc(at), userId, plan.expirePoints]);
  if (account.affectedRows !== 1) fail('POINTS_LEDGER_INCONSISTENT');
  return { status: 'expired', txnId, points: plan.expirePoints, heldPoints: plan.heldPoints };
}
// Stock.release must run first in this transaction: its order-level event is the FK anchor.
// Recovery-linked holds require the debt/substitute correction writer; never release them by
// merely clearing the hold (that would silently turn refunded points into spendable points).
async function release(c, { userId, orderId }, { clock = () => new Date() } = {}) {
  SV.id(userId, 'actor'); SV.id(orderId, 'sku');
  await lockOrderAccount(c, userId, orderId);
  const { ledger, lots, groups } = await loadLocked(c, userId);
  const group = groups.get(orderId);
  if (!group) fail('POINTS_HOLD_NOT_ACTIVE', 409);
  const [impacts] = await c.query('SELECT refund_id FROM points_mall_refund_hold_impacts WHERE hold_order_id=? FOR SHARE', [orderId]);
  if (impacts.length) fail('POINTS_HOLD_REFUND_CORRECTION_REQUIRED', 409);
  const [[event]] = await c.query('SELECT order_id FROM points_mall_hold_release_events WHERE order_id=? AND user_id=? FOR SHARE', [orderId, userId]);
  if (!event) fail('POINTS_HOLD_RELEASE_EVENT_REQUIRED');
  const at = clockTime(clock), now = at.toISOString();
  if (now < group.createdAt) fail('POINTS_HOLD_CLOCK_INVALID');
  const plan = Plan.release({ lots, allocations: group.allocations, now });
  if (ledger.available < plan.expiredPoints) fail('POINTS_LEDGER_INCONSISTENT');
  for (const entry of plan.entries.filter(e => e.expirePoints)) {
    const key = R.ledgerKey('expire', userId, `mall-release:${orderId}:${entry.lotId}`);
    if (await R.findLedger(c, key)) fail('POINTS_HOLD_RELEASE_ALREADY_EXISTS');
    const txnId = await postReleaseLedger(c, { userId: Number(userId), type: 'expire', pendingDelta: 0,
      availableDelta: -entry.expirePoints, lotId: entry.lotId, orderId: Number(orderId), key,
      hash: R.sha256(JSON.stringify([orderId, entry])), reason: 'Points mall released hold expired' }, at);
    const [allocation] = await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,?)',
      [txnId, entry.lotId, entry.expirePoints, R.sqlUtc(at)]);
    const [evidence] = await c.query(`INSERT INTO points_mall_release_expiries
(release_order_id,lot_id,expiry_txn_id,points,request_key,expired_at) VALUES(?,?,?,?,?,?)`,
    [orderId, entry.lotId, txnId, entry.expirePoints, R.sha256(key), R.sqlUtc(at)]);
    if (allocation.affectedRows !== 1 || evidence.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  }
  const [account] = await c.query(`UPDATE points_accounts SET available_points=available_points-?,version=version+1,updated_at=?
WHERE user_id=? AND available_points>=?`, [plan.expiredPoints, R.sqlUtc(at), userId, plan.expiredPoints]);
  const [hold] = await c.query(`UPDATE points_mall_point_holds SET state='released',finalized_at=?
WHERE order_id=? AND user_id=? AND state='active' AND debit_txn_id IS NULL`, [R.sqlUtc(at), orderId, userId]);
  if (account.affectedRows !== 1 || hold.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
  return { orderId, releasedPoints: plan.releasedPoints, expiredPoints: plan.expiredPoints };
}
// Refund an unshipped, consumed order. Consumed holds remain immutable evidence.
// A stable order+lot ledger key prevents a second credit even with a different request key.
// Recovered sources/debt are deliberately blocked until their correction writer is composed.
async function refund(c, { userId, orderId, actorId }, { clock = () => new Date() } = {}) {
  SV.id(userId, 'actor'); SV.id(orderId, 'sku'); SV.id(actorId, 'actor');
  await lockOrderAccount(c, userId, orderId);
  const { ledger, lots } = await loadLocked(c, userId);
  const [[hold]] = await c.query(`SELECT CAST(user_id AS CHAR) AS userId,points,state,
CAST(debit_txn_id AS CHAR) AS debitTxnId,DATE_FORMAT(finalized_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS finalizedAt
FROM points_mall_point_holds WHERE order_id=? FOR UPDATE`, [orderId]);
  if (!hold || hold.userId !== userId || hold.state !== 'consumed') fail('POINTS_HOLD_NOT_CONSUMED', 409);
  const [[debit]] = await c.query(`SELECT CAST(user_id AS CHAR) AS userId,CAST(order_id AS CHAR) AS orderId,
type,pending_delta,available_delta,debt_delta FROM points_transactions WHERE id=? FOR SHARE`, [hold.debitTxnId]);
  if (!debit || debit.userId !== userId || debit.orderId !== orderId || debit.type !== 'redeem' ||
      Number(debit.pending_delta) !== 0 || Number(debit.available_delta) !== -count(hold.points) || Number(debit.debt_delta) !== 0)
    fail('POINTS_HOLD_DEBIT_INVALID');
  const [rows] = await c.query(`SELECT CAST(a.lot_id AS CHAR) AS lotId,a.points,
EXISTS(SELECT 1 FROM points_transactions t LEFT JOIN points_allocations x ON x.txn_id=t.id
WHERE (t.lot_id=a.lot_id OR x.lot_id=a.lot_id) AND t.type='revoke') AS sourceReversed,
EXISTS(SELECT 1 FROM points_lots l JOIN commerce_refunds r ON CAST(r.order_id AS CHAR)=l.source_ref
WHERE l.id=a.lot_id AND l.source_type='order_earn' AND r.status IN ('requested','approved')) AS refundPending
FROM points_allocations a WHERE a.txn_id=? ORDER BY a.lot_id FOR SHARE`, [hold.debitTxnId]);
  const at = clockTime(clock), allocations = [], originals = [];
  if (!hold.finalizedAt || at.toISOString() < instant(hold.finalizedAt)) fail('POINTS_HOLD_CLOCK_INVALID');
  const [held] = await c.query(`SELECT CAST(lot_id AS CHAR) AS lotId,points FROM points_mall_point_hold_lots
WHERE order_id=? AND user_id=? ORDER BY lot_id`, [orderId, userId]);
  if (held.length !== rows.length || held.some((h, i) => h.lotId !== rows[i].lotId || count(h.points) !== count(rows[i].points)))
    fail('POINTS_HOLD_DEBIT_INVALID');
  for (const row of rows) {
    const lot = lots.find(l => l.id === row.lotId);
    if (!lot || lot.allocated < count(row.points) || Number(row.refundPending) !== 0) fail('POINTS_CANCELLATION_SOURCE_UNRESOLVED', 409);
    allocations.push({ lotId: row.lotId, points: count(row.points) });
    originals.push({ lotId: row.lotId, expiresAt: lot.expiresAt, voidedAt: lot.voidedAt, sourceReversed: Number(row.sourceReversed) !== 0 });
  }
  const plan = Cancellation.plan({ allocations, lots: originals, cancelledAt: at.toISOString(), debtPoints: ledger.debt });
  if (plan.originalPoints !== count(hold.points) || ledger.available + plan.availableDelta > MAX) fail('POINTS_LEDGER_INCONSISTENT');
  for (const entry of plan.entries) {
    for (const [type, delta, allocation, suffix] of [
      ['reversal', entry.points, -entry.points, 'release'],
      ...(entry.expiredPoints ? [['expire', -entry.points, entry.points, 'expired']] : []),
    ]) {
      const key = R.ledgerKey(type, userId, `mall-refund:${orderId}:${entry.lotId}:${suffix}`);
      if (await R.findLedger(c, key)) fail('POINTS_HOLD_REFUND_ALREADY_EXISTS', 409);
      const txnId = await postReleaseLedger(c, { userId: Number(userId), type, pendingDelta: 0, availableDelta: delta,
        lotId: entry.lotId, orderId: Number(orderId), key, hash: R.sha256(JSON.stringify([orderId, entry, type])),
        actorUserId: Number(actorId), reason: `Points mall refund: ${suffix}` }, at);
      const [written] = await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,?)',
        [txnId, entry.lotId, allocation, R.sqlUtc(at)]);
      if (written.affectedRows !== 1) fail('POINTS_HOLD_WRITE_UNCONFIRMED');
    }
  }
  const [account] = await c.query(`UPDATE points_accounts SET available_points=available_points+?,version=version+1,updated_at=?
WHERE user_id=? AND debt_points=0`, [plan.availableDelta, R.sqlUtc(at), userId]);
  if (account.affectedRows !== 1) fail('POINTS_LEDGER_INCONSISTENT');
  return { orderId, restoredPoints: plan.restoredPoints, expiredPoints: plan.expiredPoints };
}
module.exports = { reserve, consume, release, refund, expireUnheld, loadRefundRecoveryState };
