'use strict';
const express = require('express'),
  fs = require('node:fs/promises'),
  crypto = require('node:crypto');
const V = require('../services/sku-validation'),
  R = require('../services/sku-repository'),
  A = require('../services/sku-assets'),
  S = require('../services/sku-schema-contract'),
  T = require('../services/sku-transaction-outcome'),
  C = require('../services/sku-capabilities');
function sendError(res, e, key, inventory = false) {
  const duplicate = e.code === 'ER_DUP_ENTRY';
  const status = duplicate ? 409 : e.status || 503;
  const code = duplicate ? 'SKU_DUPLICATE_SPEC' : e.status ? e.code : 'SKU_UNAVAILABLE';
  res.status(status).json({
    code,
    message: e.status ? e.message : duplicate ? '規格或代碼已存在' : 'SKU 操作暫時無法完成',
    ...(e.outcome ? { outcome: e.outcome } : {}),
    ...(e.currentVersion ? { currentVersion: e.currentVersion } : {}),
    ...(e.retryAllowed === false ? { retryAllowed: false } : {}),
    ...(e.outcome === 'unknown'
      ? {
          requestKey: key,
          retryAllowed: false,
          lookupPath:
            '/api/v2/admin/catalog/requests/' +
            encodeURIComponent(key || '') +
            (inventory ? '?inventory=true' : ''),
        }
      : {}),
  });
}
function createSkuAdminRouter({
  pool,
  verifyToken,
  verifyAdmin,
  env = process.env,
  executionApproved = false,
  canAdjustStock = () => false,
  upload,
  now = () => new Date(),
}) {
  const router = express.Router();
  router.use(
    (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    verifyToken,
    verifyAdmin,
  );
  const gate = (cap) => (req, res, next) => {
    try {
      C.requireCapability(env, cap, { executionApproved });
      if (cap === 'stock' && !canAdjustStock(req.user))
        V.fail('SKU_STOCK_PERMISSION_REQUIRED', '尚未授權庫存調整', 403);
      next();
    } catch (e) {
      sendError(res, e);
    }
  };
  const read = (fn) => async (req, res) => {
    try {
      res.json(
        await T.run(pool, async (c) => {
          await S.assertSchema(c);
          return fn(c, req);
        }),
      );
    } catch (e) {
      sendError(res, e);
    }
  };
  const write =
    (fn, inventory = false) =>
    async (req, res) => {
      const key = req.get('Idempotency-Key');
      try {
        if (req.get('If-Match') !== undefined)
          V.fail(
            'SKU_USE_BODY_VERSION',
            '此版請使用 expectedVersion / expectedSkuVersion 欄位',
            400,
          );
        V.requestKey(key);
        const value = await T.run(pool, async (c) => {
          await S.assertSchema(c);
          return fn(c, req, {
            actor: V.id(String(req.user.id), 'actor'),
            key,
            now: now(),
            activationAllowed: executionApproved && C.enabled(env, 'activation'),
          });
        });
        res.json(value);
      } catch (e) {
        sendError(res, e, key, inventory);
      }
    };
  router.get(
    '/requests/:key',
    gate('read'),
    read((c, req) => R.lookup(c, req.user.id, req.params.key, req.query.inventory === 'true')),
  );
  router.get(
    '/families',
    gate('read'),
    read((c, req) => R.list(c, { ...req.query })),
  );
  router.get(
    '/families/:familyId',
    gate('read'),
    read((c, req) => R.get(c, V.id(req.params.familyId))),
  );
  router.post(
    '/families',
    gate('write'),
    write((c, req, ctx) => R.create(c, req.body, ctx)),
  );
  router.patch(
    '/families/:familyId',
    gate('write'),
    write((c, req, ctx) => R.patchFamily(c, req.params.familyId, req.body, ctx)),
  );
  router.put(
    '/families/:familyId/category',
    gate('write'),
    write((c, req, ctx) => R.moveCategory(c, req.params.familyId, req.body, ctx)),
  );
  router.patch(
    '/families/:familyId/status',
    gate('write'),
    write((c, req, ctx) => R.setFamilyStatus(c, req.params.familyId, req.body, ctx)),
  );
  router.put(
    '/families/:familyId/media',
    gate('write'),
    write((c, req, ctx) => R.setFamilyMedia(c, req.params.familyId, req.body, ctx)),
  );
  router.post(
    '/families/:familyId/skus',
    gate('write'),
    write((c, req, ctx) => R.addSku(c, req.params.familyId, req.body, ctx)),
  );
  router.patch(
    '/families/:familyId/skus/:skuId',
    gate('write'),
    write((c, req, ctx) => R.patchSku(c, req.params.familyId, req.params.skuId, req.body, ctx)),
  );
  router.put(
    '/families/:familyId/sku-order',
    gate('write'),
    write((c, req, ctx) => R.reorder(c, req.params.familyId, req.body, ctx)),
  );
  // Points-mall products (checkout-v2): family + points-only SKU + offer, managed together.
  const Mall = require('../services/mall-products');
  router.get('/mall-products', gate('read'), read((c) => Mall.list(c)));
  router.post('/mall-products', gate('write'), write((c, req, ctx) => Mall.create(c, req.body, ctx)));
  router.put('/mall-products/:skuId/offer', gate('write'), write((c, req, ctx) => Mall.updateOffer(c, req.params.skuId, req.body, ctx)));
  router.post(
    '/skus/:skuId/stock-adjustments',
    gate('stock'),
    write((c, req, ctx) => R.stock(c, req.params.skuId, req.body, ctx), true),
  );
  // Gate runs BEFORE multer and file creation. Production requires an explicit operator approval.
  const files = require('../services/uploads');
  const uploader =
    upload || files.uploader('products', 'image', false, { storageRoot: files.skuPrivateRoot });
  router.get('/assets/:assetId', gate('read'), async (req, res) => {
    try {
      const file = await T.run(pool, async (c) => {
        await S.assertSchema(c);
        const [[asset]] = await c.query(
          'SELECT CAST(id AS CHAR) AS id,stored_path,status,CAST(created_by AS CHAR) AS created_by FROM product_media_assets WHERE id=?',
          [V.id(req.params.assetId, 'asset')],
        );
        if (
          !asset ||
          !['staged', 'attached'].includes(asset.status) ||
          (asset.status === 'staged' && asset.created_by !== String(req.user.id))
        )
          V.fail('SKU_ASSET_NOT_FOUND', '找不到可預覽的圖片', 404);
        const target = files.resolveStored(asset.stored_path, files.skuPrivateRoot);
        if (!target) V.fail('SKU_IMAGE_INVALID', '圖片路徑無效', 503);
        return target;
      });
      res.set('X-Content-Type-Options', 'nosniff');
      res.sendFile(file, (e) => {
        if (e && !res.headersSent) res.status(404).json({ code: 'SKU_ASSET_NOT_FOUND' });
      });
    } catch (e) {
      sendError(res, e);
    }
  });
  router.post('/assets', gate('write'), uploader, async (req, res) => {
    const key = req.get('Idempotency-Key');
    try {
      V.requestKey(key);
      if (!req.file) V.fail('SKU_IMAGE_INVALID', '請上傳圖片', 422);
      const buffer = await fs.readFile(req.file.path);
      const value = await T.run(pool, async (c) => {
        await S.assertSchema(c);
        return A.stage(
          c,
          {
            storedPath: req.file.storedPath,
            mime: req.file.mimetype,
            bytes: buffer.length,
            sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
          },
          { actor: V.id(String(req.user.id), 'actor'), key, now: now() },
        );
      });
      req.uploadsCommitted = !value.replayed;
      res.json(value);
    } catch (e) {
      if (e.outcome === 'unknown') req.uploadsCommitted = true;
      sendError(res, e, key);
    }
  });
  return router;
}
module.exports = { createSkuAdminRouter };
