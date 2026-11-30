'use strict';
const express = require('express');
const V = require('../services/sku-validation');
// Same member/admin resource URLs as the existing mall. Mounted only by the
// isolated composition; never alongside the legacy shipping write adapter.
function createRouter({ application, verifyToken, verifyAdmin, csrf, enabled = false, bankTransferInstructions = null, fulfillment = false } = {}) {
  if (enabled && (!application || ![verifyToken, verifyAdmin, csrf].every(f => typeof f === 'function')))
    throw Error('Explicit checkout, authentication and CSRF required');
  const r = express.Router();
  r.use((_req,res,next) => { res.set('Cache-Control','no-store'); next(); });
  r.get('/points-mall/checkout-capabilities', async (_req,res) => {
    // Once open, delivery options come from the checkout's own source (admin-managed shipping methods in production).
    let delivery = require('../services/points-mall-policy').DELIVERY;
    if (enabled && typeof application.deliveryOptions === 'function') {
      try { delivery = await application.deliveryOptions(); }
      catch { return res.status(503).json({ protocol: 'checkout-v2', enabled: false, code: 'POINTS_DELIVERY_UNAVAILABLE', retryAllowed: true }); }
    }
    res.json({ protocol: 'checkout-v2', enabled, delivery, partialRefund: false, shippedRefund: false, refundCases: false,
      // Bank details only once open; never hard-coded in Angular.
      ...(enabled ? { bankTransferInstructions: bankTransferInstructions || null, fulfillment: fulfillment === true } : {}) });
  });
  const gate = (_req,res,next) => enabled ? next() : res.status(503).json({ code:'POINTS_CHECKOUT_NOT_OPEN', retryAllowed:false });
  const actor = req => ({ ownerId: String(req.user.id), authVersion: req.user.auth_version });
  const run = (fn, write = false) => async (req,res) => {
    try { res.json(await fn(req)); }
    catch(e) {
      const status = Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 503;
      res.status(status).json({ code: e.status ? e.code || 'POINTS_REQUEST_INVALID' : 'POINTS_CHECKOUT_UNAVAILABLE', retryAllowed:false,
        ...(e.outcome === 'unknown' ? { outcome:'unknown' } : write ? {outcome:'rolled_back'} : {}) });
    }
  };
  const deny = (_req,res) => res.sendStatus(401);
  // Guest browsing: catalog, one item, and the images of active offers. No member data.
  r.get('/points-mall/public/catalog', gate, run(req => application.publicCatalog(query(req,['before']).before ?? null)));
  r.get('/points-mall/public/items/:skuId', gate, run(req => application.publicItem(req.params.skuId)));
  r.get('/points-mall/public/assets/:assetId', gate, async (req,res) => {
    try {
      const files = require('../services/uploads');
      const stored = await application.publicAssetPath(req.params.assetId);
      const path = files.resolveStored(stored, files.skuPrivateRoot);
      if (!path) return res.status(404).json({ code: 'POINTS_ASSET_NOT_PUBLIC' });
      res.set('Cache-Control', 'public, max-age=300'); res.set('X-Content-Type-Options', 'nosniff');
      res.sendFile(path, e => { if (e && !res.headersSent) res.status(404).json({ code: 'POINTS_ASSET_NOT_PUBLIC' }); });
    } catch (e) { res.status(Number.isInteger(e.status) ? e.status : 503).json({ code: e.status ? e.code : 'POINTS_CHECKOUT_UNAVAILABLE' }); }
  });
  // Express 5 req.query has a null prototype; copy it into a plain object so the
  // same strict allow-list applies. Repeated keys (arrays) are rejected outright.
  const query = (req, allowed) => {
    const q = { ...req.query }; V.fields(q, allowed);
    if (Object.values(q).some(v => typeof v !== 'string')) throw Object.assign(Error('SKU_INPUT_INVALID'), { code:'SKU_INPUT_INVALID', status:400 });
    return q;
  };
  for (const admin of [false,true]) {
    const base = admin ? '/admin/points/mall' : '/member/points/mall';
    const auth = [gate,verifyToken || deny,...(admin ? [verifyAdmin || deny] : [
      (req,res,next) => req.user?.role === 'member' ? next() : res.status(403).json({code:'POINTS_MALL_FORBIDDEN'})])];
    r.get(base+'/orders', ...auth, run(req => {
      const q = query(req,['before','state']);
      return application.list(actor(req), { before:q.before ?? null,state:q.state ?? null },admin);
    }));
    r.get(base+'/orders/:orderId', ...auth, run(req => application.inspect(actor(req),req.params.orderId,admin)));
    const actions = admin ? ['confirm','reject','refund','expire','delivery','ship'] : ['submit','cancel'];
    for (const action of [...actions,...(admin ? [] : ['redeem'])]) {
      r.get(base+'/'+action+'/by-request/:key', ...auth, run(req => application.lookup(actor(req),action,req.params.key)));
      if (action === 'redeem') continue;
      r.post(base+'/orders/:orderId/'+action, ...auth,csrf || deny,run(req => {
        V.fields(req.body,['expectedState','paymentId',...({submit:['amount','transferredAt','accountLast5'],cancel:['reason'],confirm:['amount','bankReceivedAt','reference'],reject:['reason'],refund:['reason'],expire:[],delivery:['carrierName','carrierCode','trackingNumber','trackingUrl','expectedDispatchVersion'],ship:['expectedDispatchVersion']}[action])]);
        return application.command(actor(req),action,{...req.body,orderId:req.params.orderId},req.get('Idempotency-Key'));
      },true));
    }
    if (admin) {
      r.get(base+'/expirable', ...auth, run(req => application.expirable(actor(req), { before: query(req,['before']).before ?? null })));
      r.post(base+'/expire-batch', ...auth, csrf || deny, run(req => application.expireBatch(actor(req), req.body, req.get('Idempotency-Key')), true));
    }
    if (!admin) {
      r.get(base+'/catalog', ...auth,run(req => application.catalog(actor(req),query(req,['before']).before ?? null)));
      r.post(base+'/quote', ...auth,csrf || deny,run(req => application.quote(actor(req),req.body)));
      r.post(base+'/redemptions', ...auth,csrf || deny,run(req => application.redeem(actor(req),req.body,req.get('Idempotency-Key')),true));
    }
  }
  return r;
}
module.exports = { createRouter };
