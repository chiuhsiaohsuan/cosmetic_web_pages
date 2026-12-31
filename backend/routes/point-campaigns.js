'use strict';
const express = require('express');
const S = require('../services/point-campaigns');

// 點數活動 (schema 094): 後台 › 行銷 › 點數活動, managed like 優惠券. Members see the points in 我的點數 and 通知中心.
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    if (S.missing(e)) return res.status(503).json({ code: 'POINT_CAMPAIGNS_NOT_READY', message: '資料庫尚未套用點數活動（094），請先完成升級' });
    console.error('point campaigns failed:', e.code || e.message);
    res.status(503).json({ code: 'POINT_CAMPAIGNS_UNAVAILABLE', message: '點數活動暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

function createPointCampaignRouter({ pool, verifyToken, verifyAdmin }) {
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/', run(() => S.adminList(pool)));
  admin.post('/', run((req) => S.create(pool, req.user.id, req.body)));
  admin.put('/:id', run((req) => S.update(pool, req.params.id, req.body)));
  admin.delete('/:id', run((req) => S.remove(pool, req.params.id, req.query.version)));
  admin.post('/:id/issue', run((req) => S.issue(pool, req.user.id, req.params.id, req.body)));
  admin.get('/:id/grants', run((req) => S.grants(pool, req.params.id, req.query.page)));
  return admin;
}

module.exports = { createPointCampaignRouter };
