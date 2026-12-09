'use strict';
const express = require('express');
const S = require('../services/shipping-methods');

// Public: active options for one checkout channel. Admin: full list and maintenance (CSRF is applied app-wide).
function createShippingMethodRouters({ pool, verifyToken, verifyAdmin }) {
  const run = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      console.error('shipping methods failed:', e.code || e.message);
      res.status(503).json({ code: 'SHIPPING_METHODS_UNAVAILABLE', message: '配送方式暫時無法使用，請稍後再試' });
    }
  };
  const publicRouter = express.Router();
  publicRouter.get('/', run(async (req) => {
    const channel = req.query.channel;
    if (typeof channel !== 'string') throw Object.assign(Error('請指定適用範圍'), { code: 'SHIPPING_CHANNEL_INVALID', status: 400 });
    return { items: (await S.list(pool, { channel })).map(S.publicShape) };
  }));

  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  // ecpay: whether 綠界物流 is switched on (the reason names missing settings only, never their values).
  admin.get('/', run(async () => {
    const cfg = require('../services/ecpay-logistics').config();
    return { items: await S.list(pool, { activeOnly: false }), ecpay: cfg.enabled ? { enabled: true, mode: cfg.mode } : { enabled: false, reason: cfg.reason } };
  }));
  admin.post('/', run(async (req) => ({ item: await S.create(pool, req.body) })));
  admin.put('/:code', run(async (req) => ({ item: await S.update(pool, req.params.code, req.body) })));
  return { publicRouter, admin };
}

module.exports = { createShippingMethodRouters };
