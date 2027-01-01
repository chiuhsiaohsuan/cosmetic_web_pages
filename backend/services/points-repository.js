'use strict';
const crypto = require('crypto');
const { planFefo, reconcile, remaining } = require('./points-allocation');
const { lastValidDate, currentNoticeWindow } = require('./points-calendar');

const TIME_ZONE = 'Asia/Taipei';
const DAY_MS = 86400000;
const MAX_UINT64 = 18446744073709551615n;
const INT_MAX = 2147483647;
const ISO = "'%Y-%m-%dT%H:%i:%s.%fZ'";

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

// BIGINT ids stay decimal strings end to end; they are never converted to Number.
function parseId(value, code = 'POINTS_ID_INVALID') {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > MAX_UINT64)
    fail(400, code, '無效識別碼');
  return value;
}
// users.id / products.id / orders.id are INT, so they must be positive safe 32-bit integers.
function parseIntId(value, code = 'POINTS_ID_INVALID') {
  const n = typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1 || n > INT_MAX) fail(400, code, '無效識別碼');
  return n;
}
function parsePoints(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > INT_MAX)
    fail(400, 'POINTS_AMOUNT_INVALID', '點數必須為 1 至 2147483647 的整數');
  return value;
}
function parseInstant(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) fail(400, 'POINTS_TIME_INVALID', '無效時間');
  return d;
}
// DATETIME columns hold UTC. Bound parameters are UTC strings so the pool time zone is irrelevant.
const sqlUtc = (value) => parseInstant(value).toISOString().replace('T', ' ').replace('Z', '');
const iso = (value) => (value == null ? null : new Date(value).toISOString());
function count(value) {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n)) fail(503, 'POINTS_DATA_INVALID', '點數資料異常');
  return n;
}
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const ledgerKey = (type, userId, ref) =>
  sha256(JSON.stringify(['points-ledger-v1', type, String(userId), String(ref)]));

const LOT_SELECT = `SELECT CAST(l.id AS CHAR) AS lotId,l.source_type AS sourceType,l.points AS lotPoints,
CAST(COALESCE(a.allocated,0) AS SIGNED) AS allocated,
DATE_FORMAT(l.matures_at,${ISO}) AS maturesAt,DATE_FORMAT(l.effective_at,${ISO}) AS effectiveAt,
DATE_FORMAT(l.expires_at,${ISO}) AS expiresAt,DATE_FORMAT(l.voided_at,${ISO}) AS voidedAt
FROM points_lots l
LEFT JOIN (SELECT al.lot_id AS lot_id,SUM(al.points) AS allocated FROM points_allocations al
 JOIN points_lots x ON x.id=al.lot_id WHERE x.user_id=? GROUP BY al.lot_id) a ON a.lot_id=l.id
WHERE l.user_id=?`;
const LOT_ORDER = ' ORDER BY l.expires_at IS NULL,l.expires_at,l.effective_at,l.id';

function mapLot(row) {
  return {
    id: row.lotId,
    sourceType: row.sourceType,
    points: count(row.lotPoints),
    allocated: count(row.allocated),
    maturesAt: iso(row.maturesAt),
    effectiveAt: iso(row.effectiveAt),
    expiresAt: iso(row.expiresAt),
    voidedAt: iso(row.voidedAt),
  };
}

// Lots that still hold points (or are anomalous). Fully used / written-off lots are excluded so
// the result stays bounded by what a member actually holds.
async function loadOpenLots(c, userId) {
  const [rows] = await c.query(
    `${LOT_SELECT} AND l.points > COALESCE(a.allocated,0)${LOT_ORDER}`,
    [userId, userId],
  );
  return rows.map(mapLot);
}

async function ledgerTotals(c, userId) {
  const [[row]] = await c.query(
    `SELECT CAST(COALESCE(SUM(pending_delta),0) AS SIGNED) AS pending,
CAST(COALESCE(SUM(available_delta),0) AS SIGNED) AS available,
CAST(COALESCE(SUM(debt_delta),0) AS SIGNED) AS debt FROM points_transactions WHERE user_id=?`,
    [userId],
  );
  return { pending: count(row.pending), available: count(row.available), debt: count(row.debt) };
}

function classify(lots, now) {
  const nowMs = parseInstant(now).getTime();
  const out = { pending: 0, available: 0, expiredBacklog: 0, voidedBalance: 0, usable: [] };
  for (const lot of lots) {
    const left = remaining(lot);
    if (lot.voidedAt != null) {
      out.voidedBalance += left;
      continue;
    }
    if (lot.effectiveAt == null) out.pending += left;
    else if (new Date(lot.expiresAt).getTime() > nowMs) {
      out.available += left;
      out.usable.push({ ...lot, remaining: left });
    } else out.expiredBacklog += left;
  }
  return out;
}

// Balances come from lots + allocations and are cross-checked with the immutable ledger. The
// cached points_accounts row is never read here, so it cannot become the source of truth.
async function getSummary(c, userId, { now = new Date() } = {}) {
  userId = parseIntId(userId);
  const nowMs = parseInstant(now).getTime();
  const lots = await loadOpenLots(c, userId);
  const ledger = await ledgerTotals(c, userId);
  const [typed] = await c.query(
    `SELECT type,CAST(COALESCE(-SUM(pending_delta+available_delta),0) AS SIGNED) AS total
FROM points_transactions WHERE user_id=? AND type IN ('redeem','expire','revoke') GROUP BY type`,
    [userId],
  );
  const state = classify(lots, nowMs);
  if (
    state.voidedBalance !== 0 ||
    state.pending !== ledger.pending ||
    state.available + state.expiredBacklog !== ledger.available
  )
    fail(503, 'POINTS_LEDGER_INCONSISTENT', '點數資料核對異常，暫時無法顯示');
  const lifetime = { redeemed: 0, expired: 0, revoked: 0 };
  for (const row of typed) {
    const key = { redeem: 'redeemed', expire: 'expired', revoke: 'revoked' }[row.type];
    if (key) lifetime[key] = count(row.total);
  }
  const within = (days) =>
    state.usable
      .filter((lot) => new Date(lot.expiresAt).getTime() <= nowMs + days * DAY_MS)
      .reduce((sum, lot) => sum + lot.remaining, 0);
  const first = state.usable[0];
  return {
    pending: state.pending,
    available: state.available,
    debt: ledger.debt,
    expiring: {
      within30: within(30),
      within7: within(7),
      nextExpiryDate: first ? lastValidDate(first.expiresAt) : null,
      nextExpiryAt: first ? first.expiresAt : null,
    },
    lifetime,
    expiredAwaitingWriteOff: state.expiredBacklog,
    timeZone: TIME_ZONE,
    asOf: new Date(nowMs).toISOString(),
  };
}

async function listExpiring(c, userId, { now = new Date(), days = 30, limit = 100 } = {}) {
  userId = parseIntId(userId);
  if (!Number.isSafeInteger(days) || days < 1 || days > 365)
    fail(400, 'POINTS_RANGE_INVALID', '查詢天數須為 1 至 365');
  const nowMs = parseInstant(now).getTime();
  const lots = await loadOpenLots(c, userId);
  const items = classify(lots, nowMs)
    .usable.filter((lot) => new Date(lot.expiresAt).getTime() <= nowMs + days * DAY_MS)
    .slice(0, limit)
    .map((lot) => ({
      lotId: lot.id,
      remaining: lot.remaining,
      effectiveAt: lot.effectiveAt,
      expiresAt: lot.expiresAt,
      lastValidDate: lastValidDate(lot.expiresAt),
      noticeWindow: currentNoticeWindow(lot.expiresAt, nowMs),
    }));
  return { items, days, timeZone: TIME_ZONE, asOf: new Date(nowMs).toISOString() };
}

async function listPending(c,userId,{now=new Date(),limit=100}={}){
 userId=parseIntId(userId);const at=parseInstant(now).getTime();
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail(400,'POINTS_RANGE_INVALID','查詢筆數須為 1 至 100');
 const lots=await loadOpenLots(c,userId);
 const pending=lots.filter(l=>!l.effectiveAt&&!l.voidedAt&&remaining(l)>0).sort((a,b)=>Date.parse(a.maturesAt)-Date.parse(b.maturesAt)||(BigInt(a.id)<BigInt(b.id)?-1:1));
 if(pending.some(l=>!l.maturesAt||!Number.isFinite(Date.parse(l.maturesAt))))fail(503,'POINTS_DATA_INVALID','待生效時間尚未確認');
 const total=pending.reduce((sum,l)=>sum+remaining(l),0),ledger=await ledgerTotals(c,userId);
 if(!Number.isSafeInteger(total)||total!==ledger.pending)fail(503,'POINTS_LEDGER_INCONSISTENT','待生效批次與流水不一致，暫時無法顯示');
 return {items:pending.slice(0,limit).map(l=>({lotId:l.id,remaining:remaining(l),maturesAt:l.maturesAt,awaitingActivation:Date.parse(l.maturesAt)<=at})),hasMore:pending.length>limit,timeZone:TIME_ZONE,asOf:new Date(at).toISOString()};
}

const PAGE = 20;
async function listTransactions(c, userId, { before } = {}) {
  userId = parseIntId(userId);
  let sql = `SELECT CAST(t.id AS CHAR) AS id,t.type AS type,t.pending_delta AS pendingDelta,
t.available_delta AS availableDelta,t.debt_delta AS debtDelta,CAST(t.order_id AS CHAR) AS orderId,
DATE_FORMAT(t.created_at,${ISO}) AS createdAt,
CASE WHEN t.type='adjust' AND t.reason LIKE 'reward:%' THEN SUBSTRING(t.reason,8) END AS reward FROM points_transactions t WHERE t.user_id=?`;
  const args = [userId];
  if (before !== undefined) {
    sql += ' AND t.id<?';
    args.push(parseId(before, 'POINTS_CURSOR_INVALID'));
  }
  // Ordered by the numeric column; the string alias `id` must never drive the sort.
  const [rows] = await c.query(`${sql} ORDER BY t.id DESC LIMIT ${PAGE + 1}`, args);
  const items = rows.slice(0, PAGE).map((r) => ({
    id: r.id,
    type: r.type,
    pendingDelta: count(r.pendingDelta),
    availableDelta: count(r.availableDelta),
    debtDelta: count(r.debtDelta),
    orderId: r.orderId ?? null,
    createdAt: iso(r.createdAt),
    // 獎勵點數 (094): survey / referral / referral_welcome / manual / review.
    reward: r.reward ?? null,
  }));
  return { items, nextCursor: rows.length > PAGE ? items[PAGE - 1].id : null };
}

// FEFO allocations of one of the member's own ledger entries, in consumption order.
async function listAllocations(c, userId, txnId) {
  userId = parseIntId(userId);
  const [rows] = await c.query(
    `SELECT CAST(al.lot_id AS CHAR) AS lotId,al.points AS allocPoints,
DATE_FORMAT(l.expires_at,${ISO}) AS expiresAt
FROM points_allocations al JOIN points_transactions t ON t.id=al.txn_id
JOIN points_lots l ON l.id=al.lot_id
WHERE t.user_id=? AND t.id=? ORDER BY l.expires_at,l.effective_at,l.id`,
    [userId, parseId(txnId)],
  );
  return rows.map((r) => ({ lotId: r.lotId, points: count(r.allocPoints), expiresAt: iso(r.expiresAt) }));
}

// Read-only preview of what a debit would consume. Takes no locks and writes nothing.
async function previewFefo(c, userId, need, { now = new Date() } = {}) {
  userId = parseIntId(userId);
  parsePoints(need);
  const lots = await loadOpenLots(c, userId);
  return planFefo({ lots, need, now });
}

// Full audit of one member: cached account vs immutable ledger vs lots vs allocations.
async function reconcileMember(c, userId, { now = new Date() } = {}) {
  userId = parseIntId(userId);
  const [[acct]] = await c.query(
    'SELECT pending_points AS pending,available_points AS available,debt_points AS debt FROM points_accounts WHERE user_id=?',
    [userId],
  );
  const [txns] = await c.query(
    'SELECT CAST(t.id AS CHAR) AS id,t.type,t.pending_delta AS pendingDelta,t.available_delta AS availableDelta,t.debt_delta AS debtDelta FROM points_transactions t WHERE t.user_id=? ORDER BY t.id',
    [userId],
  );
  const [lotRows] = await c.query(`${LOT_SELECT}${LOT_ORDER}`, [userId, userId]);
  const [allocs] = await c.query(
    `SELECT CAST(al.txn_id AS CHAR) AS txnId,al.points AS allocPoints FROM points_allocations al
JOIN points_transactions t ON t.id=al.txn_id WHERE t.user_id=?`,
    [userId],
  );
  return reconcile({
    account: {
      pending: count(acct?.pending),
      available: count(acct?.available),
      debt: count(acct?.debt),
    },
    transactions: txns.map((t) => ({
      id: t.id,
      type: t.type,
      pendingDelta: count(t.pendingDelta),
      availableDelta: count(t.availableDelta),
      debtDelta: count(t.debtDelta),
    })),
    lots: lotRows.map(mapLot),
    allocations: allocs.map((a) => ({ txnId: a.txnId, points: count(a.allocPoints) })),
    now,
  });
}

// ---- Posting primitives -------------------------------------------------------------------
// These only run on a connection the caller already opened a transaction on, so they commit or
// roll back together with the order / stock change. P1 exposes no route that calls them.

async function lockAccount(c, userId) {
  await c.query(
    // The no-op assignment targets a column the application account may update (user_id it may not).
    'INSERT INTO points_accounts(user_id,updated_at) VALUES(?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE updated_at=updated_at',
    [userId],
  );
  const [locked] = await c.query('SELECT user_id FROM points_accounts WHERE user_id=? FOR UPDATE', [userId]);
  if (!locked.length) fail(503, 'POINTS_ACCOUNT_UNAVAILABLE', '點數帳戶無法鎖定');
}
async function findLedger(c, key) {
  const [[row]] = await c.query(
    'SELECT CAST(id AS CHAR) AS id,request_hash AS requestHash FROM points_transactions WHERE idem_key=?',
    [key],
  );
  return row ?? null;
}
function replayOrConflict(existing, hash) {
  if (existing.requestHash !== hash)
    fail(409, 'POINTS_IDEMPOTENCY_CONFLICT', '相同的事件識別碼對應不同內容');
  return { status: 'replayed', txnId: existing.id };
}
async function insertLedger(c, row) {
  await c.query(
    `INSERT INTO points_transactions(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,reason,actor_user_id,created_at)
VALUES(?,?,?,?,0,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,
    [
      row.userId,
      row.type,
      row.pendingDelta,
      row.availableDelta,
      row.lotId ?? null,
      row.orderId ?? null,
      row.key,
      row.hash,
      row.reason ?? null,
      row.actorUserId ?? null,
    ],
  );
  const found = await findLedger(c, row.key);
  if (!found) fail(503, 'POINTS_POST_UNCONFIRMED', '點數交易寫入狀態不明');
  return found.id;
}

// One lot per order. A replay of the same order returns the stored entry; the same order with
// different content is a conflict. Never creates a second lot or a second ledger row.
async function postEarn(c, input) {
  const userId = parseIntId(input.userId);
  const orderId = parseIntId(input.orderId);
  const points = parsePoints(input.points);
  const ruleId = input.ruleId == null ? null : parseId(String(input.ruleId));
  const maturesAt = sqlUtc(input.maturesAt);
  const createdAt = sqlUtc(input.now ?? new Date());
  const key = ledgerKey('earn', userId, orderId);
  const hash = sha256(JSON.stringify(['earn', userId, orderId, points, ruleId, maturesAt]));
  await lockAccount(c, userId);
  const existing = await findLedger(c, key);
  if (existing) return replayOrConflict(existing, hash);
  try {
    await c.query(
      "INSERT INTO points_lots(user_id,source_type,source_ref,rule_id,points,matures_at,created_at) VALUES(?,'order_earn',?,?,?,?,?)",
      [userId, String(orderId), ruleId, points, maturesAt, createdAt],
    );
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') fail(409, 'POINTS_SOURCE_DUPLICATE', '此訂單點數批次已存在但缺少帳本紀錄');
    throw e;
  }
  const [[lot]] = await c.query(
    "SELECT CAST(id AS CHAR) AS lotId FROM points_lots WHERE source_type='order_earn' AND source_ref=?",
    [String(orderId)],
  );
  const txnId = await insertLedger(c, {
    userId,
    type: 'earn',
    pendingDelta: points,
    availableDelta: 0,
    lotId: lot.lotId,
    orderId,
    key,
    hash,
    reason: typeof input.reason === 'string' ? input.reason.slice(0, 200) : null,
  });
  await c.query(
    'UPDATE points_accounts SET pending_points=pending_points+?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',
    [points, userId],
  );
  return { status: 'posted', txnId, lotId: lot.lotId };
}

// Consumes usable lots in FEFO order under the member's account lock. `requestKey` is the
// caller's idempotency key (for redemption: the order_requests key), so a retry never debits twice.
async function postRedemptionDebit(c, input) {
  const userId = parseIntId(input.userId);
  const need = parsePoints(input.need);
  const orderId = input.orderId == null ? null : parseIntId(input.orderId);
  if (typeof input.requestKey !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(input.requestKey))
    fail(400, 'POINTS_IDEMPOTENCY_INVALID', '缺少有效的冪等識別碼');
  const now = parseInstant(input.now ?? new Date());
  const key = ledgerKey('redeem', userId, input.requestKey);
  const hash = sha256(JSON.stringify(['redeem', userId, need, orderId]));
  await lockAccount(c, userId);
  const existing = await findLedger(c, key);
  if (existing) return replayOrConflict(existing, hash);
  await require('./points-hold-compatibility').assertLegacyWrite(c, userId);
  const ledger = await ledgerTotals(c, userId);
  if (ledger.debt > 0) fail(409, 'POINTS_DEBT', '帳戶有待處理的點數負債');
  const [rows] = await c.query(
    `${LOT_SELECT} AND l.effective_at IS NOT NULL AND l.voided_at IS NULL AND l.expires_at>? AND l.points > COALESCE(a.allocated,0)${LOT_ORDER} FOR UPDATE`,
    [userId, userId, sqlUtc(now)],
  );
  const plan = planFefo({ lots: rows.map(mapLot), need, now });
  if (plan.shortfall > 0) fail(409, 'POINTS_INSUFFICIENT', '可使用點數不足');
  const txnId = await insertLedger(c, {
    userId,
    type: 'redeem',
    pendingDelta: 0,
    availableDelta: -need,
    orderId,
    key,
    hash,
  });
  for (const a of plan.allocations)
    await c.query(
      'INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,UTC_TIMESTAMP(3))',
      [txnId, a.lotId, a.points],
    );
  await c.query(
    'UPDATE points_accounts SET available_points=available_points-?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',
    [need, userId],
  );
  return { status: 'posted', txnId, allocations: plan.allocations };
}

// ---- Transaction outcomes -----------------------------------------------------------------
// committed  : COMMIT returned.
// rolled_back: the work threw before COMMIT; nothing persisted (error carries pointsOutcome).
// unknown    : COMMIT itself failed. The change may or may not exist; never retried here.
async function runTransaction(pool, work, { readOnly = false } = {}) {
  const c = await pool.getConnection();
  let committing = false;
  try {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await c.beginTransaction();
    const value = await work(c);
    committing = true;
    await c.commit();
    return { outcome: 'committed', value };
  } catch (e) {
    try {
      await c.rollback();
    } catch {}
    if (committing)
      throw Object.assign(new Error('點數操作結果尚未確認，請重新查詢'), {
        status: 503,
        code: 'POINTS_COMMIT_UNKNOWN',
        pointsOutcome: 'unknown',
      });
    if (e && typeof e === 'object' && !e.pointsOutcome && !readOnly) e.pointsOutcome = 'rolled_back';
    throw e;
  } finally {
    c.release();
  }
}
const readSnapshot = async (pool, work) => (await runTransaction(pool, work, { readOnly: true })).value;

module.exports = {
  TIME_ZONE,
  fail,
  parseId,
  parseIntId,
  parsePoints,
  sqlUtc,
  sha256,
  ledgerKey,
  getSummary,
  listExpiring,
  listPending,
  listTransactions,
  listAllocations,
  previewFefo,
  reconcileMember,
  postEarn,
  postRedemptionDebit,
  runTransaction,
  readSnapshot,
  // Shared posting primitives for the lifecycle service (caller-owned transaction connection).
  lockAccount,
  findLedger,
  replayOrConflict,
  insertLedger,
  ledgerTotals,
  mapLot,
  LOT_SELECT,
};
