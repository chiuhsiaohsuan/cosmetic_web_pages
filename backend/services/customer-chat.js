'use strict';
// 線上客服 (schema 076). The storefront's bottom-right 客服 button opens a small chat window:
//   - a signed-in member is known by the session; one thread per member, kept across devices.
//   - a guest gives a 稱呼 and an e-mail first; the browser keeps a random token (only its sha256 is stored) and sends
//     it as X-Chat-Token. Clearing the browser starts a new thread.
//   - messages are always accepted; the window shows the 客服時間 and the note set in 後台.
// 後台 › 線上客服 lists threads waiting for an answer (last message from the customer), answers and marks them 已處理.
// Near-real-time by polling (the window every few seconds while open). Plain text only.
const crypto = require('node:crypto');

const fail = (status, code, message, extra) => { throw Object.assign(new Error(message), { status, code }, extra || {}); };
const invalid = (message) => fail(400, 'CHAT_INVALID', message);
const ID = /^[1-9]\d{0,18}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const EMAIL = /^[^\s@<>()"',;:\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const chars = (s) => Array.from(s).length;
const MAX_BODY = 1000;
const KEEP_DAYS = 365;
const PAGE = 20;
const DEFAULTS = Object.freeze({ enabled: true, hours: '週一至週五 10:00–18:00', note: '非客服時間的訊息會在下個工作日回覆' });
// Per thread: a burst limit and an hourly limit. Per IP: new guest threads per hour.
const LIMITS = Object.freeze({ perMinute: 8, perHour: 60, guestThreadsPerHour: 3 });

const missing = (e) => e && e.code === 'ER_NO_SUCH_TABLE' && /chat_(conversations|messages|settings)/.test(e.message || '');
const unavailable = () => fail(503, 'CHAT_SCHEMA_MISSING', '線上客服尚未開放');
const guard = async (work) => { try { return await work(); } catch (e) { if (missing(e)) unavailable(); throw e; } };

const utc = (col, as = col) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const T = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
const iso = (v) => (v == null ? null : String(v).replace(/(\.\d{3})\d{3}Z$/, '$1Z'));
const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update('chat-v1:' + t).digest('hex');
const ipHash = (ip, secret) => crypto.createHmac('sha256', String(secret || 'chat')).update('chat-ip-v1:' + String(ip || 'unknown')).digest('hex');

function id(value, label = '對話') {
  const s = String(value ?? '');
  if (!ID.test(s)) invalid(`${label}編號不正確`);
  return s;
}
function after(value) {
  if (value == null || value === '' || value === '0') return '0';
  const s = String(value);
  if (!ID.test(s)) invalid('訊息位置不正確');
  return s;
}
function text(value, label, max, { multiline = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) invalid(`請輸入${label}`);
  let s = value.replace(/\r\n?/g, '\n').trim();
  if (!multiline) s = s.replace(/\s+/g, ' ');
  else s = s.replace(/\n{4,}/g, '\n\n\n');
  if (chars(s) > max) invalid(`${label}最多 ${max} 個字`);
  if (CONTROL.test(s)) invalid(`${label}含有無法顯示的字元`);
  return s;
}
function email(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) invalid('請輸入 Email');
  if (s.length > 254 || !EMAIL.test(s)) invalid('Email 格式不正確');
  return s;
}
const preview = (body) => { const s = body.replace(/\s+/g, ' '); return chars(s) > 60 ? Array.from(s).slice(0, 60).join('') + '…' : s; };

const MSG_COLS = `id, sender, body, ${utc('created_at')}`;
const message = (r) => ({ id: String(r.id), from: r.sender, body: r.body, at: iso(r.created_at) });

/** 客服時間 and note (defaults before the row exists). available=false before 076 is applied. */
async function settings(pool) {
  try {
    const [[r]] = await pool.query('SELECT enabled, hours, note FROM chat_settings WHERE id=1');
    if (!r) return { available: true, ...DEFAULTS };
    return { available: true, enabled: Number(r.enabled) === 1, hours: r.hours, note: r.note };
  } catch (e) {
    if (missing(e)) return { available: false, enabled: false, hours: DEFAULTS.hours, note: DEFAULTS.note };
    throw e;
  }
}
async function requireOpen(pool) {
  const s = await settings(pool);
  if (!s.available) unavailable();
  if (!s.enabled) fail(403, 'CHAT_DISABLED', '線上客服目前暫停服務');
  return s;
}

/** Who is writing: a member (from the session) or a guest (from the token). Guest-checkout accounts count as guests. */
function visitor(req) {
  const u = req.user;
  if (u && Number.isSafeInteger(Number(u.id)) && u.role !== 'guest') return { userId: Number(u.id) };
  const t = req.get?.('x-chat-token');
  if (typeof t === 'string' && TOKEN.test(t)) return { tokenHash: hashToken(t) };
  return {};
}
async function find(pool, who, lock = false) {
  const tail = lock ? ' FOR UPDATE' : '';
  if (who.userId) { const [[c]] = await pool.query(`SELECT id, unread_customer, status FROM chat_conversations WHERE user_id=?${tail}`, [who.userId]); return c || null; }
  if (who.tokenHash) { const [[c]] = await pool.query(`SELECT id, unread_customer, status, guest_name FROM chat_conversations WHERE token_hash=?${tail}`, [who.tokenHash]); return c || null; }
  return null;
}

/** The customer's thread: messages after `after` (all, up to the last 100, on the first read). read=true clears the dot. */
async function thread(pool, who, { after: from, read = false } = {}) {
  return guard(async () => {
    const s = await settings(pool);
    const base = { settings: { enabled: s.enabled, hours: s.hours, note: s.note }, member: !!who.userId };
    const c = await find(pool, who);
    if (!c) return { ...base, started: false, guestName: null, unread: 0, messages: [] };
    const a = after(from);
    const [rows] = a === '0'
      ? await pool.query(`SELECT * FROM (SELECT ${MSG_COLS} FROM chat_messages WHERE conversation_id=? ORDER BY id DESC LIMIT 100) t ORDER BY id`, [c.id])
      : await pool.query(`SELECT ${MSG_COLS} FROM chat_messages WHERE conversation_id=? AND id>? ORDER BY id LIMIT 100`, [c.id, a]);
    let unread = Number(c.unread_customer) || 0;
    if (read && unread) { await pool.query('UPDATE chat_conversations SET unread_customer=0 WHERE id=?', [c.id]); unread = 0; }
    return { ...base, started: true, guestName: c.guest_name || null, unread, messages: rows.map(message) };
  });
}

/** A guest starts a thread with a 稱呼 and an e-mail; returns the token the browser keeps. */
async function start(pool, { name, email: mail, website, ip, secret, now = new Date() }) {
  return guard(async () => {
    await requireOpen(pool);
    // A hidden field people never see: a form filler that types into it is turned away.
    if (website) invalid('無法送出，請重新整理後再試');
    const n = text(name, '稱呼', 30), e = email(mail);
    const ih = ipHash(ip, secret);
    const [[{ recent }]] = await pool.query(
      'SELECT COUNT(*) AS recent FROM chat_conversations WHERE ip_hash=? AND user_id IS NULL AND created_at > ? - INTERVAL 1 HOUR', [ih, T(now)]);
    if (Number(recent) >= LIMITS.guestThreadsPerHour) fail(429, 'CHAT_RATE_LIMITED', '建立對話的次數太多，請稍後再試', { retryAfterSeconds: 600 });
    const token = newToken();
    await pool.query(
      `INSERT INTO chat_conversations (user_id, guest_name, guest_email, token_hash, ip_hash, status, created_at, updated_at)
       VALUES (NULL, ?, ?, ?, ?, 'open', ?, ?)`, [n, e, hashToken(token), ih, T(now), T(now)]);
    return { token, guestName: n };
  });
}

async function burst(c, conversationId, now) {
  const [[r]] = await c.query(
    `SELECT SUM(created_at > ? - INTERVAL 1 MINUTE) AS minute, COUNT(*) AS hour FROM chat_messages
     WHERE conversation_id=? AND sender='customer' AND created_at > ? - INTERVAL 1 HOUR`, [T(now), conversationId, T(now)]);
  if (Number(r.minute) >= LIMITS.perMinute) fail(429, 'CHAT_RATE_LIMITED', '訊息送出得太快，請稍候再試', { retryAfterSeconds: 60 });
  if (Number(r.hour) >= LIMITS.perHour) fail(429, 'CHAT_RATE_LIMITED', '這一小時的訊息已達上限，請稍後再試', { retryAfterSeconds: 900 });
}

/** The customer sends a message (a member's thread is made on the first one). */
async function send(pool, who, { body, ip, secret, now = new Date(), transaction }) {
  return guard(async () => {
    await requireOpen(pool);
    const b = text(body, '訊息', MAX_BODY, { multiline: true });
    if (!who.userId && !who.tokenHash) fail(409, 'CHAT_NOT_STARTED', '請先輸入稱呼與 Email');
    return transaction(async (c) => {
      let conv = await find(c, who, true);
      if (!conv && who.userId) {
        await c.query(
          `INSERT IGNORE INTO chat_conversations (user_id, ip_hash, status, created_at, updated_at) VALUES (?, ?, 'open', ?, ?)`,
          [who.userId, ipHash(ip, secret), T(now), T(now)]);
        conv = await find(c, who, true);
      }
      if (!conv) fail(409, 'CHAT_NOT_STARTED', '對話已失效，請重新輸入稱呼與 Email');
      await burst(c, conv.id, now);
      const [r] = await c.query(`INSERT INTO chat_messages (conversation_id, sender, body, created_at) VALUES (?, 'customer', ?, ?)`, [conv.id, b, T(now)]);
      await c.query(
        `UPDATE chat_conversations SET status='open', unread_admin=LEAST(unread_admin+1, 999), last_sender='customer', last_preview=?,
         last_message_at=?, updated_at=? WHERE id=?`, [preview(b), T(now), T(now), conv.id]);
      return { message: { id: String(r.insertId), from: 'customer', body: b, at: now.toISOString() } };
    });
  });
}

// ---------- 後台 ----------
const FILTERS = ['waiting', 'open', 'closed', 'all'];
const WHERE = {
  waiting: "c.status='open' AND c.last_sender='customer'",
  open: "c.status='open'",
  closed: "c.status='closed'",
  all: '1=1',
};
const INBOX_COLS = `c.id, c.user_id, c.guest_name, c.guest_email, u.name AS member_name, u.email AS member_email, c.status,
  c.unread_admin, c.last_sender, c.last_preview, ${utc('c.last_message_at', 'last_message_at')}, ${utc('c.created_at', 'created_at')}`;
const inboxRow = (r) => ({
  id: String(r.id), member: r.user_id != null, userId: r.user_id == null ? null : String(r.user_id),
  name: (r.user_id != null ? r.member_name : r.guest_name) || '（未命名）',
  email: (r.user_id != null ? r.member_email : r.guest_email) || '',
  status: r.status, unread: Number(r.unread_admin) || 0, lastFrom: r.last_sender, preview: r.last_preview,
  lastAt: iso(r.last_message_at), createdAt: iso(r.created_at),
});

/** Counts per filter, and one page of threads (newest activity first). Threads with no message yet are left out. */
async function inbox(pool, { status = 'waiting', page = 1, q = '' } = {}) {
  return guard(async () => {
    if (!FILTERS.includes(status)) invalid('篩選條件不正確');
    const p = Math.max(1, Math.min(10000, Number.parseInt(page, 10) || 1));
    const search = typeof q === 'string' ? q.trim().slice(0, 60) : '';
    const [[k]] = await pool.query(
      `SELECT SUM(status='open' AND last_sender='customer') AS waiting, SUM(status='open') AS open, SUM(status='closed') AS closed,
       COUNT(*) AS total FROM chat_conversations WHERE last_message_at IS NOT NULL`);
    const params = [];
    let where = `c.last_message_at IS NOT NULL AND ${WHERE[status]}`;
    if (search) {
      const like = '%' + search.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
      where += ' AND (c.guest_name LIKE ? OR c.guest_email LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.body LIKE ?))';
      params.push(like, like, like, like, like);
    }
    const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM chat_conversations c LEFT JOIN users u ON u.id=c.user_id WHERE ${where}`, params);
    const [rows] = await pool.query(
      `SELECT ${INBOX_COLS} FROM chat_conversations c LEFT JOIN users u ON u.id=c.user_id WHERE ${where}
       ORDER BY c.last_message_at DESC, c.id DESC LIMIT ? OFFSET ?`, [...params, PAGE, (p - 1) * PAGE]);
    const total = Number(n) || 0;
    return {
      counts: { waiting: Number(k.waiting) || 0, open: Number(k.open) || 0, closed: Number(k.closed) || 0, all: Number(k.total) || 0 },
      page: p, pages: Math.max(1, Math.ceil(total / PAGE)), items: rows.map(inboxRow),
    };
  });
}

/** One thread for 後台 (opening it clears its unread number). */
async function conversation(pool, conversationId, { after: from } = {}) {
  return guard(async () => {
    const cid = id(conversationId);
    const [[r]] = await pool.query(`SELECT ${INBOX_COLS} FROM chat_conversations c LEFT JOIN users u ON u.id=c.user_id WHERE c.id=?`, [cid]);
    if (!r) fail(404, 'CHAT_NOT_FOUND', '找不到這個對話');
    const a = after(from);
    const [rows] = a === '0'
      ? await pool.query(`SELECT * FROM (SELECT ${MSG_COLS} FROM chat_messages WHERE conversation_id=? ORDER BY id DESC LIMIT 200) t ORDER BY id`, [cid])
      : await pool.query(`SELECT ${MSG_COLS} FROM chat_messages WHERE conversation_id=? AND id>? ORDER BY id LIMIT 200`, [cid, a]);
    if (Number(r.unread_admin)) await pool.query('UPDATE chat_conversations SET unread_admin=0 WHERE id=?', [cid]);
    const member = r.user_id == null || a !== '0' ? null : await memberContext(pool, r.user_id);
    const memberNo = r.user_id == null ? null : (await require('./member-numbers').numbersOf(pool, [r.user_id])).get(String(r.user_id)) || null;
    return { conversation: { ...inboxRow(r), unread: 0, memberNo }, messages: rows.map(message), member };
  });
}

/** For a member's thread: the last 5 orders and the coming treatment appointments, so 客服 need not look them up. */
async function memberContext(pool, userId) {
  const first = (alias) => `(SELECT oi.product_name_snapshot FROM order_items oi WHERE oi.order_id=${alias} ORDER BY oi.id LIMIT 1)`;
  const [orders] = await pool.query(
    `SELECT CAST(o.id AS CHAR) AS id, o.order_no, o.total_amount, o.order_status, o.payment_status, ${utc('o.created_at', 'created_at')},
       ${first('o.id')} AS first_item, (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id=o.id) AS item_count
     FROM orders o WHERE o.user_id=? ORDER BY o.created_at DESC, o.id DESC LIMIT 5`, [userId]);
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM orders WHERE user_id=?', [userId]);
  const [appointments] = await pool.query(
    `SELECT CAST(a.id AS CHAR) AS id, CAST(a.order_id AS CHAR) AS order_id, o.order_no, ${utc('a.starts_at', 'starts_at')}, ${first('a.order_id')} AS service
     FROM service_appointments a JOIN orders o ON o.id=a.order_id
     WHERE a.user_id=? AND a.status='scheduled' AND a.starts_at >= UTC_TIMESTAMP(3) ORDER BY a.starts_at LIMIT 5`, [userId]);
  return {
    orderCount: Number(n) || 0,
    orders: orders.map((o) => ({
      id: o.id, orderNo: o.order_no || null, total: String(o.total_amount), orderStatus: o.order_status, paymentStatus: o.payment_status,
      createdAt: iso(o.created_at), item: o.first_item || '', itemCount: Number(o.item_count) || 0,
    })),
    appointments: appointments.map((a) => ({ id: a.id, orderId: a.order_id, orderNo: a.order_no || null, startsAt: iso(a.starts_at), service: a.service || '' })),
  };
}

/**
 * 後台 answers. The thread stays open (marking it 已處理 is a separate step). A member whose earlier answers are all read
 * gets one in-app notice (鈴鐺) that opens the chat window; more answers before they read them add no further notice.
 */
async function reply(pool, conversationId, adminId, { body, now = new Date(), transaction = (work) => work(pool) }) {
  return guard(async () => {
    const cid = id(conversationId);
    const b = text(body, '回覆', MAX_BODY, { multiline: true });
    return transaction(async (c) => {
      const [[conv]] = await c.query('SELECT id, user_id, unread_customer FROM chat_conversations WHERE id=? FOR UPDATE', [cid]);
      if (!conv) fail(404, 'CHAT_NOT_FOUND', '找不到這個對話');
      const [r] = await c.query(
        `INSERT INTO chat_messages (conversation_id, sender, admin_user_id, body, created_at) VALUES (?, 'admin', ?, ?, ?)`, [cid, adminId, b, T(now)]);
      await c.query(
        `UPDATE chat_conversations SET unread_customer=LEAST(unread_customer+1, 999), unread_admin=0, last_sender='admin', last_preview=?,
         last_message_at=?, updated_at=? WHERE id=?`, [preview(b), T(now), T(now), cid]);
      // A guest who had read everything starts a new unread run: it may be e-mailed again (078; skipped before 078).
      if (conv.user_id == null && Number(conv.unread_customer) === 0) {
        await c.query('UPDATE chat_conversations SET guest_mailed_at=NULL WHERE id=?', [cid]).catch((e) => { if (e?.code !== 'ER_BAD_FIELD_ERROR') throw e; });
      }
      const notified = conv.user_id != null && Number(conv.unread_customer) === 0;
      if (notified) await require('./commerce-notifications').enqueue(c, { userId: conv.user_id, kind: 'chat_reply', eventKey: `chat:${cid}:${r.insertId}` });
      return { message: { id: String(r.insertId), from: 'admin', body: b, at: now.toISOString() }, notified };
    });
  });
}

/** 標示已處理 / 重新開啟. */
async function setStatus(pool, conversationId, status, now = new Date()) {
  return guard(async () => {
    const cid = id(conversationId);
    if (!['open', 'closed'].includes(status)) invalid('狀態不正確');
    const [r] = await pool.query('UPDATE chat_conversations SET status=?, unread_admin=IF(?=\'closed\',0,unread_admin), updated_at=? WHERE id=?', [status, status, T(now), cid]);
    if (!r.affectedRows) fail(404, 'CHAT_NOT_FOUND', '找不到這個對話');
    return { status };
  });
}

/** 後台: 客服按鈕開關、客服時間與說明. */
async function saveSettings(pool, { enabled, hours, note }, now = new Date()) {
  return guard(async () => {
    if (typeof enabled !== 'boolean') invalid('請選擇是否顯示客服按鈕');
    const h = text(hours, '客服時間', 60), n = text(note, '說明', 120);
    const [r] = await pool.query('UPDATE chat_settings SET enabled=?, hours=?, note=?, updated_at=? WHERE id=1', [enabled ? 1 : 0, h, n, T(now)]);
    if (!r.affectedRows) unavailable();
    return { available: true, enabled, hours: h, note: n };
  });
}

// ---------- 快速回覆範本 (schema 077) ----------
const MAX_TEMPLATES = 50;
const tmissing = (e) => e && e.code === 'ER_NO_SUCH_TABLE' && /chat_quick_replies/.test(e.message || '');
const tguard = async (work) => { try { return await work(); } catch (e) { if (tmissing(e)) fail(503, 'CHAT_TEMPLATES_MISSING', '快速回覆範本尚未開放'); throw e; } };
const template = (r) => ({ id: String(r.id), title: r.title, body: r.body, sort: Number(r.sort_order) || 0 });
function templateInput(input = {}) {
  const sort = input.sort == null || input.sort === '' ? 0 : Number(input.sort);
  if (!Number.isInteger(sort) || sort < 0 || sort > 9999) invalid('排序請填 0–9999 的整數');
  return { title: text(input.title, '範本名稱', 30), body: text(input.body, '範本內容', MAX_BODY, { multiline: true }), sort };
}
/** The templates in picker order; available=false before 077. */
async function templates(pool) {
  try {
    const [rows] = await pool.query('SELECT id, title, body, sort_order FROM chat_quick_replies ORDER BY sort_order, id');
    return { available: true, max: MAX_TEMPLATES, items: rows.map(template) };
  } catch (e) { if (tmissing(e)) return { available: false, max: MAX_TEMPLATES, items: [] }; throw e; }
}
async function createTemplate(pool, input, now = new Date()) {
  return tguard(async () => {
    const t = templateInput(input);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM chat_quick_replies');
    if (Number(n) >= MAX_TEMPLATES) fail(409, 'CHAT_TEMPLATES_FULL', `範本最多 ${MAX_TEMPLATES} 則，請先刪除不需要的範本`);
    const [r] = await pool.query('INSERT INTO chat_quick_replies (title, body, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [t.title, t.body, t.sort, T(now), T(now)]);
    return { item: { id: String(r.insertId), ...t } };
  });
}
async function updateTemplate(pool, templateId, input, now = new Date()) {
  return tguard(async () => {
    const tid = id(templateId, '範本');
    const t = templateInput(input);
    const [r] = await pool.query('UPDATE chat_quick_replies SET title=?, body=?, sort_order=?, updated_at=? WHERE id=?', [t.title, t.body, t.sort, T(now), tid]);
    if (!r.affectedRows) fail(404, 'CHAT_TEMPLATE_NOT_FOUND', '找不到這則範本');
    return { item: { id: tid, ...t } };
  });
}
async function deleteTemplate(pool, templateId) {
  return tguard(async () => {
    const tid = id(templateId, '範本');
    const [r] = await pool.query('DELETE FROM chat_quick_replies WHERE id=?', [tid]);
    if (!r.affectedRows) fail(404, 'CHAT_TEMPLATE_NOT_FOUND', '找不到這則範本');
    return { deleted: true };
  });
}

/** Worker: deletes threads with no message for KEEP_DAYS (their messages go with them), in batches. */
async function purge(pool) {
  try {
    const [r] = await pool.query(
      `DELETE FROM chat_conversations WHERE COALESCE(last_message_at, created_at) < UTC_TIMESTAMP(3) - INTERVAL ${KEEP_DAYS} DAY ORDER BY id LIMIT 1000`);
    return r.affectedRows;
  } catch (e) { if (missing(e)) return 0; throw e; }
}

// ---------- 常見問題 (schema 078): buttons in the storefront window that show an answer at once ----------
const MAX_FAQS = 12;
const fmissing = (e) => e && e.code === 'ER_NO_SUCH_TABLE' && /chat_faqs/.test(e.message || '');
const fguard = async (work) => { try { return await work(); } catch (e) { if (fmissing(e)) fail(503, 'CHAT_FAQS_MISSING', '常見問題尚未開放'); throw e; } };
const faq = (r) => ({ id: String(r.id), question: r.question, answer: r.answer, sort: Number(r.sort_order) || 0 });
function faqInput(input = {}) {
  const sort = input.sort == null || input.sort === '' ? 0 : Number(input.sort);
  if (!Number.isInteger(sort) || sort < 0 || sort > 9999) invalid('排序請填 0–9999 的整數');
  return { question: text(input.question, '問題', 30), answer: text(input.answer, '答案', MAX_BODY, { multiline: true }), sort };
}
/** The questions in button order; available=false before 078. */
async function faqs(pool) {
  try {
    const [rows] = await pool.query('SELECT id, question, answer, sort_order FROM chat_faqs ORDER BY sort_order, id');
    return { available: true, max: MAX_FAQS, items: rows.map(faq) };
  } catch (e) { if (fmissing(e)) return { available: false, max: MAX_FAQS, items: [] }; throw e; }
}
async function createFaq(pool, input, now = new Date()) {
  return fguard(async () => {
    const f = faqInput(input);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM chat_faqs');
    if (Number(n) >= MAX_FAQS) fail(409, 'CHAT_FAQS_FULL', `常見問題最多 ${MAX_FAQS} 則，請先刪除不需要的問題`);
    const [r] = await pool.query('INSERT INTO chat_faqs (question, answer, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [f.question, f.answer, f.sort, T(now), T(now)]);
    return { item: { id: String(r.insertId), ...f } };
  });
}
async function updateFaq(pool, faqId, input, now = new Date()) {
  return fguard(async () => {
    const fid = id(faqId, '問題');
    const f = faqInput(input);
    const [r] = await pool.query('UPDATE chat_faqs SET question=?, answer=?, sort_order=?, updated_at=? WHERE id=?', [f.question, f.answer, f.sort, T(now), fid]);
    if (!r.affectedRows) fail(404, 'CHAT_FAQ_NOT_FOUND', '找不到這則問題');
    return { item: { id: fid, ...f } };
  });
}
async function deleteFaq(pool, faqId) {
  return fguard(async () => {
    const fid = id(faqId, '問題');
    const [r] = await pool.query('DELETE FROM chat_faqs WHERE id=?', [fid]);
    if (!r.affectedRows) fail(404, 'CHAT_FAQ_NOT_FOUND', '找不到這則問題');
    return { deleted: true };
  });
}

module.exports = {
  settings, thread, start, send, inbox, conversation, reply, setStatus, saveSettings, purge, visitor,
  templates, createTemplate, updateTemplate, deleteTemplate, MAX_TEMPLATES,
  faqs, createFaq, updateFaq, deleteFaq, MAX_FAQS,
  hashToken, ipHash, LIMITS, KEEP_DAYS, MAX_BODY, DEFAULTS, FILTERS,
};
