'use strict';
const express = require('express');
const S = require('../services/service-followups');

// 療程後續關懷 (schema 088): 後台 › 回訪提醒 (包堂剩餘堂數提醒, 療程回訪天數). Surveys: routes/surveys.js.
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR') return res.status(503).json({ code: 'FOLLOWUP_SCHEMA_MISSING', message: '資料庫尚未套用 088（回訪提醒）' });
    console.error('service followups failed:', e.code || e.message);
    res.status(503).json({ code: 'FOLLOWUPS_UNAVAILABLE', message: '回訪提醒暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

function createServiceFollowupRouters({ pool, verifyToken, verifyAdmin }) {
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/settings', run(() => S.adminSettings(pool)));
  admin.put('/settings', run((req) => S.saveSettings(pool, req.user.id, req.body)));
  admin.put('/revisit/:productId', run((req) => S.saveRevisit(pool, req.user.id, req.params.productId, req.body)));
  return { admin };
}

module.exports = { createServiceFollowupRouters };
