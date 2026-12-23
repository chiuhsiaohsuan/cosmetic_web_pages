'use strict';
/**
 * 綠界金流 endpoints.
 * Reached by ECPay and the buyer's browser directly (mounted before the JSON parser and CSRF, like 綠界物流; each one
 * checks the CheckMacValue of what it receives):
 *   POST /api/payments/ecpay/notify   ← payment result (server to server, ReturnURL), answers "1|OK"
 *   POST /api/payments/ecpay/info     ← ATM / 超商代碼 number issued (server to server, PaymentInfoURL), answers "1|OK"
 *   POST /api/payments/ecpay/result   ← the buyer's browser after paying (OrderResultURL) or after taking a number
 *                                       (ClientRedirectURL) → back to the order page (a lone redemption: its own page)
 * An order in a 合併付款 group is paid together with the rest of the group (one payment for the group total).
 * Members and the admin (inside /api/commerce, after login and CSRF):
 *   GET  /api/commerce/ecpay/methods                 which online methods are open
 *   POST /api/commerce/ecpay/orders/:id/start        { method: Credit | ATM | CVS } → { action, fields } to post to ECPay
 *   GET  /api/commerce/ecpay/orders/:id              the order's online payments (ATM account / 超商代碼, status)
 *   POST /api/commerce/ecpay/orders/:id/refresh      ask ECPay about the latest unpaid payment (at most once a minute)
 *   POST /api/commerce/ecpay/admin/payments/:id/query  向綠界查詢 (admin)
 */
const express = require('express');
const E = require('../services/ecpay-payments');
const S = require('../services/commerce-store');
const P = require('../services/commerce-policy');

/** health (optional): commerce-health, told about every notice that could not be accepted (repeated failures → admin alert). */
function createEcpayPaymentProviderRouter({ pool, env = process.env, fetchImpl, now = () => new Date(), health = null } = {}) {
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const text = (res, body) => res.status(200).type('text/plain').set('Cache-Control', 'no-store').send(body);

  const notice = (source) => async (req, res) => {
    const cfg = E.config(env), fields = req.body || {};
    if (!cfg.enabled) return text(res, '0|Disabled');
    if (!E.verify(cfg, fields)) { console.error({ event: 'ecpay_payment_mac_invalid', source }); health?.noteCallbackFailure('mac'); return text(res, '0|CheckMacValue Error'); }
    try {
      const result = await S.transaction(pool, (c) => E.apply(c, cfg, fields, source, { now: now() }));
      if (!result.known) console.error({ event: 'ecpay_payment_unknown', source });
      E.paidRecorded(result);
      text(res, '1|OK');
    } catch (e) {
      console.error({ event: 'ecpay_payment_notice_failed', source, code: e.code || 'UNKNOWN' });
      health?.noteCallbackFailure('apply');
      text(res, '0|Retry');
    }
  };
  router.post('/notify', form, notice('notify'));
  router.post('/info', form, notice('info'));

  // The buyer's browser: record what it carries (signed by ECPay), ask ECPay once if a card payment is still open,
  // then send the buyer to the order page with the outcome.
  router.post('/result', form, async (req, res) => {
    const cfg = E.config(env), fields = req.body || {};
    const html = (status, body) => res.status(status).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).send(body);
    if (!cfg.enabled) return html(503, '<!doctype html><meta charset="utf-8"><p>線上付款目前無法使用，請回到網站查看訂單。</p>');
    if (!E.verify(cfg, fields)) return res.redirect(303, `${cfg.site}/orders?payment=error`);
    let result = { known: false };
    try {
      result = await S.transaction(pool, (c) => E.apply(c, cfg, fields, 'result', { now: now() }));
      E.paidRecorded(result);
      if (result.known && result.status === 'started') {
        try { result = await E.refresh(pool, cfg, fields.MerchantTradeNo, { fetchImpl, now }); } catch { /* the notice or the sweep will settle it */ }
      }
    } catch (e) { console.error({ event: 'ecpay_payment_result_failed', code: e.code || 'UNKNOWN' }); }
    if (!result.known) return res.redirect(303, `${cfg.site}/orders?payment=error`);
    const outcome = result.status === 'paid' ? 'paid' : result.status === 'awaiting_payment' ? 'issued' : result.status === 'failed' ? 'failed' : 'pending';
    res.redirect(303, `${cfg.site}${result.returnTo}${result.returnTo.includes('?') ? '&' : '?'}payment=${outcome}`);
  });
  return router;
}

/**
 * GET /api/commerce/ecpay/methods: which online methods are open. Public (mounted before the login check): the cart and
 * the product page ask it for visitors too, and a 401 there would send a visitor to the login page.
 */
const methodsHandler = (env = process.env, pool = null) => async (_req, res) => {
  const cfg = E.config(env);
  res.set('Cache-Control', 'no-store');
  // 後台 › 付款方式 (068) may switch single methods off.
  // bankTransfer: whether 銀行轉帳 is offered next to them (the cart hides it when switched off and online payment is open).
  let on = cfg.enabled ? cfg.methods : [], bankTransfer = true;
  if (pool) {
    try { const { enabled } = await S.transaction(pool, (c) => require('../services/payment-settings').read(c)); on = on.filter((m) => enabled[m]); bankTransfer = enabled.bank_transfer; }
    catch { on = []; }
  }
  res.json(on.length ? { enabled: true, stage: cfg.mode === 'stage', methods: on.map((code) => ({ code, name: E.METHOD_NAME[code] })), bankTransfer } : { enabled: false, methods: [], bankTransfer: true });
};

function createEcpayPaymentRouter({ pool, verifyAdmin, env = process.env, fetchImpl, now = () => new Date() } = {}) {
  const router = express.Router();
  const actor = (req) => ({ id: req.user.id, role: req.user.role });
  const send = (res, e) => res.status(e.status || 503).json({ code: e.code || 'ECPAY_PAYMENT_UNAVAILABLE', message: e.status ? e.message : '線上付款暫時無法使用，請稍後再試' });
  const work = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { send(res, e); } };

  router.get('/methods', methodsHandler(env, pool));

  router.post('/orders/:id/start', work(async (req) => {
    const cfg = E.requireConfig(env);
    const body = req.body || {};
    if (Object.keys(body).some((k) => k !== 'method')) throw Object.assign(Error('付款資料不正確'), { code: 'ECPAY_FIELDS_INVALID', status: 400 });
    const { action, fields } = await S.transaction(pool, (c) => E.start(c, actor(req), req.params.id, { method: body.method }, { cfg, now: now() }));
    return { action, fields };
  }));

  router.get('/orders/:id', work(async (req) => S.transaction(pool, async (c) => {
    const id = await E.owned(c, req.params.id, actor(req));
    return { items: await E.forOrder(c, id, { admin: req.user.role === 'admin' }) };
  })));

  // Back from ECPay without a result (or still waiting): ask ECPay about the newest unpaid payment of this order.
  router.post('/orders/:id/refresh', work(async (req) => {
    const cfg = E.requireConfig(env);
    const at = now();
    const latest = await S.transaction(pool, async (c) => E.latestOpen(c, await E.owned(c, req.params.id, actor(req))));
    if (!latest) return { checked: false };
    if (latest.queried_at && at - new Date(P.fromSql(latest.queried_at)) < 60e3) return { checked: false, status: latest.status };
    const result = await E.refresh(pool, cfg, latest.merchant_trade_no, { fetchImpl, now: () => at });
    return { checked: true, status: result.status };
  }));

  router.post('/admin/payments/:id/query', (req, res, next) => verifyAdmin(req, res, next), work(async (req) => {
    const cfg = E.requireConfig(env);
    const row = await S.transaction(pool, (c) => E.byId(c, req.params.id));
    const result = await E.refresh(pool, cfg, row.merchant_trade_no, { fetchImpl, now, actor: actor(req) });
    const item = await S.transaction(pool, async (c) => E.serialize((await E.withSettlements(c, [await E.byId(c, req.params.id)]))[0], { admin: true }));
    return { item, applied: !!result.applied, reason: result.reason || null };
  }));
  // Paid at ECPay but not put on any order (今日待辦): list them, and write down how each was settled by hand.
  router.get('/admin/unapplied', (req, res, next) => verifyAdmin(req, res, next), work(async () => ({ items: await S.transaction(pool, (c) => E.unapplied(c)) })));
  router.post('/admin/payments/:id/settle', (req, res, next) => verifyAdmin(req, res, next), work(async (req) => ({
    item: await S.transaction(pool, (c) => E.settle(c, actor(req), req.params.id, req.body && req.body.note)),
  })));
  return router;
}

module.exports = { createEcpayPaymentProviderRouter, createEcpayPaymentRouter, methodsHandler };
