'use strict';
// 低庫存提醒 (schema 072), admin only: GET / → the threshold and the options at or below it; PUT / { threshold } saves it.
const express = require('express');
const A = require('../services/stock-alerts');

function createStockAlertsRouter({ pool, verifyToken, verifyAdmin }) {
  const r = express.Router();
  r.use(verifyToken, verifyAdmin, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const run = (work) => async (req, res) => {
    try { res.json(await work(req)); }
    catch (e) {
      const status = Number.isInteger(e.status) && e.status >= 400 && e.status < 600 ? e.status : 503;
      if (!e.status) console.error({ event: 'stock_alerts_failed', code: e.code || 'UNKNOWN' });
      res.status(status).json({ message: e.status ? e.message : '庫存提醒暫時無法讀取' });
    }
  };
  r.get('/', run(() => A.list(pool)));
  r.put('/', run((req) => A.save(pool, req.body, req.user.id)));
  return r;
}

// 庫存異動紀錄, admin only: GET /?q=&type=&from=YYYY-MM-DD&to=YYYY-MM-DD&page= (dates are Taipei days).
function createStockMovementsRouter({ pool, verifyToken, verifyAdmin }) {
  const M = require('../services/stock-movements');
  const r = express.Router();
  r.use(verifyToken, verifyAdmin, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  r.get('/', async (req, res) => {
    try { res.json(await M.list(pool, req.query)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ message: e.message });
      console.error({ event: 'stock_movements_failed', code: e.code || 'UNKNOWN' });
      res.status(503).json({ message: '庫存異動紀錄暫時無法讀取' });
    }
  });
  return r;
}
module.exports = { createStockAlertsRouter, createStockMovementsRouter };
