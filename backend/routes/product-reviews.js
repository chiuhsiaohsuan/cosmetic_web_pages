'use strict';
const express = require('express');
const S = require('../services/product-reviews');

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
  publicRouter.get('/summary', quiet((req) => S.summaries(pool, req.query.ids), { items: [] }));
  publicRouter.get('/family/:id', quiet((req) => S.publicList(pool, req.params.id, { sort: req.query.sort, page: req.query.page }),
    { summary: { count: 0, average: null, stars: [0, 0, 0, 0, 0], texts: 0 }, page: 1, pages: 1, items: [] }));

  // Member: the products of an order to review, writing and changing one's own reviews.
  const member = express.Router();
  member.use(verifyToken, noStore);
  member.get('/order/:orderId', run((req) => S.mine(pool, req.user.id, req.params.orderId)));
  member.post('/', run((req) => S.submit(pool, req.user, req.body)));
  member.put('/:id', run((req) => S.edit(pool, req.user.id, req.params.id, req.body)));

  // 後台 › 商品評論.
  const admin = express.Router();
  admin.use(verifyToken, verifyAdmin, noStore);
  admin.get('/', run((req) => S.adminList(pool, { status: req.query.status || 'pending', page: req.query.page })));
  admin.post('/:id/decision', run((req) => S.decide(pool, req.user.id, req.params.id, req.body)));
  admin.put('/:id/reply', run((req) => S.reply(pool, req.params.id, req.body)));
  return { publicRouter, member, admin };
}

module.exports = { createProductReviewRouters };
