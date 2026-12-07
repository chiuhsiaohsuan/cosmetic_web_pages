'use strict';
const express = require('express');
const S = require('../services/storefront');
const files = require('../services/uploads');

// 後台 › 前台展示 (admin only; CSRF is applied app-wide) and what the storefront reads (public, short cache).
function createStorefrontRouters({ pool, verifyToken, verifyAdmin }) {
  const run = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) {
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      // 059: 小卡片 icons / pictures and 選購指南 sections.
      if (/storefront_catalog_sections|icon|image_path|section_id/.test(e.message || '') && ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(e.code))
        return res.status(503).json({ code: 'STOREFRONT_SCHEMA_MISSING', message: '資料庫尚未套用 059（選購指南與小卡片圖片）' });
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
  // A picture replaced or taken off is deleted once the change is saved (a failed delete only leaves a stray file).
  const dropImages = (images) => files.remove(images || []).catch((e) => console.error('storefront image cleanup failed:', e.code || e.message));
  admin.put('/blocks/:id', run(async (req) => { const r = await S.updateBlock(pool, req.params.id, req.body); dropImages(r.oldImages); return { item: r.item }; }));
  admin.delete('/blocks/:id', run(async (req) => { const r = await S.deleteBlock(pool, req.params.id, req.body || {}); dropImages(r.oldImages); return { deleted: true }; }));
  // 小卡片 picture (059): stored first, referenced when the card is saved.
  // Shown at 16:9 on the card: cropped from the centre and shrunk to at most 800×450 (≈ twice the card's width).
  admin.post('/images', files.uploader('storefront', 'image', false, { resize: { width: 800, height: 450 } }), (req, res) => {
    if (!req.newImages?.length) return res.status(400).json({ code: 'STOREFRONT_INVALID', message: '請選擇圖片' });
    req.uploadsCommitted = true;
    res.json({ image: '/uploads/' + req.newImages[0] });
    sweep();
  });
  // After an upload (at most once an hour): pictures no card uses, older than a day, are deleted.
  let lastSweep = 0;
  const sweep = () => {
    if (Date.now() - lastSweep < 3600 * 1000) return;
    lastSweep = Date.now();
    S.sweepImages(pool, { dir: require('node:path').join(files.root, 'storefront'), remove: files.remove })
      .then((gone) => { if (gone.length) console.log(JSON.stringify({ event: 'storefront_images_swept', count: gone.length })); })
      .catch((e) => console.error('storefront image sweep failed:', e.code || e.message));
  };
  // 商品排序: 置頂商品 (060).
  admin.get('/pins', run((req) => S.listPins(pool)));
  admin.put('/pins', run((req) => S.setPins(pool, req.body)));
  // 選購指南 sections (059).
  admin.get('/catalog-sections', run(async () => ({ items: await S.listSections(pool) })));
  admin.put('/catalog-sections/order', run((req) => S.orderSections(pool, req.body)));
  admin.post('/catalog-sections', run(async (req) => ({ item: await S.createSection(pool, req.body) })));
  admin.put('/catalog-sections/:id', run(async (req) => ({ item: await S.updateSection(pool, req.params.id, req.body) })));
  admin.delete('/catalog-sections/:id', run((req) => S.deleteSection(pool, req.params.id, req.body || {})));
  admin.post('/catalog/customize', run(() => S.customizeCatalog(pool)));
  admin.post('/catalog/reset', run(() => S.resetCatalog(pool)));

  const publicRouter = express.Router();
  publicRouter.get('/content', async (_req, res) => {
    try {
      res.set('Cache-Control', 'public, max-age=60');
      res.json(await S.publicContent(pool));
    } catch (e) {
      console.error('storefront content failed:', e.code || e.message);
      res.set('Cache-Control', 'no-store');
      res.json({ tags: [], links: [], banners: [], sideCards: [], catalog: null }); // decoration: never break a page over it
    }
  });
  return { admin, publicRouter };
}

module.exports = { createStorefrontRouters };
