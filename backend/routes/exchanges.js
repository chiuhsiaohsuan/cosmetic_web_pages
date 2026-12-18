'use strict';
const express = require('express');
const S = require('../services/exchanges');

// 換貨申請 (schema 074). Before 074 is applied the member page shows nothing and 後台 says the database is not updated.
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    console.error('exchanges failed:', e.code || e.message);
    res.status(503).json({ code: 'EXCHANGES_UNAVAILABLE', message: '換貨申請暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

function createExchangeRouters({ pool, verifyToken, verifyAdmin }) {
  const member = express.Router();
  member.use(verifyToken, noStore);
  member.get('/order/:orderId', run((req) => S.mine(pool, req.user.id, req.params.orderId)));
  member.post('/', run((req) => S.request(pool, req.user.id, req.body)));
  member.post('/:id/withdraw', run((req) => S.withdraw(pool, req.user.id, req.params.id, req.body)));
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/', run((req) => S.adminList(pool, { status: req.query.status || 'requested', page: req.query.page })));
  admin.post('/:id/decision', run((req) => S.decide(pool, req.user.id, req.params.id, req.body)));
  return { member, admin };
}
module.exports = { createExchangeRouters };
