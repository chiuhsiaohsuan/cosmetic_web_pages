'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  Cart = require('../services/sku-cart'),
  Q = require('../services/sku-quote'),
  T = require('../services/sku-transaction-outcome'),
  { cartFixture, policy, recipient } = require('./sku-cart-memory.cjs'),
  { createSkuCartRouter } = require('../routes/sku-cart');
const settings = { ...policy },
  tokens = () => Q.codec(Buffer.alloc(32, 13));
test('cart request lookup is owner scoped; missing and unresolved never authorize retry', async () => {
  const f = cartFixture();
  await seed(f);
  const committed = await Cart.lookup(f, '1000', 'TEST-REQUEST-KEY-0001');
  assert.equal(committed.status, 'committed');
  assert.equal((await Cart.lookup(f, '1001', 'test-request-key-0001')).status, 'not_found');
  assert.equal((await Cart.lookup(f, '1001', 'test-request-key-0001')).retryAllowed, false);
  f.state.requests[0].result_json = null;
  assert.equal((await Cart.lookup(f, '1000', 'test-request-key-0001')).status, 'unresolved');
});
test('quote binds cart/spec/metadata and session but a sufficient stock-only version change is not a price conflict', async () => {
  const f = cartFixture();
  await seed(f);
  const q = (await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy })).result
    .quoteToken;
  f.state.products[0].stock_version = '1';
  assert.equal(
    (await Q.quote(f, '1000', { recipient, previousQuoteToken: q }, { codec: tokens(), policy }))
      .status,
    200,
  );
  f.state.products[0].sku_version = '2';
  assert.equal(
    (await Q.quote(f, '1000', { recipient, previousQuoteToken: q }, { codec: tokens(), policy }))
      .status,
    409,
  );
  f.state.cart[0].quantity = 1;
  await assert.rejects(
    Q.quote(f, '1000', { recipient, previousQuoteToken: q }, { codec: tokens(), policy }),
    { code: 'SKU_CART_OR_ADDRESS_CHANGED' },
  );
  assert.throws(() => Q.codec(Buffer.alloc(32, 14)).read(q), { code: 'SKU_QUOTE_INVALID' });
});
test('recipient, overflow and server-side policy constraints fail closed', async () => {
  const f = cartFixture();
  await seed(f);
  await assert.rejects(
    Q.quote(f, '1000', { recipient: { ...recipient, phone: 'x' } }, { codec: tokens(), policy }),
    { code: 'INVALID_VALUE' },
  );
  await assert.rejects(
    Q.quote(
      f,
      '1000',
      { recipient: { ...recipient, postalCode: '999' } },
      { codec: tokens(), policy },
    ),
    { code: 'INVALID_REGION' },
  );
  f.state.products[0].price = '2147483647';
  f.state.products[0].member_price = null;
  await assert.rejects(Q.quote(f, '1000', { recipient }, { codec: tokens(), policy }), {
    code: 'SKU_CART_TOTAL_OVERFLOW',
  });
  assert.throws(() => Q.policy({ ...policy, shippingFee: '0.50' }), {
    code: 'SKU_QUOTE_POLICY_NOT_READY',
  });
});
async function seed(f, owner = '1000') {
  const cart = await Cart.get(f, owner, settings);
  return Cart.mutate(
    f,
    owner,
    [
      { skuId: '901', quantity: 2 },
      { skuId: '902', quantity: 1 },
    ],
    cart.revision,
    'test-request-key-0001',
    settings,
  );
}
test('exact SKUs use original product IDs; cart row IDs and BIGINT family IDs are separate', async () => {
  const f = cartFixture(),
    r = await seed(f);
  assert.deepEqual(
    r.items.map((x) => x.skuId),
    ['901', '902'],
  );
  assert.equal(r.items[0].cartItemId, '7001');
  assert.equal(r.items[0].familyId, '9007199254743001');
  assert.equal(r.items[0].unitPrice, '1080.00');
  assert.equal(r.items[1].unitPrice, '4320.00');
  assert.equal(f.state.products[0].stock, 8);
});
test('absolute PUT and same-key replay do not increment; changed payload conflicts', async () => {
  const f = cartFixture(),
    a = await seed(f),
    args = ['1000', [{ skuId: '901', quantity: 3 }], a.revision, 'another-request-key-1', settings];
  const b = await Cart.mutate(f, ...args);
  assert.equal((await Cart.mutate(f, ...args)).replayed, true);
  assert.equal(f.state.cart[0].quantity, 3);
  await assert.rejects(
    Cart.mutate(f, '1000', [{ skuId: '901', quantity: 4 }], a.revision, args[3], settings),
    { code: 'SKU_IDEMPOTENCY_CONFLICT' },
  );
  assert.notEqual(a.revision, b.revision);
});
test('stale revision and duplicates fail; merge never sums distinct capacity SKUs', async () => {
  const f = cartFixture(),
    a = await seed(f);
  await assert.rejects(
    Cart.mutate(
      f,
      '1000',
      [{ skuId: '901', quantity: 1 }],
      '0'.repeat(64),
      'another-request-key-1',
      settings,
    ),
    { code: 'SKU_CART_VERSION_CONFLICT' },
  );
  assert.throws(
    () =>
      Cart.items([
        { skuId: '901', quantity: 1 },
        { skuId: '901', quantity: 2 },
      ]),
    { code: 'SKU_CART_DUPLICATE' },
  );
  assert.equal(a.items.length, 2);
});
test('cart owner cannot access other member rows or treat family/cartItemId as SKU', async () => {
  const f = cartFixture();
  await seed(f);
  assert.equal((await Cart.get(f, '1001', settings)).items.length, 0);
  for (const id of ['9007199254743001', '7001'])
    await assert.rejects(
      Cart.mutate(
        f,
        '1001',
        [{ skuId: id, quantity: 1 }],
        (await Cart.get(f, '1001', settings)).revision,
        'other-request-key-1',
        settings,
      ),
    );
});
test('invalid and duplicate persisted cart data is not silently deleted or merged', async () => {
  const f = cartFixture();
  await seed(f);
  f.state.cart.push({ ...f.state.cart[0], id: 999 });
  await assert.rejects(Cart.get(f, '1000', settings), { code: 'SKU_CART_DATA_REVIEW' });
  assert.equal(f.state.cart.length, 3);
});
test('stock, disabled SKU, inactive category, points channel and services cannot enter physical cart', async () => {
  for (const change of [
    (f) => (f.state.products[0].stock = 0),
    (f) => (f.state.products[0].status = 'inactive'),
    (f) => (f.state.categories[0].is_active = 0),
    (f) => (f.state.products[0].catalog_visibility = 'points_only'),
    (f) => (f.state.families[0].product_kind = 'appointment_service'),
    (f) => (f.state.families[0].product_kind = 'service_package'),
  ]) {
    const f = cartFixture(),
      r = await Cart.get(f, '1000', settings);
    change(f);
    await assert.rejects(
      Cart.mutate(
        f,
        '1000',
        [{ skuId: '901', quantity: 1 }],
        r.revision,
        'other-request-key-1',
        settings,
      ),
    );
    assert.equal(f.state.cart.length, 0);
  }
});
test('unavailable rows remain visible and can be removed with quantity zero', async () => {
  const f = cartFixture();
  await seed(f);
  f.state.products[0].status = 'inactive';
  const r = await Cart.get(f, '1000', settings);
  assert.equal(r.items[0].status, 'unavailable');
  await Cart.mutate(
    f,
    '1000',
    [{ skuId: '901', quantity: 0 }],
    r.revision,
    'delete-request-key-1',
    settings,
  );
  assert.deepEqual(
    f.state.cart.map((x) => x.product_id),
    [902],
  );
});
test('pricing preserves decimal database values and never trusts client money', async () => {
  const f = cartFixture();
  f.state.products[0].price = '1200.50';
  await seed(f);
  const q = await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy });
  assert.equal(q.result.total, '6480.00');
  assert.throws(() => Cart.items([{ skuId: '901', quantity: 1, price: 1 }]), {
    code: 'SKU_INPUT_INVALID',
  });
});
test('disabled/deleted members and unapproved admin buyer are denied server-side', async () => {
  for (const k of ['status', 'is_deleted']) {
    const f = cartFixture();
    f.state.users[0][k] = k === 'status' ? 'disabled' : 1;
    await assert.rejects(Cart.get(f, '1000', settings), { status: 403 });
  }
  await assert.rejects(Cart.get(cartFixture(), '1', settings), { code: 'SKU_BUYER_NOT_APPROVED' });
});
test('quote uses current member prices and approved shipping; no order, stock or notification writes', async () => {
  const f = cartFixture();
  await seed(f);
  f.calls.length = 0;
  const a = await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy });
  assert.equal(a.result.total, '6480.00');
  assert.equal(a.result.regularSubtotal, '7200.00');
  assert.equal(a.result.checkoutAllowed, false);
  assert.equal(a.result.stockReserved, false);
  assert.equal(a.result.requiresConfirmation, true);
  assert.ok(f.calls.every(([sql]) => sql.startsWith('SELECT')));
  const e = tokens().read(a.result.quoteToken);
  assert.equal(e.ownerId, '1000');
  assert.equal(e.addressDigest.length, 64);
  assert.equal(e.lines[0].skuId, '901');
  assert.ok(!a.result.quoteToken.includes('合成'));
});
test('same quote must be explicitly reconfirmed; new price/policy produces 409 and replacement quote', async () => {
  const f = cartFixture();
  await seed(f);
  const a = await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy });
  const b = await Q.quote(
    f,
    '1000',
    { recipient, previousQuoteToken: a.result.quoteToken },
    { codec: tokens(), policy },
  );
  assert.equal(b.result.requiresConfirmation, false);
  f.state.products[0].member_price = '1000.00';
  const c = await Q.quote(
    f,
    '1000',
    { recipient, previousQuoteToken: a.result.quoteToken },
    { codec: tokens(), policy },
  );
  assert.equal(c.status, 409);
  assert.equal(c.result.priceOrPolicyChanged, true);
  assert.equal(c.result.total, '6320.00');
  const d = await Q.quote(
    f,
    '1000',
    { recipient, previousQuoteToken: a.result.quoteToken },
    { codec: tokens(), policy: { ...policy, version: 'v2' } },
  );
  assert.equal(d.status, 409);
});
test('token rejects tampering, expiry, purpose, session, foreign owner and mismatched address/cart', async () => {
  let now = 1000;
  const t = Q.codec(Buffer.alloc(32, 13), () => now),
    token = t.issue({ x: 1 }, 1);
  assert.throws(() => t.read(token.slice(0, -8) + 'xxxxxxxx'), { code: 'SKU_QUOTE_INVALID' });
  now = 2000;
  assert.throws(() => t.read(token), { code: 'SKU_QUOTE_INVALID' });
  assert.throws(() => tokens().read('not-a-token'), { code: 'SKU_QUOTE_INVALID' });
  const f = cartFixture();
  await seed(f);
  await seed(f, '1001');
  const a = (await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy })).result
    .quoteToken;
  await assert.rejects(
    Q.quote(f, '1001', { recipient, previousQuoteToken: a }, { codec: tokens(), policy }),
    { code: 'SKU_QUOTE_OWNER_MISMATCH' },
  );
  await assert.rejects(
    Q.quote(
      f,
      '1000',
      { recipient, previousQuoteToken: a },
      { codec: tokens(), policy, authVersion: 2 },
    ),
    { code: 'SKU_QUOTE_OWNER_MISMATCH' },
  );
  await assert.rejects(
    Q.quote(
      f,
      '1000',
      { recipient: { ...recipient, address: '不同地址' }, previousQuoteToken: a },
      { codec: tokens(), policy },
    ),
    { code: 'SKU_CART_OR_ADDRESS_CHANGED' },
  );
});
test('shipping policy missing, restricted destination, non-ambient and incomplete profile cannot quote a usable token', async () => {
  const f = cartFixture();
  await seed(f);
  await assert.rejects(Q.quote(f, '1000', { recipient }, { codec: tokens(), policy: null }), {
    code: 'SKU_QUOTE_POLICY_NOT_READY',
  });
  for (const profile of [
    null,
    { kind: 'appointment' },
    { kind: 'shipping', temperature: 'cold', policyVersion: policy.version },
  ]) {
    f.state.families[0].fulfillment_profile = profile;
    assert.equal(
      (await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy })).result.quoteToken,
      null,
    );
  }
  assert.equal(
    (
      await Q.quote(
        f,
        '1000',
        { recipient: { ...recipient, district: '大同區', postalCode: '103' } },
        { codec: tokens(), policy },
      )
    ).result.quoteToken,
    null,
  );
});
test('insufficient stock yields blocker, not successful checkout', async () => {
  const f = cartFixture();
  await seed(f);
  f.state.products[0].stock = 1;
  const q = await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy });
  assert.equal(q.result.quoteToken, null);
  assert.equal(q.result.blockers[0].code, 'SKU_QUANTITY_UNAVAILABLE');
});
test('write fault rolls back request result and all cart changes; commit unknown never auto-retries', async () => {
  const f = cartFixture(),
    a = await Cart.get(f, '1000', settings);
  f.fail('UPDATE order_requests');
  await assert.rejects(
    T.run(f.pool, (c) =>
      Cart.mutate(
        c,
        '1000',
        [{ skuId: '901', quantity: 1 }],
        a.revision,
        'fault-request-key-1',
        settings,
      ),
    ),
  );
  assert.equal(f.state.cart.length, 0);
  assert.equal(f.state.requests.length, 0);
  f.fail('');
  f.unknown();
  await assert.rejects(
    T.run(f.pool, (c) =>
      Cart.mutate(
        c,
        '1000',
        [{ skuId: '901', quantity: 1 }],
        a.revision,
        'fault-request-key-1',
        settings,
      ),
    ),
    { code: 'SKU_COMMIT_UNKNOWN', retryAllowed: false },
  );
  assert.equal((await Cart.get(f, '1000', settings)).items[0].quantity, 1);
});
async function http(
  t,
  { approved = true, env = { SKU_CART_ENABLED: 'true' }, user = '1000', missing = false } = {},
) {
  const f = cartFixture();
  f.state.missingSchema = missing;
  const a = express();
  a.use(express.json());
  a.use(
    '/api/v2',
    createSkuCartRouter({
      pool: f.pool,
      env,
      cartApproved: approved,
      policy,
      quoteKey: Buffer.alloc(32, 13),
      verifyToken: (req, res, next) => {
        if (!user) return res.status(401).json({});
        req.user = { id: user };
        next();
      },
    }),
  );
  const s = a.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  t.after(
    () =>
      new Promise((r) => {
        s.closeAllConnections();
        s.close(r);
      }),
  );
  return {
    f,
    fetch: (url, options) =>
      fetch('http://127.0.0.1:' + s.address().port + '/api/v2' + url, options),
  };
}
test('HTTP server approval and cart env are independent; misflags/query cannot enable sealed cart', async (t) => {
  for (const options of [{ approved: false }, { env: { SKU_CATALOG_READ_ENABLED: 'true' } }]) {
    const a = await http(t, options);
    assert.equal((await (await a.fetch('/cart/capabilities?demo=1')).json()).cartEnabled, false);
    assert.equal((await a.fetch('/cart')).status, 503);
    assert.equal(a.f.calls.length, 0);
  }
});
test('HTTP authentication/schema failures do not downgrade to legacy cart', async (t) => {
  const a = await http(t, { user: null });
  assert.equal((await a.fetch('/cart')).status, 401);
  const b = await http(t, { missing: true });
  assert.equal((await b.fetch('/cart')).status, 503);
});
test('HTTP PUT/merge strict fields, current ownership, quote-only POST and no order route', async (t) => {
  const a = await http(t);
  const cart = await (await a.fetch('/cart')).json();
  let r = await a.fetch('/cart/items/901', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'http-request-key-1' },
    body: JSON.stringify({ quantity: 1, expectedRevision: cart.revision }),
  });
  assert.equal(r.status, 200);
  r = await a.fetch('/checkout/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient, member: true }),
  });
  assert.equal(r.status, 400);
  r = await a.fetch('/checkout/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).checkoutAllowed, false);
  assert.equal((await a.fetch('/orders', { method: 'POST' })).status, 404);
});

test('行銷活動: the cart charges the lowest of regular, member and promotion prices, and the quote agrees', async () => {
  const f = cartFixture();
  f.state.users.push({ id: 1002, role: 'guest', status: 'active', is_deleted: 0 });
  const at = (d) => new Date(Date.now() + d * 86400e3).toISOString().replace('T', ' ').replace('Z', '');
  const running = { is_enabled: 1, starts_at: at(-1), ends_at: at(5) };
  f.state.promotions.push(
    { ...running, id: '1', name: '全館 85 折', kind: 'percent_off', scope: 'all', audience: 'all', percent_off_bps: 1500, badge_text: '開幕慶' },
    { ...running, id: '2', name: '會員特價', kind: 'sale_price', scope: 'all', audience: 'members', prices: [{ sku_id: '902', price: 3000 }] },
  );
  await seed(f, '1000');
  await seed(f, '1002');
  const unit = async (owner, sku) => (await Cart.get(f, owner, settings)).items.find((x) => x.skuId === sku);
  // 901: regular 1,200, member 1,080 → 85 折 = 1,020 is lowest for both.
  const m901 = await unit('1000', '901'), g901 = await unit('1002', '901');
  assert.deepEqual([m901.unitPrice, m901.promotion.promotionId, m901.subtotal], ['1020.00', '1', '2040.00']);
  assert.deepEqual([g901.unitPrice, g901.promotion.name], ['1020.00', '全館 85 折']);
  // 902: regular 4,800, member 4,320 → member sees the 會員限定 3,000; a guest gets 85 折 = 4,080.
  const m902 = await unit('1000', '902'), g902 = await unit('1002', '902');
  assert.deepEqual([m902.unitPrice, m902.promotion.promotionId], ['3000.00', '2']);
  assert.deepEqual([g902.unitPrice, g902.promotion.promotionId], ['4080.00', '1']);
  const q = (await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy })).result;
  assert.equal(q.lines.find((x) => x.skuId === '901').unitPrice, '1020.00');
  // A promotion that ends between quote and order changes the price: the old quote no longer matches the cart.
  f.state.promotions[0].ends_at = at(-0.5);
  assert.equal((await unit('1000', '901')).unitPrice, '1080.00');
  assert.equal((await unit('1000', '901')).promotion, null);
});

test('購物車預覽: the same goods total as the quote, without a recipient or shipping; a coupon that cannot be used says why', async () => {
  const f = cartFixture();
  await seed(f, '1000');
  const q = (await Q.quote(f, '1000', { recipient }, { codec: tokens(), policy })).result;
  const v = await Q.preview(f, '1000', {}, { policy });
  assert.equal(v.subtotal, q.subtotal);
  assert.equal(v.regularSubtotal, q.regularSubtotal);
  assert.equal(v.member, true);
  assert.equal('shippingFee' in v || 'total' in v, false);
  const withCode = await Q.preview(f, '1000', { coupon: { code: 'XMAS2026' } }, { policy });
  assert.equal(withCode.subtotal, q.subtotal);
  assert.ok(withCode.couponRejected?.message);
  await assert.rejects(Q.preview(f, '1000', { coupon: { code: 'x' } }, { policy }), (e) => e.code === 'COUPON_CODE_INVALID');
  await assert.rejects(Q.preview(f, '1000', { recipient }, { policy }), (e) => e.status === 400);
});
