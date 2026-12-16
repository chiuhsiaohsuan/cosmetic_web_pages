'use strict';
const express = require('express'),
  R = require('../services/sku-orders'),
  Q = require('../services/sku-quote'),
  Cart = require('../services/sku-cart');
function createSkuOrderRouter({
  pool,
  verifyToken,
  env = process.env,
  executionApproved = false,
  lookupApproved = false,
  cancelApproved = null,
  policy = null,
  quoteKey = null,
  notificationEnv = {},
}) {
  const r = express.Router(),
    readable = () => executionApproved && lookupApproved,
    enabled = () => readable() && env.SKU_CASH_CHECKOUT_ENABLED === 'true';
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  r.get('/orders/capabilities', async (req, res) => {
    // 後台 › 付款方式 (068): 超商取貨付款 when switched on (and 綠界物流 works); the approved methods otherwise.
    let pay = { cashOnDelivery: false, bankTransfer: true };
    if (enabled()) {
      let c;
      try { c = await pool.getConnection(); pay = await require('../services/payment-settings').effective(c); }
      catch { pay = { cashOnDelivery: false, bankTransfer: true }; }
      finally { c?.release(); }
    }
    const approved = enabled() ? (policy?.paymentMethods || []).filter(x => x === 'bank_transfer') : [];
    res.json({
      checkoutEnabled: enabled(),
      lookupEnabled: readable(),
      cancelEnabled: readable() && (cancelApproved === null ? enabled() : cancelApproved),
      serviceCheckoutEnabled: false,
      paymentMethods: [...approved, ...(enabled() && pay.cashOnDelivery ? ['cash_on_delivery'] : [])],
      bankTransfer: pay.bankTransfer,
      codMax: require('../services/payment-settings').COD_MAX,
    });
  });
  const gate = (req, res, next) =>
    enabled()
      ? next()
      : res.status(503).json({
          code: 'SKU_ORDER_NOT_OPEN',
          message: 'SKU 現金訂單尚未開放',
          checkoutEnabled: false,
        });
  const readGate = (req, res, next) => (readable() ? next() : gate(req, res, next));
  const run =
    (work, write = false) =>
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
        await R.schema(c);
        const value = await work(c, req);
        committing = true;
        await c.commit();
        res.json(value);
      } catch (e) {
        let rolledBack = false;
        if (c)
          try {
            await c.rollback();
            rolledBack = true;
          } catch {}
        const unknown = write && c && (committing || !rolledBack);
        res.status(unknown ? 503 : e.status || 503).json({
          code: unknown ? 'SKU_COMMIT_UNKNOWN' : e.code || 'SKU_ORDER_UNAVAILABLE',
          message: unknown
            ? '訂單結果不明，請保留原請求鍵查詢'
            : e.status
              ? e.message
              : '訂單暫時無法處理',
          outcome: unknown ? 'unknown' : 'rolled_back',
          retryAllowed: false,
        });
      } finally {
        c?.release();
      }
    };
  r.post(
    '/orders',
    gate,
    verifyToken,
    run(
      (c, req) =>
        R.create(c, req.user.id, req.body, {
          key: req.get('Idempotency-Key'),
          codec: quoteKey ? Q.codec(quoteKey) : null,
          policy,
          authVersion: req.user.auth_version ?? 0,
          notificationEnv,
          isolationLevel: 'READ COMMITTED',
        }),
      true,
    ),
  );
  // 棄單控管: whether this member may still choose 超商取貨付款 (the order itself is checked again on submit,
  // also by the recipient's phone and e-mail).
  r.get(
    '/orders/cod-eligibility',
    gate,
    verifyToken,
    run(async (c, req) => {
      const PS = require('../services/payment-settings');
      const n = await PS.codReturns(c, { userId: req.user.id });
      return n >= PS.COD_RETURN_LIMIT ? { blocked: true, reason: PS.COD_BLOCKED_REASON } : { blocked: false };
    }),
  );
  r.get(
    '/orders/by-request/:key',
    readGate,
    verifyToken,
    run((c, req) => R.lookup(c, String(req.user.id), req.params.key)),
  );
  r.get(
    '/orders/cancellations/by-request/:key',
    readGate,
    verifyToken,
    run((c, req) => R.lookup(c, String(req.user.id), req.params.key, 'cancel')),
  );
  r.get(
    '/orders/:id',
    readGate,
    verifyToken,
    run((c, req) => R.detail(c, String(req.user.id), req.params.id)),
  );
  r.post(
    '/orders/:id/cancel',
    (req, res, next) => readable() && (cancelApproved === null ? enabled() : cancelApproved)
      ? next() : res.status(503).json({ code: 'SKU_ORDER_CANCEL_NOT_OPEN', message: 'SKU 訂單取消尚未開放' }),
    verifyToken,
    run(
      (c, req) =>
        R.cancel(c, req.user.id, req.params.id, req.body, {
          key: req.get('Idempotency-Key'),
          notificationEnv,
        }),
      true,
    ),
  );
  return r;
}
module.exports = { createSkuOrderRouter };
