'use strict';
const express = require('express');
const S = require('../services/storefront');

// 後台 › 前台展示 (admin only; CSRF is applied app-wide) and what the storefront reads (public, short cache).
function createStorefrontRouters({ pool, verifyToken, verifyAdmin }) {
  const run = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      if (e.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ code: 'STOREFRONT_SCHEMA_MISSING', message: '資料庫尚未套用 056（前台展示）' });
      if (e.code === 'ER_BAD_FIELD_ERROR') return res.status(503).json({ code: 'STOREFRONT_SCHEMA_MISSING', message: '資料庫尚未套用 057（標籤顏色與樣式）' });
      console.error('storefront failed:', e.code || e.message);
      res.status(503).json({ code: 'STOREFRONT_UNAVAILABLE', message: '前台展示暫時無法使用，請稍後再試' });
    }
  };
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  admin.get('/tags', run(async () => ({ items: await S.listTags(pool) })));
  admin.post('/tags', run(async (req) => ({ item: await S.createTag(pool, req.body) })));
  admin.put('/tags/:id', run(async (req) => ({ item: await S.updateTag(pool, req.params.id, req.body) })));
  admin.post('/tags/:id/products', run((req) => S.bulkProductTag(pool, req.params.id, req.body)));
  admin.get('/product-tags', run((req) => S.listProductTags(pool, { q: typeof req.query.q === 'string' ? req.query.q : '', page: Number(req.query.page || 1) })));
  admin.put('/product-tags/:familyId', run(async (req) => ({ item: await S.setProductTags(pool, req.params.familyId, req.body) })));
  admin.get('/blocks', run(async () => ({ items: await S.listBlocks(pool) })));
  admin.post('/blocks', run(async (req) => ({ item: await S.createBlock(pool, req.body) })));
  admin.put('/blocks/:id', run(async (req) => ({ item: await S.updateBlock(pool, req.params.id, req.body) })));
  admin.delete('/blocks/:id', run((req) => S.deleteBlock(pool, req.params.id, req.body || {})));

  const publicRouter = express.Router();
  publicRouter.get('/content', async (_req, res) => {
    try {
      res.set('Cache-Control', 'public, max-age=60');
      res.json(await S.publicContent(pool));
    } catch (e) {
      console.error('storefront content failed:', e.code || e.message);
      res.set('Cache-Control', 'no-store');
      res.json({ tags: [], links: [], banners: [], sideCards: [] }); // decoration: never break a page over it
    }
  });
  return { admin, publicRouter };
}

module.exports = { createStorefrontRouters };
