'use strict';
// 會員線上改期 / 取消預約 (schema 090). Until member_change_hours before a confirmed appointment the member may cancel
// it (the session goes back to 可預約) or ask to move it (a 改期申請 the 後台 confirms; the appointment stays until then).
// 0 hours, or before 090: only the 後台 changes appointments.
const P = require('./commerce-policy');

const MAX_HOURS = 168;
const HOUR = 3600000;

/** { available, hours, version }: hours 0 = members cannot change appointments online. */
async function settings(c) {
  try {
    const [[r]] = await c.query('SELECT member_change_hours AS hours,CAST(version AS CHAR) AS version FROM service_booking_settings WHERE id=1');
    return r ? { available: true, hours: Number(r.hours), version: r.version } : { available: false, hours: 0, version: null };
  } catch (e) {
    if (e && e.code === 'ER_NO_SUCH_TABLE') return { available: false, hours: 0, version: null };
    throw e;
  }
}

/** 後台 › 療程預約: change the hours (0–168). */
async function saveSettings(c, actor, body = {}, now = new Date()) {
  if (actor.role !== 'admin') P.fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  const current = await settings(c);
  if (!current.available) P.fail('BOOKING_SETTINGS_SCHEMA_MISSING', '資料庫尚未套用 090（會員線上改期與取消）', 503);
  const hours = body.hours;
  if (!Number.isInteger(hours) || hours < 0 || hours > MAX_HOURS) P.fail('BOOKING_CHANGE_HOURS_INVALID', '請輸入 0 到 168 之間的整數小時');
  if (String(body.expectedVersion) !== current.version) P.fail('BOOKING_SETTINGS_CONFLICT', '設定已被變更，請重新載入', 409);
  await c.query('UPDATE service_booking_settings SET member_change_hours=?,version=version+1,updated_by=?,updated_at=? WHERE id=1', [hours, actor.id, P.sqlDate(now)]);
  return settings(c);
}

/** Whether a confirmed appointment starting at startsAt may still be changed by the member. */
function open(hours, startsAt, now) {
  const t = startsAt instanceof Date ? startsAt.getTime() : Date.parse(startsAt);
  return hours > 0 && Number.isFinite(t) && t - now.getTime() >= hours * HOUR;
}
function assertOpen(hours, startsAt, now) {
  if (!hours) P.fail('APPOINTMENT_CHANGE_CLOSED', '線上改期與取消未開放，請聯絡我們協助', 409);
  if (!open(hours, startsAt, now)) P.fail('APPOINTMENT_CHANGE_CLOSED', `距離預約時間不到 ${hours} 小時，請聯絡我們協助改期或取消`, 409);
}

/** 會員取消已確認的預約: the appointment is cancelled, the session can be booked again, a 改期申請 waiting for it is withdrawn. */
async function memberCancel(c, actor, orderId, body = {}, now = new Date(), { clock = () => now } = {}) {
  if (actor.role !== 'member') P.fail('MEMBER_REQUIRED', '需要會員權限', 403);
  const S = require('./commerce-store');
  const { order } = await S.locked(c, orderId, actor);
  if (String(order.user_id) !== String(actor.id)) P.fail('ORDER_NOT_FOUND', '找不到訂單', 404);
  const [[a]] = await c.query("SELECT CAST(id AS CHAR) AS id,CAST(version AS CHAR) AS version,status,DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS starts_at FROM service_appointments WHERE order_id=? FOR UPDATE", [orderId]);
  if (!a || a.status !== 'scheduled') P.fail('APPOINTMENT_NOT_SCHEDULED', '沒有可取消的預約', 409);
  if (String(body.expectedVersion) !== a.version) P.fail('APPOINTMENT_VERSION_CONFLICT', '預約資料已變更，請重新載入', 409);
  const { hours } = await settings(c);
  assertOpen(hours, P.fromSql(a.starts_at), P.utc(clock()));
  await c.query("UPDATE service_booking_requests SET version=version+1,status='cancelled',updated_at=? WHERE order_id=? AND status='pending'", [P.sqlDate(P.utc(clock())), orderId]);
  const result = await require('./commerce-services').appointment(c, actor, String(orderId), { expectedVersion: a.version, cancel: true }, P.utc(clock()),
    { slotsEnabled: true, holdsEnabled: true, byMember: true, clock });
  return { ...result, startsAt: P.fromSql(a.starts_at) };
}

/** The 後台 e-mail for a member's own cancellation. */
function cancelMail({ memberNo, productName, startsAt, orderNo }) {
  const when = new Date(Date.parse(startsAt) + 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/');
  return {
    subject: '【網站通知】會員取消了療程預約',
    text: `會員：${memberNo || '－'}\n療程：${productName || '－'}\n原預約時間：${when}（台灣時間）\n訂單：${orderNo || '－'}\n\n` +
      '這個時段已釋放，會員可以重新預約。詳情請見後台「療程預約」。',
  };
}

module.exports = { settings, saveSettings, open, assertOpen, memberCancel, cancelMail, MAX_HOURS };
