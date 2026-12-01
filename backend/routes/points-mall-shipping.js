'use strict';
const express = require('express');
const Policy = require('../services/points-mall-policy');
const SV = require('../services/sku-validation');
// Factory only: not mounted by server.js. Writes require explicit composition approval.
function createPointsMallShippingRouter({ application = null, verifyToken = null, verifyAdmin = null,
  csrf = null, readApproved = false, lookupApproved = false, writeApproved = false } = {}) {
  if (typeof readApproved !== 'boolean' || typeof lookupApproved !== 'boolean' || typeof writeApproved !== 'boolean')
    throw Error('Approval values must be explicit booleans');
  if(writeApproved&&(!readApproved||!lookupApproved||typeof application?.command!=='function'))
    throw Error('Writes require quote, recovery lookup and explicit application command');
  if ((readApproved || lookupApproved) && (!application || typeof verifyToken !== 'function' ||
      typeof verifyAdmin !== 'function' || typeof csrf !== 'function'))
    throw Error('Explicit application, authentication and CSRF middleware required');
  if ((readApproved && (typeof application.quote !== 'function' || typeof application.inspect !== 'function')) ||
      (lookupApproved && typeof application.lookup !== 'function')) throw Error('Application read methods required');
  const router = express.Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const closed = (_req, res) => res.status(503).json({ code: 'POINTS_MALL_SHIPPING_NOT_OPEN',
    submissionEnabled: false, retryAllowed: false, message: '點數商城運費交易尚未開放' });
  const readGate = (req, res, next) => readApproved ? next() : closed(req, res);
  const lookupGate = (req, res, next) => lookupApproved ? next() : closed(req, res);
  const writeGate = (req, res, next) => writeApproved ? next() : closed(req, res);
  const deny = (_req, res) => res.status(401).json({ code: 'SESSION_INVALID' });
  function actor(req) {
    const ownerId = SV.id(String(req.user?.id), 'actor');
    const authVersion = SV.integer(req.user?.auth_version);
    return { ownerId, authVersion };
  }
  const run = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (error) {
      res.status(error.status || 503).json({ code: error.status ? error.code : 'POINTS_MALL_UNAVAILABLE',
        retryAllowed: false, submissionEnabled: false,
        ...(error.outcome==='unknown'?{outcome:'unknown'}:{}) });
    }
  };
  router.get('/points-mall/shipping-capabilities', (_req, res) => res.json({
    policyVersion: Policy.VERSION, readEnabled: readApproved, lookupEnabled: lookupApproved,
    submissionEnabled: writeApproved, goodsCash: '0.00', earnPoints: 0,
    delivery: Policy.DELIVERY.map(d => Policy.shipping(d.code)),
  }));
  router.post('/member/points/mall/quote', readGate, verifyToken || deny, csrf || deny,
    run(req => application.quote(actor(req), req.body)));
  router.get('/member/points/mall/orders/:id', readGate, verifyToken || deny,
    run(req => application.inspect(actor(req), req.params.id, false)));
  router.get('/admin/points/mall/orders/:id', readGate, verifyToken || deny, verifyAdmin || deny,
    run(req => application.inspect(actor(req), req.params.id, true)));
  for (const [prefix, actions, admin] of [
    ['/member/points/mall', ['redeem', 'cancel'], false],
    ['/admin/points/mall', ['confirm_payment', 'ship'], true],
  ]) {
    for (const action of actions) {
      router.get(`${prefix}/${action}/by-request/:key`, lookupGate, verifyToken || deny,
        admin ? (verifyAdmin || deny) : (_req, _res, next) => next(),
        run(req => application.lookup(actor(req), action, req.params.key)));
    }
  }
  const command=action=>run(req=>application.command(actor(req),action,
    req.params.id?{...req.body,orderId:req.params.id}:req.body,req.get('Idempotency-Key')));
  router.post('/member/points/mall/redemptions', writeGate, verifyToken || deny, csrf || deny, command('redeem'));
  router.post('/member/points/mall/orders/:id/cancel', writeGate, verifyToken || deny, csrf || deny, command('cancel'));
  router.post('/admin/points/mall/orders/:id/confirm-payment', writeGate, verifyToken || deny, verifyAdmin || deny, csrf || deny, command('confirm_payment'));
  router.post('/admin/points/mall/orders/:id/ship', writeGate, verifyToken || deny, verifyAdmin || deny, csrf || deny, command('ship'));
  return router;
}
module.exports = { createPointsMallShippingRouter };
