'use strict';
const express = require('express'),
  R = require('../services/sku-points'),
  S = require('../services/sku-points-schema');
// No configuration value authorizes public redemption execution. Formal POST is always 503.
function createSkuPointsRouter({
  pool,
  verifyToken,
  verifyAdmin,
  env = process.env,
  readApproved = false,
  offerWriteApproved = false,
  lookupApproved = false,
  pointsKey = null,
  policyVersion = null,
  ttlSeconds = null,
}) {
  const r = express.Router();
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const closed = (req, res) =>
    res.status(503).json({
      code: 'SKU_POINTS_NOT_OPEN',
      message: '精確 SKU 點數兌換尚未開放',
      submissionEnabled: false,
    });
  const gate = (req, res, next) =>
    readApproved && env.SKU_POINTS_READ_ENABLED === 'true' ? next() : closed(req, res);
  const offerGate = (req, res, next) =>
    offerWriteApproved && env.SKU_POINTS_OFFER_WRITE_ENABLED === 'true' ? next() : closed(req, res);
  const settings = { policyVersion, ttlSeconds, codec: pointsKey ? R.codec(pointsKey) : null };
  const run =
    (fn, write = false) =>
    async (req, res) => {
      let c,
        committing = false;
      try {
        c = await pool.getConnection();
        await c.query(
          write
            ? 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED'
            : 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
        );
        await c.beginTransaction();
        await S.schema(c);
        const result = await fn(c, req);
        committing = true;
        await c.commit();
        res.json(result);
      } catch (e) {
        let rollback = false;
        try {
          if (c) {
            await c.rollback();
            rollback = true;
          }
        } catch {}
        const unknown = write && c && (committing || !rollback);
        res.status(unknown ? 503 : e.status || 503).json({
          code: unknown ? 'SKU_COMMIT_UNKNOWN' : e.code || 'SKU_POINTS_UNAVAILABLE',
          message: unknown
            ? '結果不明，保留原請求鍵查詢'
            : e.status
              ? e.message
              : '點數商城暫時無法使用',
          outcome: unknown ? 'unknown' : write ? 'rolled_back' : 'unavailable',
          retryAllowed: false,
        });
      } finally {
        c?.release();
      }
    };
  r.get('/points-mall/capabilities', (req, res) =>
    res.json({
      readEnabled: readApproved && env.SKU_POINTS_READ_ENABLED === 'true',
      offerWriteEnabled: offerWriteApproved && env.SKU_POINTS_OFFER_WRITE_ENABLED === 'true',
      lookupEnabled: lookupApproved,
      submissionEnabled: false,
    }),
  );
  r.get(
    '/points-mall/families',
    gate,
    run((c, req) => R.list(c, { before: req.query.before })),
  );
  r.get(
    '/points-mall/skus/:id',
    gate,
    run(async (c, req) =>
      R.dto(await R.metadata(c, req.params.id), await R.offer(c, req.params.id)),
    ),
  );
  r.get(
    '/points-mall/families/:id',
    gate,
    run((c, req) => R.family(c, req.params.id)),
  );
  r.get('/points-mall/assets/:id', gate, async (req, res) => {
    let c;
    try {
      c = await pool.getConnection();
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      await c.beginTransaction();
      await S.schema(c);
      const stored = await R.publicAsset(c, req.params.id);
      await c.commit();
      const files = require('../services/uploads'),
        path = files.resolveStored(stored, files.skuPrivateRoot);
      if (!path) return res.status(404).json({ code: 'SKU_ASSET_NOT_PUBLIC' });
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', files.PUBLIC_ASSET_CACHE);
      res.sendFile(path, (e) => {
        if (e && !res.headersSent) res.status(404).json({ code: 'SKU_ASSET_NOT_PUBLIC' });
      });
    } catch (e) {
      try {
        await c?.rollback();
      } catch {}
      res.status(e.status || 503).json({ code: e.status ? e.code : 'SKU_POINTS_UNAVAILABLE' });
    } finally {
      c?.release();
    }
  });
  r.post(
    '/member/points/sku-quote',
    gate,
    verifyToken,
    run(async (c, req) =>
      R.publicPreview(
        await R.preview(c, String(req.user.id), req.body, {
          ...settings,
          authVersion: req.user.auth_version ?? 0,
        }),
      ),
    ),
  );
  r.post('/member/points/sku-redemptions', closed);
  r.get(
    '/member/points/sku-redemptions/by-request/:key',
    (req, res, next) => (lookupApproved ? next() : closed(req, res)),
    verifyToken,
    run((c, req) => R.lookup(c, String(req.user.id), req.params.key)),
  );
  r.get(
    '/admin/points/sku-offers',
    gate,
    verifyToken,
    verifyAdmin,
    run((c) => R.list(c, { admin: true })),
  );
  r.put(
    '/admin/points/sku-offers/:id',
    offerGate,
    verifyToken,
    verifyAdmin,
    run(
      (c, req) =>
        R.saveOffer(c, String(req.user.id), req.params.id, req.body, req.get('Idempotency-Key')),
      true,
    ),
  );
  r.get(
    '/admin/points/sku-offers/by-request/:key',
    (req, res, next) => (lookupApproved ? next() : closed(req, res)),
    verifyToken,
    verifyAdmin,
    run((c, req) => R.lookup(c, String(req.user.id), req.params.key, true)),
  );
  return r;
}
module.exports = { createSkuPointsRouter };
