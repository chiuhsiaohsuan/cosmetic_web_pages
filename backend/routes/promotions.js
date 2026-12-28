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
      // 058 (優惠組合) adds two columns and promotion_bundle_items.
      if (e.code === 'ER_BAD_FIELD_ERROR' || (e.code === 'ER_NO_SUCH_TABLE' && /promotion_bundle_items/.test(e.message || '')))
        return res.status(503).json({ code: 'PROMOTION_SCHEMA_MISSING', message: '資料庫尚未套用 058（優惠組合）' });
      // 059 adds the 'tag' target type (搭配優惠 by 商品標籤); before it the value is refused as truncated.
      // 084 adds the blue / red (會員等級) audiences.
      if (e.code === 'WARN_DATA_TRUNCATED' && /audience/.test(e.message || ''))
        return res.status(503).json({ code: 'PROMOTION_SCHEMA_MISSING', message: '資料庫尚未套用 084（會員等級）' });
      if (e.code === 'WARN_DATA_TRUNCATED' && /target_type/.test(e.message || ''))
        return res.status(503).json({ code: 'PROMOTION_SCHEMA_MISSING', message: '資料庫尚未套用 059（商品標籤範圍）' });
      if (e.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ code: 'PROMOTION_SCHEMA_MISSING', message: '資料庫尚未套用 054（行銷活動）' });
      console.error('promotions failed:', e.code || e.message);
      res.status(503).json({ code: 'PROMOTIONS_UNAVAILABLE', message: '行銷活動暫時無法使用，請稍後再試' });
    }
  };
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  admin.get('/', run(async () => ({ items: await S.list(pool) })));
  admin.post('/preview', run((req) => S.preview(pool, req.body)));
  // 064: tags used by 行銷活動 and 優惠券, suggested in both editors.
  admin.get('/campaign-tags', run(async () => ({ items: await require('../services/campaign-tags').inUse(pool) })));
  admin.get('/:id', run(async (req) => ({ item: await S.get(pool, req.params.id) })));
  admin.post('/', run(async (req) => ({ item: await S.create(pool, req.body) })));
  admin.put('/:id', run(async (req) => ({ item: await S.update(pool, req.params.id, req.body) })));
  admin.patch('/:id/enabled', run(async (req) => ({ item: await S.setEnabled(pool, req.params.id, req.body) })));
  // 064: only a switched-off promotion can be deleted; the row is kept for orders.
  admin.delete('/:id', run((req) => S.remove(pool, req.params.id, req.query.version)));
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
  /** 活動專區: the 滿額優惠 and 點數贈點 running now (搭配優惠 come from /combos). */
  router.get('/events', async (_req, res) => {
    try {
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ items: await require('../services/promotion-engine').cachedPublicEvents(pool) });
    } catch (e) {
      console.error('promotion events failed:', e.code || e.message);
      res.set('Cache-Control', 'no-store');
      res.json({ items: [] }); // decoration: checkout decides on the server
    }
  });
  /** 滿額贈 / 加價購 running now (075), for the cart page's hints and add-on list. */
  router.get('/cart-offers', async (_req, res) => {
    try {
      res.set('Cache-Control', 'public, max-age=60');
      res.json(await require('../services/promotion-engine').cachedCartOffers(pool));
    } catch (e) {
      console.error('promotion cart offers failed:', e.code || e.message);
      res.set('Cache-Control', 'no-store');
      res.json({ gifts: [], addons: [] }); // decoration: checkout decides on the server
    }
  });
  /** 優惠組合 running now (組合價 with their options, 搭配優惠 with their range); ?familyId= narrows to one product. */
  router.get('/combos', async (req, res) => {
    try {
      const familyId = typeof req.query.familyId === 'string' && /^[1-9]\d{0,18}$/.test(req.query.familyId) ? req.query.familyId : null;
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ items: await require('../services/promotion-engine').cachedPublicCombos(pool, { familyId }) });
    } catch (e) {
      console.error('promotion combos failed:', e.code || e.message);
      res.set('Cache-Control', 'no-store');
      res.json({ items: [] }); // decoration: checkout decides on the server
    }
  });
  return router;
}

module.exports = { createPromotionAdminRouter, createPromotionPublicRouter };
