'use strict';
/**
 * 付款方式 settings (schema 068, 後台 › 付款方式): which ways to pay the admin has switched on.
 *   bank_transfer     銀行轉帳 (pay to the shop's account, then 匯款回報)
 *   Credit/ATM/CVS    綠界金流 信用卡 / ATM 虛擬帳號 / 超商代碼
 *   cash_on_delivery  超商取貨付款: 綠界物流 C2C collects the order total when the buyer picks the parcel up
 * No row = the default (on, except cash_on_delivery). The environment still decides what can work at all (綠界金流 /
 * 綠界物流 switched on with valid keys); a switch here only narrows it. Before 068 every way keeps its default.
 */
const METHODS = Object.freeze(['bank_transfer', 'Credit', 'ATM', 'CVS', 'cash_on_delivery']);
const DEFAULTS = Object.freeze({ bank_transfer: true, Credit: true, ATM: true, CVS: true, cash_on_delivery: false });
const NAMES = Object.freeze({ bank_transfer: '銀行轉帳', Credit: '信用卡', ATM: 'ATM 轉帳', CVS: '超商代碼', cash_on_delivery: '超商取貨付款' });
/** 綠界物流 collects at most this much at pickup (GoodsAmount = CollectionAmount, 1-20,000). */
const COD_MAX = 20000;
/**
 * 棄單控管: a buyer whose 超商取貨付款 parcels came back unclaimed COD_RETURN_LIMIT times within COD_RETURN_DAYS may not
 * use it again (other ways to pay stay open). The same buyer = the same account, receiver mobile or e-mail, so a guest
 * checking out again is counted too. COD_RETURN_REASON is the reason the automatic cancellation writes.
 */
const COD_RETURN_REASON = '超商取貨付款未取件，包裹已退回';
const COD_RETURN_LIMIT = 2;
/** Shown when an order is refused; COD_BLOCKED_REASON is the short form under the checkout's ways to pay. */
const COD_BLOCKED_MESSAGE = '您有多筆超商取貨付款訂單未取件，目前無法使用超商取貨付款，請改用其他付款方式';
const COD_BLOCKED_REASON = '您有多筆訂單逾期未取件，目前無法使用';
const COD_RETURN_DAYS = 365;
async function codReturns(c, { userId, phone, email }) {
  const [[r]] = await c.query(`SELECT COUNT(*) AS n FROM orders WHERE payment_method='cash_on_delivery' AND created_at>=NOW()-INTERVAL ${COD_RETURN_DAYS} DAY
AND order_status='已取消' AND cancel_reason=? AND (user_id=? OR receiver_phone=? OR (receiver_email<>'' AND receiver_email=?))`,
  [COD_RETURN_REASON, userId, String(phone || ''), String(email || '')]);
  return Number(r?.n || 0);
}

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }
const missingTable = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_TABLEACCESS_DENIED_ERROR');

/** { method: enabled } for every method (defaults filled in), plus whether 068 is applied. */
async function read(c) {
  const out = { ...DEFAULTS };
  let ready = true;
  const rows = {};
  try {
    const [list] = await c.query("SELECT method,enabled,CAST(version AS CHAR) AS version,DATE_FORMAT(updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at FROM payment_method_settings");
    for (const r of list) if (METHODS.includes(r.method)) { out[r.method] = !!Number(r.enabled); rows[r.method] = r; }
  } catch (e) { if (!missingTable(e)) throw e; ready = false; }
  return { enabled: out, rows, ready };
}

/** What can work at all, from the environment (and the checkout approval for bank transfer). */
function available(env = process.env) {
  const pay = require('./ecpay-payments').config(env);
  const logistics = require('./ecpay-logistics').config(env);
  const online = pay.enabled ? pay.methods : [];
  return {
    bank_transfer: { ok: true },
    Credit: online.includes('Credit') ? { ok: true } : { ok: false, reason: pay.enabled ? '環境檔的 ECPAY_PAYMENT_METHODS 未包含信用卡' : '綠界金流未啟用（環境檔）' },
    ATM: online.includes('ATM') ? { ok: true } : { ok: false, reason: pay.enabled ? '環境檔的 ECPAY_PAYMENT_METHODS 未包含 ATM' : '綠界金流未啟用（環境檔）' },
    CVS: online.includes('CVS') ? { ok: true } : { ok: false, reason: pay.enabled ? '環境檔的 ECPAY_PAYMENT_METHODS 未包含超商代碼' : '綠界金流未啟用（環境檔）' },
    cash_on_delivery: logistics.enabled ? { ok: true } : { ok: false, reason: '綠界物流未啟用（環境檔）' },
  };
}

/** The ways a buyer may use now: switched on here and able to work. */
async function effective(c, env = process.env) {
  const { enabled } = await read(c);
  const can = available(env);
  const on = (m) => enabled[m] && can[m].ok;
  return { bankTransfer: on('bank_transfer'), online: ['Credit', 'ATM', 'CVS'].filter(on), cashOnDelivery: on('cash_on_delivery') };
}

/** 後台 › 付款方式: each method with its switch, whether it can work, and why not. */
async function adminView(c, env = process.env) {
  const { enabled, rows, ready } = await read(c);
  const can = available(env);
  return {
    ready,
    items: METHODS.map((m) => ({
      method: m, name: NAMES[m], enabled: enabled[m], available: can[m].ok, reason: can[m].ok ? null : can[m].reason,
      active: enabled[m] && can[m].ok, version: rows[m]?.version ?? null, updatedAt: rows[m]?.updated_at ?? null,
    })),
  };
}

/** Switch one method on or off (admin). `version` = the row's version as read (null when it had no row yet). */
async function update(c, actor, body) {
  if (actor?.role !== 'admin') fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  const keys = Object.keys(body || {});
  if (keys.some((k) => !['method', 'enabled', 'version'].includes(k))) fail('PAYMENT_SETTING_INVALID', '設定資料不正確');
  const { method, enabled, version } = body;
  if (!METHODS.includes(method) || typeof enabled !== 'boolean') fail('PAYMENT_SETTING_INVALID', '設定資料不正確');
  if (version !== null && version !== undefined && !/^\d{1,10}$/.test(String(version))) fail('PAYMENT_SETTING_INVALID', '設定資料不正確');
  const { ready } = await read(c);
  if (!ready) fail('PAYMENT_SETTINGS_SCHEMA_MISSING', '資料庫尚未套用 068，付款方式暫時只能維持預設', 503);
  const [[row]] = await c.query('SELECT enabled,CAST(version AS CHAR) AS version FROM payment_method_settings WHERE method=? FOR UPDATE', [method]);
  if ((row ? row.version : null) !== (version === undefined || version === null ? null : String(version)))
    fail('PAYMENT_SETTING_CONFLICT', '付款方式剛被變更，請重新整理後再試', 409);
  if (row) await c.query('UPDATE payment_method_settings SET enabled=?,updated_by=?,updated_at=UTC_TIMESTAMP(3),version=version+1 WHERE method=?', [enabled ? 1 : 0, actor.id, method]);
  else await c.query('INSERT INTO payment_method_settings(method,enabled,updated_by,updated_at,version) VALUES(?,?,?,UTC_TIMESTAMP(3),1)', [method, enabled ? 1 : 0, actor.id]);
  return { method, enabled };
}

module.exports = { METHODS, DEFAULTS, NAMES, COD_MAX, COD_RETURN_REASON, COD_RETURN_LIMIT, COD_RETURN_DAYS, COD_BLOCKED_MESSAGE, COD_BLOCKED_REASON, codReturns, read, available, effective, adminView, update };
