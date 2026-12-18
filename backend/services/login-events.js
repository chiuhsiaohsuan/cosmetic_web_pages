'use strict';
// 登入紀錄 (schema 075): sign-ins and wrong passwords / codes of known accounts, kept 90 days. A browser is told apart by
// a random cookie (only its sha256 is stored); an admin signing in from a browser not seen before gets an e-mail.
// Everything here is best effort: a failure never blocks signing in, and before 075 nothing is recorded.
const crypto = require('crypto');

const COOKIE = 'dv';
const KEEP_DAYS = 90;
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The browser's device id (set when missing, kept 400 days); returns its sha256. */
function device(req, res, env = process.env) {
  let id = req.cookies?.[COOKIE];
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(id)) {
    id = crypto.randomBytes(24).toString('base64url');
    const prod = env.NODE_ENV === 'production';
    res.cookie?.(COOKIE, id, { httpOnly: true, secure: prod, sameSite: prod ? 'none' : 'lax', maxAge: 400 * 24 * 3600 * 1000 });
  }
  return crypto.createHash('sha256').update(id).digest('hex');
}

/** "Chrome / Windows" from a user agent (best effort; unknown parts are left out). */
function deviceLabel(ua) {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Line\//.test(s) ? 'LINE' : /FBAN|FBAV/.test(s) ? 'Facebook'
    : /SamsungBrowser/.test(s) ? 'Samsung 瀏覽器' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : '';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' / ') || '未知裝置';
}

/**
 * Records one attempt; returns { newDevice } (true when the account signed in before, but never from this browser).
 * outcome: ok | bad_password | bad_code | disabled; method: password | line.
 */
async function record(pool, { userId, outcome, method = 'password', req, res, env = process.env }) {
  try {
    const hash = device(req, res, env);
    let fresh = false;
    if (outcome === 'ok') {
      const [[seen]] = await pool.query(
        `SELECT SUM(device_hash=?) AS here, COUNT(*) AS total FROM login_events WHERE user_id=? AND outcome='ok'`, [hash, userId]);
      fresh = Number(seen?.total) > 0 && !Number(seen?.here);
    }
    await pool.query(
      `INSERT INTO login_events(user_id,outcome,method,device_hash,new_device,user_agent,ip,created_at) VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,
      [userId, outcome, method, hash, fresh ? 1 : 0, String(req.get?.('user-agent') || '').slice(0, 255), String(req.ip || '').replace(/^::ffff:(?=\d+\.)/, '').slice(0, 45)]);
    return { newDevice: fresh, hash };
  } catch (e) {
    if (!missing(e)) console.error({ event: 'login_event_failed', code: e.code || 'UNKNOWN' });
    return { newDevice: false };
  }
}

/** The account's latest attempts (default 20), newest first; current marks this browser. */
async function recent(pool, userId, req, limit = 20) {
  try {
    const [rows] = await pool.query(
      `SELECT outcome,method,device_hash,new_device,user_agent,ip,created_at FROM login_events WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT ?`,
      [userId, Math.min(50, Math.max(1, limit))]);
    const id = req.cookies?.[COOKIE];
    const mine = typeof id === 'string' ? crypto.createHash('sha256').update(id).digest('hex') : '';
    return { available: true, keepDays: KEEP_DAYS, items: rows.map((r) => ({
      at: new Date(r.created_at).toISOString(), outcome: r.outcome, method: r.method, device: deviceLabel(r.user_agent),
      ip: String(r.ip).replace(/^::ffff:(?=\d+\.)/, ''), newDevice: !!r.new_device, current: !!mine && r.device_hash === mine,
    })) };
  } catch (e) {
    if (missing(e)) return { available: false, keepDays: KEEP_DAYS, items: [] };
    throw e;
  }
}

/** Worker: drops attempts older than 90 days (in batches). */
async function purge(pool) {
  try {
    const [r] = await pool.query(`DELETE FROM login_events WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL ${KEEP_DAYS} DAY ORDER BY created_at LIMIT 5000`);
    return r.affectedRows;
  } catch (e) { if (missing(e)) return 0; throw e; }
}

/** E-mail to an admin who signed in from a browser not seen before. */
function newDeviceMail(user, req, now = new Date()) {
  const when = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/');
  return {
    subject: '後台登入通知：新的裝置',
    html: `<p>${escapeHtml(user.name || '')} 您好，</p>
<p>您的後台帳號剛剛從一個新的裝置登入：</p>
<ul><li>時間：${escapeHtml(when)}（台北）</li><li>裝置：${escapeHtml(deviceLabel(req.get?.('user-agent')))}</li><li>IP：${escapeHtml(String(req.ip || '').replace(/^::ffff:(?=\d+\.)/, ''))}</li></ul>
<p>如果是您本人，無需處理。如果不是，請立即修改密碼，並到後台「帳號安全」開啟兩步驟驗證。</p>`,
  };
}

module.exports = { record, recent, purge, device, deviceLabel, newDeviceMail, COOKIE, KEEP_DAYS };
