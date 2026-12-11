'use strict';
const express = require('express'),
  crypto = require('node:crypto'),
  R = require('../services/sku-public-catalog'),
  S = require('../services/sku-schema-contract'),
  files = require('../services/uploads');
// No production composition grants readApproved; neither env nor browser input can authorize rollout.
function createPublicCatalogRouter({
  pool,
  env = process.env,
  readApproved = false,
  cursorKey = crypto.randomBytes(32),
  quantityPreviewLimit = 0,
}) {
  if (
    !Number.isSafeInteger(quantityPreviewLimit) ||
    quantityPreviewLimit < 0 ||
    quantityPreviewLimit > 100
  )
    throw Error('Invalid public quantity preview policy');
  const router = express.Router(),
    codec = R.cursorCodec(cursorKey),
    settings = { codec, quantityPreviewLimit };
  const enabled = () => readApproved && env.SKU_CATALOG_READ_ENABLED === 'true';
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  router.get('/catalog/capabilities', (req, res) =>
    res.json({
      source: enabled() ? 'v2' : 'legacy',
      readEnabled: enabled(),
      checkoutAllowed: false,
    }),
  );
  const gate = (req, res, next) =>
    enabled()
      ? next()
      : res.status(503).json({
          code: 'SKU_CATALOG_NOT_OPEN',
          readEnabled: false,
          checkoutAllowed: false,
          message: '新商品目錄尚未開放',
        });
  const error = (res, e) =>
    res.status(e.status || 503).json({
      code: e.status ? e.code : 'SKU_CATALOG_UNAVAILABLE',
      message: e.status ? e.message : '商品暫時無法載入',
    });
  const snapshot = async (fn) => {
    const c = await pool.getConnection();
    try {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      await c.beginTransaction();
      await S.assertSchema(c);
      const result = await fn(c);
      await c.commit();
      return result;
    } catch (e) {
      await c.rollback().catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  };
  const read = (fn) => async (req, res) => {
    try {
      res.json(await snapshot((c) => fn(c, req)));
    } catch (e) {
      error(res, e);
    }
  };
  router.get(
    '/catalog/families',
    gate,
    read((c, r) => R.list(c, { ...r.query }, settings)),
  );
  router.get(
    '/catalog/families/:familyId/skus/:skuId',
    gate,
    read((c, r) => R.exactSku(c, r.params.familyId, r.params.skuId, settings)),
  );
  router.get(
    '/catalog/families/:familyId',
    gate,
    read((c, r) => R.family(c, r.params.familyId, settings)),
  );
  router.get(
    '/catalog/skus/:skuId/family',
    gate,
    read((c, r) => R.legacy(c, r.params.skuId, settings)),
  );
  router.get(
    '/business-divisions',
    gate,
    read((c) => R.divisions(c)),
  );
  router.get('/catalog/assets/:assetId', gate, async (req, res) => {
    try {
      const stored = await snapshot((c) => R.publicAsset(c, req.params.assetId)),
        file = files.resolveStored(stored, files.skuPrivateRoot);
      if (!file) return res.status(404).json({ code: 'SKU_ASSET_NOT_PUBLIC' });
      res.set('Cache-Control', files.PUBLIC_ASSET_CACHE);
      res.sendFile(file, (e) => {
        if (e && !res.headersSent) res.status(404).json({ code: 'SKU_ASSET_NOT_PUBLIC' });
      });
    } catch (e) {
      error(res, e);
    }
  });
  return router;
}
module.exports = { createPublicCatalogRouter };
