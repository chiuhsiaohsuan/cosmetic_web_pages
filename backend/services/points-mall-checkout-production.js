'use strict';
// Production composition for points mall checkout-v2. CLOSED BY DEFAULT.
// Enabled only when POINTS_MALL_CHECKOUT_ENABLED === 'true' AND every prerequisite below verifies;
// otherwise the router answers capabilities {enabled:false} and 503 for every operation.
// - Dedicated least-privilege account (never root) on a dedicated pool with the exact driver options
//   used by the accepted isolated runs (big numbers as strings, date strings, UTC).
// - Every transaction re-verifies database, account, server UUID and foreign_key_checks.
// - Startup preflight is read-only and checks the 038 schema (and shipments when fulfillment is on).
// No workers, notifications, migrations, DDL or GRANT.
const express = require('express');
const Checkout = require('./points-mall-checkout');
const Router = require('../routes/points-mall-checkout');
const { transferInstructions } = require('./commerce-policy');
const Calendar = require('./points-mall-calendar-snapshot');
const Payment = require('./points-mall-payment-policy');

const REQUIRED = Object.freeze({
  orders: ['id', 'user_id', 'payment_method', 'order_status', 'shipped_at', 'shipped_at_basis'],
  order_items: ['order_id', 'product_snapshot', 'price_basis'],
  order_requests: ['scope', 'request_key', 'payload_hash', 'result_json'],
  payments: ['payment_kind', 'mall_submitted_at', 'mall_transfer_at', 'mall_review_due_at'],
  points_redemption_orders: ['order_id', 'payment_state', 'payment_due_at', 'active_payment_id', 'active_payment_kind', 'debit_txn_id'],
  points_mall_point_holds: ['order_id', 'state'], points_mall_point_hold_lots: ['order_id', 'lot_id'],
  points_mall_stock_holds: ['order_id', 'state'], points_mall_hold_release_events: ['order_id'],
  points_mall_release_expiries: [], points_mall_payment_events: ['event_key'], points_mall_payment_calendar_snapshots: ['payment_id'],
  points_mall_calendar_years: ['calendar_year'], points_mall_calendar_selections: ['calendar_year'], points_mall_calendar_versions: ['id'],
  points_mall_refund_hold_impacts: ['hold_order_id'], commerce_admin_audit: ['actor_id', 'order_id', 'action'],
  sku_inventory_movements: ['event_key'],
  // Schema 050: admin-managed delivery options.
  shipping_methods: ['code', 'label', 'destination', 'fee', 'for_points_mall', 'is_active'],
  // Schema 051: mixed checkout links (cash order + held redemption).
  points_mall_order_links: ['redemption_order_id', 'cash_order_id', 'user_id'],
});
const SHIPMENTS = ['id', 'order_id', 'carrier_name', 'carrier_code', 'tracking_number', 'tracking_url', 'logistics_status',
  'source', 'status_updated_at', 'status_updated_at_basis', 'shipped_at', 'shipped_at_basis'];

function shippingRule(value) {
  if (value === 'fixed' || value === 'free') return { mode: value };
  const m = /^threshold_free:([1-9][0-9]{0,8})$/.exec(value || '');
  return m ? { mode: 'threshold_free', pointsThreshold: Number(m[1]) } : null;
}
// Pure: returns the parsed configuration and every reason it cannot be enabled. Never throws.
function config(env = {}) {
  const reasons = [], requested = env.POINTS_MALL_CHECKOUT_ENABLED === 'true';
  if (!requested) reasons.push('FLAG_OFF');
  if (env.MEMBER_SECURITY_ENABLED !== 'true') reasons.push('MEMBER_SECURITY_REQUIRED');
  const db = { host: env.POINTS_MALL_CHECKOUT_DB_HOST || env.DB_HOST, port: Number(env.POINTS_MALL_CHECKOUT_DB_PORT || env.DB_PORT || 3306),
    database: env.POINTS_MALL_CHECKOUT_DB_NAME, user: env.POINTS_MALL_CHECKOUT_DB_USER, password: env.POINTS_MALL_CHECKOUT_DB_PASSWORD };
  if (!db.host || !db.database || !Number.isInteger(db.port) || db.port < 1 || db.port > 65535) reasons.push('DB_TARGET_REQUIRED');
  if (db.database && db.database !== 'cosmetic_v2') reasons.push('DB_SCHEMA_NOT_APPROVED');
  if (!db.user || !db.password) reasons.push('DEDICATED_DB_ACCOUNT_REQUIRED');
  else if (/^root$/i.test(db.user) || db.user === env.DB_USER) reasons.push('DEDICATED_DB_ACCOUNT_REQUIRED');
  const uuid = env.POINTS_MALL_CHECKOUT_DB_UUID;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid || '')) reasons.push('DB_SERVER_UUID_REQUIRED');
  const shipping = shippingRule(env.POINTS_MALL_SHIPPING_RULE);
  if (!shipping) reasons.push('SHIPPING_RULE_REQUIRED');
  const bank = transferInstructions(env);
  if (shipping && shipping.mode !== 'free' && !bank) reasons.push('BANK_TRANSFER_INSTRUCTIONS_REQUIRED');
  if (env.NODE_ENV === 'test' && requested && env.POINTS_MALL_CHECKOUT_ALLOW_TEST !== 'true') reasons.push('TEST_ENVIRONMENT');
  return { requested, enabled: reasons.length === 0, reasons, db, uuid, shipping, bank, fulfillment: env.POINTS_MALL_FULFILLMENT_ENABLED === 'true',
    ecpay: env.ECPAY_LOGISTICS_ENABLED === 'true' };
}
// 綠界物流 (schema 061): a redemption placed with an ECPay-linked method records its receiver in order_logistics, so the
// mall account needs INSERT there. Read from the account's own grants (table, schema or global level).
async function canInsertOrderLogistics(c) {
  const [rows] = await c.query('SHOW GRANTS');
  return rows.map(r => String(Object.values(r)[0])).some(g => {
    const m = /^GRANT (.+?) ON (\S+) TO /.exec(g);
    if (!m || !['`cosmetic_v2`.`order_logistics`', '`cosmetic_v2`.*', '*.*'].includes(m[2])) return false;
    return /(^|, )(INSERT|ALL PRIVILEGES)(,|$)/.test(m[1]);
  });
}
function target(cfg) {
  return async function verifyTarget(c) {
    const [[i]] = await c.query('SELECT DATABASE() AS db,CURRENT_USER() AS account,@@server_uuid AS uuid,@@foreign_key_checks AS fk');
    if (!i || cfg.db.database !== 'cosmetic_v2' || i.db !== 'cosmetic_v2' || String(i.account).split('@')[0] !== cfg.db.user || i.uuid !== cfg.uuid || Number(i.fk) !== 1)
      throw Object.assign(Error('POINTS_PRODUCTION_TARGET_MISMATCH'), { code: 'POINTS_PRODUCTION_TARGET_MISMATCH', status: 503 });
    return { verified: true, kind: 'production', reservationPayment038: true };
  };
}
function checkoutIdentityGuard(cfg) {
  return function verifyCheckoutIdentity(req, res, next) {
    const user = req.user;
    if (!user || user.identity_db !== 'cosmetic_v2' || user.identity_db !== cfg.db.database ||
        typeof user.identity_server_uuid !== 'string' || user.identity_server_uuid !== cfg.uuid ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.identity_server_uuid))
      return res.status(401).json({ code: 'CHECKOUT_IDENTITY_DOMAIN_MISMATCH' });
    next();
  };
}
async function preflight(pool, cfg, clock = () => new Date()) {
  const c = await pool.getConnection();
  try {
    await target(cfg)(c);
    await c.query('SET SESSION TRANSACTION READ ONLY');
    const need = { ...REQUIRED, ...(cfg.fulfillment ? { shipments: SHIPMENTS } : {}) };
    const [rows] = await c.query('SELECT TABLE_NAME AS t,COLUMN_NAME AS col FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?)', [Object.keys(need)]);
    const missing = [];
    for (const [t, cols] of Object.entries(need)) {
      const have = new Set(rows.filter(r => r.t === t).map(r => r.col));
      if (!have.size) missing.push(t); else for (const col of cols) if (!have.has(col)) missing.push(t + '.' + col);
    }
    if (missing.length) throw Object.assign(Error('POINTS_PRODUCTION_SCHEMA_INCOMPLETE'), { code: 'POINTS_PRODUCTION_SCHEMA_INCOMPLETE', missing });
    // With 綠界物流 on and 061 applied, a missing grant would only show when a member redeems: stop here instead.
    if (cfg.ecpay) {
      const [[linked]] = await c.query("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='shipping_methods' AND COLUMN_NAME='ecpay_subtype'");
      if (Number(linked?.n) > 0 && !(await canInsertOrderLogistics(c)))
        throw Object.assign(Error('POINTS_PRODUCTION_SCHEMA_INCOMPLETE'), { code: 'POINTS_PRODUCTION_SCHEMA_INCOMPLETE', missing: ['order_logistics INSERT (061)'] });
    }
    if (cfg.shipping.mode !== 'free') {
      const at = clock();
      if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
        throw Object.assign(Error('POINTS_PRODUCTION_CALENDAR_CLOCK_INVALID'), { code: 'POINTS_PRODUCTION_CALENDAR_CLOCK_INVALID' });
      const createdAt = at.toISOString();
      // Paid reports may arrive at any instant before the 24-hour deadline.
      // The two endpoints cover both local calendar dates in that interval.
      for (const submittedAt of [createdAt, new Date(at.getTime() + 86400000 - 1).toISOString()]) {
        const state = Payment.initial('post', createdAt);
        await Calendar.submit(c, state, { amount: state.shippingFee, transferredAt: submittedAt, accountLast5: '00000' },
          () => new Date(submittedAt));
      }
    }
  } finally { c.release(); }
}
// Always returns a mountable router. `status` exposes only non-secret state for logs/health.
function createRouter({ env = process.env, verifyToken, verifyAdmin, csrf, clock = () => new Date(), createPool, logger = console } = {}) {
  const cfg = config(env), status = { enabled: false, reasons: [...cfg.reasons] };
  let current = Router.createRouter({ enabled: false });
  const outer = express.Router();
  outer.use((req, res, next) => current(req, res, next));
  outer.status = status;
  if (!cfg.enabled) return outer;
  if (![verifyToken, verifyAdmin, csrf].every(f => typeof f === 'function')) { status.reasons.push('MIDDLEWARE_REQUIRED'); return outer; }
  const pool = (createPool || (o => require('mysql2/promise').createPool(o)))({ host: cfg.db.host, port: cfg.db.port, database: cfg.db.database,
    user: cfg.db.user, password: cfg.db.password, connectionLimit: 6, waitForConnections: true, connectTimeout: 5000, charset: 'utf8mb4',
    multipleStatements: false, supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, timezone: 'Z',
    ...require('./mysql-loopback-auth').loopbackAuthOptions(cfg.db.host) });
  outer.ready = preflight(pool, cfg, clock).then(() => {
    // Production delivery options are the admin-managed shipping methods enabled for the points mall.
    const application = Checkout.create({ pool, verifyTarget: target(cfg), shipping: cfg.shipping, clock, fulfillment: cfg.fulfillment,
      deliveryMethods: require('./shipping-methods').databaseSource('points_mall') });
    const verifyCheckoutToken = (req, res, next) => verifyToken(req, res, () => checkoutIdentityGuard(cfg)(req, res, next));
    current = Router.createRouter({ application, verifyToken: verifyCheckoutToken, verifyAdmin, csrf, enabled: true,
      bankTransferInstructions: cfg.bank, fulfillment: cfg.fulfillment });
    status.enabled = true;
    // Mixed checkout: settle or release linked redemptions as their cash orders are paid or cancelled.
    // 綠界金流 (067): settle redemptions whose shipping fee (own or 合併付款 group) was paid online.
    // One process (PM2 fork); each order is its own transaction and repeating is harmless.
    let syncing = false;
    const log = (name, r) => { const done = r.filter(x => !['waiting', 'unchanged'].includes(x.status));
      if (done.length) logger.info?.(name, done.map(x => x.orderId + ':' + x.status + (x.code ? '(' + x.code + ')' : '')).join(' ')); };
    const sync = async () => {
      if (syncing) return; syncing = true;
      try { log('points mall linked sync:', await application.syncLinked()); }
      catch (e) { try { logger.error?.('points mall linked sync failed:', e.code || 'ERROR'); } catch { /* keep running */ } }
      try { log('points mall online sync:', await application.syncOnline()); }
      catch (e) { try { logger.error?.('points mall online sync failed:', e.code || 'ERROR'); } catch { /* keep running */ } }
      finally { syncing = false; }
    };
    const timer = setInterval(sync, Number(env.POINTS_MALL_LINK_SYNC_MS) || 60000);
    timer.unref?.();
    // A verified online payment settles its redemptions at once (the timer is the fallback).
    const stopPaid = require('./ecpay-payments').onPaid(() => { void sync(); });
    outer.stopSync = () => { clearInterval(timer); stopPaid(); };
  }).catch(async e => {
    status.enabled = false;
    status.reasons.push(e.code || 'PREFLIGHT_FAILED');
    try { logger.error?.('points mall checkout stays closed:', e.code || 'PREFLIGHT_FAILED', e.missing ? e.missing.join(',') : ''); }
    catch { /* Logging must not prevent pool cleanup. */ }
    try { await pool.end(); }
    catch (closeError) {
      status.reasons.push('POOL_CLOSE_FAILED');
      try { logger.error?.('points mall checkout pool close failed:', closeError.code || 'POOL_CLOSE_FAILED'); }
      catch { /* A logging failure must not reject ready or open Checkout. */ }
    }
  });
  return outer;
}
module.exports = { config, createRouter, preflight, target, checkoutIdentityGuard, shippingRule, canInsertOrderLogistics, REQUIRED };
