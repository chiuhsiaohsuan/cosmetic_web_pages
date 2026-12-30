'use strict';
/**
 * 信用卡刷退 through 綠界金流 (schema 069): the admin approves a 退款 of an order paid by card on ECPay, and the money
 * goes back to the card through CreditDetail/DoAction instead of ECPay's back office.
 *
 * Source: developers.ecpay.com.tw 2883.md (信用卡請款與退款) and 2885.md (信用卡請退款功能), read 2026-12-16.
 *   POST {host}/CreditDetail/DoAction, form-urlencoded: MerchantID, MerchantTradeNo, TradeNo, Action, TotalAmount,
 *   CheckMacValue (SHA256, as AioCheckOut). Answer: MerchantID, MerchantTradeNo, TradeNo, RtnCode (1 = success), RtnMsg.
 *   Action R 退刷 needs a closed trade (要關帳 / 已關帳) and may be partial (the total of refunds ≤ the trade amount).
 *   Before ECPay closes the trade (已授權, the evening of the payment day) only the whole authorisation can be dropped:
 *   N 放棄; in 要關帳 a whole refund is E 取消關帳 then N. Installment and bonus-point trades refund whole only (we use
 *   neither). Not between 20:15 and 20:30 (ECPay's daily closing). On ECPay's stage server (rehearsal
 *   2026-12-16) a fresh test-card payment answered R with a refusal and N with RtnCode 1 "Succeeded." (key=value).
 *
 * Steps: R first; if refused and this refund is the whole trade, N; if that is refused too, E then N. A refused step
 * moved no money. Every attempt is written as 'sending' before ECPay is asked; an answer that never came back leaves
 * it 'sending' and it is never sent again (the admin checks ECPay's back office and approves by hand).
 * Switch: ECPAY_CARD_REFUND_ENABLED=true (with 綠界金流 configured). Off = the page keeps the manual instructions.
 */
const P = require('./commerce-policy'), S = require('./commerce-store'), O = require('./commerce-orders');
const E = require('./ecpay-payments');

const ACTIONS = ['R', 'N', 'E'];
function fail(code, message, status = 409) { throw Object.assign(Error(message), { code, status }); }
const missingTable = (e) => e?.code === 'ER_NO_SUCH_TABLE' || e?.errno === 1146;

function enabled(env = process.env) {
  return env.ECPAY_CARD_REFUND_ENABLED === 'true' && E.config(env).enabled;
}
/** 20:15–20:30 Taipei: ECPay closes the day's card trades; DoAction must not be called. */
function closingWindow(now) {
  const t = new Date(now.getTime() + 8 * 3600e3), m = t.getUTCHours() * 60 + t.getUTCMinutes();
  return m >= 20 * 60 + 15 && m < 20 * 60 + 30;
}
/** The answer is key=value pairs (or "1|OK" in older replies). Returns { code, msg } or null when it cannot be read. */
function parseAnswer(cfg, text) {
  const s = String(text || '').trim();
  if (/^\d+\|/.test(s)) { const [code, ...rest] = s.split('|'); return { code: Number(code), msg: rest.join('|').slice(0, 200) }; }
  if (!s.includes('=')) return null;
  const f = Object.fromEntries(new URLSearchParams(s));
  if (f.CheckMacValue && !E.verify(cfg, f)) return null;
  if (f.MerchantID && f.MerchantID !== cfg.merchantId) return null;
  const code = Number(f.RtnCode);
  return Number.isInteger(code) ? { code, msg: String(f.RtnMsg || '').slice(0, 200) } : null;
}
/** One DoAction call. { ok, code, msg } when ECPay answered; throws OUTCOME_UNKNOWN when it may or may not have acted. */
async function doAction(cfg, payment, action, amount, fetchImpl = fetch) {
  if (!ACTIONS.includes(action)) throw Error('bad action');
  const params = E.signed(cfg, { MerchantID: cfg.merchantId, MerchantTradeNo: payment.merchant_trade_no, TradeNo: payment.trade_no, Action: action, TotalAmount: String(amount) });
  let res;
  try {
    res = await fetchImpl(cfg.host + '/CreditDetail/DoAction', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(20000),
    });
  } catch { fail('CARD_REFUND_OUTCOME_UNKNOWN', 'unknown', 502); }
  if (res.status === 403) return { ok: false, code: null, msg: '綠界暫停受理（呼叫太頻繁），請約 30 分鐘後再試' };
  if (!res.ok) fail('CARD_REFUND_OUTCOME_UNKNOWN', 'unknown', 502);
  const a = parseAnswer(cfg, await res.text());
  if (!a) fail('CARD_REFUND_OUTCOME_UNKNOWN', 'unknown', 502);
  return { ok: a.code === 1, code: a.code, msg: a.msg };
}

// The paid card payment that covers this order (its own, or its 合併付款 group's).
async function cardPayment(c, orderId) {
  const [[g]] = await c.query('SELECT CAST(group_id AS CHAR) AS group_id FROM order_payment_groups WHERE order_id=?', [String(orderId)]).catch((e) => { if (missingTable(e)) return [[]]; throw e; });
  const [[p]] = await c.query(`SELECT CAST(id AS CHAR) AS id,merchant_trade_no,trade_no,amount,choose_payment,simulated${S.dateColumns('ecpay_payments', ['paid_at'])} FROM ecpay_payments
    WHERE status='paid' AND applied_at IS NOT NULL AND ((scope='order' AND order_id=?) OR (scope='group' AND order_id=?)) ORDER BY id DESC LIMIT 1`, [String(orderId), g?.group_id || '0']);
  return p || null;
}

/** For the 退款審核 list: whether 刷退 is switched on, and each refund's attempt. */
async function forRefunds(c, env, refundIds) {
  const on = enabled(env), out = new Map();
  if (!refundIds.length) return { enabled: on, attempts: out };
  try {
    const [rows] = await c.query(`SELECT CAST(refund_id AS CHAR) AS refund_id,amount,status,actions,rtn_code,rtn_msg${S.dateColumns('r', ['created_at', 'finished_at'])}
      FROM ecpay_card_refunds r WHERE refund_id IN (?)`, [refundIds]);
    for (const r of rows) out.set(r.refund_id, { amount: Number(r.amount), status: r.status, actions: r.actions, rtnCode: r.rtn_code, rtnMsg: r.rtn_msg, createdAt: r.created_at, finishedAt: r.finished_at });
    return { enabled: on, attempts: out };
  } catch (e) { if (missingTable(e)) return { enabled: false, attempts: out }; throw e; }
}

/**
 * 退款審核 list: a part of a card payment can be refunded only after ECPay closed the trade (the evening of the payment
 * day, Taipei time), so a waiting refund that is less than the card payment made today says from which day (YYYY-MM-DD).
 */
const taipeiDay = (d) => new Date(new Date(d).getTime() + 8 * 3600e3).toISOString().slice(0, 10);
async function retryDays(c, refunds, now = new Date()) {
  const out = new Map(), today = taipeiDay(now);
  for (const r of refunds) {
    if (r.status !== 'requested') continue;
    let p;
    try { p = await cardPayment(c, r.order_id); } catch (e) { if (missingTable(e)) return out; throw e; }
    if (!p || p.choose_payment !== 'Credit' || !p.paid_at) continue;
    const total = Number(r.goods_amount) + Number(r.shipping_amount);
    if (total >= Number(p.amount) || taipeiDay(P.fromSql(p.paid_at)) !== today) continue;
    out.set(String(r.id), new Date(Date.parse(today + 'T00:00:00Z') + 86400e3).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * 刷退並核准: send the refund to the card, then approve the 退款 (points recovered, member notified) with the
 * reference 綠界刷退 + ECPay's trade number. Returns the approval's result and the steps sent.
 */
async function refund(pool, actor, refundId, { env = process.env, fetchImpl = fetch, now = () => new Date() } = {}) {
  if (actor.role !== 'admin') fail('ADMIN_REQUIRED', '需要管理員權限', 403);
  if (!enabled(env)) fail('CARD_REFUND_DISABLED', '線上刷退尚未啟用，請到綠界廠商後台退刷後手動登錄', 503);
  const cfg = E.config(env);
  if (!/^[1-9]\d{0,18}$/.test(String(refundId))) fail('REFUND_NOT_FOUND', '找不到退款', 404);

  // 1. Check and write 'sending' (or find it already done: approve only).
  const prep = await S.transaction(pool, async (c) => {
    const [[hint]] = await c.query('SELECT CAST(order_id AS CHAR) AS order_id FROM commerce_refunds WHERE id=?', [String(refundId)]);
    if (!hint) fail('REFUND_NOT_FOUND', '找不到退款', 404);
    const terms = (await S.locked(c, hint.order_id, actor))?.terms;
    const [[r]] = await c.query('SELECT CAST(id AS CHAR) AS id,status,goods_amount,shipping_amount FROM commerce_refunds WHERE id=? FOR UPDATE', [String(refundId)]);
    if (r.status !== 'requested') fail('REFUND_DECISION_CONFLICT', '這筆退款已審核過', 409);
    const [[prior]] = await c.query('SELECT CAST(id AS CHAR) AS id,status,amount,actions,rtn_msg FROM ecpay_card_refunds WHERE refund_id=? FOR UPDATE', [r.id]);
    const p = await cardPayment(c, hint.order_id);
    if (prior?.status === 'done') return { done: true, payment: p, amount: Number(prior.amount), actions: prior.actions };
    if (prior?.status === 'sending') fail('CARD_REFUND_OUTCOME_UNKNOWN', '上次刷退沒有收到綠界回覆，無法確定是否已退款。請到綠界廠商後台查這筆交易：已退刷就手動登錄完成；沒有就到綠界後台退刷後手動登錄。', 409);
    if (!p || p.choose_payment !== 'Credit' || !p.trade_no) fail('CARD_REFUND_NOT_CARD', '這筆訂單不是以信用卡線上付款，無法刷退，請以匯款退款後手動登錄', 409);
    if (Number(p.simulated) && cfg.mode !== 'stage') fail('CARD_REFUND_NOT_CARD', '這筆是模擬付款，沒有實際刷卡', 409);
    // 儲值金 (091): the balance's share of the refund goes back to the balance, not to the card.
    const wallet = terms?.kind === 'service' ? (await require('./stored-value').shareOf(c, hint.order_id, terms, r.goods_amount)).wallet : 0;
    const cents = Math.round(Number(r.goods_amount) * 100) + Number(r.shipping_amount) * 100 - wallet * 100;
    if (cents <= 0 || cents % 100) fail('CARD_REFUND_AMOUNT', '刷退金額須為整數元，請到綠界廠商後台處理後手動登錄', 409);
    const amount = cents / 100;
    const [[sum]] = await c.query("SELECT COALESCE(SUM(amount),0) AS total FROM ecpay_card_refunds WHERE payment_id=? AND status IN ('sending','done')", [p.id]);
    if (Number(sum.total) + amount > Number(p.amount)) fail('CARD_REFUND_AMOUNT', `累計刷退會超過這筆刷卡金額 NT$ ${Number(p.amount)}`, 409);
    if (closingWindow(now())) fail('CARD_REFUND_CLOSING', '每天 20:15～20:30 綠界在處理當日請款，請 20:30 後再刷退', 409);
    const at = P.sqlDate(now());
    if (prior) await c.query("UPDATE ecpay_card_refunds SET status='sending',payment_id=?,amount=?,actions=NULL,rtn_code=NULL,rtn_msg=NULL,created_by=?,created_at=?,finished_at=NULL WHERE id=?", [p.id, amount, actor.id, at, prior.id]);
    else await c.query("INSERT INTO ecpay_card_refunds(refund_id,payment_id,amount,status,created_by,created_at) VALUES(?,?,?,'sending',?,?)", [r.id, p.id, amount, actor.id, at]);
    return { done: false, payment: p, amount, whole: Number(sum.total) === 0 && amount === Number(p.amount) };
  });

  // 2. Ask ECPay (outside any transaction).
  let actions = prep.actions || '', last = null;
  if (!prep.done) {
    const step = async (a) => { const r = await doAction(cfg, prep.payment, a, prep.amount, fetchImpl); actions += a; last = r; return r.ok; };
    let ok;
    try {
      ok = await step('R');
      if (!ok && prep.whole) ok = await step('N') || (await step('E') && await step('N'));
    } catch (e) {
      if (e.code !== 'CARD_REFUND_OUTCOME_UNKNOWN') throw e;
      fail('CARD_REFUND_OUTCOME_UNKNOWN', '沒有收到綠界的回覆，無法確定是否已刷退。請到綠界廠商後台查這筆交易：已退刷就手動登錄完成；沒有就到綠界後台退刷後手動登錄。', 409);
    }
    await S.transaction(pool, (c) => c.query('UPDATE ecpay_card_refunds SET status=?,actions=?,rtn_code=?,rtn_msg=?,finished_at=? WHERE refund_id=?',
      [ok ? 'done' : 'failed', actions.slice(0, 8), last?.code ?? null, last?.msg || null, P.sqlDate(now()), String(refundId)]));
    if (!ok) {
      const hint = prep.whole ? '' : '部分退款須等綠界完成請款（通常是付款當天晚上）後才能刷退，請明天再試，或到綠界廠商後台處理。';
      fail('CARD_REFUND_REFUSED', `綠界未受理刷退：${last?.msg || '未說明原因'}。${hint}`, 409);
    }
  }

  // 3. Approve the 退款 (its own transaction; if it fails, the next try finds 'done' and approves only).
  const reference = `綠界刷退 ${prep.payment.trade_no}`;
  let result;
  try { result = await S.transaction(pool, (c) => O.decideRefund(c, actor, String(refundId), { approved: true, refundReference: reference }, now())); }
  catch (e) {
    // The money is already back on the card: say so, so the admin does not refund it again elsewhere.
    fail('CARD_REFUND_APPROVAL_PENDING', `已刷退 NT$ ${prep.amount} 到原信用卡，但退款登錄未完成：${e.status ? e.message : '系統暫時無法處理'}。排除後再按「完成退款登錄」即可（不會重複刷退）。`, 409);
  }
  return { ...result, cardRefund: { actions, amount: prep.amount ?? null, reference } };
}

module.exports = { enabled, closingWindow, parseAnswer, doAction, cardPayment, forRefunds, retryDays, refund };
