'use strict';
const express = require('express');
const S = require('../services/promotions');

// 後台 › 行銷活動 (admin only; CSRF is applied app-wide). Phase 1: storage and preview, no checkout effect.
function createPromotionAdminRouter({ pool, verifyToken, verifyAdmin }) {
  const run = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      // Before schema 054 is applied the tables do not exist: say so instead of a generic failure.
      if (e.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ code: 'PROMOTION_SCHEMA_MISSING', message: '資料庫尚未套用 054（行銷活動）' });
      console.error('promotions failed:', e.code || e.message);
      res.status(503).json({ code: 'PROMOTIONS_UNAVAILABLE', message: '行銷活動暫時無法使用，請稍後再試' });
    }
  };
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  admin.get('/', run(async () => ({ items: await S.list(pool) })));
  admin.post('/preview', run((req) => S.preview(pool, req.body)));
  admin.get('/:id', run(async (req) => ({ item: await S.get(pool, req.params.id) })));
  admin.post('/', run(async (req) => ({ item: await S.create(pool, req.body) })));
  admin.put('/:id', run(async (req) => ({ item: await S.update(pool, req.params.id, req.body) })));
  admin.patch('/:id/enabled', run(async (req) => ({ item: await S.setEnabled(pool, req.params.id, req.body) })));
  return admin;
}

/** Storefront: 公告列 / 側邊提示卡 texts of the promotions running now (no login; short public cache). */
function createPromotionPublicRouter({ pool }) {
  const router = express.Router();
  router.get('/active', async (_req, res) => {
    try {
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ items: await require('../services/promotion-engine').activeAnnouncements(pool) });
    } catch (e) {
      console.error('promotion announcements failed:', e.code || e.message);
      res.set('Cache-Control', 'no-store');
      res.json({ items: [] }); // announcements are decoration: never break a page over them
    }
  });
  return router;
}

module.exports = { createPromotionAdminRouter, createPromotionPublicRouter };
