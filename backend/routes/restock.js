'use strict';
// 到貨通知 (schema 072): members only. GET / → { skuIds } waiting; PUT /:skuId asks; DELETE /:skuId cancels.
const express = require('express');
const R = require('../services/restock');
const { transaction } = require('../services/commerce-store');

function createRestockRouter({ pool, verifyToken }) {
  const r = express.Router();
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const member = (req, res, next) => (req.user?.role === 'member' ? next() : res.status(403).json({ code: 'RESTOCK_MEMBER_ONLY', message: '請先登入會員' }));
  const run = (work) => async (req, res) => {
    try { res.json(await work(req)); }
    catch (e) {
      const status = Number.isInteger(e.status) && e.status >= 400 && e.status < 600 ? e.status : 503;
      if (status >= 500 && !e.code?.startsWith('RESTOCK_')) console.error({ event: 'restock_failed', code: e.code || 'UNKNOWN' });
      res.status(status).json({ code: e.code || 'RESTOCK_FAILED', message: status >= 500 && !e.code?.startsWith('RESTOCK_') ? '到貨通知暫時無法處理' : e.message });
    }
  };
  r.get('/', verifyToken, member, run((req) => R.mine(pool, req.user.id)));
  r.put('/:skuId', verifyToken, member, run((req) => transaction(pool, (c) => R.subscribe(c, req.user.id, req.params.skuId))));
  r.delete('/:skuId', verifyToken, member, run((req) => transaction(pool, (c) => R.unsubscribe(c, req.user.id, req.params.skuId))));
  return r;
}
module.exports = { createRestockRouter };
