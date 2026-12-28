'use strict';
const express = require('express'),
  V = require('../services/sku-validation'),
  Cart = require('../services/sku-cart'),
  Q = require('../services/sku-quote'),
  T = require('../services/sku-transaction-outcome');
function createSkuCartRouter({
  pool,
  verifyToken,
  env = process.env,
  cartApproved = false,
  quoteApproved = cartApproved,
  policy = null,
  quoteKey = null,
}) {
  const r = express.Router(),
    enabled = () => cartApproved && env.SKU_CART_ENABLED === 'true';
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  r.get('/cart/capabilities', (req, res) =>
    // deliveryMode tells the front end whether to ask for a shipping method ('methods') or not ('fixed').
    res.json({ cartEnabled: enabled(), quoteEnabled: enabled() && quoteApproved, checkoutAllowed: false,
      deliveryMode: Q.methodsMode(policy) ? 'methods' : 'fixed' }),
  );
  const gate = (req, res, next) =>
    enabled()
      ? next()
      : res.status(503).json({
          code: 'SKU_CART_NOT_OPEN',
          message: 'SKU 購物車尚未開放',
          checkoutAllowed: false,
        });
  const run =
    (fn, write = false) =>
    async (req, res) => {
      try {
        if (!policy) V.fail('SKU_QUOTE_POLICY_NOT_READY', '報價政策尚未核准', 503);
        Q.policy(policy);
        const work = async (c) => {
          await Cart.schema(c);
          return fn(c, req);
        };
        let value;
        if (write) value = await T.run(pool, work);
        else {
          const c = await pool.getConnection();
          try {
            await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
            await c.beginTransaction();
            value = await work(c);
            await c.commit();
          } catch (e) {
            await c.rollback().catch(() => {});
            throw e;
          } finally {
            c.release();
          }
        }
        if (value?.result && value?.status) res.status(value.status).json(value.result);
        else res.json(value);
      } catch (e) {
        res.status(e.status || 503).json({
          code: e.status ? e.code : 'SKU_CART_UNAVAILABLE',
          message: e.status ? e.message : '購物車暫時無法使用',
          retryAllowed: false,
          outcome: e.outcome,
        });
      }
    };
  r.get(
    '/cart',
    gate,
    verifyToken,
    run((c, req) => Cart.get(c, req.user.id, policy)),
  );
  r.get(
    '/cart/requests/:key',
    gate,
    verifyToken,
    run((c, req) => Cart.lookup(c, req.user.id, req.params.key)),
  );
  r.put(
    '/cart/items/:skuId',
    gate,
    verifyToken,
    run((c, req) => {
      V.fields(req.body, ['quantity', 'expectedRevision']);
      return Cart.mutate(
        c,
        req.user.id,
        [{ skuId: req.params.skuId, quantity: req.body.quantity }],
        req.body.expectedRevision,
        req.get('Idempotency-Key'),
        policy,
      );
    }, true),
  );
  r.put(
    '/cart/merge',
    gate,
    verifyToken,
    run((c, req) => {
      V.fields(req.body, ['items', 'expectedRevision']);
      return Cart.mutate(
        c,
        req.user.id,
        req.body.items,
        req.body.expectedRevision,
        req.get('Idempotency-Key'),
        policy,
      );
    }, true),
  );
  // 購物車頁的金額預覽 (會員價, 行銷活動 and the chosen coupon; no recipient, nothing reserved).
  r.post(
    '/cart/preview',
    gate,
    (req, res, next) => quoteApproved ? next() : res.status(503).json({ code: 'SKU_QUOTE_NOT_OPEN', message: '報價尚未開放' }),
    verifyToken,
    run((c, req) => Q.preview(c, req.user.id, req.body || {}, { policy })),
  );
  r.post(
    '/checkout/quote',
    gate,
    (req, res, next) => quoteApproved && quoteKey ? next() : res.status(503).json({ code: 'SKU_QUOTE_NOT_OPEN', message: '報價尚未開放' }),
    verifyToken,
    run((c, req) =>
      Q.quote(c, req.user.id, req.body, {
        codec: Q.codec(quoteKey),
        policy,
        authVersion: req.user.auth_version ?? 0,
        withOptions: true,
      }),
    ),
  );
  return r;
}
module.exports = { createSkuCartRouter };
