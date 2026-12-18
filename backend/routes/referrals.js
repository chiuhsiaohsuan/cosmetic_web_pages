'use strict';
// 推薦好友 (schema 075): GET / → the member's code, counts and what both sides get.
const express = require('express');
const R = require('../services/referrals');

function createReferralRouter({ pool, verifyToken }) {
  const r = express.Router();
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  r.get('/', verifyToken, async (req, res) => {
    if (req.user?.role !== 'member') return res.status(403).json({ code: 'REFERRAL_MEMBER_ONLY', message: '請先登入會員' });
    try { res.json(await R.mine(pool, req.user.id)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      console.error({ event: 'referral_failed', code: e.code || 'UNKNOWN' });
      res.status(503).json({ code: 'REFERRAL_FAILED', message: '推薦好友暫時無法使用，請稍後再試' });
    }
  });
  return r;
}
module.exports = { createReferralRouter };
