'use strict';
// 換貨申請 (schema 074). A member asks to exchange pieces of a shipped general-goods order within EXCHANGE_DAYS of
// shipping: which lines and how many, one of the published reasons, and what they would like instead. 後台 approves
// (the note says how to send the goods back), turns it down with a note, and marks it done when the replacement is
// sent; the member is told each step in-app. No money moves here (a price difference is settled by 客服).
const N = require('./commerce-notifications');

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const invalid = (message) => fail(400, 'EXCHANGE_INVALID', message);
const ID = /^[1-9]\d{0,18}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const chars = (s) => Array.from(s).length;
const EXCHANGE_DAYS = 14;
const REASONS = ['商品破損或有瑕疵', '寄錯商品或數量不符', '商品與描述不符', '想換其他規格（色號、容量）', '其他'];
const OPEN = ['requested', 'approved'];
const missing = (e) => e && e.code === 'ER_NO_SUCH_TABLE' && /exchange_requests/.test(e.message || '');
const unavailable = () => fail(503, 'EXCHANGE_SCHEMA_MISSING', '資料庫尚未套用 074（換貨申請）');

function id(value, label = '申請') {
  const s = String(value ?? '');
  if (!ID.test(s)) invalid(`${label}編號不正確`);
  return s;
}
function text(value, label, max, required) {
  if (value == null || (typeof value === 'string' && !value.trim())) { if (required) invalid(`請填寫${label}`); return null; }
  if (typeof value !== 'string') invalid(`${label}格式不正確`);
  const s = value.replace(/\r\n?/g, '\n').trim();
  if (chars(s) > max) invalid(`${label}最多 ${max} 個字`);
  if (CONTROL.test(s)) invalid(`${label}含有無法顯示的字元`);
  return s;
}
const utc = (col, as = col) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const iso = (v) => (v == null ? null : String(v).replace(/(\.\d{3})\d{3}Z$/, '$1Z'));
const json = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return []; } };
const cols = (p = '') => `${p}id,${p}order_id,${p}user_id,${p}items,${p}reason,${p}wish,${p}status,${p}admin_note,${p}version,` +
  `${utc(p + 'created_at', 'created_at')},${utc(p + 'decided_at', 'decided_at')},${utc(p + 'completed_at', 'completed_at')}`;
const COLS = cols();
const view = (r) => ({
  id: String(r.id), orderId: String(r.order_id), items: json(r.items), reason: r.reason, wish: r.wish, status: r.status,
  note: r.admin_note, version: String(r.version), createdAt: iso(r.created_at), decidedAt: iso(r.decided_at), completedAt: iso(r.completed_at),
});

// The member's own paid, shipped general-goods order, with when the exchange window closes.
const ORDER = `SELECT o.id, o.order_status, o.payment_status, ${utc('o.shipped_at', 'shipped_at')},
  ${utc(`DATE_ADD(o.shipped_at, INTERVAL ${EXCHANGE_DAYS} DAY)`, 'deadline')},
  (o.shipped_at IS NOT NULL AND o.shipped_at >= UTC_TIMESTAMP(3) - INTERVAL ${EXCHANGE_DAYS} DAY) AS in_window, t.refund_state
  FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id
  WHERE o.id=? AND o.user_id=? AND t.kind='physical' AND o.payment_method<>'points'`;
const eligible = (o) => !!o && o.payment_status === '已付款' && ['已出貨', '已完成'].includes(o.order_status)
  && Number(o.in_window) === 1 && o.refund_state !== 'full';

/** 訂單明細 › 換貨: whether this order can still be exchanged (and until when), its lines, and the requests so far. */
async function mine(pool, userId, orderId) {
  const oid = id(orderId, '訂單');
  const [[o]] = await pool.query(ORDER, [oid, userId]);
  if (!o) return { eligible: false, deadline: null, items: [], requests: [] };
  let rows = [];
  try { [rows] = await pool.query(`SELECT ${COLS} FROM exchange_requests WHERE order_id=? AND user_id=? ORDER BY id DESC`, [oid, userId]); }
  catch (e) { if (missing(e)) return { eligible: false, deadline: null, items: [], requests: [] }; throw e; }
  const [items] = await pool.query(
    'SELECT id, COALESCE(product_name_snapshot, \'商品\') AS name, sku_label_snapshot AS label, quantity FROM order_items WHERE order_id=? ORDER BY id', [oid]);
  const open = rows.some((r) => OPEN.includes(r.status));
  return {
    eligible: eligible(o) && !open, deadline: o.shipped_at ? iso(o.deadline) : null, days: EXCHANGE_DAYS,
    items: items.map((i) => ({ id: String(i.id), name: i.name, label: i.label, quantity: Number(i.quantity) })),
    requests: rows.map(view),
  };
}

async function request(pool, userId, body = {}) {
  const oid = id(body.orderId, '訂單');
  const reason = text(body.reason, '換貨原因', 100, true);
  if (!REASONS.includes(reason.split('：')[0])) invalid('請選擇換貨原因');
  if (reason.startsWith('其他') && chars(reason) <= 3) invalid('請說明換貨原因');
  const wish = text(body.wish, '希望換成', 200, false);
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 50) invalid('請選擇要換貨的商品與數量');
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [[o]] = await c.query(ORDER + ' FOR UPDATE', [oid, userId]);
    if (!eligible(o)) fail(403, 'EXCHANGE_NOT_ALLOWED', `訂單出貨後 ${EXCHANGE_DAYS} 天內才能申請換貨`);
    const [[open]] = await c.query(`SELECT id FROM exchange_requests WHERE order_id=? AND status IN ('requested','approved') LIMIT 1`, [oid]);
    if (open) fail(409, 'EXCHANGE_OPEN', '這筆訂單已有處理中的換貨申請');
    const [lines] = await c.query('SELECT id, COALESCE(product_name_snapshot, \'商品\') AS name, sku_label_snapshot AS label, quantity FROM order_items WHERE order_id=?', [oid]);
    const byId = new Map(lines.map((l) => [String(l.id), l]));
    const picked = new Map();
    for (const it of body.items) {
      const line = byId.get(String(it?.orderItemId)), q = Number(it?.quantity);
      if (!line) invalid('換貨商品不屬於這筆訂單');
      if (!Number.isSafeInteger(q) || q < 0) invalid('換貨數量不正確');
      if (!q) continue;
      const total = (picked.get(String(line.id))?.quantity || 0) + q;
      if (total > Number(line.quantity)) invalid(`「${line.name}」最多換 ${line.quantity} 件`);
      picked.set(String(line.id), { orderItemId: String(line.id), name: line.name, label: line.label || null, quantity: total });
    }
    if (!picked.size) invalid('請選擇要換貨的商品與數量');
    const [r] = await c.query(
      'INSERT INTO exchange_requests(order_id,user_id,items,reason,wish,status,created_at) VALUES(?,?,?,?,?,\'requested\',UTC_TIMESTAMP(3))',
      [oid, userId, JSON.stringify([...picked.values()]), reason, wish]);
    await N.enqueue(c, { userId, kind: 'exchange_requested', eventKey: `exchange:${r.insertId}:requested`, details: { orderId: oid } });
    const [[row]] = await c.query(`SELECT ${COLS} FROM exchange_requests WHERE id=?`, [r.insertId]);
    await c.commit();
    return { request: view(row) };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (missing(e)) unavailable();
    throw e;
  } finally { c.release(); }
}

/** The member takes back a request 後台 has not answered yet. */
async function withdraw(pool, userId, requestId, body = {}) {
  const rid = id(requestId), ver = id(body.version, '版本');
  try {
    const [r] = await pool.query(
      "UPDATE exchange_requests SET status='withdrawn',version=version+1 WHERE id=? AND user_id=? AND version=? AND status='requested'", [rid, userId, ver]);
    if (!r.affectedRows) fail(409, 'EXCHANGE_VERSION', '申請狀態已變更，請重新整理後再試');
    const [[row]] = await pool.query(`SELECT ${COLS} FROM exchange_requests WHERE id=?`, [rid]);
    return { request: view(row) };
  } catch (e) { if (missing(e)) unavailable(); throw e; }
}

const STATUSES = ['requested', 'approved', 'completed', 'rejected', 'withdrawn'];
/** 後台 › 換貨申請: one status at a time (oldest first while waiting), with each status' count. */
async function adminList(pool, { status = 'requested', page = 1 } = {}) {
  if (!STATUSES.includes(status)) invalid('狀態不正確');
  const p = Math.min(Math.max(Number.parseInt(page, 10) || 1, 1), 1000), size = 20;
  try {
    const [counts] = await pool.query('SELECT status, COUNT(*) AS n FROM exchange_requests GROUP BY status');
    const [rows] = await pool.query(
      `SELECT ${cols('e.')},
        o.order_no, o.receiver_name, u.name AS member_name
       FROM exchange_requests e JOIN orders o ON o.id=e.order_id LEFT JOIN users u ON u.id=e.user_id
       WHERE e.status=? ORDER BY e.created_at ${OPEN.includes(status) ? 'ASC' : 'DESC'}, e.id LIMIT ? OFFSET ?`, [status, size, (p - 1) * size]);
    const total = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const c of counts) total[c.status] = Number(c.n);
    return { counts: total, page: p, pages: Math.max(1, Math.ceil(total[status] / size)),
      items: rows.map((r) => ({ ...view(r), orderNo: r.order_no || '#' + r.order_id, memberName: r.member_name || r.receiver_name || '' })) };
  } catch (e) { if (missing(e)) unavailable(); throw e; }
}

// What each action may change: from which status, to which status, and the notice the member gets.
const MOVES = {
  approve: [['requested'], 'approved', 'exchange_approved'],
  reject: [['requested', 'approved'], 'rejected', 'exchange_rejected'],
  complete: [['approved'], 'completed', 'exchange_completed'],
};
async function decide(pool, adminId, requestId, body = {}) {
  const rid = id(requestId), ver = id(body.version, '版本'), move = MOVES[body.action];
  if (!move) invalid('操作不正確');
  const note = text(body.note, '說明', 255, body.action === 'reject');
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [r] = await c.query(
      `UPDATE exchange_requests SET status=?, admin_note=COALESCE(?, admin_note), decided_by=?,
        decided_at=COALESCE(decided_at, UTC_TIMESTAMP(3)), completed_at=IF(?='completed', UTC_TIMESTAMP(3), NULL), version=version+1
       WHERE id=? AND version=? AND status IN (${move[0].map(() => '?').join(',')})`,
      [move[1], note, adminId, move[1], rid, ver, ...move[0]]);
    const [[row]] = await c.query(`SELECT ${COLS} FROM exchange_requests WHERE id=?`, [rid]);
    if (!row) fail(404, 'EXCHANGE_NOT_FOUND', '找不到這筆換貨申請');
    if (!r.affectedRows) fail(409, 'EXCHANGE_VERSION', '申請狀態已變更，請重新整理後再試');
    await N.enqueue(c, { userId: row.user_id, kind: move[2], eventKey: `exchange:${rid}:${body.action}`, details: { orderId: String(row.order_id) } });
    await c.commit();
    return { request: view(row) };
  } catch (e) {
    await c.rollback().catch(() => {});
    if (missing(e)) unavailable();
    throw e;
  } finally { c.release(); }
}

module.exports = { EXCHANGE_DAYS, REASONS, mine, request, withdraw, adminList, decide };
