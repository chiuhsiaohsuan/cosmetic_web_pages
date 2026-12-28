'use strict';
const express = require('express');
const S = require('../services/member-tiers');

// 會員等級 (schema 084): the member's 會員等級 page and 後台 › 會員等級 (thresholds, a member's tier by hand, history).
// Before 084 the member page says it is not available and 後台 says the database is not updated.
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR') return res.status(503).json({ code: 'TIER_SCHEMA_MISSING', message: '資料庫尚未套用 084（會員等級）' });
    console.error('member tiers failed:', e.code || e.message);
    res.status(503).json({ code: 'TIERS_UNAVAILABLE', message: '會員等級暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

function createMemberTierRouters({ pool, verifyToken, verifyAdmin }) {
  const member = express.Router();
  member.use(verifyToken, noStore);
  member.get('/', run((req) => {
    if (req.user.role !== 'member') { const e = new Error('請以會員帳號查看'); e.status = 403; e.code = 'TIER_MEMBER_REQUIRED'; throw e; }
    return S.summary(pool, req.user.id);
  }));

  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/settings', run(() => S.adminSettings(pool)));
  admin.put('/settings', run((req) => S.saveSettings(pool, req.user.id, req.body)));
  admin.put('/members/:id', run((req) => S.setManual(pool, req.user.id, req.params.id, req.body)));
  admin.get('/members/:id/history', run((req) => S.history(pool, req.params.id)));
  return { member, admin };
}

module.exports = { createMemberTierRouters };
