'use strict';
const express = require('express');
const path = require('path');
const S = require('../services/product-reviews');
const files = require('../services/uploads');

// 評論照片 (schema 074): saved as WebP (longest side 1280) outside the public /uploads folder.
const PHOTO_ROOT = files.skuPrivateRoot;
const photoUpload = () => files.uploader('review-photos', 'photo', false, { storageRoot: PHOTO_ROOT, shrink: { maxEdge: 1280 } });

// 商品評論 (schema 062). Before 062 is applied the table is missing: the storefront shows no reviews and the member
// and admin pages say the database is not updated yet, instead of failing.
const missing = (e) => e.code === 'ER_NO_SUCH_TABLE' && /product_reviews/.test(e.message || '');
const run = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    if (missing(e)) return res.status(503).json({ code: 'REVIEW_SCHEMA_MISSING', message: '資料庫尚未套用 062（商品評論）' });
    console.error('product reviews failed:', e.code || e.message);
    res.status(503).json({ code: 'REVIEWS_UNAVAILABLE', message: '商品評論暫時無法使用，請稍後再試' });
  }
};
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
/** Sends one review picture if this viewer may see it; otherwise 404 (whether it exists is not told). */
const photo = (pool, who, cache) => async (req, res) => {
  try {
    const found = await S.photoFile(pool, req.params.photoId, who(req));
    const target = found && files.resolveStored(found.path, PHOTO_ROOT);
    if (!target) return res.status(404).json({ code: 'REVIEW_PHOTO_NOT_FOUND', message: '找不到這張照片' });
    res.set('Cache-Control', cache(found));
    res.set('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.resolve(target), (e) => { if (e && !res.headersSent) res.status(404).json({ code: 'REVIEW_PHOTO_NOT_FOUND' }); });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
    console.error('review photo failed:', e.code || e.message);
    res.status(503).json({ code: 'REVIEWS_UNAVAILABLE', message: '商品評論暫時無法使用，請稍後再試' });
  }
};

function createProductReviewRouters({ pool, verifyToken, verifyAdmin }) {
  // Storefront: approved reviews only; decoration, so a failure shows nothing rather than an error.
  const publicRouter = express.Router();
  const quiet = (fn, empty) => async (req, res) => {
    try { res.set('Cache-Control', 'public, max-age=60'); res.json(await fn(req)); }
    catch (e) {
      res.set('Cache-Control', 'no-store');
      if (e.status) return res.status(e.status).json({ code: e.code, message: e.message });
      if (!missing(e)) console.error('product reviews failed:', e.code || e.message);
      res.json(empty);
    }
  };
  publicRouter.get('/photos/:photoId', photo(pool, () => ({}), () => 'public, max-age=600'));
  publicRouter.get('/summary', quiet((req) => S.summaries(pool, req.query.ids), { items: [] }));
  publicRouter.get('/family/:id', quiet((req) => S.publicList(pool, req.params.id, { sort: req.query.sort, page: req.query.page }),
    { summary: { count: 0, average: null, stars: [0, 0, 0, 0, 0], texts: 0 }, page: 1, pages: 1, items: [] }));

  // Member: the products of an order to review, writing and changing one's own reviews.
  const member = express.Router();
  member.use(verifyToken, noStore);
  member.get('/order/:orderId', run((req) => S.mine(pool, req.user.id, req.params.orderId)));
  member.post('/', run((req) => S.submit(pool, req.user, req.body)));
  member.put('/:id', run((req) => S.edit(pool, req.user.id, req.params.id, req.body)));
  member.get('/photos/:photoId', photo(pool, (req) => ({ userId: req.user.id }), () => 'private, no-store'));
  member.post('/:id/photos', photoUpload(), run(async (req) => {
    const out = await S.addPhoto(pool, req.user.id, req.params.id, req.body, req.newImages?.[0]);
    req.uploadsCommitted = true;
    return out;
  }));
  member.delete('/:id/photos/:photoId', run(async (req) => {
    const { review, oldImages } = await S.removePhoto(pool, req.user.id, req.params.id, req.params.photoId, { version: req.query.version });
    await files.remove(oldImages, PHOTO_ROOT).catch((e) => console.error('review photo cleanup failed:', e.code || e.message));
    return { review };
  }));

  // 後台 › 商品評論.
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/photos/:photoId', photo(pool, () => ({ admin: true }), () => 'private, no-store'));
  admin.get('/', run((req) => S.adminList(pool, { status: req.query.status || 'pending', page: req.query.page })));
  // 敏感字詞清單 (081) and the words picked out of one review; the storefront shows them as *.
  admin.get('/terms', run(async () => ({ items: await S.listTerms(pool) })));
  admin.post('/terms', run((req) => S.addTerm(pool, req.body)));
  admin.delete('/terms/:termId', run((req) => S.removeTerm(pool, req.params.termId)));
  admin.put('/:id/mask', run((req) => S.setMask(pool, req.params.id, req.body)));
  admin.post('/:id/decision', run((req) => S.decide(pool, req.user.id, req.params.id, req.body)));
  admin.put('/:id/reply', run((req) => S.reply(pool, req.params.id, req.body)));
  return { publicRouter, member, admin };
}

module.exports = { createProductReviewRouters };
