'use strict';
/**
 * 療程後續關懷 (schema 088), run by the commerce worker every 10 minutes and set in 後台 › 回訪提醒:
 * - 包堂剩餘堂數提醒: a paid 包堂 with sessions left and nothing booked or requested is reminded once, package_idle_days
 *   after its last session (or its payment). Each completed session starts the wait again.
 * - 療程回訪提醒: revisit_days (set per treatment) after the last session of a finished treatment order, unless the
 *   member holds another unfinished order of that treatment or finished a later one. Only within 30 days of being due
 *   (turning it on does not remind for old orders).
 * (療程體驗問卷 and every other survey: services/surveys.js.)
 * Every notice is in-app (LINE only if COMMERCE_LINE_KINDS lists it), once per event key.
 * Before 088 is applied everything here reads as switched off.
 */
const P = require('./commerce-policy');

const DEFAULTS = Object.freeze({ packageIdleDays: 60 });
const DAY = 86400000;
const REVISIT_WINDOW_DAYS = 30, LIMIT = 100;
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const ID = /^[1-9][0-9]{0,19}$/;
const fail = (code, message, status = 400) => { const e = new Error(message); e.code = code; e.status = status; throw e; };

/** The settings row, or null before 088. */
async function settings(c) {
  try {
    const [[r]] = await c.query('SELECT package_idle_days,CAST(version AS CHAR) AS version FROM service_followup_settings WHERE id=1');
    if (!r) return { ...DEFAULTS, version: '0' };
    return { packageIdleDays: Number(r.package_idle_days), version: String(r.version) };
  } catch (e) { if (missing(e)) return null; throw e; }
}

// ---------- worker ----------

/** One run: {packageReminders, revisitReminders}. */
async function run(c, { now = new Date(), limit = LIMIT } = {}) {
  const s = await settings(c);
  const out = { packageReminders: 0, revisitReminders: 0 };
  if (!s) return out;
  const N = require('./commerce-notifications');
  const at = P.sqlDate(now);

  if (s.packageIdleDays > 0) {
    const [rows] = await c.query(`SELECT CAST(e.order_id AS CHAR) AS orderId,e.user_id AS userId,CAST(e.product_id AS CHAR) AS productId,p.name,e.sessions_total AS total,e.sessions_used AS used
FROM service_entitlements e JOIN orders o ON o.id=e.order_id JOIN commerce_order_terms t ON t.order_id=e.order_id JOIN users u ON u.id=e.user_id JOIN products p ON p.id=e.product_id
WHERE e.sessions_total>1 AND e.status='available' AND e.sessions_used<e.sessions_total AND o.payment_status='已付款' AND o.order_status='已成立'
  AND t.refund_state<>'full' AND u.role='member' AND u.status='active' AND u.is_deleted=0
  AND COALESCE((SELECT MAX(l.completed_at) FROM service_session_logs l WHERE l.order_id=e.order_id),o.paid_at)<=?
  AND NOT EXISTS(SELECT 1 FROM service_booking_requests r WHERE r.order_id=e.order_id AND r.status='pending')
  AND NOT EXISTS(SELECT 1 FROM commerce_refunds f WHERE f.order_id=e.order_id AND f.status='requested')
  AND NOT EXISTS(SELECT 1 FROM commerce_notifications n WHERE n.event_key=CONCAT('service:',e.order_id,':idle:',e.sessions_used))
ORDER BY e.order_id LIMIT ?`, [P.sqlDate(new Date(now.getTime() - s.packageIdleDays * DAY)), limit]);
    for (const r of rows) {
      const left = Number(r.total) - Number(r.used);
      await N.enqueue(c, { userId: r.userId, kind: 'package_sessions_left', eventKey: `service:${r.orderId}:idle:${Number(r.used)}`,
        details: { orderId: r.orderId, productName: r.name, sessionsLeft: left } });
      out.packageReminders++;
    }
  }

  const [revisits] = await c.query(`SELECT CAST(e.order_id AS CHAR) AS orderId,e.user_id AS userId,p.name,s.revisit_days AS days
FROM service_entitlements e JOIN service_revisit_settings s ON s.product_id=e.product_id AND s.revisit_days IS NOT NULL
  JOIN service_session_logs l ON l.order_id=e.order_id JOIN users u ON u.id=e.user_id JOIN products p ON p.id=e.product_id
WHERE e.status='completed' AND u.role='member' AND u.status='active' AND u.is_deleted=0
  AND NOT EXISTS(SELECT 1 FROM service_entitlements x JOIN orders xo ON xo.id=x.order_id WHERE x.user_id=e.user_id AND x.product_id=e.product_id AND x.order_id<>e.order_id
    AND (x.status IN ('available','booked') OR x.status='unpaid' AND xo.order_status='待付款' OR x.status='completed' AND x.order_id>e.order_id))
  AND NOT EXISTS(SELECT 1 FROM commerce_notifications n WHERE n.event_key=CONCAT('service:',e.order_id,':revisit'))
GROUP BY e.order_id,e.user_id,p.name,s.revisit_days
HAVING MAX(l.completed_at)<=? - INTERVAL s.revisit_days DAY AND MAX(l.completed_at)>? - INTERVAL (s.revisit_days+${REVISIT_WINDOW_DAYS}) DAY
ORDER BY e.order_id LIMIT ?`, [at, at, limit]);
  for (const r of revisits) {
    await N.enqueue(c, { userId: r.userId, kind: 'service_revisit', eventKey: `service:${r.orderId}:revisit`,
      details: { orderId: r.orderId, productName: r.name, days: Number(r.days) } });
    out.revisitReminders++;
  }

  return out;
}

// ---------- 後台 ----------

/** 後台 › 回訪提醒: the settings, every treatment's 回訪天數, and how many reminders went out in the last 30 days. */
async function adminSettings(pool) {
  const s = await settings(pool);
  if (!s) fail('FOLLOWUP_SCHEMA_MISSING', '資料庫尚未套用 088（回訪提醒）', 503);
  const [rows] = await pool.query(`SELECT CAST(p.id AS CHAR) AS productId,p.name,p.status,r.revisit_days AS days FROM products p JOIN product_families f ON f.id=p.family_id
  LEFT JOIN service_revisit_settings r ON r.product_id=p.id WHERE f.product_kind='service' ORDER BY p.status='active' DESC,p.id LIMIT 200`);
  const [[sent]] = await pool.query(`SELECT SUM(kind='package_sessions_left') AS packages,SUM(kind='service_revisit') AS revisits FROM commerce_notifications
WHERE kind IN ('package_sessions_left','service_revisit') AND created_at>=UTC_TIMESTAMP(3) - INTERVAL 30 DAY`);
  return { settings: s, sent: { packages: Number(sent?.packages || 0), revisits: Number(sent?.revisits || 0) }, treatments: rows.map((r) => ({ productId: r.productId, name: r.name, active: r.status === 'active', revisitDays: r.days == null ? null : Number(r.days) })) };
}

function whole(v, label, min, max) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isInteger(n) || n < min || n > max) fail('FOLLOWUP_SETTINGS_INVALID', `${label}須為 ${min} 到 ${max} 的整數`);
  return n;
}

async function saveSettings(pool, actorId, body = {}) {
  const idle = whole(body.packageIdleDays, '包堂提醒天數', 0, 365);
  const [r] = await pool.query('UPDATE service_followup_settings SET package_idle_days=?,version=version+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE id=1 AND version=?',
    [idle, actorId, String(body.expectedVersion ?? '')]);
  if (r.affectedRows !== 1) fail('FOLLOWUP_VERSION_CONFLICT', '設定已被變更，請重新整理後再試', 409);
  return adminSettings(pool);
}

/** 回訪天數 of one treatment (null = 不提醒). */
async function saveRevisit(pool, actorId, productId, body = {}) {
  if (!ID.test(String(productId))) fail('FOLLOWUP_TREATMENT_INVALID', '找不到這項療程', 404);
  const days = body.revisitDays == null || body.revisitDays === '' ? null : whole(body.revisitDays, '回訪天數', 7, 365);
  const [[p]] = await pool.query("SELECT p.id FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND f.product_kind='service'", [String(productId)]);
  if (!p) fail('FOLLOWUP_TREATMENT_INVALID', '找不到這項療程', 404);
  await pool.query('INSERT INTO service_revisit_settings(product_id,revisit_days,updated_by,updated_at) VALUES(?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE revisit_days=VALUES(revisit_days),updated_by=VALUES(updated_by),updated_at=VALUES(updated_at)',
    [String(productId), days, actorId]);
  return { productId: String(productId), revisitDays: days };
}

module.exports = { DEFAULTS, settings, run, adminSettings, saveSettings, saveRevisit };
