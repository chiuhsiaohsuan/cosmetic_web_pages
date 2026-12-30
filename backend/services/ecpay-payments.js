'use strict';
/**
 * 綠界金流 (ECPay 全方位金流 AIO, SHA256 CheckMacValue): an unpaid order (待付款 / 未付款) may be paid by 信用卡一次付清,
 * ATM 虛擬帳號 or 超商代碼 instead of a bank transfer. Each attempt is one ecpay_payments row (schema 066) with its own
 * MerchantTradeNo. A paid result is accepted only with a valid CheckMacValue and the exact amount, from any of:
 *   ECPay's server notice (ReturnURL), the buyer's browser coming back (OrderResultURL), or the API's own QueryTradeInfo.
 * The order is then marked paid exactly as the admin's 確認收款 does (commerce-orders.confirmOnlinePayment).
 * ATM / 超商代碼: the number ECPay issues (PaymentInfoURL / ClientRedirectURL) is kept for the order page, and the order's
 * payment deadline moves to ECPay's deadline for that number (never earlier), so the order is not cancelled while the
 * buyer can still pay. Refunds stay manual in ECPay's back office.
 *
 * Configuration (all in the API's environment, never in the repository):
 *   ECPAY_PAYMENT_ENABLED=true             closed unless exactly "true" and everything below is valid
 *   ECPAY_PAYMENT_ENV=stage|production     stage uses payment-stage.ecpay.com.tw
 *   ECPAY_PAYMENT_MERCHANT_ID / _HASH_KEY / _HASH_IV
 *   ECPAY_PAYMENT_API_BASE                 https origin of this API as ECPay and the buyer's browser reach it
 *   ECPAY_PAYMENT_METHODS                  optional subset of Credit,ATM,CVS (default all three)
 *   FRONTEND_URL                           where the buyer is sent back to (the order page)
 * Back-office 模擬付款 (SimulatePaid=1) counts as paid on stage only; on production it is recorded and ignored.
 */
const crypto = require('node:crypto');
const P = require('./commerce-policy');
const S = require('./commerce-store');
const { taipeiStamp, utcFromTaipei } = require('./ecpay-logistics');

const METHODS = Object.freeze(['Credit', 'ATM', 'CVS']);
const METHOD_NAME = Object.freeze({ Credit: '信用卡', ATM: 'ATM 轉帳', CVS: '超商代碼' });
const HOSTS = Object.freeze({ stage: 'https://payment-stage.ecpay.com.tw', production: 'https://payment.ecpay.com.tw' });
const PAID = 1, ATM_ISSUED = 2, CVS_ISSUED = 10100073;
const MIN_MINUTES = 30;        // ATM / 超商代碼 need at least this long before the order's deadline
const CREDIT_GRACE_MS = 30 * 60e3; // a card payment started near the deadline keeps the order this long
const CVS_MAX_MINUTES = 43200; // ECPay's limit for StoreExpireDate

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }

// ---------- configuration ----------
function origin(value, mode) {
  try {
    const u = new URL(value || '');
    if ((u.protocol === 'https:' || (mode === 'stage' && u.protocol === 'http:')) && !u.username && !u.password && u.pathname === '/' && !u.search) return u.origin;
  } catch {}
  return null;
}
function config(env = process.env) {
  if (env.ECPAY_PAYMENT_ENABLED !== 'true') return { enabled: false, reason: '綠界金流尚未啟用' };
  const mode = env.ECPAY_PAYMENT_ENV === 'production' ? 'production' : env.ECPAY_PAYMENT_ENV === 'stage' ? 'stage' : null;
  const missing = [];
  if (!mode) missing.push('ECPAY_PAYMENT_ENV');
  if (!/^\d{4,10}$/.test(env.ECPAY_PAYMENT_MERCHANT_ID || '')) missing.push('ECPAY_PAYMENT_MERCHANT_ID');
  if (!/^[A-Za-z0-9]{8,64}$/.test(env.ECPAY_PAYMENT_HASH_KEY || '')) missing.push('ECPAY_PAYMENT_HASH_KEY');
  if (!/^[A-Za-z0-9]{8,64}$/.test(env.ECPAY_PAYMENT_HASH_IV || '')) missing.push('ECPAY_PAYMENT_HASH_IV');
  const apiBase = origin(env.ECPAY_PAYMENT_API_BASE, mode);
  if (!apiBase) missing.push('ECPAY_PAYMENT_API_BASE');
  let site = null;
  try { const u = new URL(env.FRONTEND_URL || ''); if (u.protocol === 'https:' || (mode === 'stage' && u.protocol === 'http:')) site = u.origin; } catch {}
  if (!site) missing.push('FRONTEND_URL');
  const methods = env.ECPAY_PAYMENT_METHODS ? env.ECPAY_PAYMENT_METHODS.split(',').map((m) => m.trim()) : [...METHODS];
  if (!methods.length || methods.some((m) => !METHODS.includes(m))) missing.push('ECPAY_PAYMENT_METHODS');
  if (missing.length) return { enabled: false, reason: '綠界金流設定不完整：' + missing.join(', ') };
  return Object.freeze({
    enabled: true, mode, host: HOSTS[mode], merchantId: env.ECPAY_PAYMENT_MERCHANT_ID,
    hashKey: env.ECPAY_PAYMENT_HASH_KEY, hashIv: env.ECPAY_PAYMENT_HASH_IV, apiBase, site,
    methods: Object.freeze(METHODS.filter((m) => methods.includes(m))),
  });
}
function requireConfig(env) {
  const c = config(env);
  if (!c.enabled) fail('ECPAY_PAYMENT_DISABLED', '線上付款目前無法使用，請改用銀行轉帳', 503);
  return c;
}

// ---------- CheckMacValue (SHA256, .NET UrlEncode, lower case) ----------
function macValue(params, hashKey, hashIv) {
  const keys = Object.keys(params).filter((k) => k !== 'CheckMacValue')
    .sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
  const raw = `HashKey=${hashKey}&${keys.map((k) => `${k}=${params[k] ?? ''}`).join('&')}&HashIV=${hashIv}`;
  // encodeURIComponent keeps - _ . ! * ( ) ~ ' ; .NET's UrlEncode keeps - _ . ! * ( ) only and writes a space as "+".
  const encoded = encodeURIComponent(raw).replace(/%20/g, '+').replace(/~/g, '%7e').replace(/'/g, '%27').toLowerCase();
  return crypto.createHash('sha256').update(encoded).digest('hex').toUpperCase();
}
function signed(cfg, params) { return { ...params, CheckMacValue: macValue(params, cfg.hashKey, cfg.hashIv) }; }
function verify(cfg, params) {
  const given = typeof params?.CheckMacValue === 'string' ? params.CheckMacValue.toUpperCase() : '';
  if (!/^[0-9A-F]{64}$/.test(given)) return false;
  const expected = macValue(params, cfg.hashKey, cfg.hashIv);
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// ---------- helpers ----------
// A unique MerchantTradeNo (≤ 20 letters and digits): P + order id + seconds (base 36) + 3 random hex digits.
function tradeNo(orderId, now = Date.now()) {
  return `P${orderId}${Math.floor(now / 1000).toString(36)}${crypto.randomBytes(2).toString('hex').slice(0, 3)}`.toUpperCase().slice(0, 20);
}
const sqlNow = (now) => P.sqlDate(now);
const isoOrNull = (sql) => (sql ? P.fromSql(sql) : null);
const wholeAmount = (value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 200000) fail('ECPAY_AMOUNT_INVALID', '此訂單金額無法使用線上付款，請改用銀行轉帳', 409);
  return n;
};
// The fields kept with each event: everything ECPay sent and we verified, without the check code.
function kept(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) if (k !== 'CheckMacValue' && /^[A-Za-z0-9_]{1,40}$/.test(k)) out[k] = String(v).slice(0, 200);
  return out;
}
const PAYMENT_COLUMNS = 'CAST(p.id AS CHAR) AS id,p.merchant_trade_no,p.scope,p.order_id,p.user_id,p.choose_payment,p.amount,p.status,p.trade_no,p.payment_type,p.bank_code,p.v_account,p.payment_no,p.card_last4,p.simulated,p.rtn_code,p.rtn_msg'
  + S.dateColumns('p', ['expire_at', 'paid_at', 'applied_at', 'queried_at', 'created_at']);

// ---------- what one payment covers ----------
// One order on its own, or every order of its 合併付款 group (order_payment_groups, 052; order_id = the group number):
// cash orders (goods / treatments, with commerce terms) are marked paid here; points-mall redemptions that owe a shipping
// fee are settled by the points mall (067: 'paid_online'), which reads the same paid row.
const missingTable = (e) => e && e.code === 'ER_NO_SUCH_TABLE';
const validId = (id) => { const s = String(id ?? ''); if (!/^[1-9]\d{0,9}$/.test(s)) fail('ORDER_NOT_FOUND', '找不到訂單', 404); return s; };
async function groupOf(c, orderId) {
  try { const [[g]] = await c.query('SELECT CAST(group_id AS CHAR) AS group_id FROM order_payment_groups WHERE order_id=?', [orderId]); return g ? g.group_id : null; }
  catch (e) { if (missingTable(e)) return null; throw e; }
}
async function split(c, ids) {
  const [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,payment_method FROM orders WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ids);
  return { cash: rows.filter((r) => r.payment_method !== 'points').map((r) => r.id), mall: rows.filter((r) => r.payment_method === 'points').map((r) => r.id) };
}
/** What paying for this order covers: { scope, key (= ecpay_payments.order_id), cash: [ids], mall: [ids] }. */
async function target(c, orderId) {
  const id = validId(orderId), groupId = await groupOf(c, id);
  if (!groupId) return { scope: 'order', key: id, ...(await split(c, [id])) };
  const [rows] = await c.query('SELECT CAST(order_id AS CHAR) AS id FROM order_payment_groups WHERE group_id=? ORDER BY order_id', [groupId]);
  return { scope: 'group', key: groupId, ...(await split(c, rows.map((r) => r.id))) };
}
/** The same for a payment row (scope / order_id as stored). */
async function covered(c, scope, key) {
  if (scope !== 'group') return { scope: 'order', key: String(key), ...(await split(c, [String(key)])) };
  const [rows] = await c.query('SELECT CAST(order_id AS CHAR) AS id FROM order_payment_groups WHERE group_id=? ORDER BY order_id', [String(key)]);
  return { scope: 'group', key: String(key), ...(await split(c, rows.length ? rows.map((r) => r.id) : [String(key)])) };
}
// Where the buyer comes back to: the order page (a group shows on any of its cash orders), or a redemption's own page.
function returnPath(t) {
  return t.cash.length ? `/orders?orderId=${t.cash[0]}` : `/member/points/mall/orders/${t.mall[0]}`;
}
// 067 applied: the points mall can take an online payment for a redemption's shipping fee.
async function mallReady(c) {
  const [[col]] = await c.query("SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='points_redemption_orders' AND COLUMN_NAME='payment_state'");
  return /'paid_online'/.test(String(col?.t || ''));
}
/** Only the owner (or an admin) may see or pay an order. Plain read. */
async function owned(c, orderId, actor) {
  const id = validId(orderId);
  const [[o]] = await c.query('SELECT user_id FROM orders WHERE id=?', [id]);
  if (!o || (actor && actor.role !== 'admin' && String(o.user_id) !== String(actor.id))) fail('ORDER_NOT_FOUND', '找不到訂單', 404);
  return id;
}
const lockMall = (c, id) => c.query('SELECT id FROM orders WHERE id=? FOR UPDATE', [id]);
// ECPay takes whole dollars only.
const cents = (v) => Math.round(Number(v) * 100);

// ---------- start a payment ----------
/**
 * The buyer chose 信用卡 / ATM / 超商代碼 for an unpaid order (and with it the rest of its 合併付款 group). Returns the
 * form the browser posts to ECPay ({ action, fields }). Only the owner (or an admin) may start it; one unpaid ATM /
 * 超商代碼 number at a time. Locks the cash orders (ascending), then the redemptions' order rows (as apply does).
 */
async function start(c, actor, orderId, { method } = {}, { cfg, now = new Date() } = {}) {
  if (!cfg?.enabled) fail('ECPAY_PAYMENT_DISABLED', '線上付款目前無法使用，請改用銀行轉帳', 503);
  if (!cfg.methods.includes(method)) fail('ECPAY_METHOD_INVALID', '請選擇付款方式');
  if (!(await require('./payment-settings').read(c)).enabled[method]) fail('ECPAY_METHOD_INVALID', '此付款方式目前未開放，請選擇其他付款方式', 409);
  await owned(c, orderId, actor);
  const t = await target(c, orderId);
  if (!t.cash.length && !t.mall.length) fail('ORDER_NOT_FOUND', '找不到訂單', 404);
  if (t.mall.length && !(await mallReady(c))) fail('ECPAY_NOT_ALLOWED', '兌換商品的運費目前請以銀行轉帳付款', 409);
  let total = 0, due = null, userId = null;
  const terms = [];
  const earlier = (sql) => { const d = new Date(P.fromSql(sql)); if (!due || d < due) due = d; };
  for (const id of t.cash) {
    const { order, terms: tm } = await S.locked(c, id, actor);
    if (order.payment_method !== 'bank_transfer') fail('ECPAY_NOT_ALLOWED', '此訂單不需要線上付款', 409);
    if (order.payment_status === '已付款') fail('ECPAY_ALREADY_PAID', t.scope === 'group' ? '這筆合併付款已付款' : '此訂單已付款', 409);
    if (order.order_status !== '待付款' || order.payment_status !== '未付款' || tm.reported_at)
      fail('ECPAY_NOT_ALLOWED', order.payment_status === '待確認' ? '已回報匯款，等待核對中，不能再線上付款' : '此訂單目前不能付款', 409);
    // 儲值金 (091): what the balance already paid is not paid again.
    total += cents(order.total_amount) - (await require('./stored-value').usedOn(c, id)) * 100; earlier(tm.payment_due_at); terms.push(tm); userId ??= order.user_id;
  }
  for (const id of t.mall) {
    await lockMall(c, id);
    const [[r]] = await c.query(`SELECT r.user_id,r.payment_state,r.shipping_fee,o.order_status,o.shipped_at${S.dateColumns('r', ['payment_due_at'])}
      FROM points_redemption_orders r JOIN orders o ON o.id=r.order_id WHERE r.order_id=?`, [id]);
    if (!r) fail('ORDER_NOT_FOUND', '找不到訂單', 404);
    if (r.payment_state === 'awaiting_review') fail('ECPAY_NOT_ALLOWED', '已回報匯款，等待核對中，不能再線上付款', 409);
    if (['paid', 'paid_online'].includes(r.payment_state)) fail('ECPAY_ALREADY_PAID', '此訂單已付款', 409);
    if (r.payment_state !== 'awaiting_payment' || !(Number(r.shipping_fee) > 0) || r.order_status !== '已成立' || r.shipped_at)
      fail('ECPAY_NOT_ALLOWED', '此訂單目前不能付款', 409);
    total += Number(r.shipping_fee) * 100; earlier(r.payment_due_at); userId ??= r.user_id;
  }
  const left = due.getTime() - now.getTime();
  if (left <= 0) fail('PAYMENT_DEADLINE_PASSED', '付款期限已過', 409);
  if (method !== 'Credit' && left < MIN_MINUTES * 60e3) fail('ECPAY_TOO_LATE', '付款期限將至，請改用信用卡付款', 409);
  const ids = [...t.cash, ...t.mall];
  const [[open]] = await c.query(`SELECT CAST(id AS CHAR) AS id,choose_payment FROM ecpay_payments WHERE status='awaiting_payment' AND (expire_at IS NULL OR expire_at>?)
    AND ((scope=? AND order_id=?) OR (scope='order' AND order_id IN (${ids.map(() => '?').join(',')}))) LIMIT 1`, [sqlNow(now), t.scope, t.key, ...ids]);
  if (open) fail('ECPAY_NUMBER_PENDING', `已取得${METHOD_NAME[open.choose_payment] || ''}繳費資訊，請依訂單頁的帳號或代碼繳費`, 409);
  if (total % 100) fail('ECPAY_AMOUNT_INVALID', '此訂單金額無法使用線上付款，請改用銀行轉帳', 409);
  const amount = wholeAmount(total / 100);
  // A card payment started near the deadline keeps the cash orders a little longer (a redemption's 24 hours are pinned;
  // the points mall does not expire it while this payment is open).
  if (method === 'Credit' && left < CREDIT_GRACE_MS) {
    const until = new Date(now.getTime() + CREDIT_GRACE_MS);
    for (const id of t.cash) await c.query('UPDATE commerce_order_terms SET payment_due_at=?,version=version+1 WHERE order_id=? AND payment_due_at<?', [sqlNow(until), id, sqlNow(until)]);
  }
  const merchantTradeNo = tradeNo(t.key, now.getTime());
  await c.query('INSERT INTO ecpay_payments(merchant_trade_no,scope,order_id,user_id,choose_payment,amount,status,created_at) VALUES(?,?,?,?,?,?,?,?)',
    [merchantTradeNo, t.scope, t.key, userId, method, amount, 'started', sqlNow(now)]);
  const params = {
    MerchantID: cfg.merchantId, MerchantTradeNo: merchantTradeNo, MerchantTradeDate: taipeiStamp(now),
    PaymentType: 'aio', TotalAmount: String(amount), TradeDesc: '網路訂單', ItemName: `訂單 ${[...(await require('./order-numbers').refsOf(c, ids)).values()].join('、')}`,
    ReturnURL: cfg.apiBase + '/api/payments/ecpay/notify', ChoosePayment: method, EncryptType: '1',
    ClientBackURL: cfg.site + returnPath(t),
  };
  if (method === 'Credit') Object.assign(params, { OrderResultURL: cfg.apiBase + '/api/payments/ecpay/result', NeedExtraPaidInfo: 'Y' });
  else {
    Object.assign(params, { PaymentInfoURL: cfg.apiBase + '/api/payments/ecpay/info', ClientRedirectURL: cfg.apiBase + '/api/payments/ecpay/result' });
    if (method === 'ATM') params.ExpireDate = '1';
    else params.StoreExpireDate = String(Math.min(CVS_MAX_MINUTES, Math.floor(left / 60e3)));
  }
  return { action: cfg.host + '/Cashier/AioCheckOut/V5', fields: signed(cfg, params), merchantTradeNo };
}

// ---------- receive a verified message ----------
// ATM: "2026/12/16" → that day 23:59:59 Taiwan time; 超商代碼: "2026/12/16 14:30:00". Returns a UTC SQL string or null.
function expiryOf(method, value) {
  const v = String(value || '').trim();
  if (method === 'ATM' && /^\d{4}\/\d{2}\/\d{2}$/.test(v)) return utcFromTaipei(v + ' 23:59:59');
  return utcFromTaipei(v);
}

/**
 * Apply one message from ECPay (source: notify / info / result) or the API's query (source: query; `fields` shaped like a
 * notice). The CheckMacValue must already be verified. Locks the covered orders first (as start does), then the payment.
 * Returns { known, paymentId, orderId, returnTo, status, applied?, reason?, mall? }. A paid payment that covers
 * redemptions is settled by the points mall (onPaid listeners are told after the caller commits).
 */
async function apply(c, cfg, fields, source, { now = new Date(), actor = null } = {}) {
  const no = String(fields.MerchantTradeNo || '');
  if (fields.MerchantID !== cfg.merchantId || !/^[A-Z0-9]{1,20}$/i.test(no)) return { known: false };
  const [[hint]] = await c.query('SELECT scope,CAST(order_id AS CHAR) AS order_id FROM ecpay_payments WHERE merchant_trade_no=?', [no]);
  // 儲值金 (091): a top-up's MerchantTradeNo starts with T and lives in stored_value_topups.
  if (!hint) return /^T/i.test(no) ? require('./stored-value').applyTopup(c, cfg, fields, source, { now }) : { known: false };
  const t = await covered(c, hint.scope, hint.order_id);
  for (const id of t.cash) await S.locked(c, id);
  for (const id of t.mall) await lockMall(c, id);
  const [[row]] = await c.query(`SELECT ${PAYMENT_COLUMNS} FROM ecpay_payments p WHERE merchant_trade_no=? FOR UPDATE`, [no]);
  const code = Number(fields.RtnCode);
  const msg = typeof fields.RtnMsg === 'string' ? fields.RtnMsg.slice(0, 200) : null;
  await c.query('INSERT INTO ecpay_payment_events(payment_id,source,rtn_code,rtn_msg,fields,received_at) VALUES(?,?,?,?,?,?)',
    [row.id, source, Number.isInteger(code) ? code : null, msg, JSON.stringify(kept(fields)), sqlNow(now)]);
  const result = { known: true, paymentId: row.id, orderId: t.cash[0] || t.mall[0] || String(row.order_id), returnTo: returnPath(t), status: row.status, mall: t.mall.length > 0 };
  if (row.status === 'paid') return { ...result, reason: 'already_recorded' };
  const tradeNoValue = /^[A-Za-z0-9]{1,20}$/.test(fields.TradeNo || '') ? fields.TradeNo : null;
  const paymentType = /^[A-Za-z0-9_]{1,50}$/.test(fields.PaymentType || '') ? fields.PaymentType : null;

  if (code === PAID) {
    if (Number(fields.TradeAmt) !== Number(row.amount)) {
      console.error({ event: 'ecpay_amount_mismatch', paymentId: row.id });
      return { ...result, reason: 'amount_mismatch' };
    }
    const simulated = String(fields.SimulatePaid || '0') === '1';
    if (simulated && cfg.mode !== 'stage') return { ...result, reason: 'simulated_ignored' };
    const paidAt = utcFromTaipei(fields.PaymentDate) || sqlNow(now);
    const card = /^\d{4}$/.test(fields.card4no || '') ? fields.card4no : null;
    const O = require('./commerce-orders');
    let applied = true, reason, pendingBankReport = false;
    for (const id of t.cash) {
      const r = await O.confirmOnlinePayment(c, id, { paidAt: P.fromSql(paidAt), tradeNo: tradeNoValue, actor }, now);
      if (!r.applied) { applied = false; reason ??= r.reason; }
      if (r.pendingBankReport) pendingBankReport = true;
    }
    // Redemptions: the points mall settles one still awaiting its fee; anything else (cancelled, reported by transfer) needs the admin.
    for (const id of t.mall) {
      const [[r]] = await c.query('SELECT payment_state FROM points_redemption_orders WHERE order_id=?', [id]);
      if (!['awaiting_payment', 'paid_online'].includes(r?.payment_state)) { applied = false; reason ??= 'redemption_not_awaiting_payment'; }
    }
    await c.query(`UPDATE ecpay_payments SET status='paid',paid_at=?,trade_no=COALESCE(?,trade_no),payment_type=COALESCE(?,payment_type),card_last4=COALESCE(?,card_last4),
      simulated=?,applied_at=?,rtn_code=?,rtn_msg=?,version=version+1 WHERE id=?`,
    [paidAt, tradeNoValue, paymentType, card, simulated ? 1 : 0, applied ? sqlNow(now) : null, code, msg, row.id]);
    if (!applied) console.error({ event: 'ecpay_paid_needs_review', paymentId: row.id, reason });
    return { ...result, status: 'paid', applied, reason, pendingBankReport };
  }

  if ((code === ATM_ISSUED && row.choose_payment === 'ATM') || (code === CVS_ISSUED && row.choose_payment === 'CVS')) {
    if (Number(fields.TradeAmt) !== Number(row.amount)) return { ...result, reason: 'amount_mismatch' };
    const expire = expiryOf(row.choose_payment, fields.ExpireDate);
    const bank = /^\d{3}$/.test(fields.BankCode || '') ? fields.BankCode : null;
    const account = /^\d{6,16}$/.test(fields.vAccount || '') ? fields.vAccount : null;
    const paymentNo = /^[A-Za-z0-9]{6,14}$/.test(fields.PaymentNo || '') ? fields.PaymentNo : null;
    if (row.choose_payment === 'ATM' ? !(bank && account) : !paymentNo) return { ...result, reason: 'incomplete' };
    await c.query(`UPDATE ecpay_payments SET status='awaiting_payment',trade_no=COALESCE(?,trade_no),payment_type=COALESCE(?,payment_type),bank_code=?,v_account=?,payment_no=?,
      expire_at=?,rtn_code=?,rtn_msg=?,version=version+1 WHERE id=?`,
    [tradeNoValue, paymentType, bank, account, paymentNo, expire, code, msg, row.id]);
    // The buyer may pay until ECPay's deadline for this number: move the cash orders' deadline there (never earlier).
    // A redemption's 24 hours are pinned; the points mall keeps it while this number is open.
    if (expire) for (const id of t.cash) await c.query(`UPDATE commerce_order_terms t JOIN orders o ON o.id=t.order_id SET t.payment_due_at=?,t.version=t.version+1
      WHERE t.order_id=? AND t.payment_due_at<? AND o.order_status='待付款' AND o.payment_status='未付款'`, [expire, id, expire]);
    return { ...result, status: 'awaiting_payment' };
  }

  // 10300066: ECPay is still confirming a card payment; anything else on a payment that is not paid is a failure.
  if (code === 10300066 || source === 'query') return result;
  if (row.status === 'started' || source === 'info') {
    await c.query("UPDATE ecpay_payments SET status='failed',trade_no=COALESCE(?,trade_no),rtn_code=?,rtn_msg=?,version=version+1 WHERE id=? AND status<>'paid'",
      [tradeNoValue, Number.isInteger(code) ? code : null, msg, row.id]);
    return { ...result, status: 'failed' };
  }
  return result;
}
// The points mall (another account and pool, same process) settles redemptions after a payment is recorded paid.
const paidListeners = new Set();
function onPaid(fn) { paidListeners.add(fn); return () => paidListeners.delete(fn); }
function paidRecorded(result) {
  if (!result?.known || result.status !== 'paid' || !result.mall) return;
  for (const fn of paidListeners) { try { fn(result); } catch { /* the mall's timer settles it */ } }
}

// ---------- QueryTradeInfo ----------
const parsePairs = (text) => Object.fromEntries(new URLSearchParams(text));
/** Ask ECPay about one payment (network only, no database). Returns the verified fields ECPay answered. */
async function queryTrade(cfg, merchantTradeNo, { fetchImpl = fetch, now = Date.now() } = {}) {
  const params = signed(cfg, { MerchantID: cfg.merchantId, MerchantTradeNo: merchantTradeNo, TimeStamp: String(Math.floor(now / 1000)) });
  let res;
  try {
    res = await fetchImpl(cfg.host + '/Cashier/QueryTradeInfo/V5', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(20000),
    });
  } catch { fail('ECPAY_PROVIDER_ERROR', '付款系統暫時無法連線，請稍後再試', 502); }
  if (res.status === 403) fail('ECPAY_RATE_LIMITED', '查詢太頻繁，暫停查詢約 30 分鐘', 429);
  const text = (await res.text()).trim();
  if (!res.ok) fail('ECPAY_PROVIDER_ERROR', `付款系統暫時無法連線（HTTP ${res.status}）`, 502);
  const fields = parsePairs(text);
  if (!fields.CheckMacValue || !verify(cfg, fields)) fail('ECPAY_PROVIDER_ERROR', '付款系統回覆的檢查碼不符', 502);
  if (fields.MerchantTradeNo !== merchantTradeNo) fail('ECPAY_PROVIDER_ERROR', '付款系統回覆的訂單編號不符', 502);
  return fields;
}
// A query answer, shaped like a notice for apply(): TradeStatus 1 = paid, 10200095 = not completed, 0 = not paid yet.
function noticeFromQuery(fields) {
  const status = String(fields.TradeStatus || '');
  if (status === '1') return { ...fields, RtnCode: String(PAID), RtnMsg: '查詢：已付款' };
  if (status === '10200095') return { ...fields, RtnCode: '10200095', RtnMsg: '查詢：交易未完成' };
  return { ...fields, RtnCode: '0', RtnMsg: '查詢：尚未付款' };
}

/**
 * Query one payment and apply the answer: the buyer came back without a result, the admin pressed 向綠界查詢, or the
 * worker's sweep. Network outside any transaction, then one transaction to apply. 10200095 on a card payment that was
 * started more than 20 minutes ago marks it failed (the buyer left ECPay's page).
 */
async function refresh(pool, cfg, merchantTradeNo, { fetchImpl, now = () => new Date(), actor = null } = {}) {
  const at = now();
  const fields = await queryTrade(cfg, merchantTradeNo, { fetchImpl, now: at.getTime() });
  const result = await S.transaction(pool, async (c) => {
    const notice = noticeFromQuery(fields);
    const result = await apply(c, cfg, notice, 'query', { now: at, actor });
    if (result.known) await c.query('UPDATE ecpay_payments SET queried_at=? WHERE merchant_trade_no=?', [sqlNow(at), merchantTradeNo]);
    if (result.known && notice.RtnCode === '10200095') {
      await c.query("UPDATE ecpay_payments SET status='failed',rtn_code=10200095,rtn_msg=?,version=version+1 WHERE merchant_trade_no=? AND status='started' AND choose_payment='Credit' AND created_at<?",
        ['交易未完成', merchantTradeNo, sqlNow(new Date(at.getTime() - 20 * 60e3))]);
    }
    return result;
  });
  paidRecorded(result);
  return result;
}

/**
 * Worker sweep (every few minutes): payments whose result may have been missed — card payments started 10 minutes to
 * 3 hours ago, and ATM / 超商代碼 numbers whose deadline is within the next hour or passed in the last day — each asked
 * at most every 10 minutes, at most `limit` per run (ECPay blocks frequent queries).
 */
async function sweep(pool, cfg, { fetchImpl, now = () => new Date(), limit = 5 } = {}) {
  if (!cfg?.enabled) return { status: 'disabled' };
  const at = now(), ago = (ms) => sqlNow(new Date(at.getTime() - ms));
  let rows;
  try {
    rows = await S.transaction(pool, async (c) => (await c.query(`SELECT merchant_trade_no FROM ecpay_payments
      WHERE ((status='started' AND choose_payment='Credit' AND created_at BETWEEN ? AND ?)
        OR (status='awaiting_payment' AND expire_at BETWEEN ? AND ?))
        AND (queried_at IS NULL OR queried_at<?) ORDER BY id LIMIT ?`,
    [ago(3 * 3600e3), ago(10 * 60e3), ago(86400e3), sqlNow(new Date(at.getTime() + 3600e3)), ago(10 * 60e3), limit]))[0]);
  } catch (e) { if (e.code === 'ER_NO_SUCH_TABLE') return { status: 'schema_missing' }; throw e; }
  const out = { status: 'processed', checked: 0, paid: 0, errors: 0 };
  for (const r of rows) {
    try {
      const res = await refresh(pool, cfg, r.merchant_trade_no, { fetchImpl, now: () => at });
      out.checked++; if (res.status === 'paid' && res.applied) out.paid++;
    } catch (e) {
      out.errors++;
      if (e.code === 'ECPAY_RATE_LIMITED') break;
    }
  }
  return out;
}

// ---------- reading ----------
// What the buyer (and the admin) see about an order's online payments, newest first.
function serialize(row, { admin = false } = {}) {
  const out = {
    id: row.id, method: row.choose_payment, methodName: METHOD_NAME[row.choose_payment], amount: Number(row.amount), status: row.status,
    group: row.scope === 'group',
    bankCode: row.bank_code || null, vAccount: row.v_account || null, paymentNo: row.payment_no || null,
    expireAt: isoOrNull(row.expire_at), paidAt: isoOrNull(row.paid_at), cardLast4: row.card_last4 || null, createdAt: isoOrNull(row.created_at),
  };
  if (admin) Object.assign(out, {
    merchantTradeNo: row.merchant_trade_no, tradeNo: row.trade_no || null, paymentType: row.payment_type || null,
    simulated: !!Number(row.simulated), applied: !!row.applied_at, needsReview: row.status === 'paid' && !row.applied_at && !row.settled_note,
    settled: row.settled_note ? { note: row.settled_note, at: isoOrNull(row.settled_at) } : null,
    rtnCode: row.rtn_code ?? null, rtnMsg: row.rtn_msg || null, queriedAt: isoOrNull(row.queried_at),
  });
  return out;
}
// An order's own payments and its 合併付款 group's.
const COVERS = "((p.scope='order' AND p.order_id=?) OR (p.scope='group' AND p.order_id=?))";
async function forOrder(c, orderId, { admin = false } = {}) {
  try {
    const id = validId(orderId), groupId = (await groupOf(c, id)) || '0';
    const [rows] = await c.query(`SELECT ${PAYMENT_COLUMNS} FROM ecpay_payments p WHERE ${COVERS} ORDER BY p.id DESC LIMIT 20`, [id, groupId]);
    if (admin) await withSettlements(c, rows);
    return rows.map((r) => serialize(r, { admin }));
  } catch (e) { if (missingTable(e)) return []; throw e; }
}
/** The newest payment still open (started or waiting to be paid) for this order or its group, or null. */
async function latestOpen(c, orderId) {
  const id = validId(orderId), groupId = (await groupOf(c, id)) || '0';
  const [[row]] = await c.query(`SELECT p.merchant_trade_no,p.status${S.dateColumns('p', ['queried_at'])} FROM ecpay_payments p
    WHERE ${COVERS} AND p.status IN ('started','awaiting_payment') ORDER BY p.id DESC LIMIT 1`, [id, groupId]);
  return row || null;
}
/**
 * Cancelling: refused while the member can still pay (an ATM account / 超商代碼 before its deadline) or a payment was
 * started less than 30 minutes ago (the buyer may be on the payment page), for this order or its 合併付款 group —
 * otherwise money could arrive for a cancelled order. Plain read; the caller holds the order locks.
 */
async function assertNoOpenPayment(c, orderId, now = new Date()) {
  let row;
  try {
    const id = validId(orderId), groupId = (await groupOf(c, id)) || '0';
    [[row]] = await c.query(`SELECT p.choose_payment,p.status FROM ecpay_payments p WHERE ${COVERS}
      AND ((p.status='awaiting_payment' AND (p.expire_at IS NULL OR p.expire_at>?)) OR (p.status='started' AND p.created_at>?)) ORDER BY p.id DESC LIMIT 1`,
    [id, groupId, sqlNow(now), sqlNow(new Date(now.getTime() - 30 * 60e3))]);
  } catch (e) { if (missingTable(e)) return; throw e; }
  if (!row) return;
  if (row.status === 'awaiting_payment') {
    fail('ORDER_PAYMENT_OPEN', `已取得${row.choose_payment === 'CVS' ? '超商代碼' : ' ATM 繳費帳號'}，繳費期限前不能取消訂單；如不需要，不繳費即可，期限過後訂單會自動取消。`, 409);
  }
  fail('ORDER_PAYMENT_OPEN', '付款正在處理中，請約 30 分鐘後再取消訂單。', 409);
}
// For order lists: each order's paid online payment (own or group), or else its number waiting to be paid ({ method, methodName, status }).
async function latestForOrders(c, orderIds) {
  const ids = [...new Set(orderIds.map(String).filter((x) => /^[1-9]\d{0,9}$/.test(x)))];
  const out = new Map();
  if (!ids.length) return out;
  const list = (a) => a.map(() => '?').join(',');
  try {
    const groups = new Map();
    try {
      const [g] = await c.query(`SELECT CAST(order_id AS CHAR) AS order_id,CAST(group_id AS CHAR) AS group_id FROM order_payment_groups WHERE order_id IN (${list(ids)})`, ids);
      for (const r of g) groups.set(r.order_id, r.group_id);
    } catch (e) { if (!missingTable(e)) throw e; }
    const groupIds = [...new Set(groups.values())];
    const [rows] = await c.query(`SELECT scope,CAST(order_id AS CHAR) AS order_id,choose_payment,status FROM ecpay_payments
      WHERE status IN ('paid','awaiting_payment') AND ((scope='order' AND order_id IN (${list(ids)}))${groupIds.length ? ` OR (scope='group' AND order_id IN (${list(groupIds)}))` : ''})
      ORDER BY status='paid',id`, [...ids, ...groupIds]);
    const item = (r) => ({ method: r.choose_payment, methodName: METHOD_NAME[r.choose_payment], status: r.status, group: r.scope === 'group' });
    for (const r of rows) {
      if (r.scope === 'order') { if (ids.includes(r.order_id)) out.set(r.order_id, item(r)); continue; }
      for (const [orderId, groupId] of groups) if (groupId === r.order_id) out.set(orderId, item(r));
    }
  } catch (e) { if (!missingTable(e)) throw e; }
  return out;
}
async function byId(c, id) {
  if (!/^[1-9]\d{0,18}$/.test(String(id))) fail('ECPAY_PAYMENT_NOT_FOUND', '找不到這筆線上付款', 404);
  const [[row]] = await c.query(`SELECT ${PAYMENT_COLUMNS} FROM ecpay_payments p WHERE p.id=?`, [String(id)]);
  if (!row) fail('ECPAY_PAYMENT_NOT_FOUND', '找不到這筆線上付款', 404);
  return row;
}

// ---------- paid but not put on an order (the admin settles it by hand) ----------
// 070 ecpay_payment_settlements: what the admin did about a payment that came back paid for an order already cancelled
// or paid another way. Without 070 nothing is settled yet and settling is refused.
async function withSettlements(c, rows) {
  const ids = rows.filter((r) => r.status === 'paid' && !r.applied_at).map((r) => String(r.id));
  if (!ids.length) return rows;
  try {
    const [found] = await c.query(`SELECT CAST(payment_id AS CHAR) AS id,note${S.dateColumns('s', ['settled_at'])} FROM ecpay_payment_settlements s WHERE payment_id IN (${ids.map(() => '?').join(',')})`, ids);
    const by = new Map(found.map((f) => [f.id, f]));
    for (const r of rows) { const f = by.get(String(r.id)); if (f) Object.assign(r, { settled_note: f.note, settled_at: f.settled_at }); }
  } catch (e) { if (!missingTable(e)) throw e; }
  return rows;
}
/** Payments paid at ECPay but not on any order and not yet settled, oldest first (今日待辦 and 付款核對). */
async function unapplied(c) {
  let rows;
  try { [rows] = await c.query(`SELECT ${PAYMENT_COLUMNS} FROM ecpay_payments p WHERE p.status='paid' AND p.applied_at IS NULL ORDER BY p.id LIMIT 100`); }
  catch (e) { if (missingTable(e)) return []; throw e; }
  await withSettlements(c, rows);
  return rows.filter((r) => !r.settled_note).map((r) => ({ ...serialize(r, { admin: true }), orderId: String(r.order_id) }));
}
/** The admin writes down how a paid-but-unapplied payment was settled (e.g. refunded in ECPay's back office). */
async function settle(c, actor, paymentId, note) {
  const text = typeof note === 'string' ? note.trim() : '';
  if (!text || text.length > 200) fail('ECPAY_SETTLE_NOTE', '請填寫處理方式（200 字以內），例如「已於綠界後台退刷」', 400);
  if (!/^[1-9]\d{0,18}$/.test(String(paymentId))) fail('ECPAY_PAYMENT_NOT_FOUND', '找不到這筆線上付款', 404);
  const [[row]] = await c.query(`SELECT ${PAYMENT_COLUMNS} FROM ecpay_payments p WHERE p.id=? FOR UPDATE`, [String(paymentId)]);
  if (!row) fail('ECPAY_PAYMENT_NOT_FOUND', '找不到這筆線上付款', 404);
  if (row.status !== 'paid' || row.applied_at) fail('ECPAY_SETTLE_NOT_NEEDED', '這筆付款已入帳到訂單，不需要人工處理', 409);
  await withSettlements(c, [row]);
  if (row.settled_note) fail('ECPAY_SETTLE_DONE', '這筆付款已登錄處理方式', 409);
  try { await c.query('INSERT INTO ecpay_payment_settlements(payment_id,note,settled_by,settled_at) VALUES(?,?,?,UTC_TIMESTAMP(3))', [String(row.id), text, actor.id]); }
  catch (e) { if (missingTable(e)) fail('ECPAY_SETTLE_UNAVAILABLE', '尚未套用 070，無法登錄處理方式', 503); throw e; }
  await S.audit(c, actor, row.order_id, 'ecpay_payment_settled', { paymentId: String(row.id), tradeNo: row.trade_no || null, amount: Number(row.amount), note: text });
  return serialize({ ...row, settled_note: text, settled_at: new Date().toISOString() }, { admin: true });
}

module.exports = {
  METHODS, METHOD_NAME, HOSTS, PAID, ATM_ISSUED, CVS_ISSUED, MIN_MINUTES, CREDIT_GRACE_MS,
  config, requireConfig, macValue, signed, verify, tradeNo, expiryOf, target, owned, start, apply, onPaid, paidRecorded,
  queryTrade, noticeFromQuery, refresh, sweep, serialize, forOrder, latestOpen, assertNoOpenPayment, latestForOrders, byId, unapplied, settle, withSettlements,
};
