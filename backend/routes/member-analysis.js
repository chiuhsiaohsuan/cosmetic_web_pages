'use strict';
const express = require('express');
const S = require('../services/member-analysis');

// 會員資料分析: 後台 › 會員管理 › 會員分析 (read only).
function createMemberAnalysisRouter({ pool, verifyToken, verifyAdmin }) {
  const router = express.Router();
  router.use(verifyToken, verifyAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', async (_req, res) => {
    try { res.json(await S.report(pool)); }
    catch (e) {
      console.error('member analysis failed:', e.code || e.message);
      res.status(503).json({ code: 'MEMBER_ANALYSIS_UNAVAILABLE', message: '會員分析暫時無法載入，請稍後再試' });
    }
  });
  return router;
}

module.exports = { createMemberAnalysisRouter };
