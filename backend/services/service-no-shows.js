'use strict';
/**
 * 療程未到 (schema 093): the 後台 marks a booked session 未到 once its time has started, and chooses each time whether
 * the session is deducted (扣堂):
 * - deducted: the session is used up exactly as if it had been completed (logged in service_session_logs; the last or
 *   only session completes the order, as 療程已完成 does);
 * - not deducted: the appointment is cancelled (no 預約已取消 notice) and the member can book that session again.
 * Either way a service_no_shows row is kept. The member sees their own records in 我的療程; the per-member count is
 * shown in the 後台 only. Before 093 marking is refused and every read is empty.
 */
const P = require('./commerce-policy');
const S = require('./commerce-store');

// Before 093 the site account has no grant on the table, and MySQL then answers 'access denied' instead of 'no such table'.
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR' || e.code === 'ER_TABLEACCESS_DENIED_ERROR');
const ID = /^[1-9][0-9]{0,19}$/;

async function ready(c) {
  try { await c.query('SELECT id FROM service_no_shows LIMIT 0'); }
  catch (e) { if (missing(e)) P.fail('SERVICE_NO_SHOWS_NOT_READY', '資料庫尚未套用療程未到紀錄（093），請先完成升級', 409); throw e; }
}

/**
 * A condition that leaves the sessions used up by a 未到 out of a query on service_session_logs (alias l): the member was
 * not there, so nothing about that session is asked (療程問卷). Empty before 093.
 */
async function attendedOnly(c) {
  try { await c.query('SELECT id FROM service_no_shows LIMIT 0'); }
  catch (e) { if (missing(e)) return ''; throw e; }
  return 'AND NOT EXISTS(SELECT 1 FROM service_no_shows ns WHERE ns.order_id=l.order_id AND ns.deducted=1 AND ns.session_no=l.session_no)';
}

/** 後台 › 預約管理: marks the order's booked session 未到. body: {deduct: boolean}. */
async function mark(c, actor, orderId, body = {}, now = new Date()) {
  if (actor.role !== 'admin') P.fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  if (typeof body.deduct !== 'boolean') P.fail('NO_SHOW_DEDUCT_REQUIRED', '請選擇是否扣掉這一堂');
  const id = String(orderId);
  if (!ID.test(id)) P.fail('ORDER_NOT_FOUND', '訂單不存在', 404);
  await ready(c);
  const { order, terms } = await S.locked(c, id, actor);
  if (terms.kind !== 'service' || order.payment_status !== '已付款' || order.order_status !== '已成立' || terms.refund_state === 'full'
    || await require('./commerce-points').openRefunds(c, id)) P.fail('NO_SHOW_NOT_ALLOWED', '收款前、退款中或非待履約療程不能標示未到', 409);
  const [[a]] = await c.query('SELECT CAST(a.version AS CHAR) AS version,a.status,a.slot_id' + S.dateColumns('a', ['starts_at', 'ends_at']) + ' FROM service_appointments a WHERE order_id=? FOR UPDATE', [id]);
  if (!a || a.status !== 'scheduled') P.fail('APPOINTMENT_NOT_SCHEDULED', '這筆療程目前沒有預約，不能標示未到', 409);
  if (now < new Date(P.fromSql(a.starts_at))) P.fail('NO_SHOW_TOO_EARLY', '預約時間開始後才能標示未到', 409);
  const startsAt = P.sqlDate(P.fromSql(a.starts_at)), endsAt = P.sqlDate(P.fromSql(a.ends_at));
  let sessionNo = null, completed = false, sessionsTotal = null;
  if (body.deduct) {
    const r = await require('./commerce-orders').complete(c, actor, id, now, { service: true, noShow: true });
    sessionNo = Number(r.sessionCompleted || 1);
    completed = r.completed === true;
    sessionsTotal = r.sessionsTotal ?? null;
  } else {
    await require('./commerce-services').appointment(c, actor, id, { cancel: true, expectedVersion: a.version }, now, { noShow: true });
  }
  await c.query('INSERT INTO service_no_shows(order_id,user_id,starts_at,ends_at,slot_id,deducted,session_no,recorded_at,recorded_by) VALUES(?,?,?,?,?,?,?,?,?)',
    [id, order.user_id, startsAt, endsAt, a.slot_id || null, body.deduct ? 1 : 0, sessionNo, P.sqlDate(now), actor.id]);
  await S.audit(c, actor, id, 'mark_no_show', { deducted: body.deduct, sessionNo });
  return { orderId: id, noShow: true, deducted: body.deduct, sessionNo, completed, sessionsTotal };
}

/** The 未到 records of these orders, oldest first: Map orderId → [{startsAt, endsAt, deducted, sessionNo}]. */
async function forOrders(c, orderIds) {
  const out = new Map();
  const ids = [...new Set(orderIds.map(String))].filter((x) => ID.test(x));
  if (!ids.length) return out;
  let rows;
  try {
    [rows] = await c.query('SELECT CAST(n.order_id AS CHAR) AS orderId,n.deducted,n.session_no' + S.dateColumns('n', ['starts_at', 'ends_at']) + ' FROM service_no_shows n WHERE n.order_id IN (?) ORDER BY n.id', [ids]);
  } catch (e) { if (missing(e)) return out; throw e; }
  for (const r of rows) {
    if (!out.has(r.orderId)) out.set(r.orderId, []);
    out.get(r.orderId).push({ startsAt: r.starts_at, endsAt: r.ends_at, deducted: Number(r.deducted) === 1, sessionNo: r.session_no == null ? null : Number(r.session_no) });
  }
  return out;
}

/** 後台 › 會員管理 › 查看: how many times the member did not come (null before 093). */
async function memberSummary(c, userId) {
  const id = String(userId);
  if (!ID.test(id)) P.fail('MEMBER_NOT_FOUND', '會員不存在', 404);
  try {
    const [[r]] = await c.query("SELECT COUNT(*) AS total,COALESCE(SUM(deducted),0) AS deducted,DATE_FORMAT(MAX(starts_at),'%Y-%m-%dT%H:%i:%s.%fZ') AS last_at FROM service_no_shows WHERE user_id=?", [id]);
    return { total: Number(r?.total || 0), deducted: Number(r?.deducted || 0), lastAt: Number(r?.total || 0) ? r.last_at : null };
  } catch (e) { if (missing(e)) return null; throw e; }
}

module.exports = { mark, attendedOnly, forOrders, memberSummary };
