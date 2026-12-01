'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('../services/sku-points'),
  S = require('../services/sku-points-schema'),
  { fixture } = require('./sku-points-memory.cjs');
const settings = (f) => ({
  codec: R.codec(Buffer.alloc(32, 21)),
  policyVersion: 'mock-only-v1',
  ttlSeconds: 300,
  now: f.now,
  clock: () => f.now,
  isolationLevel: 'READ COMMITTED',
  notificationEnv: { IN_APP_NOTIFICATIONS_ENABLED: 'true' },
});
async function input(f, skuId = '901', quantity = 1, owner = '1000') {
  const b = { skuId, quantity, addressId: owner, addressVersion: '1', expectedOfferVersion: '1' },
    q = await R.preview(f, owner, b, settings(f));
  return { ...b, confirmationToken: q.confirmationToken };
}
async function tx(f, fn) {
  const c = await f.pool.getConnection();
  try {
    await c.beginTransaction();
    const r = await fn(c);
    await c.commit();
    return r;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}
const redeem = (f, b, key = 'sku-points-request-0001', owner = '1000') =>
  tx(f, (c) => R.redeem(c, owner, b, key, settings(f)));
const body = (extra = {}) => ({
  expectedOfferVersion: '1',
  pointsCost: 50,
  perOrderLimit: 2,
  status: 'active',
  shippingMode: 'free',
  shippingFee: null,
  freeShippingMinPoints: null,
  startsAt: null,
  endsAt: null,
  memberLimitUnit: 'unlimited',
  perMemberLimit: null,
  memberLimitScope: 'sku_lifetime',
  ...extra,
});
test('exact SKU Offer IDs, safe BIGINT family, distinct capacities and costs', async () => {
  const f = fixture();
  const a = await R.preview(f, '1000', await input(f), settings(f)),
    b = await R.preview(f, '1000', await input(f, '902'), settings(f));
  assert.equal(a.item.familyId, '9007199254743001');
  assert.equal(a.pointsRequired, 40);
  assert.equal(b.pointsRequired, 80);
  assert.notEqual(a.item.skuId, b.item.skuId);
  assert.equal((await R.list(f)).items[0].skus.length, 2);
});
test('real FEFO primitive crosses lots; snapshot, stock version, sidecar, notice and result atomic', async () => {
  const f = fixture(),
    o = await redeem(f, await input(f, '902'));
  assert.deepEqual(
    f.state.allocations.map((x) => x.points),
    [40, 40],
  );
  assert.equal(f.state.products[1].stock, 2);
  assert.equal(f.state.products[1].stock_version, '1');
  assert.equal(f.state.txns.length, 1);
  assert.equal(f.state.sidecars[0].order_item_id, String(f.state.items[0].id));
  assert.equal(f.state.notifications.length, 1);
  const snap = JSON.parse(f.state.items[0].product_snapshot);
  assert.equal(snap.skuId, '902');
  assert.equal(snap.offerVersion, '1');
  assert.equal(snap.pointsSpent, 80);
  assert.equal(f.state.orders[0].payment_status, '未付款');
  assert.equal(f.state.orders[0].total_amount, 0);
  f.state.families[0].name = 'changed';
  assert.equal(JSON.parse(f.state.items[0].product_snapshot).name, snap.name);
  assert.equal(o.shippingPaymentStatus, 'not_required');
});
test('expired lots never fund a redemption; ledger truth stays unchanged', async () => {
  const f = fixture();
  f.state.lots[0].expiresAt = '2026-01-02T00:00:00Z';
  const b = await input(f, '902');
  await redeem(f, b);
  assert.deepEqual(
    f.state.allocations.map((x) => x.lotId),
    ['10001'],
  );
});
test('same key case variants replay original committed result after Offer pause, no second debit', async () => {
  const f = fixture(),
    b = await input(f),
    a = await redeem(f, b);
  f.state.offers[0].status = 'paused';
  f.state.offers[0].offer_version = '2';
  assert.equal((await redeem(f, b, 'SKU-POINTS-REQUEST-0001')).orderId, a.orderId);
  assert.equal(f.state.txns.length, 1);
  await assert.rejects(redeem(f, { ...b, quantity: 2 }), { status: 409 });
});
test('Offer version update and idempotency; stale version and member cannot write', async () => {
  const f = fixture();
  const a = await tx(f, (c) => R.saveOffer(c, '1', '901', body(), 'offer-update-key-0001'));
  assert.equal(a.offerVersion, '2');
  assert.equal(
    (await tx(f, (c) => R.saveOffer(c, '1', '901', body(), 'OFFER-UPDATE-KEY-0001'))).offerVersion,
    '2',
  );
  assert.equal(f.state.audits.length, 1);
  await assert.rejects(
    tx(f, (c) => R.saveOffer(c, '1', '901', body(), 'offer-update-key-0002')),
    { status: 409 },
  );
  await assert.rejects(
    tx(f, (c) => R.saveOffer(c, '1000', '901', body(), 'offer-update-key-0003')),
    { status: 403 },
  );
});
test('changed version, same-version cost drift, address version and token ownership rejected', async () => {
  for (const change of [
    (f) => (f.state.offers[0].offer_version = '2'),
    (f) => (f.state.offers[0].points_cost = 41),
    (f) => (f.state.addresses[0].version = 2),
    (f) => (f.state.products[0].sku_version = '2'),
  ]) {
    const f = fixture(),
      b = await input(f);
    change(f);
    await assert.rejects(redeem(f, b), { status: 409 });
    assert.equal(f.state.txns.length, 0);
  }
  const f = fixture(),
    b = await input(f);
  await assert.rejects(redeem(f, { ...b, addressId: '1001' }), { status: 404 });
  await assert.rejects(redeem(f, b, 'other-owner-key-0001', '1001'), { status: 404 });
});
test('pending policy, per-order, per-member request and units limits fail closed', async () => {
  for (const [limit, q] of [
    ['requests', 1],
    ['units', 2],
  ]) {
    const f = fixture();
    Object.assign(f.state.offers[0], { member_limit_unit: limit, per_member_limit: 1 });
    const b = await input(f, '901', q);
    if (q === 1) {
      await redeem(f, b);
      const next = await R.preview(f, '1000', b, settings(f));
      assert.ok(next.blockers.includes('MEMBER_LIMIT'));
    } else {
      assert.equal(b.confirmationToken, null);
    }
  }
  const f = fixture();
  f.state.offers[0].member_limit_unit = null;
  assert.ok(
    (
      await R.preview(
        f,
        '1000',
        {
          skuId: '901',
          quantity: 1,
          addressId: '1000',
          addressVersion: '1',
          expectedOfferVersion: '1',
        },
        settings(f),
      )
    ).blockers.includes('MEMBER_LIMIT_POLICY_UNDECIDED'),
  );
});
test('stock, debt, insufficient points, inactive SKU, closed period and shipping policy block', async () => {
  for (const [change, code] of [
    [(f) => (f.state.products[0].stock = 0), 'OUT_OF_STOCK'],
    [(f) => (f.state.debt = 1), 'POINTS_DEBT'],
    [(f) => (f.state.offers[0].points_cost = 121), 'POINTS_INSUFFICIENT'],
    [(f) => (f.state.products[0].status = 'inactive'), 'OFFER_INACTIVE'],
    [(f) => (f.state.offers[0].ends_at = '2026-10-01 00:00:00'), 'OFFER_PERIOD_CLOSED'],
    [
      (f) => (f.state.families[0].fulfillment_profile = { kind: 'shipping' }),
      'SHIPPING_POLICY_UNDECIDED',
    ],
    [(f) => (f.state.offers[0].shipping_mode = 'restricted'), 'SHIPPING_RESTRICTED'],
  ]) {
    const f = fixture();
    change(f);
    const q = await R.preview(
      f,
      '1000',
      {
        skuId: '901',
        quantity: 1,
        addressId: '1000',
        addressVersion: '1',
        expectedOfferVersion: '1',
      },
      settings(f),
    );
    assert.ok(q.blockers.includes(code), code);
    assert.equal(q.confirmationToken, null);
  }
});
test('services, packages, public and dual channel never become points offers', async () => {
  for (const kind of ['appointment_service', 'service_package']) {
    const f = fixture();
    f.state.families[0].product_kind = kind;
    await assert.rejects(R.metadata(f, '901'), { code: 'SKU_SERVICE_POINTS_FORBIDDEN' });
  }
  for (const visibility of ['public', 'dual']) {
    const f = fixture();
    f.state.products[0].catalog_visibility = visibility;
    await assert.rejects(R.metadata(f, '901'), { code: 'SKU_POINTS_CHANNEL_BLOCKED' });
  }
});
test('two Mock connections last stock and same member point competition never overspend', async () => {
  for (const same of [false, true]) {
    const f = fixture();
    f.state.products[0].stock = same ? 8 : 1;
    f.state.offers[0].points_cost = 80;
    const a = await input(f),
      b = await input(f, '901', 1, same ? '1000' : '1001'),
      r = await Promise.allSettled([
        redeem(f, a),
        redeem(f, b, 'parallel-request-0002', same ? '1000' : '1001'),
      ]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(f.state.txns.length, 1);
  }
});
for (const sql of [
  'INSERT INTO order_requests',
  'INSERT INTO orders',
  'INSERT INTO order_items',
  'INSERT INTO points_transactions',
  'INSERT INTO points_allocations',
  'UPDATE points_accounts',
  'UPDATE products SET stock=stock-',
  'INSERT INTO sku_inventory_movements',
  'INSERT INTO points_redemption_orders',
  'INSERT INTO member_notifications',
  'UPDATE order_requests',
])
  test('full rollback at ' + sql, async () => {
    const f = fixture(),
      b = await input(f),
      before = structuredClone(f.state);
    f.fail(sql);
    await assert.rejects(redeem(f, b));
    assert.deepEqual(f.state, before);
  });
test('unknown commit stays unknown until original owner query; no retry grant', async () => {
  const f = fixture(),
    b = await input(f);
  f.unknown();
  await assert.rejects(redeem(f, b));
  assert.equal((await R.lookup(f, '1000', 'sku-points-request-0001')).status, 'committed');
  assert.equal((await R.lookup(f, '1001', 'sku-points-request-0001')).status, 'not_found');
  assert.equal((await R.lookup(f, '1001', 'sku-points-request-0001')).retryAllowed, false);
  assert.equal(f.state.txns.length, 1);
});
test('022/024 schema gate checks types and composite FK; no staged path in DTO', async () => {
  const f = fixture();
  await S.schema(f);
  const bad = {
    query: (sql, a) => (sql.includes('KEY_COLUMN_USAGE') ? Promise.resolve([[]]) : f.query(sql, a)),
  };
  await assert.rejects(S.schema(bad), { code: 'SKU_POINTS_SCHEMA_NOT_READY' });
  assert.ok(!JSON.stringify(await R.list(f)).includes('stored_path'));
  f.state.assets[0].status = 'staged';
  await assert.rejects(R.metadata(f, '901'), { status: 404 });
});
test('points order cancellation never enters cash compensation', async () => {
  const f = fixture(),
    o = await redeem(f, await input(f));
  await assert.rejects(
    tx(f, (c) =>
      require('../services/sku-orders').cancel(
        c,
        '1000',
        o.orderId,
        { reason: 'test' },
        { key: 'cancel-points-key-0001' },
      ),
    ),
    { status: 409 },
  );
  assert.equal(f.state.products[0].stock, 7);
});
test('cash route cannot consume points_only last stock (dual sale remains unapproved)', async () => {
  const f = fixture();
  await assert.rejects(
    require('../services/sku-cart').mutate(
      f,
      '1000',
      [{ skuId: '901', quantity: 1 }],
      'bad-revision',
      'cash-points-key-0001',
      { version: 'mock-only-v1' },
    ),
  );
  await redeem(f, await input(f));
  assert.equal(f.state.txns.length, 1);
});
test('cash/points last unit scheduled on same products.id: stale cash channel rejected, one sale', async () => {
  const f = fixture(),
    Cart = require('../services/sku-cart'),
    Q = require('../services/sku-quote'),
    Cash = require('../services/sku-orders'),
    { policy, recipient } = require('./sku-orders-memory.cjs'),
    codec = Q.codec(Buffer.alloc(32, 12));
  f.state.products.forEach((p) => (p.catalog_visibility = 'public'));
  f.state.products[0].stock = 1;
  const prior = await Cart.get(f, '1001', policy);
  await Cart.mutate(
    f,
    '1001',
    [{ skuId: '901', quantity: 1 }],
    prior.revision,
    'cash-race-prepare-0001',
    policy,
  );
  const q = await Q.quote(f, '1001', { recipient }, { codec, policy });
  f.state.products.forEach((p) => (p.catalog_visibility = 'points_only'));
  const b = await input(f);
  const results = await Promise.allSettled([
    tx(f, (c) =>
      Cash.create(
        c,
        '1001',
        {
          items: [{ skuId: '901', quantity: 1 }],
          quoteToken: q.result.quoteToken,
          recipient,
          paymentMethod: 'bank_transfer',
          receiverEmail: 'demo@example.invalid',
        },
        { key: 'cash-shared-race-0001', codec, policy, isolationLevel: 'READ COMMITTED' },
      ),
    ),
    redeem(f, b),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(f.state.products[0].stock, 0);
  assert.equal(f.state.movements.length, 1);
  assert.equal(f.state.orders.length, 1);
});
test('expired/foreign cash confirmation tokens cannot authorize points', async () => {
  const f = fixture(),
    b = await input(f);
  b.confirmationToken = require('../services/sku-quote')
    .codec(Buffer.alloc(32, 21))
    .issue({ ownerId: '1000' }, 300);
  await assert.rejects(redeem(f, b));
  assert.equal(f.state.orders.length, 0);
});
test('times are UTC, invalid DB date blocks, and a wait across expiry forces refusal', async () => {
  const f = fixture();
  f.state.offers[0].ends_at = '2026-10-29 00:00:01';
  const b = await input(f);
  const set = settings(f);
  set.clock = () => new Date('2026-10-29T00:00:02Z');
  await assert.rejects(
    tx(f, (c) => R.redeem(c, '1000', b, 'wait-expiry-key-0001', set)),
    { code: 'OFFER_PERIOD_CLOSED' },
  );
  f.state.offers[0].ends_at = 'invalid';
  await assert.rejects(input(f), { code: 'SKU_OFFER_DATE_INVALID' });
});
test('Offer edit failures roll back audit, version and request result', async () => {
  for (const sql of [
    'UPDATE points_redemption_items',
    'INSERT INTO catalog_admin_audit',
    'UPDATE order_requests',
  ]) {
    const f = fixture(),
      before = structuredClone(f.state);
    f.fail(sql);
    await assert.rejects(tx(f, (c) => R.saveOffer(c, '1', '901', body(), 'offer-fault-key-0001')));
    assert.deepEqual(f.state, before);
  }
});
test('legacy version zero cannot authorize redemption but admin adopts it with expected zero', async () => {
  const f = fixture();
  f.state.offers[0].offer_version = '0';
  await assert.rejects(
    redeem(f, { ...(await input(f, '902')), skuId: '901', expectedOfferVersion: '0' }),
  );
  const r = await tx(f, (c) =>
    R.saveOffer(c, '1', '901', body({ expectedOfferVersion: '0' }), 'adopt-offer-key-0001'),
  );
  assert.equal(r.offerVersion, '1');
});
test('family read preserves BIGINT and exact SKUs; private/staged asset lookup never leaks', async () => {
  const f = fixture(),
    id = f.state.families[0].id;
  assert.equal((await R.family(f, id)).familyId, id);
  assert.equal((await R.family(f, id)).skus.length, 2);
  assert.equal(await R.publicAsset(f, '101'), 'products/public.png');
  await assert.rejects(R.publicAsset(f, '102'), { status: 404 });
  f.state.families[0].status = 'draft';
  await assert.rejects(R.family(f, id), { status: 404 });
  await assert.rejects(R.publicAsset(f, '101'), { status: 404 });
});
