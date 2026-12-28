'use strict';
const crypto = require('node:crypto');
const P = require('./commerce-policy');
const S = require('./commerce-store');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
/** The order a notification is about, when its payload names one (digits only). */
function orderIdOf(payload) {
  const p = typeof payload === 'string' ? JSON.parse(payload) : payload || {};
  return /^[1-9]\d{0,19}$/.test(String(p.orderId ?? '')) ? String(p.orderId) : null;
}
const PAGE = 50;
const ID = /^[1-9]\d{0,19}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// LINE 狀態 filter: the admin mostly wants the ones that need attention.
const LINE_STATES = { problem: ['failed', 'unknown'], waiting: ['pending', 'processing'], sent: ['sent', 'mock_sent'], suppressed: ['suppressed'] };
const invalid = message => { throw Object.assign(Error(message), { status: 400, code: 'NOTIFICATION_FILTER_INVALID' }); };
/** Taipei calendar day (YYYY-MM-DD) to its first UTC instant, for not_before (stored in UTC). */
const taipeiDayStart = day => {
  const d = new Date(day + 'T00:00:00+08:00');
  // A real calendar day only (2026-02-31 would roll over into March).
  if (Number.isNaN(d.getTime()) || new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10) !== day) invalid('日期格式不正確');
  return d;
};
const sqlTime = d => d.toISOString().slice(0, 23).replace('T', ' ');

/**
 * Filters from the query string (all optional): before (paging: id of the last row shown), member (e-mail or member
 * number), order, kind, from / to (Taipei days, inclusive), line (problem / waiting / sent / suppressed).
 * Returns the WHERE clause and its arguments; an unknown member gives no rows (never an error naming who exists).
 */
async function filters(c, q = {}) {
  const where = [], args = [];
  const text = v => (typeof v === 'string' ? v.trim() : '');
  if (text(q.before)) { if (!ID.test(text(q.before))) invalid('分頁參數不正確'); where.push('n.id<?'); args.push(text(q.before)); }
  const member = text(q.member).replace(/^#/, '');
  if (member) {
    if (ID.test(member)) { where.push('n.user_id=?'); args.push(member); }
    // 會員編號 (085), e.g. CY260001.
    else if (/^cy\d{6,}$/i.test(member)) { where.push('n.user_id=?'); args.push((await require('./member-numbers').idOf(c, member)) || '0'); }
    else if (/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(member)) {
      const [[u]] = await c.query('SELECT id FROM users WHERE email_canonical=? LIMIT 1', [member.toLowerCase()]);
      where.push('n.user_id=?'); args.push(u ? String(u.id) : '0');
    } else invalid('會員請輸入 Email 或會員編號');
  }
  const order = text(q.order).replace(/^#/, '');
  if (order) {
    // 訂單編號 (schema 071, e.g. 261217K7Q4M2) or the internal id.
    let id = order;
    if (/^[0-9]{6}[0-9A-Za-z]{6}$/.test(order)) {
      const [[o]] = await c.query('SELECT id FROM orders WHERE order_no=? LIMIT 1', [order.toUpperCase()]);
      id = o ? String(o.id) : '0';
    } else if (!ID.test(order)) invalid('請輸入完整的訂單編號，例如 261217K7Q4M2');
    where.push("JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$.orderId'))=?"); args.push(id);
  }
  const kind = text(q.kind);
  if (kind) { if (!/^[a-z_0-9]{1,40}$/.test(kind)) invalid('通知種類不正確'); where.push('n.kind=?'); args.push(kind); }
  const from = text(q.from), to = text(q.to);
  if (from) { if (!DAY.test(from)) invalid('日期格式不正確'); where.push('n.not_before>=?'); args.push(sqlTime(taipeiDayStart(from))); }
  if (to) { if (!DAY.test(to)) invalid('日期格式不正確'); where.push('n.not_before<?'); args.push(sqlTime(new Date(taipeiDayStart(to).getTime() + 86400000))); }
  if (from && to && from > to) invalid('開始日期須早於結束日期');
  const line = text(q.line);
  if (line) { if (!LINE_STATES[line]) invalid('LINE 狀態不正確'); where.push('n.status IN (?)'); args.push(LINE_STATES[line]); }
  return { sql: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
}

/** One page of the log, newest first, with the id to ask for the next (older) page. */
async function page(c, env, q = {}) {
  const f = await filters(c, q);
  const items = await list(c, env, f, PAGE + 1);
  const more = items.length > PAGE;
  if (more) items.pop();
  const numbers = await require('./member-numbers').numbersOf(c, items.map((n) => n.user_id));
  for (const n of items) n.memberNo = numbers.get(String(n.user_id)) || null;
  return { items, nextBefore: more ? items[items.length - 1].id : null };
}

async function list(c, env, f = { sql: '', args: [] }, limit = 100) {
  const [rows] = await c.query('SELECT CAST(n.id AS CHAR) AS id,n.user_id,n.kind,n.status,n.event_key,n.payload' +
    S.dateColumns('n', ['not_before', 'created_at', 'finished_at']) + ' FROM commerce_notifications n' + f.sql + ' ORDER BY n.id DESC LIMIT ' + Number(limit), f.args);
  const candidates = rows.map(n => {
    const payload = typeof n.payload === 'string' ? JSON.parse(n.payload) : n.payload || {};
    const keys = [hash(P.VERSION + ':' + n.event_key)];
    if (/^[a-f0-9]{64}$/.test(payload.inAppEventKey || '')) keys.push(payload.inAppEventKey);
    // Older order notifications used a separate event-key format. Match both hashes exactly.
    const suffix = { order_created: 'created', order_cancelled: 'cancelled', payment_confirmed: 'payment_confirmed' }[n.kind];
    if (suffix && /^[1-9]\d*$/.test(String(payload.orderId))) {
      const event = `order:${payload.orderId}:${suffix}`;
      if (hash(event) === n.event_key) keys.push(hash(JSON.stringify([String(n.user_id), n.kind, event])));
    }
    return keys;
  });
  const keys = [...new Set(candidates.flat())];
  const [delivered] = keys.length ? await c.query('SELECT user_id,event_key FROM member_notifications WHERE event_key IN (' + keys.map(() => '?').join(',') + ')', keys) : [[]];
  const found = new Set(delivered.map(n => `${n.user_id}:${n.event_key}`));
  return rows.map(({ event_key, payload, ...n }, i) => ({ ...n,
    order_id: orderIdOf(payload),
    inAppDelivered: candidates[i].some(key => found.has(`${n.user_id}:${key}`)),
    lineEnabled: env.COMMERCE_LINE_SEND_APPROVED === 'true',
    // 問卷 (088): an invitation goes to LINE when its survey says so.
    lineKind: require('./commerce-line-kinds').pushesToLine(env, n.kind) || (n.kind === 'survey_invite' && parsed(payload)?.line === true),
  }));
}
function parsed(p) { try { return typeof p === 'string' ? JSON.parse(p) : p; } catch { return null; } }
module.exports = { list, page, filters, PAGE };
