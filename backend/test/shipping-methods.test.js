'use strict';
// Admin-managed shipping methods (schema 050) and their use by general-product quotes and orders.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  S = require('../services/shipping-methods'),
  Q = require('../services/sku-quote'),
  R = require('../services/sku-orders'),
  Cart = require('../services/sku-cart'),
  { fixture } = require('./sku-orders-memory.cjs'),
  { methodsPolicy, storeRecipient, recipient } = require('./sku-cart-memory.cjs');

// ---------- a minimal shipping_methods table for the service ----------
function methodsTable() {
  const rows = [];
  let id = 1;
  const pick = (r) => ({ ...r, version: String(r.version) });
  return {
    rows,
    async query(sql, a = []) {
      if (sql.startsWith('INSERT INTO shipping_methods')) {
        if (rows.some((r) => r.code === a[0])) throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' });
        const sub = sql.includes('ecpay_subtype') ? a.splice(3, 1)[0] : null;
        rows.push({ id: id++, code: a[0], label: a[1], destination: a[2], ecpay_subtype: sub, fee: a[3], for_general: a[4], for_points_mall: a[5],
          is_active: a[6], sort_order: a[7], version: 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE shipping_methods')) {
        const sub = sql.includes('ecpay_subtype=?') ? { ecpay_subtype: a.splice(6, 1)[0] } : {};
        const r = rows.find((x) => x.code === a[6] && String(x.version) === a[7]);
        if (!r) return [{ affectedRows: 0 }];
        Object.assign(r, sub, { label: a[0], fee: a[1], for_general: a[2], for_points_mall: a[3], is_active: a[4], sort_order: a[5], version: r.version + 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT 1 AS ok')) return [rows.filter((r) => r.code === a[0])];
      if (sql.startsWith('SELECT destination FROM')) return [rows.filter((r) => r.code === a[0])];
      if (sql.includes('FROM shipping_methods')) {
        let out = [...rows];
        if (sql.includes('code=?')) out = out.filter((r) => r.code === a[0]);
        if (sql.includes('is_active=1')) out = out.filter((r) => r.is_active === 1);
        if (sql.includes('for_general=1')) out = out.filter((r) => r.for_general === 1);
        if (sql.includes('for_points_mall=1')) out = out.filter((r) => r.for_points_mall === 1);
        return [out.sort((x, y) => x.sort_order - y.sort_order || x.id - y.id).map(pick)];
      }
      throw Error('unexpected ' + sql);
    },
  };
}
const body = (extra = {}) => ({ code: 'home', label: '宅配', destination: 'address', fee: 130, forGeneral: true,
  forPointsMall: true, active: true, sortOrder: 3, ...extra });

test('admin creates methods with validated code, label, fee, destination and channels', async () => {
  const t = methodsTable();
  const m = await S.create(t, body());
  assert.deepEqual(m, { code: 'home', label: '宅配', destination: 'address', fee: '130.00', ecpaySubtype: null, forGeneral: true,
    forPointsMall: true, active: true, sortOrder: 3, version: '1' });
  for (const [bad, code] of [
    [{ code: 'Home' }, 'SHIPPING_METHOD_CODE_INVALID'], [{ code: 'x' }, 'SHIPPING_METHOD_CODE_INVALID'],
    [{ code: 'store_1', destination: 'locker' }, 'SHIPPING_METHOD_INVALID'], [{ code: 'store_2', fee: 12.5 }, 'SHIPPING_METHOD_FEE_INVALID'],
    [{ code: 'store_3', fee: -1 }, 'SHIPPING_METHOD_FEE_INVALID'], [{ code: 'store_4', fee: 100001 }, 'SHIPPING_METHOD_FEE_INVALID'],
    [{ code: 'store_5', label: ' ' }, 'SHIPPING_METHOD_INVALID'], [{ code: 'store_6', forGeneral: 'yes' }, 'SHIPPING_METHOD_INVALID'],
    [{ code: 'store_7', id: 9 }, 'SHIPPING_METHOD_INVALID'],
  ]) await assert.rejects(S.create(t, body(bad)), { code });
  await assert.rejects(S.create(t, body()), { code: 'SHIPPING_METHOD_CODE_TAKEN', status: 409 });
});

test('update needs the current version, never changes code or destination, and conflicts are explicit', async () => {
  const t = methodsTable();
  await S.create(t, body());
  const edit = { label: '宅配（黑貓／宅配通）', fee: 150, forGeneral: true, forPointsMall: false, active: true, sortOrder: 1 };
  const updated = await S.update(t, 'home', { ...edit, expectedVersion: '1' });
  assert.equal(updated.fee, '150.00'); assert.equal(updated.version, '2'); assert.equal(updated.destination, 'address');
  await assert.rejects(S.update(t, 'home', { ...edit, expectedVersion: '1' }), { code: 'SHIPPING_METHOD_VERSION_CONFLICT', status: 409 });
  await assert.rejects(S.update(t, 'missing', { ...edit, expectedVersion: '1' }), { code: 'SHIPPING_METHOD_NOT_FOUND', status: 404 });
  await assert.rejects(S.update(t, 'home', edit), { code: 'SHIPPING_METHOD_INVALID' });
  await assert.rejects(S.update(t, 'home', { ...edit, destination: 'store', expectedVersion: '2' }), { code: 'SHIPPING_METHOD_INVALID' });
});

test('checkout reads only active methods for its channel; deactivation hides without deleting', async () => {
  const t = methodsTable();
  await S.create(t, body({ code: 'seven_eleven', label: '7-11', destination: 'store', fee: 60, forPointsMall: false, sortOrder: 1 }));
  await S.create(t, body({ code: 'post', label: '郵局', fee: 80, sortOrder: 2 }));
  assert.deepEqual((await S.list(t, { channel: 'general' })).map((m) => m.code), ['seven_eleven', 'post']);
  assert.deepEqual((await S.list(t, { channel: 'points_mall' })).map((m) => m.code), ['post']);
  assert.equal(await S.find(t, 'seven_eleven', 'points_mall'), null);
  await S.update(t, 'post', { label: '郵局', fee: 80, forGeneral: true, forPointsMall: true, active: false, sortOrder: 2, expectedVersion: '1' });
  assert.equal(await S.find(t, 'post', 'general'), null);
  assert.equal((await S.list(t, { activeOnly: false })).length, 2);
  assert.deepEqual(await S.databaseSource('general').list(t), [{ code: 'seven_eleven', label: '7-11', fee: '60.00', destination: 'store' }]);
  assert.equal(await S.find(t, "x' OR 1=1 --", 'general'), null);
  assert.throws(() => S.databaseSource('both'), { code: 'SHIPPING_CHANNEL_INVALID' });
});

test('綠界物流: a method links to a service matching its destination; checkout sees it only while switched on', async () => {
  const t = methodsTable();
  const seven = await S.create(t, body({ code: 'seven', label: '7-11', destination: 'store', fee: 60, ecpaySubtype: 'UNIMARTC2C' }));
  assert.equal(seven.ecpaySubtype, 'UNIMARTC2C');
  await assert.rejects(S.create(t, body({ code: 'bad_1', destination: 'store', ecpaySubtype: 'TCAT' })), { code: 'SHIPPING_METHOD_INVALID' });
  await assert.rejects(S.create(t, body({ code: 'bad_2', ecpaySubtype: 'FAMIC2C' })), { code: 'SHIPPING_METHOD_INVALID' });
  await assert.rejects(S.create(t, body({ code: 'bad_3', ecpaySubtype: 'OKMARTC2C' })), { code: 'SHIPPING_METHOD_INVALID' });
  await S.create(t, body());
  const edit = { label: '宅配', fee: 130, forGeneral: true, forPointsMall: true, active: true, sortOrder: 3 };
  await assert.rejects(S.update(t, 'home', { ...edit, ecpaySubtype: 'HILIFEC2C', expectedVersion: '1' }), { code: 'SHIPPING_METHOD_INVALID' });
  assert.equal((await S.update(t, 'home', { ...edit, ecpaySubtype: 'TCAT', expectedVersion: '1' })).ecpaySubtype, 'TCAT');
  assert.equal((await S.update(t, 'home', { ...edit, expectedVersion: '2' })).ecpaySubtype, 'TCAT', 'left out = unchanged');
  assert.equal((await S.update(t, 'home', { ...edit, ecpaySubtype: null, expectedVersion: '3' })).ecpaySubtype, null);
  const saved = { ...process.env };
  try {
    assert.equal((await S.databaseSource('general').list(t))[0].ecpay, undefined, 'closed: plain store method');
    Object.assign(process.env, { ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_LOGISTICS_ENV: 'stage', ECPAY_LOGISTICS_MERCHANT_ID: '2000933',
      ECPAY_LOGISTICS_HASH_KEY: 'XBERn1YOvpM9nfZc', ECPAY_LOGISTICS_HASH_IV: 'h1ONHk4P4yqbl5LK', ECPAY_LOGISTICS_API_BASE: 'https://api.example.test',
      ECPAY_SENDER_NAME: '測試寄件', ECPAY_SENDER_CELLPHONE: '0912345678', ECPAY_SENDER_ZIP: '100', ECPAY_SENDER_ADDRESS: '臺北市中正區測試路一號' });
    assert.equal((await S.databaseSource('general').list(t))[0].ecpay, 'UNIMARTC2C');
  } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; }
});

// ---------- general-product quotes and orders in 'methods' mode ----------
const codec = Q.codec(Buffer.alloc(32, 21));
const policy = { ...methodsPolicy, paymentMethods: ['bank_transfer'] };
async function cart(f, owner = '1000') {
  const prior = await Cart.get(f, owner, policy);
  await Cart.mutate(f, owner, [{ skuId: '901', quantity: 2 }, { skuId: '902', quantity: 1 }], prior.revision, 'methods-cart-key-0001', policy);
}
const quote = (f, b) => Q.quote(f, '1000', b, { codec, policy });

test('methods quote charges the chosen method; store pickup needs a store and skips address regions', async () => {
  const f = fixture(); await cart(f);
  const post = (await quote(f, { recipient, deliveryCode: 'post' })).result;
  const home = (await quote(f, { recipient, deliveryCode: 'home' })).result;
  const store = (await quote(f, { recipient: storeRecipient, deliveryCode: 'seven_eleven' })).result;
  assert.equal(post.shippingFee, '80.00'); assert.equal(home.shippingFee, '130.00'); assert.equal(store.shippingFee, '60.00');
  assert.equal(Number(home.total) - Number(post.total), 50);
  assert.deepEqual(store.delivery, { code: 'seven_eleven', label: '7-11', destination: 'store' });
  assert.ok(store.quoteToken && !store.blockers.length);
  await assert.rejects(quote(f, { recipient, deliveryCode: 'closed_store' }), { code: 'SKU_DELIVERY_METHOD_UNAVAILABLE' });
  await assert.rejects(quote(f, { recipient }), { code: 'SKU_DELIVERY_METHOD_UNAVAILABLE' });
  await assert.rejects(quote(f, { recipient: storeRecipient, deliveryCode: 'post' }), { code: 'SKU_INPUT_INVALID' });
  await assert.rejects(quote(f, { recipient, deliveryCode: 'seven_eleven' }), { code: 'SKU_INPUT_INVALID' });
  // A 'fixed' policy keeps the original contract and refuses a method code.
  await assert.rejects(Q.quote(f, '1000', { recipient, deliveryCode: 'post' }, { codec, policy: { ...require('./sku-cart-memory.cjs').policy } }),
    { code: 'SKU_INPUT_INVALID' });
});

test('changing method or fee after a quote requires a new quote', async () => {
  const f = fixture(); await cart(f);
  const first = (await quote(f, { recipient, deliveryCode: 'post' })).result.quoteToken;
  await assert.rejects(quote(f, { recipient, deliveryCode: 'home', previousQuoteToken: first }), { code: 'SKU_CART_OR_ADDRESS_CHANGED' });
  f.state.shippingMethods.find((m) => m.code === 'post').fee = 90;
  const again = await quote(f, { recipient, deliveryCode: 'post', previousQuoteToken: first });
  assert.equal(again.status, 409); assert.equal(again.result.priceOrPolicyChanged, true); assert.equal(again.result.shippingFee, '90.00');
});

async function tx(f, fn) {
  const c = await f.pool.getConnection();
  try { await c.beginTransaction(); const r = await fn(c); await c.commit(); return r; }
  catch (e) { await c.rollback(); throw e; } finally { c.release(); }
}
const create = (f, b, key) => tx(f, (c) => R.create(c, '1000', b, { key, codec, policy, notificationEnv: {}, isolationLevel: 'READ COMMITTED' }));
const order = (q, extra) => ({ items: [{ skuId: '901', quantity: 2 }, { skuId: '902', quantity: 1 }], quoteToken: q.quoteToken,
  paymentMethod: 'bank_transfer', receiverEmail: 'demo@example.invalid', ...extra });

test('store-pickup order snapshots the method and fee and records the store as the destination', async () => {
  const f = fixture(); await cart(f);
  const q = (await quote(f, { recipient: storeRecipient, deliveryCode: 'seven_eleven' })).result;
  const r = await create(f, order(q, { recipient: storeRecipient, deliveryCode: 'seven_eleven' }), 'methods-order-key-0001');
  assert.equal(r.total, q.total);
  const saved = f.state.orders.at(-1);
  assert.match(saved.receiver_address, /^7-11｜合成門市（門市 123456）臺北市中正區合成路 1 號$/);
  const snap = JSON.parse(f.state.items.at(-1).product_snapshot);
  assert.deepEqual(snap.shipping, { policyVersion: policy.version, fee: '60.00', delivery: { code: 'seven_eleven', label: '7-11', destination: 'store' } });
  // Later fee edits never touch the saved order.
  f.state.shippingMethods.find((m) => m.code === 'seven_eleven').fee = 70;
  assert.equal(JSON.parse(f.state.items.at(-1).product_snapshot).shipping.fee, '60.00');
});

test('order refuses a deactivated method, a recipient of the wrong type and a stale fee', async () => {
  const f = fixture(); await cart(f);
  const q = (await quote(f, { recipient, deliveryCode: 'post' })).result;
  await assert.rejects(create(f, order(q, { recipient: storeRecipient, deliveryCode: 'post' }), 'methods-order-key-0002'),
    { code: 'SKU_DELIVERY_RECIPIENT_MISMATCH' });
  f.state.shippingMethods.find((m) => m.code === 'post').fee = 95;
  await assert.rejects(create(f, order(q, { recipient, deliveryCode: 'post' }), 'methods-order-key-0003'), { code: 'SKU_PRICE_OR_POLICY_CHANGED' });
  f.state.shippingMethods.find((m) => m.code === 'post').is_active = 0;
  await assert.rejects(create(f, order(q, { recipient, deliveryCode: 'post' }), 'methods-order-key-0004'), { code: 'SKU_DELIVERY_METHOD_UNAVAILABLE' });
  assert.equal(f.state.orders.length, 0);
});
