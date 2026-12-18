'use strict';
/**
 * 綠界物流 endpoints ECPay and the shopper's browser reach directly (mounted before the JSON parser and CSRF, like the
 * LINE webhook; each one checks what it receives):
 *   GET  /api/logistics/ecpay/map?service=UNIMARTC2C&mobile=1  → auto-submitting form to ECPay's store map
 *        (&order=o123 / p123: a new store for an order whose pickup store closed; the reply goes back to that order;
 *         &order=m: a store for 會員中心 > 常用收件地址)
 *   POST /api/logistics/ecpay/map-reply                         ← the chosen store (browser) → back to checkout or the order
 *   POST /api/logistics/ecpay/notify                            ← status notices (server to server), answers "1|OK"
 */
const express = require('express');
const E = require('../services/ecpay-logistics');

function frontend(env) {
  try { const u = new URL(env.FRONTEND_URL || ''); if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin; } catch {}
  return null;
}
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
// Where the store map sends the shopper back: checkout, a general order (o), a points redemption (p) or the member's
// saved stores (m).
const ORDER_REF = /^[op][1-9]\d{0,9}$/;
const RETURN_REF = /^(?:[op][1-9]\d{0,9}|m)$/;
function back(site, ref) {
  if (ref === 'm') return `${site}/member/profile?section=addresses&`;
  if (!ORDER_REF.test(ref || '')) return `${site}/checkout?`;
  const id = ref.slice(1);
  return ref[0] === 'o' ? `${site}/orders?orderId=${id}&` : `${site}/member/points/mall/orders/${id}?`;
}
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max) : '');

function createEcpayLogisticsRouter({ pool, env = process.env, notify = require('../services/ecpay-orders').notify } = {}) {
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const html = (res, status, body) => res.status(status).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).send(body);

  router.get('/map', (req, res) => {
    const cfg = E.config(env);
    const service = String(req.query.service || '');
    if (!cfg.enabled || !E.STORE_SUBTYPES.includes(service)) return html(res, 404, '<!doctype html><meta charset="utf-8"><p>超商門市地圖目前無法使用，請回上一頁改用其他配送方式。</p>');
    const order = String(req.query.order || '');
    const extra = RETURN_REF.test(order) ? order : undefined;
    html(res, 200, E.autoSubmitPage(E.mapForm(cfg, service, { mobile: req.query.mobile === '1', extra }), '正在開啟超商門市地圖…'));
  });

  // ECPay sends the shopper's browser back here with the store; pass it on to checkout (the quote checks it again).
  router.post('/map-reply', form, (req, res) => {
    const cfg = E.config(env), site = frontend(env);
    const b = req.body || {};
    if (!cfg.enabled || !site) return html(res, 503, '<!doctype html><meta charset="utf-8"><p>超商門市地圖目前無法使用。</p>');
    const store = {
      service: E.STORE_SUBTYPES.includes(b.LogisticsSubType) ? b.LogisticsSubType : '',
      id: E.validStoreId(b.CVSStoreID) ? b.CVSStoreID : '',
      name: clean(b.CVSStoreName, 100), address: clean(b.CVSAddress, 200),
    };
    const to = back(site, b.ExtraData);
    if (b.MerchantID !== cfg.merchantId || !store.service || !store.id || !store.name)
      return res.redirect(303, `${to}cvsError=1`);
    res.redirect(303, `${to}cvs=${b64url(JSON.stringify(store))}`);
  });

  router.post('/notify', form, async (req, res) => {
    let reply;
    try { reply = await notify(pool, req.body || {}, { env }); }
    catch (e) { console.error({ event: 'ecpay_notice_failed', code: e.code || 'UNKNOWN' }); reply = '0|Retry'; }
    res.status(200).type('text/plain').send(reply);
  });
  return router;
}

module.exports = { createEcpayLogisticsRouter };
