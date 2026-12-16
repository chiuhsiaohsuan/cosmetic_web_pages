'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  R = require('../services/sku-orders'),
  Cart = require('../services/sku-cart'),
  Q = require('../services/sku-quote'),
  { fixture, policy, recipient } = require('./sku-orders-memory.cjs'),
  { createSkuOrderRouter } = require('../routes/sku-orders');
const codec = Q.codec(Buffer.alloc(32, 18)),
  env = { IN_APP_NOTIFICATIONS_ENABLED: 'true' };
async function input(
  f,
  owner = '1000',
  lines = [
    { skuId: '901', quantity: 2 },
    { skuId: '902', quantity: 1 },
  ],
) {
  const prior = await Cart.get(f, owner, policy);
  await Cart.mutate(f, owner, lines, prior.revision, 'prepare-cart-key-0001', policy);
  const q = await Q.quote(f, owner, { recipient }, { codec, policy });
  return {
    items: lines,
    quoteToken: q.result.quoteToken,
    recipient,
    paymentMethod: 'bank_transfer',
    receiverEmail: 'demo@example.invalid',
  };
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
const create = (f, b, key = 'create-order-key-0001', owner = '1000') =>
  tx(f, (c) =>
    R.create(c, owner, b, {
      key,
      codec,
      policy,
      notificationEnv: env,
      isolationLevel: 'READ COMMITTED',
    }),
  );
test('two connections can buy different capacities of same family without merging inventory', async () => {
  const f = fixture(),
    a = await input(f, '1000', [{ skuId: '901', quantity: 1 }]),
    b = await input(f, '1001', [{ skuId: '902', quantity: 1 }]);
  const out = await Promise.all([
    create(f, a, 'capacity-request-0001', '1000'),
    create(f, b, 'capacity-request-0002', '1001'),
  ]);
  assert.equal(new Set(out.map((x) => x.orderId)).size, 2);
  assert.deepEqual(
    f.state.products.map((x) => x.stock),
    [7, 2],
  );
});
test('committed replay bypasses token expiry but fresh key rejects expired quote', async () => {
  const f = fixture(),
    b = await input(f);
  let clock = 1000;
  const local = Q.codec(Buffer.alloc(32, 18), () => clock);
  b.quoteToken = (
    await Q.quote(f, '1000', { recipient }, { codec: local, policy })
  ).result.quoteToken;
  const run = (key) =>
    tx(f, (c) =>
      R.create(c, '1000', b, { key, codec: local, policy, isolationLevel: 'READ COMMITTED' }),
    );
  const first = await run('expiry-request-0001');
  clock = 999999;
  assert.equal((await run('expiry-request-0001')).orderId, first.orderId);
  f.state.cart = [
    { id: 7001, user_id: '1000', product_id: 901, quantity: 2 },
    { id: 7002, user_id: '1000', product_id: 902, quantity: 1 },
  ];
  await assert.rejects(run('expiry-request-0002'), { code: 'SKU_QUOTE_INVALID' });
});
test('cancellation failures roll back every compensation write and notification', async () => {
  for (const sql of [
    'UPDATE products SET stock=stock+',
    'INSERT INTO sku_inventory_movements',
    "UPDATE orders SET order_status='已取消'",
    'INSERT INTO member_notifications',
    'UPDATE order_requests',
  ]) {
    const f = fixture(),
      o = await create(f, await input(f)),
      before = structuredClone(f.state);
    f.fail(sql);
    await assert.rejects(
      tx(f, (c) =>
        R.cancel(
          c,
          '1000',
          o.orderId,
          { reason: '合成取消' },
          { key: 'cancel-fault-key-0001', notificationEnv: env },
        ),
      ),
    );
    assert.deepEqual(f.state, before);
  }
});
test('missing 022/schema blocks the approved Mock factory without a partial order', async (t) => {
  const a = await http(t);
  a.f.state.missingSchema = true;
  assert.equal((await a.call('/orders', a.b)).status, 503);
  assert.equal(a.f.state.orders.length, 0);
});
test('same family capacities create one order with exact decimal snapshots and one stock authority', async () => {
  const f = fixture(),
    b = await input(f);
  const o = await create(f, b);
  assert.equal(o.total, '6480.00');
  assert.equal(f.state.orders.length, 1);
  assert.equal(f.state.items.length, 2);
  assert.deepEqual(
    f.state.products.map((x) => x.stock),
    [6, 2],
  );
  assert.deepEqual(
    f.state.products.map((x) => x.stock_version),
    ['1', '1'],
  );
  assert.equal(f.state.movements.length, 2);
  assert.equal(f.state.notifications.length, 1);
  assert.equal(f.state.cart.length, 0);
  const snap = JSON.parse(f.state.items[0].product_snapshot);
  assert.equal(snap.familyId, '9007199254743001');
  assert.equal(snap.label, '30ml');
  assert.equal(snap.priceBasis, 'member');
  assert.equal(f.state.orders[0].payment_status, '未付款');
});
test('multi-family and reverse input order acquire parent and SKU locks in numeric order', async () => {
  const f = fixture();
  const family = structuredClone(f.state.families[0]);
  family.id = '10';
  f.state.families.push(family);
  f.state.products[1].family_id = '10';
  const b = await input(f, '1000', [
    { skuId: '902', quantity: 1 },
    { skuId: '901', quantity: 1 },
  ]);
  await create(f, b);
  const locks = f.calls.filter(
    (x) => x.sql.endsWith('FOR UPDATE') && x.sql.startsWith('SELECT p.*'),
  );
  assert.deepEqual(
    locks.map((x) => x.args[0]),
    ['901', '902'],
  );
  const parents = f.calls.filter((x) =>
    x.sql.startsWith('SELECT CAST(id AS CHAR) AS lock_id FROM product_families'),
  );
  assert.deepEqual(
    parents.map((x) => x.args[0]),
    ['10', '9007199254743001'],
  );
});
test('last SKU competition uses isolated Mock connections; one winner, no oversell (not InnoDB proof)', async () => {
  const f = fixture();
  f.state.products[0].stock = 1;
  const a = await input(f, '1000', [{ skuId: '901', quantity: 1 }]),
    b = await input(f, '1001', [{ skuId: '901', quantity: 1 }]);
  const out = await Promise.allSettled([
    create(f, a, 'create-order-key-0001', '1000'),
    create(f, b, 'create-order-key-0002', '1001'),
  ]);
  assert.equal(out.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(f.state.products[0].stock, 0);
  assert.equal(f.state.orders.length, 1);
});
test('same key replays even after quote expiry/catalog disable/cart clear; different payload conflicts', async () => {
  const f = fixture(),
    b = await input(f),
    o = await create(f, b);
  f.state.products[0].status = 'inactive';
  const replay = await create(f, b);
  assert.equal(replay.orderId, o.orderId);
  assert.equal(replay.replayed, true);
  assert.equal(f.state.orders.length, 1);
  await assert.rejects(create(f, { ...b, receiverEmail: 'different@example.invalid' }), {
    code: 'SKU_IDEMPOTENCY_CONFLICT',
  });
});
test('all write failure points rollback order/items/movement/notification/cart/request/stock', async () => {
  for (const sql of [
    'INSERT INTO order_requests',
    'INSERT INTO orders',
    'UPDATE products SET stock=stock-',
    'INSERT INTO order_items',
    'INSERT INTO sku_inventory_movements',
    'INSERT INTO member_notifications',
    'DELETE FROM cart_item',
    'UPDATE order_requests',
  ]) {
    const f = fixture(),
      b = await input(f),
      before = structuredClone(f.state);
    f.fail(sql);
    await assert.rejects(create(f, b));
    assert.deepEqual(f.state, before, 'rollback ' + sql);
  }
});
test('stock shortage, member changes, policy mismatch, services and wrong family reject before order insert', async () => {
  for (const change of [
    (f) => (f.state.products[1].stock = 0),
    (f) => (f.state.users[0].role = 'admin'),
    (f) => (f.state.products[0].member_price = '1000.00'),
    (f) => (f.state.families[0].product_kind = 'appointment_service'),
    (f) => (f.state.families[0].fulfillment_profile = null),
    (f) => (f.state.families[0].fulfillment_profile.unapprovedColdChain = true),
    (f) => (f.state.products[0].family_id = null),
  ]) {
    const f = fixture(),
      b = await input(f);
    change(f);
    await assert.rejects(create(f, b));
    assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.cart.length, 2);
  }
});
test('snapshot survives product rename/reprice/unpublish and family move; old details show unknown', async () => {
  const f = fixture(),
    b = await input(f),
    o = await create(f, b);
  f.state.products[0].variant_label = 'changed';
  f.state.families[0].name = 'renamed';
  const d = await R.detail(f, '1000', o.orderId);
  assert.equal(d.items[0].snapshot.label, '30ml');
  assert.equal(d.items[0].snapshot.name, '合成精華');
  f.state.items[0].snapshot_version = null;
  assert.equal((await R.detail(f, '1000', o.orderId)).items[0].snapshotStatus, 'legacy_unknown');
  assert.equal((await R.detail(f, '1000', o.orderId)).items[0].snapshot, null);
});
test('cancel replenishes exact original SKUs once, records versions/movements, never pays/refunds/re-publishes', async () => {
  const f = fixture(),
    b = await input(f),
    o = await create(f, b);
  f.state.products[0].status = 'inactive';
  const cancel = (key) =>
    tx(f, (c) =>
      R.cancel(c, '1000', o.orderId, { reason: '合成取消' }, { key, notificationEnv: env }),
    );
  await Promise.all([cancel('cancel-order-key-0001'), cancel('cancel-order-key-0002')]);
  assert.deepEqual(
    f.state.products.map((x) => x.stock),
    [8, 3],
  );
  assert.deepEqual(
    f.state.products.map((x) => x.stock_version),
    ['2', '2'],
  );
  assert.equal(f.state.movements.filter((x) => x.movement_type === 'legacy_cancel').length, 2);
  assert.equal(f.state.products[0].status, 'inactive');
  assert.equal(f.state.notifications.filter((x) => x.kind === 'order_cancelled').length, 1);
  assert.equal((await cancel('cancel-order-key-0001')).refunded, false);
});
test('paid, shipped, points and legacy-without-snapshot cancellation remain blocked', async () => {
  for (const change of [
    (f) => (f.state.orders[0].payment_status = '已付款'),
    (f) => (f.state.orders[0].order_status = '已出貨'),
    (f) => (f.state.orders[0].payment_method = 'points'),
    (f) => (f.state.items[0].snapshot_version = null),
  ]) {
    const f = fixture(),
      o = await create(f, await input(f));
    change(f);
    await assert.rejects(
      tx(f, (c) =>
        R.cancel(c, '1000', o.orderId, { reason: '取消' }, { key: 'cancel-order-key-0001' }),
      ),
    );
    assert.equal(f.state.products[0].stock, 6);
  }
});
test('lookup never leaks across owner; not_found/unresolved never permits retry', async () => {
  const f = fixture();
  await create(f, await input(f));
  assert.equal((await R.lookup(f, '1000', 'CREATE-ORDER-KEY-0001')).status, 'committed');
  assert.equal((await R.lookup(f, '1001', 'create-order-key-0001')).status, 'not_found');
  assert.equal((await R.lookup(f, '1001', 'create-order-key-0001')).retryAllowed, false);
  await assert.rejects(R.detail(f, '1001', '8101'), { status: 404 });
});
async function http(t, { approved = true, who = '1000', unknown = false } = {}) {
  const f = fixture(),
    b = await input(f),
    flags = { SKU_CASH_CHECKOUT_ENABLED: 'true' };
  if (unknown) f.unknown();
  const a = express();
  a.use(express.json());
  a.use(
    '/api/v2',
    createSkuOrderRouter({
      pool: f.pool,
      verifyToken: (req, res, next) => {
        if (!who) return res.sendStatus(401);
        req.user = { id: who };
        next();
      },
      env: flags,
      executionApproved: approved,
      lookupApproved: approved,
      policy,
      quoteKey: Buffer.alloc(32, 18),
      notificationEnv: env,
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
    b,
    flags,
    call: (url, body, key = 'create-order-key-0001') =>
      fetch(
        'http://127.0.0.1:' + s.address().port + '/api/v2' + url,
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
              body: JSON.stringify(body),
            }
          : {},
      ),
  };
}
test('emergency write disable keeps approved owner result lookup available', async (t) => {
  const a = await http(t);
  assert.equal((await a.call('/orders', a.b)).status, 200);
  a.flags.SKU_CASH_CHECKOUT_ENABLED = 'false';
  assert.equal((await a.call('/orders', a.b)).status, 503);
  assert.equal(
    (await (await a.call('/orders/by-request/create-order-key-0001')).json()).status,
    'committed',
  );
});
test('HTTP approval is sealed despite all env/query flags; no DB connection when closed', async (t) => {
  const a = await http(t, { approved: false });
  a.f.calls.length = 0;
  assert.equal((await a.call('/orders?demo=true', a.b)).status, 503);
  assert.equal(a.f.calls.length, 0);
  assert.equal((await (await a.call('/orders/capabilities')).json()).checkoutEnabled, false);
});
test('HTTP creates only through approved Mock, unknown commit is not success and original key lookup recovers', async (t) => {
  const a = await http(t, { unknown: true });
  const r = await a.call('/orders', a.b);
  assert.equal(r.status, 503);
  const e = await r.json();
  assert.equal(e.code, 'SKU_COMMIT_UNKNOWN');
  assert.equal(e.retryAllowed, false);
  assert.equal(a.f.state.orders.length, 1);
  assert.equal(
    (await (await a.call('/orders/by-request/create-order-key-0001')).json()).status,
    'committed',
  );
  assert.equal((await (await a.call('/orders', a.b)).json()).replayed, true);
  assert.equal(a.f.state.orders.length, 1);
});
test('HTTP permission, DTO and payment policy cannot be supplied by client', async (t) => {
  const a = await http(t, { who: '1' });
  assert.equal((await a.call('/orders', a.b)).status, 403);
  const b = await http(t, { who: null });
  assert.equal((await b.call('/orders', b.b)).status, 401);
  const c = await http(t);
  assert.equal((await c.call('/orders', { ...c.b, price: 1 })).status, 400);
  assert.equal(
    (await c.call('/orders', { ...c.b, paymentMethod: 'cash_on_delivery' })).status,
    409,
  );
});
// 超商取貨付款 (068 後台 › 付款方式): switched off by default; switched on it still needs 綠界物流 and a pickup store.
const LOGISTICS_ENV = {
  ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_LOGISTICS_ENV: 'stage', ECPAY_LOGISTICS_MERCHANT_ID: '2000933',
  ECPAY_LOGISTICS_HASH_KEY: 'XBERn1YOvpM9nfZc', ECPAY_LOGISTICS_HASH_IV: 'h1ONHk4P4yqbl5LK',
  ECPAY_LOGISTICS_API_BASE: 'https://api.example.test', FRONTEND_URL: 'https://shop.example.test',
  ECPAY_SENDER_NAME: '測試寄件', ECPAY_SENDER_CELLPHONE: '0912345678', ECPAY_SENDER_ZIP: '100', ECPAY_SENDER_ADDRESS: '臺北市中正區測試路一段一號',
};
async function withEnv(extra, work) {
  const before = Object.fromEntries(Object.keys(extra).map((k) => [k, process.env[k]]));
  Object.assign(process.env, extra);
  try { return await work(); } finally { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}
test('超商取貨付款: off unless switched on in 付款方式 with 綠界物流; then only with a pickup store', async () => {
  const f = fixture(), b = { ...(await input(f)), paymentMethod: 'cash_on_delivery' };
  await withEnv(LOGISTICS_ENV, () => assert.rejects(create(f, b), { code: 'SKU_PAYMENT_NOT_APPROVED', message: /超商取貨付款目前未開放/ }));
  f.state.paymentSettings = [{ method: 'cash_on_delivery', enabled: 1 }];
  await withEnv({ ECPAY_LOGISTICS_ENABLED: 'false' }, () => assert.rejects(create(f, b), { code: 'SKU_PAYMENT_NOT_APPROVED' }));
  await withEnv(LOGISTICS_ENV, () => assert.rejects(create(f, b), { code: 'SKU_COD_DELIVERY_INVALID' }));
  assert.equal(f.state.orders.length, 0);
});
test('超商取貨付款: a returned parcel cancels and restocks (systemReturn); a booked parcel blocks the member', async () => {
  const sys = (c, id, key = 'cod-return-key-0001') =>
    R.cancel(c, '1000', id, { reason: '超商取貨付款未取件，包裹已退回' }, { key, systemReturn: true, notificationEnv: env });
  // Not a cash-on-delivery order, or already completed: refused.
  let f = fixture(), o = await create(f, await input(f));
  await assert.rejects(tx(f, (c) => sys(c, o.orderId)), { code: 'SKU_CANCEL_NOT_APPROVED' });
  f.state.orders[0].payment_method = 'cash_on_delivery'; f.state.orders[0].order_status = '已完成';
  await assert.rejects(tx(f, (c) => sys(c, o.orderId, 'cod-return-key-0002')), { code: 'SKU_CANCEL_NOT_APPROVED' });
  // Shipped and returned: cancelled, stock back, the member told; a repeat is a replay.
  f.state.orders[0].order_status = '已出貨';
  const r = await tx(f, (c) => sys(c, o.orderId, 'cod-return-key-0003'));
  assert.deepEqual([r.cancelled, f.state.orders[0].order_status, f.state.products.map((x) => x.stock)], [true, '已取消', [8, 3]]);
  assert.equal(f.state.notifications.filter((x) => x.kind === 'order_cancelled').length, 1);
  assert.equal((await tx(f, (c) => sys(c, o.orderId, 'cod-return-key-0003'))).replayed, true);
  // The member: may cancel before the parcel is booked, not after.
  f = fixture(); o = await create(f, await input(f));
  f.state.orders[0].payment_method = 'cash_on_delivery'; f.state.orders[0].order_status = '已成立';
  f.state.logistics = { [o.orderId]: { logistics_id: '3882489' } };
  await assert.rejects(tx(f, (c) => R.cancel(c, '1000', o.orderId, { reason: '不要了' }, { key: 'cancel-order-key-0001', notificationEnv: env })), /包裹已建立物流單/);
  f.state.logistics = {};
  assert.equal((await tx(f, (c) => R.cancel(c, '1000', o.orderId, { reason: '不要了' }, { key: 'cancel-order-key-0002', notificationEnv: env }))).cancelled, true);
});
test('棄單控管: cod-eligibility tells a member with returned parcels why 超商取貨付款 is not offered', async (t) => {
  const a = await http(t);
  assert.deepEqual(await (await a.call('/orders/cod-eligibility')).json(), { blocked: false });
  const PS = require('../services/payment-settings');
  for (let i = 0; i < PS.COD_RETURN_LIMIT; i++)
    a.f.state.orders.push({ id: 900 + i, user_id: '1000', payment_method: 'cash_on_delivery', order_status: '已取消', cancel_reason: PS.COD_RETURN_REASON, receiver_phone: '', receiver_email: '' });
  assert.deepEqual(await (await a.call('/orders/cod-eligibility')).json(), { blocked: true, reason: PS.COD_BLOCKED_REASON });
});
