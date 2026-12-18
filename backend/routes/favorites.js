'use strict';
// 收藏清單 (schema 074): members only. GET / → { familyIds } newest first; PUT /:familyId adds; DELETE /:familyId removes.
const express = require('express');
const R = require('../services/favorites');
const { transaction } = require('../services/commerce-store');

function createFavoritesRouter({ pool, verifyToken }) {
  const r = express.Router();
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const member = (req, res, next) => (req.user?.role === 'member' ? next() : res.status(403).json({ code: 'FAVORITE_MEMBER_ONLY', message: '請先登入會員' }));
  const run = (work) => async (req, res) => {
    try { res.json(await work(req)); }
    catch (e) {
      const status = Number.isInteger(e.status) && e.status >= 400 && e.status < 600 ? e.status : 503;
      if (status >= 500 && !e.code?.startsWith('FAVORITE_')) console.error({ event: 'favorites_failed', code: e.code || 'UNKNOWN' });
      res.status(status).json({ code: e.code || 'FAVORITE_FAILED', message: status >= 500 && !e.code?.startsWith('FAVORITE_') ? '收藏暫時無法處理' : e.message });
    }
  };
  r.get('/', verifyToken, member, run((req) => R.mine(pool, req.user.id)));
  r.put('/:familyId', verifyToken, member, run((req) => transaction(pool, (c) => R.add(c, req.user.id, req.params.familyId))));
  r.delete('/:familyId', verifyToken, member, run((req) => transaction(pool, (c) => R.remove(c, req.user.id, req.params.familyId))));
  return r;
}
module.exports = { createFavoritesRouter };
