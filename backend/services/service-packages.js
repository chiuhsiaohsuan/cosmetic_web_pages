'use strict';
// 療程包堂 (schema 080). A treatment has its own 單堂 price (products) and may have 包堂方案 (service_packages): N
// sessions for one price. Buying a plan makes ONE treatment order for N sessions (service_entitlements.sessions_total).
// The member books one session at a time on the order's single appointment row; each completed session is logged
// (service_session_logs) and the order is completed with its last session. A refund of a plan returns the sessions not
// used yet, valued at the plan's average session price (已用堂數 × 包堂均價 is kept).
// Before 080 is applied everything reads as 1-session orders without plans, so the site keeps working.
// 包堂加贈 (087): a plan may add free sessions (bonusSessions) and a gift (giftNote). The order keeps both; its
// sessions_total counts the free sessions, but a refund values only the paid sessions (free ones are not refunded),
// the paid ones being used first. 後台 records when the gift was handed over. Before 087 plans have neither.
const P = require('./commerce-policy'), V = require('./sku-validation'), M = require('./money');

const MAX_PLANS = 10, MAX_SESSIONS = 50, MAX_BONUS = 20, GIFT_MAX = 100;
const CONTROL = /[\u0000-\u001f\u007f]/;
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');

/** Plans per treatment (product id → [{id, sessions, price, member_price, status}]), fewest sessions first. */
async function plansFor(c, productIds, { admin = false } = {}) {
  const out = new Map();
  const ids = [...new Set(productIds.map(String))].filter((id) => /^[1-9][0-9]*$/.test(id));
  if (!ids.length) return out;
  let rows;
  const read = (extra) => c.query('SELECT CAST(id AS CHAR) AS id,CAST(product_id AS CHAR) AS product_id,sessions,price,member_price,status' + extra + ' FROM service_packages WHERE product_id IN (?)'
    + (admin ? '' : " AND status='active'") + ' ORDER BY product_id,sessions', [ids]);
  try {
    [rows] = await read(',bonus_sessions,gift_note').catch((e) => (e.code === 'ER_BAD_FIELD_ERROR' ? read('') : Promise.reject(e)));
  } catch (e) { if (missing(e)) return out; throw e; }
  for (const r of rows) {
    const list = out.get(r.product_id) || [];
    list.push({ id: r.id, sessions: Number(r.sessions), price: P.integerMoney(r.price), member_price: r.member_price == null ? null : P.integerMoney(r.member_price), status: r.status,
      bonus_sessions: Number(r.bonus_sessions || 0), gift_note: r.gift_note || null });
    out.set(r.product_id, list);
  }
  return out;
}

/**
 * Sessions of treatment orders (order id → {total, used, bonus, giftNote, giftGivenAt}); total counts the free
 * sessions (087). Orders before 080 are {total: 1, used: 0}.
 */
async function sessionsFor(c, orderIds, { lock = false } = {}) {
  const out = new Map();
  const ids = [...new Set(orderIds.map(String))].filter((id) => /^[1-9][0-9]*$/.test(id));
  if (!ids.length) return out;
  try {
    const read = (extra) => c.query('SELECT CAST(order_id AS CHAR) AS order_id,' + extra + 'sessions_total,sessions_used FROM service_entitlements WHERE order_id IN (?)' + (lock ? ' FOR UPDATE' : ''), [ids]);
    const [rows] = await read("bonus_sessions,gift_note,DATE_FORMAT(gift_given_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS gift_given_at,")
      .catch((e) => (e.code === 'ER_BAD_FIELD_ERROR' ? read('') : Promise.reject(e)));
    for (const r of rows) out.set(r.order_id, { total: Number(r.sessions_total), used: Number(r.sessions_used), bonus: Number(r.bonus_sessions || 0),
      giftNote: r.gift_note || null, giftGivenAt: r.gift_given_at ? new Date(String(r.gift_given_at).replace(/(\.\d{3})\d*Z$/, '$1Z')).toISOString() : null });
  } catch (e) {
    if (!missing(e)) throw e;
    const [rows] = await c.query('SELECT CAST(order_id AS CHAR) AS order_id FROM service_entitlements WHERE order_id IN (?)', [ids]);
    for (const r of rows) out.set(r.order_id, { total: 1, used: 0, legacy: true });
  }
  return out;
}

/**
 * What a plan's refund returns: the goods paid, less what is already refunded, less the sessions used at the plan's
 * average price, in whole dollars (prices are whole NT$): the first sessions carry the odd dollars, so used + unused
 * always adds up to what was paid.
 */
function unusedValueCents(goodsPaid, refundedGoods, total, used) {
  const paid = M.parseMoneyToCents(String(goodsPaid)), refunded = M.parseMoneyToCents(String(refundedGoods || 0));
  const dollars = paid / 100n, sessions = BigInt(total), done = BigInt(used);
  const base = dollars / sessions, remainder = dollars % sessions;
  const usedCents = (base * done + (done < remainder ? done : remainder)) * 100n;
  const left = paid - usedCents - refunded;
  return left > 0n ? left : 0n;
}

/**
 * What a refund of a plan order returns now (087): the paid sessions not used yet at the plan's average price. The
 * paid sessions are used first; free sessions are not refunded. paidLeft: paid sessions still unused.
 */
function refundValue(goodsPaid, refundedGoods, s) {
  const paid = Math.max(1, s.total - (s.bonus || 0)), used = Math.min(s.used, paid);
  return { cents: unusedValueCents(goodsPaid, refundedGoods, paid, used), paidLeft: paid - used };
}

/** 後台: the gift of a plan order was handed over (once; the time and admin are kept). */
async function markGift(c, actor, orderId, now = new Date()) {
  if (actor.role !== 'admin') P.fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  let row;
  try { [[row]] = await c.query('SELECT gift_note,gift_given_at FROM service_entitlements WHERE order_id=? FOR UPDATE', [V.id(String(orderId))]); }
  catch (e) { if (missing(e)) P.fail('SERVICE_GIFT_NOT_READY', '資料庫尚未套用包堂加贈（087），請先完成升級', 409); throw e; }
  if (!row || !row.gift_note) P.fail('SERVICE_GIFT_NONE', '這筆療程沒有加贈贈品', 409);
  if (row.gift_given_at) return { orderId: String(orderId), alreadyGiven: true };
  await c.query('UPDATE service_entitlements SET gift_given_at=?,gift_given_by=? WHERE order_id=? AND gift_given_at IS NULL', [P.sqlDate(now), actor.id, orderId]);
  return { orderId: String(orderId), giftGivenAt: now.toISOString() };
}

/** 後台: replace a treatment's plans. Plans left out are switched off (kept for the orders that point at them). */
async function updatePlans(c, actor, productId, body, now = new Date()) {
  if (actor.role !== 'admin') P.fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  if (!body || typeof body !== 'object' || !Array.isArray(body.packages)) P.fail('SERVICE_PACKAGES_INVALID', '包堂方案資料不正確');
  if (body.packages.length > MAX_PLANS) P.fail('SERVICE_PACKAGES_INVALID', `包堂方案最多 ${MAX_PLANS} 個`);
  const [[p]] = await c.query("SELECT p.id,p.price,p.member_price,CAST(p.sku_version AS CHAR) AS sku_version FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND f.product_kind='service' FOR UPDATE", [V.id(String(productId))]);
  if (!p || String(p.sku_version) !== String(body.expectedVersion)) P.fail('SERVICE_VERSION_CONFLICT', '療程資料已變更，請重新整理', 409);
  const wanted = new Map();
  for (const plan of body.packages) {
    if (!plan || typeof plan !== 'object' || Array.isArray(plan) || Object.keys(plan).some((k) => !['sessions', 'price', 'memberPrice', 'bonusSessions', 'giftNote'].includes(k))) P.fail('SERVICE_PACKAGES_INVALID', '包堂方案資料不正確');
    const sessions = Number(plan.sessions);
    if (!Number.isSafeInteger(sessions) || sessions < 2 || sessions > MAX_SESSIONS) P.fail('SERVICE_PACKAGE_SESSIONS_INVALID', `堂數須為 2 到 ${MAX_SESSIONS} 的整數`);
    if (wanted.has(sessions)) P.fail('SERVICE_PACKAGE_SESSIONS_INVALID', `${sessions} 堂的方案重複了`);
    const price = P.integerMoney(plan.price), memberPrice = plan.memberPrice == null || plan.memberPrice === '' ? null : P.integerMoney(plan.memberPrice);
    if (M.parseMoneyToCents(price) <= 0n || memberPrice !== null && (M.parseMoneyToCents(memberPrice) <= 0n || M.parseMoneyToCents(memberPrice) > M.parseMoneyToCents(price)))
      P.fail('SERVICE_PACKAGE_PRICE_INVALID', `${sessions} 堂方案：售價須為正整數，會員價不可高於售價`);
    // 包堂加贈 (087): free sessions (0-20; with the paid ones at most 50) and a gift.
    const bonus = plan.bonusSessions == null || plan.bonusSessions === '' ? 0 : Number(plan.bonusSessions);
    if (!Number.isSafeInteger(bonus) || bonus < 0 || bonus > MAX_BONUS || sessions + bonus > MAX_SESSIONS)
      P.fail('SERVICE_PACKAGE_BONUS_INVALID', `${sessions} 堂方案：加贈堂數須為 0 到 ${Math.min(MAX_BONUS, MAX_SESSIONS - sessions)} 的整數`);
    if (plan.giftNote != null && typeof plan.giftNote !== 'string') P.fail('SERVICE_PACKAGES_INVALID', '包堂方案資料不正確');
    const gift = (plan.giftNote || '').trim() || null;
    if (gift && (gift.length > GIFT_MAX || CONTROL.test(gift))) P.fail('SERVICE_PACKAGE_GIFT_INVALID', `${sessions} 堂方案：加贈贈品最多 ${GIFT_MAX} 字`);
    wanted.set(sessions, { price, memberPrice, bonus, gift });
  }
  let rows, extras = true;
  const read = (cols) => c.query('SELECT CAST(id AS CHAR) AS id,sessions,price,member_price,status' + cols + ' FROM service_packages WHERE product_id=? FOR UPDATE', [p.id]);
  try { [rows] = await read(',bonus_sessions,gift_note').catch((e) => { if (e.code !== 'ER_BAD_FIELD_ERROR') throw e; extras = false; return read(''); }); }
  catch (e) { if (missing(e)) P.fail('SERVICE_PACKAGES_NOT_READY', '資料庫尚未套用包堂功能（080），請先完成升級', 409); throw e; }
  if (!extras && [...wanted.values()].some((w) => w.bonus || w.gift)) P.fail('SERVICE_PACKAGES_NOT_READY', '資料庫尚未套用包堂加贈（087），請先完成升級', 409);
  const at = P.sqlDate(now);
  let changed = 0;
  for (const row of rows) {
    const want = wanted.get(Number(row.sessions));
    if (!want) {
      if (row.status === 'active') { await c.query("UPDATE service_packages SET status='inactive',updated_at=? WHERE id=?", [at, row.id]); changed++; }
      continue;
    }
    const same = row.status === 'active' && P.integerMoney(row.price) === want.price && (row.member_price == null ? null : P.integerMoney(row.member_price)) === want.memberPrice
      && (!extras || Number(row.bonus_sessions || 0) === want.bonus && (row.gift_note || null) === want.gift);
    if (!same) {
      if (extras) await c.query("UPDATE service_packages SET price=?,member_price=?,bonus_sessions=?,gift_note=?,status='active',updated_at=? WHERE id=?", [want.price, want.memberPrice, want.bonus, want.gift, at, row.id]);
      else await c.query("UPDATE service_packages SET price=?,member_price=?,status='active',updated_at=? WHERE id=?", [want.price, want.memberPrice, at, row.id]);
      changed++;
    }
    wanted.delete(Number(row.sessions));
  }
  for (const [sessions, want] of wanted) {
    if (extras) await c.query("INSERT INTO service_packages(product_id,sessions,price,member_price,bonus_sessions,gift_note,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'active',?,?)", [p.id, sessions, want.price, want.memberPrice, want.bonus, want.gift, at, at]);
    else await c.query("INSERT INTO service_packages(product_id,sessions,price,member_price,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", [p.id, sessions, want.price, want.memberPrice, at, at]);
    changed++;
  }
  // The treatment's version moves, so quotes made with the old plans must be renewed.
  if (changed) await c.query('UPDATE products SET sku_version=sku_version+1,sku_updated_at=UTC_TIMESTAMP(3) WHERE id=?', [p.id]);
  const plans = (await plansFor(c, [String(p.id)], { admin: true })).get(String(p.id)) || [];
  return { productId: String(p.id), version: changed ? String(BigInt(p.sku_version) + 1n) : String(p.sku_version), changed, packages: plans };
}

/**
 * Completes the current session of a treatment order. Returns {last: true} when it was the last (or only) session:
 * the caller then completes the order as before. Otherwise the session is logged, the appointment row is marked
 * completed (the member books the next session on it) and the order stays open.
 */
async function completeSession(c, actor, orderId, appointment, now = new Date()) {
  const s = (await sessionsFor(c, [String(orderId)], { lock: true })).get(String(orderId)) || { total: 1, used: 0, legacy: true };
  if (s.legacy) return { last: true, total: 1, done: 1 };
  if (s.used >= s.total) P.fail('SERVICE_SESSIONS_USED', '這筆療程的堂數已全部使用', 409);
  const sessionNo = s.used + 1;
  await c.query('INSERT INTO service_session_logs(order_id,session_no,starts_at,ends_at,slot_id,completed_at,completed_by) VALUES(?,?,?,?,?,?,?)',
    [orderId, sessionNo, P.sqlDate(P.fromSql(appointment.starts_at)), P.sqlDate(P.fromSql(appointment.ends_at)), appointment.slot_id || null, P.sqlDate(now), actor.id]);
  await c.query('UPDATE service_entitlements SET sessions_used=? WHERE order_id=?', [sessionNo, orderId]);
  if (sessionNo >= s.total) return { last: true, total: s.total, done: sessionNo };
  await c.query("UPDATE service_appointments SET status='completed',version=version+1,updated_at=? WHERE order_id=? AND status='scheduled'", [P.sqlDate(now), orderId]);
  await c.query("UPDATE service_entitlements SET status='available' WHERE order_id=?", [orderId]);
  return { last: false, total: s.total, done: sessionNo };
}

/** Completed sessions of an order, oldest first (empty before 080). */
async function sessionLog(c, orderId) {
  try {
    const [rows] = await c.query('SELECT session_no' + require('./commerce-store').dateColumns('l', ['starts_at', 'ends_at', 'completed_at']) + ' FROM service_session_logs l WHERE order_id=? ORDER BY session_no', [orderId]);
    return rows.map((r) => ({ sessionNo: Number(r.session_no), startsAt: r.starts_at, endsAt: r.ends_at, completedAt: r.completed_at }));
  } catch (e) { if (missing(e)) return []; throw e; }
}

module.exports = { plansFor, sessionsFor, unusedValueCents, refundValue, markGift, updatePlans, completeSession, sessionLog, MAX_PLANS, MAX_SESSIONS, MAX_BONUS };
