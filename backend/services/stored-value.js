'use strict';
/**
 * 療程儲值金 (schema 091). A member tops up (a 儲值方案: pay X, get Y more as 贈送金) online through 綠界金流, or the
 * 後台 enters money paid in the shop; the balance pays treatment orders, in whole or in part (the rest is paid the usual
 * way). Every use takes 本金 first and 贈送金 only once 本金 is used up. A cancelled unpaid order gives its
 * amount back; a refund of an order paid with the balance gives the balance its share back (the rest is refunded as
 * usual). A member who asks for the balance back gets the 本金 left (the 後台 refunds it by hand); 贈送金 is forfeited.
 * The order total is unchanged, so points and 會員等級 count the treatment as before; a top-up counts for neither.
 * Before 091 nothing here is offered (available: false) and every change is refused.
 */
const crypto = require('node:crypto');
const P = require('./commerce-policy'), S = require('./commerce-store');

const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const fail = (code, message, status = 400) => P.fail(code, message, status);
const whole = (v) => Number(v || 0);
const MAX_PAY = 200000;

async function ready(c) {
  try { await c.query('SELECT user_id FROM stored_value_accounts LIMIT 0'); return true; } catch (e) { if (missing(e)) return false; throw e; }
}
async function need(c) { if (!(await ready(c))) fail('STORED_VALUE_SCHEMA_MISSING', '儲值金功能尚未開放', 503); }
const admin = (actor) => { if (actor?.role !== 'admin') fail('ADMIN_REQUIRED', '需要管理員權限', 403); };
const amountOf = (v, { min = 0, max = MAX_PAY } = {}) => Number.isInteger(v) && v >= min && v <= max ? v : null;

// ---------- 儲值方案 ----------
// 上架期間 (schema 092): optional Taipei calendar dates, both inclusive. Before 092 there are no dates and every 啟用 plan is offered.
const taipeiToday = (now) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v, label) => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !DAY.test(v) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v) fail('STORED_VALUE_PLAN_INVALID', label + '格式不正確');
  return v;
};
const periodMissing = (e) => e && e.code === 'ER_BAD_FIELD_ERROR' && /start_date|end_date/.test(String(e.sqlMessage || e.message || ''));
const ON_SALE = '(start_date IS NULL OR start_date<=?) AND (end_date IS NULL OR end_date>=?)';
const planView = (r, today) => {
  const startDate = r.startDate || null, endDate = r.endDate || null;
  const period = startDate && today < startDate ? 'upcoming' : endDate && today > endDate ? 'ended' : 'current';
  return { id: String(r.id), name: r.name, payAmount: whole(r.pay_amount), bonusAmount: whole(r.bonus_amount), active: !!Number(r.is_active), sortOrder: whole(r.sort_order),
    version: String(r.version), startDate, endDate, period };
};
/** 儲值方案: all (後台) or the ones members can buy today (啟用 and inside 上架期間). */
async function plans(c, { all = false, now = new Date() } = {}) {
  if (!(await ready(c))) return [];
  const today = taipeiToday(now), cols = 'id,name,pay_amount,bonus_amount,is_active,sort_order,CAST(version AS CHAR) AS version';
  let rows;
  try {
    [rows] = await c.query(`SELECT ${cols},DATE_FORMAT(start_date,'%Y-%m-%d') AS startDate,DATE_FORMAT(end_date,'%Y-%m-%d') AS endDate FROM stored_value_plans${all ? '' : ' WHERE is_active=1 AND ' + ON_SALE} ORDER BY sort_order,pay_amount,id LIMIT 50`, all ? [] : [today, today]);
  } catch (e) {
    if (!periodMissing(e)) throw e;
    [rows] = await c.query(`SELECT ${cols} FROM stored_value_plans${all ? '' : ' WHERE is_active=1'} ORDER BY sort_order,pay_amount,id LIMIT 50`);
  }
  return rows.map((r) => planView(r, today));
}
/** 療程頁 (訪客也看得到): the plans on sale today, with only what a visitor needs (no version, sort order or flags). */
async function publicPlans(c, { now = new Date() } = {}) {
  return (await plans(c, { now })).map((p) => ({ id: p.id, name: p.name, payAmount: p.payAmount, bonusAmount: p.bonusAmount, endDate: p.endDate }));
}
/** 後台: add a plan (no id) or change one (id + expectedVersion). */
async function savePlan(c, actor, body, now = new Date()) {
  admin(actor); await need(c);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) fail('STORED_VALUE_PLAN_INVALID', '請填寫方案名稱（60 字以內）');
  const pay = amountOf(body.payAmount, { min: 100 }), bonus = amountOf(body.bonusAmount ?? 0);
  if (pay === null) fail('STORED_VALUE_PLAN_INVALID', '儲值金額須為 100 至 200,000 的整數');
  if (bonus === null || bonus > pay) fail('STORED_VALUE_PLAN_INVALID', '贈送金額須為整數，且不可超過儲值金額');
  const sort = Number.isInteger(body.sortOrder) && body.sortOrder >= 0 && body.sortOrder <= 999 ? body.sortOrder : 0;
  const active = body.active !== false;
  const startDate = dayOf(body.startDate, '開始日期'), endDate = dayOf(body.endDate, '結束日期');
  if (startDate && endDate && startDate > endDate) fail('STORED_VALUE_PLAN_INVALID', '結束日期不可早於開始日期');
  const at = P.sqlDate(now);
  // Before 092 a plan without dates is saved as in 091; dates then ask for 092.
  const write = async (withPeriod, run) => {
    try { return await run(withPeriod); } catch (e) {
      if (!periodMissing(e) || !withPeriod) throw e;
      if (startDate || endDate) fail('STORED_VALUE_PERIOD_SCHEMA_MISSING', '資料庫尚未套用 092（上架期間），請先不填日期', 503);
      return run(false);
    }
  };
  if (body.id == null) {
    const [r] = await write(true, (p) => c.query(`INSERT INTO stored_value_plans(name,pay_amount,bonus_amount,is_active,sort_order,${p ? 'start_date,end_date,' : ''}updated_by,created_at,updated_at) VALUES(?,?,?,?,?,${p ? '?,?,' : ''}?,?,?)`,
      [name, pay, bonus, active ? 1 : 0, sort, ...(p ? [startDate, endDate] : []), actor.id, at, at]));
    return { id: String(r.insertId) };
  }
  if (!/^[1-9]\d{0,9}$/.test(String(body.id))) fail('STORED_VALUE_PLAN_NOT_FOUND', '找不到儲值方案', 404);
  const [[row]] = await c.query('SELECT CAST(version AS CHAR) AS version FROM stored_value_plans WHERE id=? FOR UPDATE', [String(body.id)]);
  if (!row) fail('STORED_VALUE_PLAN_NOT_FOUND', '找不到儲值方案', 404);
  if (String(body.expectedVersion) !== row.version) fail('STORED_VALUE_PLAN_CONFLICT', '方案已被修改，請重新整理', 409);
  await write(true, (p) => c.query(`UPDATE stored_value_plans SET name=?,pay_amount=?,bonus_amount=?,is_active=?,sort_order=?,${p ? 'start_date=?,end_date=?,' : ''}updated_by=?,updated_at=?,version=version+1 WHERE id=?`,
    [name, pay, bonus, active ? 1 : 0, sort, ...(p ? [startDate, endDate] : []), actor.id, at, String(body.id)]));
  return { id: String(body.id) };
}

// ---------- 餘額 ----------
async function balance(c, userId, { lock = false } = {}) {
  const [[a]] = await c.query(`SELECT principal,bonus FROM stored_value_accounts WHERE user_id=?${lock ? ' FOR UPDATE' : ''}`, [userId]);
  const principal = whole(a?.principal), bonus = whole(a?.bonus);
  return { principal, bonus, total: principal + bonus };
}
/** Changes a member's balance by (dp, db) and writes the entry. The account row is locked here. */
async function move(c, userId, dp, db, { kind, orderId = null, topupId = null, refundId = null, note = null, actorId = null, now = new Date() }) {
  const at = P.sqlDate(now);
  await c.query('INSERT INTO stored_value_accounts(user_id,principal,bonus,updated_at) VALUES(?,0,0,?) ON DUPLICATE KEY UPDATE user_id=user_id', [userId, at]);
  const b = await balance(c, userId, { lock: true });
  const principal = b.principal + dp, bonus = b.bonus + db;
  if (principal < 0 || bonus < 0) fail('STORED_VALUE_INSUFFICIENT', '儲值金餘額不足', 409);
  await c.query('UPDATE stored_value_accounts SET principal=?,bonus=?,version=version+1,updated_at=? WHERE user_id=?', [principal, bonus, at, userId]);
  await c.query('INSERT INTO stored_value_entries(user_id,kind,principal_delta,bonus_delta,principal_after,bonus_after,order_id,topup_id,refund_id,note,actor_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    [userId, kind, dp, db, principal, bonus, orderId, topupId, refundId, note, actorId, at]);
  return { principal, bonus, total: principal + bonus };
}
/** 儲值金 notices to the member (in-app; the transaction that moved the money also records the notice). */
const notify = (c, userId, kind, eventKey, details) => require('./commerce-notifications').enqueue(c, { userId: String(userId), kind, eventKey, details });
/** How a use of `amount` splits between 本金 and 贈送金: 本金 first, 贈送金 only once 本金 is used up, so the
 *  本金 left is always what was topped up less what was used, the amount a withdrawal refunds. */
function split(principal, bonus, amount) {
  const p = Math.min(principal, Math.max(0, amount));
  return { principal: p, bonus: Math.min(bonus, Math.max(0, amount - p)) };
}

// ---------- 訂單使用 ----------
/** orderId → { principal, bonus, used } for orders that took from the balance (still taken). Empty before 091. */
async function usesFor(c, orderIds) {
  const ids = [...new Set(orderIds.map(String))].filter((x) => /^[1-9]\d{0,9}$/.test(x));
  const out = new Map();
  if (!ids.length) return out;
  try {
    const [rows] = await c.query(`SELECT CAST(order_id AS CHAR) AS order_id,principal,bonus FROM stored_value_order_uses WHERE status='used' AND order_id IN (${ids.map(() => '?').join(',')})`, ids);
    for (const r of rows) out.set(r.order_id, { principal: whole(r.principal), bonus: whole(r.bonus), used: whole(r.principal) + whole(r.bonus) });
  } catch (e) { if (!missing(e)) throw e; }
  return out;
}
async function usedOn(c, orderId) { return (await usesFor(c, [orderId])).get(String(orderId))?.used || 0; }
/** What is still to be paid for an order (whole NT$): its total less what the balance paid. */
async function dueOf(c, order) { return Math.max(0, Math.round(Number(order.total_amount)) - await usedOn(c, order.id)); }

/**
 * Pays an unpaid treatment order with the balance: all of it if the balance covers it (the order becomes 已付款), or as
 * much as there is (the rest is paid the usual way). Only once per order, not in a 合併付款 group, not while a transfer
 * is reported or an online payment is open. The order is locked here.
 */
async function useForOrder(c, actor, orderId, now = new Date()) {
  await need(c);
  if (actor?.role !== 'member') fail('STORED_VALUE_MEMBER_ONLY', '儲值金限會員使用', 403);
  const { order, terms } = await S.locked(c, orderId, actor);
  if (terms.kind !== 'service') fail('STORED_VALUE_SERVICE_ONLY', '儲值金只能支付療程費用', 409);
  if (order.payment_status !== '未付款' || order.order_status !== '待付款' || terms.reported_at) fail('STORED_VALUE_NOT_ALLOWED', '這筆訂單目前不能使用儲值金', 409);
  if (now >= new Date(P.fromSql(terms.payment_due_at))) fail('PAYMENT_DEADLINE_PASSED', '付款期限已過', 409);
  const [[use]] = await c.query('SELECT status FROM stored_value_order_uses WHERE order_id=? FOR UPDATE', [order.id]);
  if (use) fail('STORED_VALUE_ALREADY_USED', '這筆訂單已使用過儲值金', 409);
  const group = (await require('./payment-groups').forOrders(c, [String(order.id)])).get(String(order.id));
  if (group) fail('STORED_VALUE_NOT_ALLOWED', '合併付款的訂單不能使用儲值金', 409);
  if (await require('./ecpay-payments').latestOpen(c, order.id).catch((e) => { if (missing(e)) return null; throw e; })) fail('STORED_VALUE_NOT_ALLOWED', '這筆訂單已開始線上付款，不能再使用儲值金', 409);
  const total = Math.round(Number(order.total_amount));
  const b = await balance(c, order.user_id, { lock: true });
  const amount = Math.min(b.total, total);
  if (amount <= 0) fail('STORED_VALUE_EMPTY', '儲值金餘額不足', 409);
  const part = split(b.principal, b.bonus, amount);
  const at = P.sqlDate(now);
  await c.query("INSERT INTO stored_value_order_uses(order_id,user_id,principal,bonus,status,created_at,updated_at) VALUES(?,?,?,?,'used',?,?)", [order.id, order.user_id, part.principal, part.bonus, at, at]);
  const after = await move(c, order.user_id, -part.principal, -part.bonus, { kind: 'spend', orderId: order.id, actorId: actor.id, now });
  const paid = amount === total;
  if (paid) await require('./commerce-orders').markPaid(c, order, terms, now);
  return { orderId: String(order.id), used: amount, principal: part.principal, bonus: part.bonus, due: total - amount, paid, balance: after.total };
}
/** An unpaid order with a use was cancelled (by the member, the 後台 or the deadline): the amount goes back. */
async function returnForCancelled(c, orderId, now = new Date()) {
  let use;
  try { [[use]] = await c.query("SELECT user_id,principal,bonus FROM stored_value_order_uses WHERE order_id=? AND status='used' FOR UPDATE", [orderId]); }
  catch (e) { if (missing(e)) return null; throw e; }
  if (!use) return null;
  await c.query("UPDATE stored_value_order_uses SET status='returned',updated_at=? WHERE order_id=?", [P.sqlDate(now), orderId]);
  await move(c, use.user_id, whole(use.principal), whole(use.bonus), { kind: 'spend_return', orderId, now });
  return { returned: whole(use.principal) + whole(use.bonus) };
}
/**
 * A refund of `amount` (whole NT$) on an order that took from the balance, `before` already refunded, `paid` = what the
 * order's goods cost: the balance gets back its share (本金 and 贈送金 each in proportion), the rest is refunded as usual.
 */
function refundShare(use, { paid, before, amount }) {
  if (!use || !(paid > 0)) return { principal: 0, bonus: 0, wallet: 0, cash: amount };
  const at = (r, part) => Math.floor(Math.min(r, paid) * part / paid);
  const principal = at(before + amount, use.principal) - at(before, use.principal), bonus = at(before + amount, use.bonus) - at(before, use.bonus);
  return { principal, bonus, wallet: principal + bonus, cash: amount - principal - bonus };
}
async function shareOf(c, orderId, terms, amount) {
  const use = (await usesFor(c, [orderId])).get(String(orderId));
  return refundShare(use, { paid: Math.round(Number(terms.goods_paid)), before: Math.round(Number(terms.refunded_goods)), amount: Math.round(Number(amount)) });
}
/** decideRefund (approved): put the balance's share of this refund back (once per refund). */
async function applyRefund(c, { order, terms, refundId, amount, actor, now = new Date() }) {
  if (!(await ready(c))) return { wallet: 0, cash: Math.round(Number(amount)) };
  const share = await shareOf(c, order.id, terms, amount);
  if (share.wallet > 0) await move(c, order.user_id, share.principal, share.bonus, { kind: 'refund_return', orderId: order.id, refundId, actorId: actor?.id || null, now });
  return share;
}

// ---------- 後台 ----------
/** 門市儲值: money paid in the shop (cash or transfer), a plan or a custom amount; credited at once. */
async function shopTopup(c, actor, userId, body, now = new Date()) {
  admin(actor); await need(c);
  const [[u]] = await c.query("SELECT id FROM users WHERE id=? AND role='member'", [String(userId)]);
  if (!u) fail('MEMBER_NOT_FOUND', '找不到會員', 404);
  let pay, bonus, plan = null;
  if (body?.planId != null) {
    const [[r]] = await c.query('SELECT id,name,pay_amount,bonus_amount FROM stored_value_plans WHERE id=?', [String(body.planId)]);
    if (!r) fail('STORED_VALUE_PLAN_NOT_FOUND', '找不到儲值方案', 404);
    plan = r; pay = whole(r.pay_amount); bonus = whole(r.bonus_amount);
  } else {
    pay = amountOf(body?.payAmount, { min: 1 }); bonus = amountOf(body?.bonusAmount ?? 0);
    if (pay === null) fail('STORED_VALUE_AMOUNT_INVALID', '儲值金額須為 1 至 200,000 的整數');
    if (bonus === null || bonus > pay) fail('STORED_VALUE_AMOUNT_INVALID', '贈送金額須為整數，且不可超過儲值金額');
  }
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 100) : '';
  const at = P.sqlDate(now);
  const [r] = await c.query("INSERT INTO stored_value_topups(user_id,plan_id,plan_name,pay_amount,bonus_amount,method,status,note,paid_at,created_by,created_at) VALUES(?,?,?,?,?,'shop','paid',?,?,?,?)",
    [u.id, plan?.id || null, plan?.name || null, pay, bonus, note || null, at, actor.id, at]);
  const after = await move(c, u.id, pay, bonus, { kind: 'topup', topupId: r.insertId, note: note || null, actorId: actor.id, now });
  await notify(c, u.id, 'stored_value_added', `sv_topup:${r.insertId}`, { amount: pay + bonus, bonus, balance: after.total });
  await S.audit(c, actor, null, 'stored_value_shop_topup', { userId: String(u.id), pay, bonus, topupId: String(r.insertId) });
  return { topupId: String(r.insertId), balance: after };
}
/** 退還儲值金: the 後台 refunds the 本金 left (by hand, outside the site); 贈送金 is forfeited. Both go to 0. */
async function withdraw(c, actor, userId, body, now = new Date()) {
  admin(actor); await need(c);
  const note = typeof body?.note === 'string' ? body.note.trim() : '';
  if (!note || note.length > 100) fail('STORED_VALUE_NOTE_REQUIRED', '請填寫退款方式（100 字以內），例如「已轉帳退還」');
  const b = await balance(c, String(userId), { lock: true });
  if (b.total <= 0) fail('STORED_VALUE_EMPTY', '這位會員沒有儲值金餘額', 409);
  if (Number(body.expectedPrincipal) !== b.principal || Number(body.expectedBonus) !== b.bonus) fail('STORED_VALUE_CHANGED', '餘額已變動，請重新整理後再確認', 409);
  await move(c, String(userId), -b.principal, -b.bonus, { kind: 'withdraw', note, actorId: actor.id, now });
  await notify(c, userId, 'stored_value_withdrawn', `sv_withdraw:${userId}:${now.getTime()}`, { principal: b.principal, bonus: b.bonus });
  await S.audit(c, actor, null, 'stored_value_withdraw', { userId: String(userId), principal: b.principal, bonus: b.bonus });
  return { refundedPrincipal: b.principal, forfeitedBonus: b.bonus };
}
const ENTRY_COLUMNS = () => `CAST(e.id AS CHAR) AS id,e.kind,e.principal_delta,e.bonus_delta,e.principal_after,e.bonus_after,CAST(e.order_id AS CHAR) AS order_id,o.order_no,e.note${S.dateColumns('e', ['created_at'])}`;
const entryView = (r) => ({ id: r.id, kind: r.kind, principal: whole(r.principal_delta), bonus: whole(r.bonus_delta), amount: whole(r.principal_delta) + whole(r.bonus_delta),
  balance: whole(r.principal_after) + whole(r.bonus_after), orderId: r.order_id || null, orderNo: r.order_no || null, note: r.note || null, createdAt: P.fromSql(r.created_at) });
const TOPUP_COLUMNS = () => `CAST(t.id AS CHAR) AS id,t.plan_name,t.pay_amount,t.bonus_amount,t.method,t.status,t.bank_code,t.v_account,t.payment_no,t.card_last4,t.note,t.merchant_trade_no${S.dateColumns('t', ['expire_at', 'paid_at', 'created_at', 'queried_at'])}`;
const topupView = (r, { now = new Date() } = {}) => ({ id: r.id, planName: r.plan_name || null, payAmount: whole(r.pay_amount), bonusAmount: whole(r.bonus_amount), method: r.method, status: r.status,
  bankCode: r.bank_code || null, vAccount: r.v_account || null, paymentNo: r.payment_no || null, cardLast4: r.card_last4 || null, note: r.note || null,
  expireAt: r.expire_at ? P.fromSql(r.expire_at) : null, paidAt: r.paid_at ? P.fromSql(r.paid_at) : null, createdAt: P.fromSql(r.created_at),
  expired: r.status === 'awaiting_payment' && !!r.expire_at && new Date(P.fromSql(r.expire_at)) <= now });
async function history(c, userId, { now = new Date() } = {}) {
  const [entries] = await c.query(`SELECT ${ENTRY_COLUMNS()} FROM stored_value_entries e LEFT JOIN orders o ON o.id=e.order_id WHERE e.user_id=? ORDER BY e.id DESC LIMIT 50`, [String(userId)]);
  const [topups] = await c.query(`SELECT ${TOPUP_COLUMNS()} FROM stored_value_topups t WHERE t.user_id=? AND t.status IN ('awaiting_payment','paid') ORDER BY t.id DESC LIMIT 20`, [String(userId)]);
  return { entries: entries.map(entryView), topups: topups.map((t) => topupView(t, { now })) };
}
/** 會員中心: balance, plans, history. */
async function memberView(c, actor, { now = new Date() } = {}) {
  if (!(await ready(c))) return { available: false };
  return { available: true, ...(await balance(c, String(actor.id))), plans: await plans(c, { now }), ...(await history(c, actor.id, { now })) };
}
/** 後台: members with a balance (or matching q: 會員編號 / 姓名 / Email / 手機), largest first. */
async function accounts(c, { q = '' } = {}) {
  if (!(await ready(c))) return { available: false, items: [] };
  const text = String(q || '').trim().slice(0, 60);
  const where = text ? 'u.role=\'member\' AND (u.member_no=? OR u.name LIKE ? OR u.email LIKE ? OR u.phone=?)' : 'a.principal+a.bonus>0';
  const args = text ? [text.toUpperCase(), '%' + text + '%', '%' + text + '%', text] : [];
  const [rows] = await c.query(`SELECT CAST(u.id AS CHAR) AS id,u.member_no,u.name,COALESCE(a.principal,0) AS principal,COALESCE(a.bonus,0) AS bonus${S.dateColumns('a', ['updated_at'])}
    FROM users u ${text ? 'LEFT ' : ''}JOIN stored_value_accounts a ON a.user_id=u.id WHERE ${where} ORDER BY COALESCE(a.principal+a.bonus,0) DESC,u.id DESC LIMIT 100`, args);
  const [[sum]] = await c.query('SELECT COALESCE(SUM(principal),0) AS principal,COALESCE(SUM(bonus),0) AS bonus,COUNT(*) AS members FROM stored_value_accounts WHERE principal+bonus>0');
  return { available: true, totals: { principal: whole(sum.principal), bonus: whole(sum.bonus), members: whole(sum.members) },
    items: rows.map((r) => ({ userId: r.id, memberNo: r.member_no || null, name: r.name || '', principal: whole(r.principal), bonus: whole(r.bonus), total: whole(r.principal) + whole(r.bonus), updatedAt: r.updated_at ? P.fromSql(r.updated_at) : null })) };
}
async function accountDetail(c, userId, { now = new Date() } = {}) {
  await need(c);
  const [[u]] = await c.query("SELECT CAST(id AS CHAR) AS id,member_no,name FROM users WHERE id=? AND role='member'", [String(userId)]);
  if (!u) fail('MEMBER_NOT_FOUND', '找不到會員', 404);
  return { userId: u.id, memberNo: u.member_no || null, name: u.name || '', ...(await balance(c, u.id)), ...(await history(c, u.id, { now })) };
}

// ---------- 綠界線上儲值 ----------
// MerchantTradeNo: T + top-up id + seconds (base 36) + 3 hex digits (orders use P…), so a notice finds its table.
const tradeNo = (id, now) => `T${id}${Math.floor(now / 1000).toString(36)}${crypto.randomBytes(2).toString('hex').slice(0, 3)}`.toUpperCase().slice(0, 20);
async function startTopup(c, actor, body, { cfg, now = new Date() } = {}) {
  await need(c);
  if (actor?.role !== 'member') fail('STORED_VALUE_MEMBER_ONLY', '儲值金限會員使用', 403);
  const E = require('./ecpay-payments');
  if (!cfg?.enabled) fail('ECPAY_PAYMENT_DISABLED', '線上付款目前無法使用，請洽門市儲值', 503);
  const method = body?.method;
  if (!cfg.methods.includes(method)) fail('ECPAY_METHOD_INVALID', '請選擇付款方式');
  if (!(await require('./payment-settings').read(c)).enabled[method]) fail('ECPAY_METHOD_INVALID', '此付款方式目前未開放，請選擇其他付款方式', 409);
  if (!/^[1-9]\d{0,9}$/.test(String(body?.planId ?? ''))) fail('STORED_VALUE_PLAN_NOT_FOUND', '請選擇儲值方案', 400);
  const today = taipeiToday(now);
  let plan;
  try { [[plan]] = await c.query(`SELECT id,name,pay_amount,bonus_amount FROM stored_value_plans WHERE id=? AND is_active=1 AND ${ON_SALE}`, [String(body.planId), today, today]); }
  catch (e) { if (!periodMissing(e)) throw e; [[plan]] = await c.query('SELECT id,name,pay_amount,bonus_amount FROM stored_value_plans WHERE id=? AND is_active=1', [String(body.planId)]); }
  if (!plan) fail('STORED_VALUE_PLAN_NOT_FOUND', '這個儲值方案已停止，請重新選擇', 409);
  await c.query('SELECT id FROM users WHERE id=? FOR UPDATE', [actor.id]);
  const [[open]] = await c.query("SELECT method FROM stored_value_topups WHERE user_id=? AND status='awaiting_payment' AND expire_at>? LIMIT 1", [actor.id, P.sqlDate(now)]);
  if (open) fail('ECPAY_NUMBER_PENDING', `您有一筆儲值尚未繳費（${E.METHOD_NAME[open.method] || '線上付款'}），請先完成繳費，或等繳費期限過後再儲值`, 409);
  const at = P.sqlDate(now);
  const [r] = await c.query("INSERT INTO stored_value_topups(user_id,plan_id,plan_name,pay_amount,bonus_amount,method,status,created_at) VALUES(?,?,?,?,?,?,'started',?)",
    [actor.id, plan.id, plan.name, whole(plan.pay_amount), whole(plan.bonus_amount), method, at]);
  const no = tradeNo(r.insertId, now.getTime());
  await c.query('UPDATE stored_value_topups SET merchant_trade_no=? WHERE id=?', [no, r.insertId]);
  const { taipeiStamp } = require('./ecpay-logistics');
  const params = {
    MerchantID: cfg.merchantId, MerchantTradeNo: no, MerchantTradeDate: taipeiStamp(now), PaymentType: 'aio', TotalAmount: String(whole(plan.pay_amount)),
    TradeDesc: '儲值金', ItemName: `儲值金 ${plan.name}`.replace(/[#&<>"'\\]/g, ' ').slice(0, 200), ReturnURL: cfg.apiBase + '/api/payments/ecpay/notify', ChoosePayment: method, EncryptType: '1',
    ClientBackURL: cfg.site + '/member/stored-value',
  };
  if (method === 'Credit') Object.assign(params, { OrderResultURL: cfg.apiBase + '/api/payments/ecpay/result', NeedExtraPaidInfo: 'Y' });
  else Object.assign(params, { PaymentInfoURL: cfg.apiBase + '/api/payments/ecpay/info', ClientRedirectURL: cfg.apiBase + '/api/payments/ecpay/result', ...(method === 'ATM' ? { ExpireDate: '3' } : { StoreExpireDate: '4320' }) });
  return { action: cfg.host + '/Cashier/AioCheckOut/V5', fields: E.signed(cfg, params), topupId: String(r.insertId) };
}
/**
 * A verified 綠界 message (or query answer) for a top-up (MerchantTradeNo T…), from ecpay-payments.apply. Paid with the
 * exact amount: credited once (本金 + the plan's 贈送金). Returns what apply returns ({ known, status, returnTo, … }).
 */
async function applyTopup(c, cfg, fields, source, { now = new Date() } = {}) {
  const E = require('./ecpay-payments'), { utcFromTaipei } = require('./ecpay-logistics');
  let row;
  try { [[row]] = await c.query(`SELECT ${TOPUP_COLUMNS()},t.user_id,t.simulated FROM stored_value_topups t WHERE merchant_trade_no=? FOR UPDATE`, [String(fields.MerchantTradeNo)]); }
  catch (e) { if (missing(e)) return { known: false }; throw e; }
  if (!row) return { known: false };
  const result = { known: true, topup: true, topupId: row.id, returnTo: '/member/stored-value', status: row.status, mall: false };
  const code = Number(fields.RtnCode), msg = typeof fields.RtnMsg === 'string' ? fields.RtnMsg.slice(0, 200) : null;
  const tradeNoValue = /^[A-Za-z0-9]{1,20}$/.test(fields.TradeNo || '') ? fields.TradeNo : null;
  const paymentType = /^[A-Za-z0-9_]{1,50}$/.test(fields.PaymentType || '') ? fields.PaymentType : null;
  if (source === 'query') await c.query('UPDATE stored_value_topups SET queried_at=? WHERE id=?', [P.sqlDate(now), row.id]);
  if (row.status === 'paid') return { ...result, reason: 'already_recorded' };
  if (code === E.PAID) {
    if (Number(fields.TradeAmt) !== whole(row.pay_amount)) { console.error({ event: 'stored_value_amount_mismatch', topupId: row.id }); return { ...result, reason: 'amount_mismatch' }; }
    const simulated = String(fields.SimulatePaid || '0') === '1';
    if (simulated && cfg.mode !== 'stage') return { ...result, reason: 'simulated_ignored' };
    const paidAt = utcFromTaipei(fields.PaymentDate) || P.sqlDate(now);
    const card = /^\d{4}$/.test(fields.card4no || '') ? fields.card4no : null;
    await c.query("UPDATE stored_value_topups SET status='paid',paid_at=?,trade_no=COALESCE(?,trade_no),payment_type=COALESCE(?,payment_type),card_last4=COALESCE(?,card_last4),simulated=?,rtn_code=?,rtn_msg=?,version=version+1 WHERE id=?",
      [paidAt, tradeNoValue, paymentType, card, simulated ? 1 : 0, code, msg, row.id]);
    const after = await move(c, row.user_id, whole(row.pay_amount), whole(row.bonus_amount), { kind: 'topup', topupId: row.id, now });
    await notify(c, row.user_id, 'stored_value_added', `sv_topup:${row.id}`, { amount: whole(row.pay_amount) + whole(row.bonus_amount), bonus: whole(row.bonus_amount), balance: after.total });
    return { ...result, status: 'paid', applied: true };
  }
  if ((code === E.ATM_ISSUED && row.method === 'ATM') || (code === E.CVS_ISSUED && row.method === 'CVS')) {
    if (Number(fields.TradeAmt) !== whole(row.pay_amount)) return { ...result, reason: 'amount_mismatch' };
    const expire = E.expiryOf(row.method, fields.ExpireDate);
    const bank = /^\d{3}$/.test(fields.BankCode || '') ? fields.BankCode : null, account = /^\d{6,16}$/.test(fields.vAccount || '') ? fields.vAccount : null;
    const paymentNo = /^[A-Za-z0-9]{6,14}$/.test(fields.PaymentNo || '') ? fields.PaymentNo : null;
    if (row.method === 'ATM' ? !(bank && account) : !paymentNo) return { ...result, reason: 'incomplete' };
    await c.query("UPDATE stored_value_topups SET status='awaiting_payment',trade_no=COALESCE(?,trade_no),payment_type=COALESCE(?,payment_type),bank_code=?,v_account=?,payment_no=?,expire_at=?,rtn_code=?,rtn_msg=?,version=version+1 WHERE id=?",
      [tradeNoValue, paymentType, bank, account, paymentNo, expire, code, msg, row.id]);
    return { ...result, status: 'awaiting_payment' };
  }
  // 10200095 (query): the buyer left the card page; after 20 minutes the card top-up is given up.
  if (source === 'query' && code === 10200095 && row.status === 'started' && row.method === 'Credit' && new Date(P.fromSql(row.created_at)) < new Date(now.getTime() - 20 * 60e3)) {
    await c.query("UPDATE stored_value_topups SET status='failed',rtn_code=?,rtn_msg=?,version=version+1 WHERE id=? AND status='started'", [code, msg, row.id]);
    return { ...result, status: 'failed' };
  }
  if (code === 10300066 || source === 'query') return result;
  if (row.status === 'started' || source === 'info') {
    await c.query("UPDATE stored_value_topups SET status='failed',trade_no=COALESCE(?,trade_no),rtn_code=?,rtn_msg=?,version=version+1 WHERE id=? AND status<>'paid'", [tradeNoValue, Number.isInteger(code) ? code : null, msg, row.id]);
    return { ...result, status: 'failed' };
  }
  return result;
}
/** The member came back (or opened 我的儲值金): ask 綠界 about their newest open top-up, at most once a minute. */
async function refreshOpen(pool, cfg, actor, { fetchImpl, now = () => new Date() } = {}) {
  const at = now();
  const row = await S.transaction(pool, async (c) => {
    if (!(await ready(c))) return null;
    const [[r]] = await c.query(`SELECT merchant_trade_no,status${S.dateColumns('t', ['queried_at'])} FROM stored_value_topups t WHERE user_id=? AND status IN ('started','awaiting_payment') AND method<>'shop' AND created_at>? ORDER BY id DESC LIMIT 1`,
      [actor.id, P.sqlDate(new Date(at.getTime() - 4 * 86400e3))]);
    return r || null;
  });
  if (!row) return { checked: false };
  if (row.queried_at && at - new Date(P.fromSql(row.queried_at)) < 60e3) return { checked: false, status: row.status };
  const result = await require('./ecpay-payments').refresh(pool, cfg, row.merchant_trade_no, { fetchImpl, now: () => at });
  return { checked: true, status: result.status };
}
/** Worker: top-ups whose result may have been missed (as the order sweep), at most `limit` per run. */
async function sweep(pool, cfg, { fetchImpl, now = () => new Date(), limit = 3 } = {}) {
  if (!cfg?.enabled) return { status: 'disabled' };
  const at = now(), ago = (ms) => P.sqlDate(new Date(at.getTime() - ms));
  let rows;
  try {
    rows = await S.transaction(pool, async (c) => (await c.query(`SELECT merchant_trade_no FROM stored_value_topups WHERE method<>'shop' AND
      ((status='started' AND method='Credit' AND created_at BETWEEN ? AND ?) OR (status='awaiting_payment' AND expire_at BETWEEN ? AND ?))
      AND (queried_at IS NULL OR queried_at<?) ORDER BY id LIMIT ?`, [ago(3 * 3600e3), ago(10 * 60e3), ago(86400e3), P.sqlDate(new Date(at.getTime() + 3600e3)), ago(10 * 60e3), limit]))[0]);
  } catch (e) { if (missing(e)) return { status: 'schema_missing' }; throw e; }
  const out = { checked: 0, paid: 0, errors: 0 };
  for (const r of rows) {
    try { const res = await require('./ecpay-payments').refresh(pool, cfg, r.merchant_trade_no, { fetchImpl, now: () => at }); out.checked++; if (res.status === 'paid') out.paid++; }
    catch (e) { out.errors++; if (e.code === 'ECPAY_RATE_LIMITED') break; }
  }
  return out;
}

module.exports = { ready, plans, publicPlans, savePlan, balance, split, usesFor, usedOn, dueOf, useForOrder, returnForCancelled, refundShare, shareOf, applyRefund,
  shopTopup, withdraw, memberView, accounts, accountDetail, startTopup, applyTopup, refreshOpen, sweep, tradeNo };
