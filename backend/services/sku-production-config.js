'use strict';
// Operator-owned approval files are configuration, never customer input.
// No database/network access, and no secret values in exceptions or logs.
const fs = require('node:fs');
const path = require('node:path');
const Q = require('./sku-quote');
const flags = Object.freeze({
  publicRead: 'SKU_PROD_PUBLIC_READ_ENABLED',
  adminRead: 'SKU_PROD_ADMIN_READ_ENABLED',
  adminWrite: 'SKU_PROD_ADMIN_WRITE_ENABLED',
  stock: 'SKU_PROD_STOCK_ENABLED',
  activation: 'SKU_PROD_ACTIVATION_ENABLED',
  cart: 'SKU_PROD_CART_ENABLED',
  quote: 'SKU_PROD_QUOTE_ENABLED',
  checkout: 'SKU_PROD_CHECKOUT_ENABLED',
  orderLookup: 'SKU_PROD_ORDER_LOOKUP_ENABLED',
  orderCancel: 'SKU_PROD_ORDER_CANCEL_ENABLED',
});
function stop() { throw Error('SKU production configuration invalid; verify approval, target, policy and protected secret files'); }
function protectedFile(filename) {
  if (!filename || !path.isAbsolute(filename)) stop();
  // This release targets Ubuntu. Windows ACLs are not assumed equivalent to POSIX modes.
  if (process.platform === 'win32') stop();
  const release = path.resolve(__dirname, '../..');
  const relative = path.relative(release, path.resolve(filename));
  if (!relative || (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) stop();
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) stop();
  // Linux: root or service-owned, no group write or access by others. Check parents
  // too: a writable ancestor would permit replacement of the protected file.
  if (process.platform !== 'win32') {
    if ((stat.mode & 0o027) || ![0, process.getuid()].includes(stat.uid)) stop();
    for (let dir = path.dirname(filename);; dir = path.dirname(dir)) {
      const parent = fs.lstatSync(dir);
      if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o022) || ![0, process.getuid()].includes(parent.uid)) stop();
      if (dir === path.dirname(dir)) break;
    }
  }
  return fs.readFileSync(filename, 'utf8');
}
function productionConfig(env = process.env, { readFile = protectedFile, now = Date.now } = {}) {
  const configured = Object.keys(env).some(k => k.startsWith('SKU_PROD_') && env[k] && env[k] !== 'false');
  if (env.NODE_ENV !== 'production') {
    if (configured) stop(); // Cannot accidentally use production approval in test mode.
    return null;
  }
  if (Object.keys(env).some(k => k.startsWith('SKU_TEST_') && env[k])) stop();
  try {
    const on = {};
    for (const [scope, name] of Object.entries(flags)) {
      if (env[name] && !['true', 'false'].includes(env[name])) stop();
      on[scope] = env[name] === 'true';
    }
    let approval = null, policy = null, quoteKey = null;
    if (Object.values(on).some(Boolean)) {
      approval = JSON.parse(readFile(env.SKU_PROD_APPROVAL_FILE));
      if (approval.version !== 1 || typeof approval.approvalId !== 'string' || !approval.approvalId.trim() ||
          typeof approval.expiresAt !== 'string' ||
          !Number.isFinite(Date.parse(approval.expiresAt)) || Date.parse(approval.expiresAt) <= now() ||
          !Array.isArray(approval.scopes) || approval.scopes.some(s => !Object.hasOwn(flags, s)) ||
          typeof env.DB_HOST !== 'string' || !env.DB_HOST.trim() ||
          !/^\d+$/.test(env.DB_PORT || '') || Number(env.DB_PORT) < 1 || Number(env.DB_PORT) > 65535 ||
          approval.target?.host !== env.DB_HOST || String(approval.target?.port) !== env.DB_PORT ||
          !env.DB_NAME || approval.target?.schema !== env.DB_NAME ||
          Object.entries(on).some(([scope, enabled]) => enabled && !approval.scopes.includes(scope))) stop();
      if ((on.adminWrite || on.stock || on.activation) && !on.adminRead) stop();
      if (on.activation && !on.adminWrite) stop();
      if ((on.cart || on.quote) && !on.publicRead) stop();
      if (on.quote && !on.cart) stop();
      if ((on.checkout || on.orderCancel) && !on.orderLookup) stop();
      if (on.checkout && !on.quote) stop();
      if (on.cart || on.quote || on.checkout) {
        policy = approval.policy;
        Q.policy(policy);
        const regions = new Set(require('./data/taiwan-postal-areas.json').areas.map(a => a.county + '|' + a.district));
        if (!policy.shippingRegions.every(r => regions.has(r)) ||
            !Array.isArray(policy.paymentMethods) || !policy.paymentMethods.length ||
            policy.paymentMethods.some(m => !['bank_transfer', 'cash_on_delivery'].includes(m)) ||
            new Set(policy.paymentMethods).size !== policy.paymentMethods.length) stop();
        if (on.quote || on.checkout) {
          const encoded = readFile(env.SKU_PROD_QUOTE_KEY_FILE).trim();
          quoteKey = Buffer.from(encoded, 'base64');
          if (quoteKey.length !== 32 || quoteKey.toString('base64') !== encoded) stop();
          const jwt = env.JWT_SECRET;
          if (typeof jwt !== 'string' || !jwt.trim()) stop();
          // Reject reuse even if the same key was represented as text/base64/hex.
          const values = [Buffer.from(jwt, 'utf8')];
          if (/^[A-Za-z0-9+/]+={0,2}$/.test(jwt.trim())) values.push(Buffer.from(jwt.trim(), 'base64'));
          if (/^[A-Za-z0-9_-]+$/.test(jwt.trim())) values.push(Buffer.from(jwt.trim(), 'base64url'));
          if (/^[a-fA-F0-9]{64}$/.test(jwt.trim())) values.push(Buffer.from(jwt.trim(), 'hex'));
          if (values.some(value => value.equals(quoteKey))) stop();
        }
      }
    }
    const bool = value => value ? 'true' : 'false';
    return Object.freeze({
      on: Object.freeze(on), policy, quoteKey,
      // Expiry is checked per request, not only at server startup.
      valid: () => !!approval && Date.parse(approval.expiresAt) > now(),
      adminEnv: { SKU_CATALOG_READ_ENABLED: bool(on.adminRead), SKU_ADMIN_WRITE_ENABLED: bool(on.adminWrite),
        SKU_INVENTORY_ADJUST_ENABLED: bool(on.stock), SKU_PRODUCT_ACTIVATION_ENABLED: bool(on.activation) },
      publicEnv: { SKU_CATALOG_READ_ENABLED: bool(on.publicRead) },
      cartEnv: { SKU_CART_ENABLED: bool(on.cart) },
      orderEnv: { SKU_CASH_CHECKOUT_ENABLED: bool(on.checkout) },
    });
  } catch { stop(); }
}
module.exports = { productionConfig, flags, protectedFile };
