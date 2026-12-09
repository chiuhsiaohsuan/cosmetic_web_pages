'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const P = require('../services/points-mall-checkout-production');
const Checkout = require('../services/points-mall-checkout');
const CheckoutRoute = require('../routes/points-mall-checkout');
const Version = require('../services/points-mall-calendar-version');
const UUID = '11111111-2222-4333-8444-555555555555';
const NOW = '2026-11-21T12:00:00.000Z';
const FULL = { POINTS_MALL_CHECKOUT_ENABLED: 'true', MEMBER_SECURITY_ENABLED: 'true', DB_HOST: 'db.internal', DB_NAME: 'cosmetic', DB_USER: 'cosmetic_app',
  POINTS_MALL_CHECKOUT_DB_NAME: 'cosmetic_v2', POINTS_MALL_CHECKOUT_DB_USER: 'cosmetic_mall_app', POINTS_MALL_CHECKOUT_DB_PASSWORD: 'x', POINTS_MALL_CHECKOUT_DB_UUID: UUID,
  POINTS_MALL_SHIPPING_RULE: 'threshold_free:300', COMMERCE_BANK_TRANSFER_INSTRUCTIONS: '合作金庫 006\n戶名 測試' };
const pass = (_q, _s, n) => n();
function calendarCsv(year) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += 86400000) {
    const date = new Date(day), weekday = date.getUTCDay();
    rows.push(`${date.toISOString().slice(0, 10).replaceAll('-', '')},${weekdays[weekday]},${weekday === 0 || weekday === 6 ? 2 : 0},`);
  }
  return rows.join('\n');
}
function fakePool({ db = 'cosmetic_v2', account = 'cosmetic_mall_app@10.0.0.%', uuid = UUID, fk = 1,
  drop = null, fulfillment = false, calendar = 'approved', endFails = false, ecpayColumn = false, grants = [] } = {}) {
  const sql = [];
  const version = Version.prepare(calendarCsv(2026), 2026);
  const selected = { versionId: '1', revision: '1', updatedAt: '2026-01-02T00:00:00.000Z',
    eventAt: calendar === 'ambiguous' ? '2026-01-03T00:00:00.000Z' : '2026-01-02T00:00:00.000Z' };
  return { sql, endCalls: 0, async end() { this.endCalls++; if (endFails) throw Error('pool close failed'); },
    async getConnection() { return { release() {}, async query(q, a) {
    sql.push(q);
    if (q.startsWith('SELECT DATABASE()')) return [[{ db, account, uuid, fk }]];
    if (q.startsWith('SET SESSION TRANSACTION READ ONLY')) return [[]];
    if (q.includes("COLUMN_NAME='ecpay_subtype'")) return [[{ n: ecpayColumn ? 1 : 0 }]];
    if (q === 'SHOW GRANTS') return [grants.map(g => ({ 'Grants for cosmetic_v2_mall@127.0.0.1': g }))];
    if (q.includes('information_schema.COLUMNS')) {
      const need = { ...P.REQUIRED, ...(fulfillment ? { shipments: ['id', 'order_id', 'carrier_name', 'carrier_code', 'tracking_number', 'tracking_url', 'logistics_status', 'source', 'status_updated_at', 'status_updated_at_basis', 'shipped_at', 'shipped_at_basis'] } : {}) };
      return [Object.entries(need).flatMap(([t, cols]) => (cols.length ? cols : ['id']).map(col => ({ t, col }))).filter(r => r.t + '.' + r.col !== drop && r.t !== drop)];
    }
    if (q.includes('FROM shipping_methods')) return [[{ code: 'home', label: '宅配', destination: 'address', fee: 130,
      for_general: 1, for_points_mall: 1, is_active: 1, sort_order: 1, version: '1' }]];
    if (q.startsWith('SELECT calendar_year FROM points_mall_calendar_years'))
      return [[calendar === 'missing' || a[0] !== 2026 ? undefined : { calendar_year: 2026 }]];
    if (q.startsWith('SELECT CAST(s.version_id AS CHAR)')) return [[selected]];
    if (q.startsWith('SELECT CAST(v.id AS CHAR)')) return [[calendar === 'unapproved' ? undefined : {
      ...version, year: 2026, versionId: '1', rawCsv: calendar === 'incomplete' ? version.rawCsv.split('\n').slice(0, 3).join('\n') : version.rawCsv,
      importedAt: '2026-01-01T00:00:00.000Z', approvedBy: '1',
      approvedAt: calendar === 'lateApproval' ? '2026-12-01T00:00:00.000Z' : '2026-01-02T00:00:00.000Z',
    }]];
    throw Error('unexpected ' + q);
  } }; } };
}
async function serve(t, router) {
  const app = express(); app.use(express.json(), cookieParser()); app.use('/api', router);
  const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  t.after(() => new Promise(r => { s.close(r); s.closeAllConnections(); }));
  return (u, init) => fetch(`http://127.0.0.1:${s.address().port}/api${u}`, init).then(async r => ({ status: r.status, body: await r.json() }));
}

test('signed JWT passes the real site verifier before Checkout identity-domain enforcement', async t => {
  const secret = 'checkout-identity-integration-secret';
  const verifyToken = require('../middleware/verifyToken').createVerifyToken({
    database: { query(_sql, _args, cb) { cb(null, [{ status: 'active', is_deleted: 0, role: 'member', auth_version: 0 }]); } },
    enabled: () => true, secret: () => secret,
  });
  const router = P.createRouter({ env: FULL, verifyToken, verifyAdmin: pass, csrf: pass,
    clock: () => new Date(NOW), createPool: () => fakePool(), logger: {} });
  await router.ready;
  const get = await serve(t, router);
  const path = '/member/points/mall/orders';
  const invoke = async claims => get(path, { headers: { Cookie: `token=${jwt.sign(claims, secret, { expiresIn: '2h' })}` } });
  for (const claims of [
    { id: 100, role: 'member', auth_version: 0 },
    { id: 100, role: 'member', auth_version: 0, identity_db: 'cosmetic', identity_server_uuid: UUID },
    { id: 100, role: 'member', auth_version: 0, identity_db: 'cosmetic_v2', identity_server_uuid: '99999999-2222-4333-8444-555555555555' },
  ]) assert.equal((await invoke(claims)).status, 401);
  const allowed = await invoke({ id: 100, role: 'member', auth_version: 0, identity_db: 'cosmetic_v2', identity_server_uuid: UUID });
  assert.notEqual(allowed.status, 401, 'matching signed identity domain must pass both authentication middleware layers');
});

test('closed by default: no pool is created, capabilities report disabled and every operation is 503', async t => {
  let pools = 0; const router = P.createRouter({ env: {}, createPool: () => { pools++; } });
  assert.equal(pools, 0); assert.equal(router.status.enabled, false); assert.ok(router.status.reasons.includes('FLAG_OFF'));
  const get = await serve(t, router);
  const cap = await get('/points-mall/checkout-capabilities');
  assert.equal(cap.body.enabled, false); assert.equal(cap.body.bankTransferInstructions, undefined);
  assert.equal((await get('/member/points/mall/redemptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 503);
  assert.equal((await get('/admin/points/mall/expire-batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 503);
});

test('checkout identity domain rejects legacy and cross-schema JWTs on member and admin routes', async t => {
  const claims = [
    { id: 100, role: 'member', auth_version: 0 },
    { id: 100, role: 'member', auth_version: 0, identity_db: 'cosmetic', identity_server_uuid: UUID },
    { id: 100, role: 'member', auth_version: 0, identity_db: 'cosmetic_v2', identity_server_uuid: '99999999-2222-4333-8444-555555555555' },
  ];
  for (const role of ['member', 'admin']) {
    const user = { ...claims[1], role };
    const router = P.createRouter({ env: FULL, verifyToken: (req, _res, next) => { req.user = user; next(); },
      verifyAdmin: pass, csrf: pass, clock: () => new Date(NOW), createPool: () => fakePool(), logger: {} });
    await router.ready;
    const get = await serve(t, router);
    const path = role === 'admin' ? '/admin/points/mall/orders' : '/member/points/mall/orders';
    assert.equal((await get(path)).status, 401, role);
  }
  const verify = P.checkoutIdentityGuard(P.config(FULL));
  for (const user of claims) {
    let next = false, status = 200;
    verify({ user }, { status(n) { status = n; return this; }, json() {} }, () => { next = true; });
    assert.equal(next, false);
    assert.equal(status, 401);
  }
  let accepted = false;
  verify({ user: { id: 100, role: 'member', auth_version: 0, identity_db: 'cosmetic_v2', identity_server_uuid: UUID } },
    { status(n) { return this; }, json() {} }, () => { accepted = true; });
  assert.equal(accepted, true);
});

test('every prerequisite is required: flag, member security, dedicated non-root account, server UUID, shipping rule, bank text', () => {
  assert.deepEqual(P.config(FULL).reasons, []);
  for (const [patch, reason] of [[{ POINTS_MALL_CHECKOUT_ENABLED: '1' }, 'FLAG_OFF'], [{ MEMBER_SECURITY_ENABLED: 'false' }, 'MEMBER_SECURITY_REQUIRED'],
    [{ POINTS_MALL_CHECKOUT_DB_USER: 'root' }, 'DEDICATED_DB_ACCOUNT_REQUIRED'], [{ POINTS_MALL_CHECKOUT_DB_USER: 'cosmetic_app' }, 'DEDICATED_DB_ACCOUNT_REQUIRED'],
    [{ POINTS_MALL_CHECKOUT_DB_PASSWORD: '' }, 'DEDICATED_DB_ACCOUNT_REQUIRED'], [{ POINTS_MALL_CHECKOUT_DB_UUID: 'abc' }, 'DB_SERVER_UUID_REQUIRED'],
    [{ POINTS_MALL_CHECKOUT_DB_NAME: '' }, 'DB_TARGET_REQUIRED'], [{ POINTS_MALL_SHIPPING_RULE: 'threshold_free:0' }, 'SHIPPING_RULE_REQUIRED'],
    [{ COMMERCE_BANK_TRANSFER_INSTRUCTIONS: '' }, 'BANK_TRANSFER_INSTRUCTIONS_REQUIRED'], [{ NODE_ENV: 'test' }, 'TEST_ENVIRONMENT']]) {
    const c = P.config({ ...FULL, ...patch }); assert.equal(c.enabled, false, reason); assert.ok(c.reasons.includes(reason), reason);
  }
  assert.equal(P.config({ ...FULL, POINTS_MALL_SHIPPING_RULE: 'free', COMMERCE_BANK_TRANSFER_INSTRUCTIONS: '' }).enabled, true);
  assert.deepEqual(P.shippingRule('threshold_free:300'), { mode: 'threshold_free', pointsThreshold: 300 });
});

test('flag on rejects absent, legacy and rehearsal checkout schemas before creating a pool', async t => {
  for (const schema of [undefined, 'cosmetic', 'cosmetic_e2e_v2b4_rehearsal']) {
    let pools = 0;
    const router = P.createRouter({ env: { ...FULL, POINTS_MALL_CHECKOUT_DB_NAME: schema },
      createPool: () => { pools++; throw Error('pool must not be created'); } });
    assert.equal(pools, 0, String(schema));
    assert.equal(router.status.enabled, false);
    assert.ok(router.status.reasons.includes(schema ? 'DB_SCHEMA_NOT_APPROVED' : 'DB_TARGET_REQUIRED'));
    const get = await serve(t, router);
    assert.equal((await get('/points-mall/checkout-capabilities')).body.enabled, false);
    assert.equal((await get('/member/points/mall/redemptions', { method: 'POST' })).status, 503);
  }
});

test('enabled only after read-only preflight verifies target and 038 schema; capabilities then carry bank text', async t => {
  const pool = fakePool(); let options;
  const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass, clock: () => new Date(NOW),
    createPool: o => { options = o; return pool; }, logger: {} });
  assert.equal(options.user, 'cosmetic_mall_app'); assert.equal(options.bigNumberStrings, true); assert.equal(options.dateStrings, true); assert.equal(options.timezone, 'Z');
  assert.equal(options.database, 'cosmetic_v2');
  assert.equal(router.status.enabled, false); await router.ready; assert.equal(router.status.enabled, true);
  assert.ok(pool.sql.some(q => q === 'SET SESSION TRANSACTION READ ONLY'));
  assert.ok(pool.sql.some(q => q.startsWith('SELECT CAST(v.id AS CHAR)')), 'preflight verifies approved calendar content');
  const cap = (await (await serve(t, router))('/points-mall/checkout-capabilities')).body;
  assert.equal(cap.enabled, true); assert.equal(cap.bankTransferInstructions, '合作金庫 006\n戶名 測試'); assert.equal(cap.fulfillment, false);
  // Production delivery options are the admin-managed shipping methods, not the fixed table.
  assert.deepEqual(cap.delivery, [{ code: 'home', label: '宅配', fee: '130.00', destination: 'address' }]);
});

test('target, account or schema mismatch keeps the mall closed; per-transaction verifier rejects foreign targets', async () => {
  for (const [opts, code] of [[{ db: 'cosmetic' }, 'POINTS_PRODUCTION_TARGET_MISMATCH'], [{ uuid: '99999999-2222-4333-8444-555555555555' }, 'POINTS_PRODUCTION_TARGET_MISMATCH'], [{ account: 'root@localhost' }, 'POINTS_PRODUCTION_TARGET_MISMATCH'],
    [{ fk: 0 }, 'POINTS_PRODUCTION_TARGET_MISMATCH'], [{ drop: 'points_redemption_orders.payment_state' }, 'POINTS_PRODUCTION_SCHEMA_INCOMPLETE'],
    [{ drop: 'points_mall_point_holds' }, 'POINTS_PRODUCTION_SCHEMA_INCOMPLETE']]) {
    const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass, clock: () => new Date(NOW), createPool: () => fakePool(opts), logger: { error() {} } });
    await router.ready; assert.equal(router.status.enabled, false, code); assert.ok(router.status.reasons.includes(code), code);
  }
  const shipping = P.createRouter({ env: { ...FULL, POINTS_MALL_FULFILLMENT_ENABLED: 'true' }, verifyToken: pass, verifyAdmin: pass, csrf: pass, clock: () => new Date(NOW), createPool: () => fakePool(), logger: { error() {} } });
  await shipping.ready; assert.ok(shipping.status.reasons.includes('POINTS_PRODUCTION_SCHEMA_INCOMPLETE'), 'fulfillment requires shipments columns');
  const ok = P.createRouter({ env: { ...FULL, POINTS_MALL_FULFILLMENT_ENABLED: 'true' }, verifyToken: pass, verifyAdmin: pass, csrf: pass, clock: () => new Date(NOW), createPool: () => fakePool({ fulfillment: true }), logger: {} });
  await ok.ready; assert.equal(ok.status.enabled, true);
  const verify = P.target(P.config(FULL));
  assert.deepEqual(await verify((await fakePool().getConnection())), { verified: true, kind: 'production', reservationPayment038: true });
  await assert.rejects(verify(await fakePool({ db: 'other' }).getConnection()), { code: 'POINTS_PRODUCTION_TARGET_MISMATCH' });
});

test('paid checkout stays closed for missing, unapproved, ambiguous or incomplete calendars', async t => {
  for (const [calendar, code] of [['missing', 'POINTS_CALENDAR_SELECTION_MISSING'],
    ['unapproved', 'POINTS_CALENDAR_VERSION_NOT_APPROVED'], ['ambiguous', 'POINTS_CALENDAR_SELECTION_TIME_INVALID'],
    ['lateApproval', 'POINTS_CALENDAR_SELECTION_TIME_INVALID'], ['incomplete', 'POINTS_CALENDAR_INCOMPLETE']]) {
    const pool = fakePool({ calendar });
    const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass,
      clock: () => new Date(NOW), createPool: () => pool, logger: { error() {} } });
    await router.ready;
    assert.equal(router.status.enabled, false, calendar);
    assert.ok(router.status.reasons.includes(code), calendar);
    const get = await serve(t, router);
    assert.equal((await get('/points-mall/checkout-capabilities')).body.enabled, false);
    assert.equal((await get('/member/points/mall/redemptions', { method: 'POST' })).status, 503);
    assert.ok(pool.sql.every(q => !/^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(q)), calendar);
  }
});

test('paid checkout preflight requires calendar coverage across the 24-hour reporting window', async () => {
  const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass,
    clock: () => new Date('2026-12-29T12:00:00.000Z'), createPool: () => fakePool(), logger: { error() {} } });
  await router.ready;
  assert.equal(router.status.enabled, false);
  assert.ok(router.status.reasons.includes('POINTS_CALENDAR_SELECTION_MISSING'));
});

test('failed preflight closes the dedicated pool once and keeps every Checkout write closed', async t => {
  const pool = fakePool({ calendar: 'missing' });
  const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass,
    clock: () => new Date(NOW), createPool: () => pool, logger: { error() {} } });
  await router.ready;
  assert.equal(pool.endCalls, 1);
  assert.equal(router.status.enabled, false);
  const get = await serve(t, router);
  assert.equal((await get('/points-mall/checkout-capabilities')).body.enabled, false);
  assert.equal((await get('/member/points/mall/redemptions', { method: 'POST' })).status, 503);
});

test('application and enabled router construction failures each close the pool once', async t => {
  for (const dependency of [Checkout, CheckoutRoute]) {
    const original = dependency.create;
    const originalRouter = dependency.createRouter;
    const pool = fakePool();
    if (dependency === Checkout) dependency.create = () => { throw Error('application construction failed'); };
    else dependency.createRouter = options => {
      if (options.enabled) throw Error('enabled router construction failed');
      return originalRouter(options);
    };
    try {
      const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass,
        clock: () => new Date(NOW), createPool: () => pool, logger: { error() {} } });
      await router.ready;
      assert.equal(pool.endCalls, 1);
      assert.equal(router.status.enabled, false);
      const get = await serve(t, router);
      assert.equal((await get('/points-mall/checkout-capabilities')).body.enabled, false);
      assert.equal((await get('/member/points/mall/redemptions', { method: 'POST' })).status, 503);
    } finally {
      if (dependency === Checkout) dependency.create = original;
      else dependency.createRouter = originalRouter;
    }
  }
});

test('pool close rejection is recorded without opening Checkout or rejecting ready', async t => {
  const pool = fakePool({ calendar: 'missing', endFails: true });
  const errors = [];
  const router = P.createRouter({ env: FULL, verifyToken: pass, verifyAdmin: pass, csrf: pass,
    clock: () => new Date(NOW), createPool: () => pool, logger: { error(...args) { errors.push(args); } } });
  await router.ready;
  assert.equal(pool.endCalls, 1);
  assert.equal(router.status.enabled, false);
  assert.ok(router.status.reasons.includes('POOL_CLOSE_FAILED'));
  assert.equal(errors.length, 2);
  const get = await serve(t, router);
  assert.equal((await get('/points-mall/checkout-capabilities')).body.enabled, false);
  assert.equal((await get('/member/points/mall/redemptions', { method: 'POST' })).status, 503);
});

// ---------- 綠界物流 (schema 061) ----------
test('with 綠界物流 on and 061 applied, the mall account must be able to record a redemption\'s receiver', async () => {
  const cfg = P.config({ ...FULL, ECPAY_LOGISTICS_ENABLED: 'true' });
  const base = ['GRANT USAGE ON *.* TO `cosmetic_v2_mall`@`127.0.0.1`', 'GRANT SELECT ON `cosmetic_v2`.`shipping_methods` TO `cosmetic_v2_mall`@`127.0.0.1`'];
  await assert.rejects(P.preflight(fakePool({ ecpayColumn: true, grants: base }), cfg, () => new Date(NOW)),
    (e) => e.code === 'POINTS_PRODUCTION_SCHEMA_INCOMPLETE' && e.missing.includes('order_logistics INSERT (061)'));
  await P.preflight(fakePool({ ecpayColumn: true, grants: [...base, 'GRANT INSERT ON `cosmetic_v2`.`order_logistics` TO `cosmetic_v2_mall`@`127.0.0.1`'] }), cfg, () => new Date(NOW));
  await P.preflight(fakePool({ ecpayColumn: true, grants: ['GRANT SELECT, INSERT, UPDATE ON `cosmetic_v2`.* TO `x`@`%`'] }), cfg, () => new Date(NOW));
  // Before 061, or with 綠界物流 off, nothing more is asked.
  await P.preflight(fakePool({ ecpayColumn: false, grants: base }), cfg, () => new Date(NOW));
  const off = fakePool({ ecpayColumn: true, grants: base });
  await P.preflight(off, P.config(FULL), () => new Date(NOW));
  assert.ok(!off.sql.includes('SHOW GRANTS'));
});

test('grant reading: only INSERT (or ALL) on the table, the schema or everything counts', async () => {
  const conn = (lines) => ({ async query() { return [lines.map(g => ({ g }))]; } });
  assert.equal(await P.canInsertOrderLogistics(conn(['GRANT SELECT ON `cosmetic_v2`.`order_logistics` TO `m`@`h`'])), false);
  assert.equal(await P.canInsertOrderLogistics(conn(['GRANT INSERT ON `cosmetic_v2`.`order_logistics_events` TO `m`@`h`'])), false);
  assert.equal(await P.canInsertOrderLogistics(conn(['GRANT INSERT ON `other`.* TO `m`@`h`'])), false);
  assert.equal(await P.canInsertOrderLogistics(conn(['GRANT ALL PRIVILEGES ON *.* TO `root`@`localhost`'])), true);
  assert.equal(await P.canInsertOrderLogistics(conn(['GRANT SELECT, INSERT ON `cosmetic_v2`.`order_logistics` TO `m`@`h`'])), true);
});
