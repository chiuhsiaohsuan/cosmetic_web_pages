const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
let cart, products, calls, mode;
const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status });
};
const query = async (sql, a = []) => {
  calls.push({ sql, a });
  if (sql.startsWith('SELECT p.*'))
    return [
      cart
        .filter((c) => c.user_id === a[0])
        .map((c) => ({
          ...products.find((p) => p.id === c.product_id),
          id: c.id,
          product_id: c.product_id,
          quantity: c.quantity,
        })),
    ];
  if (sql.startsWith('SELECT id FROM users')) return [[{ id: a[0] }]];
  if (sql.startsWith('SELECT * FROM products')) return [products.filter((p) => p.id === a[0])];
  if (sql.startsWith('DELETE FROM cart_item WHERE user_id=? AND product_id=?')) {
    cart = cart.filter((c) => !(c.user_id === a[0] && c.product_id === a[1]));
    return [{}];
  }
  if (sql.startsWith('INSERT INTO cart_item')) {
    if (mode === 'fail-second' && a[1] === 8) throw Error('synthetic failure');
    cart.push({ id: 100 + cart.length, user_id: a[0], product_id: a[1], quantity: a[2] });
    return [{}];
  }
  throw Error(sql);
};
const stub = (file, exports) => {
  const id = require.resolve(file);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stub('../services/orders', {
  fail,
  pool: { query },
  run: (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      res.status(e.status || 500).json({ message: e.message });
    }
  },
  transaction: async (fn) => {
    const prior = structuredClone(cart);
    try {
      return await fn({ query });
    } catch (e) {
      cart = prior;
      throw e;
    }
  },
});
stub('../middleware/verifyToken', (req, res, next) => {
  if (!req.get('X-User')) return res.sendStatus(401);
  req.user = { id: Number(req.get('X-User')) };
  next();
});
let server, origin;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/cart', require('../routes/cart'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => new Promise((r) => server.close(r)));
test.beforeEach(() => {
  cart = [
    { id: 70, user_id: 1, product_id: 7, quantity: 1 },
    { id: 71, user_id: 2, product_id: 7, quantity: 2 },
  ];
  products = [7, 8].map((id) => ({
    id,
    name: 'Synthetic',
    price: 100,
    member_price: 80,
    stock: 5,
    status: 'active',
    catalog_visibility: 'public',
    fulfillment_type: 'physical',
  }));
  calls = [];
  mode = 'normal';
});
async function request(method, path, data, user = 1) {
  const r = await fetch(origin + '/cart' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(user ? { 'X-User': String(user) } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
test('member cart read exposes canonical retail and discounted unit amounts', async () => {
  const r = await request('GET', '/1');
  assert.equal(r.status, 200);
  assert.equal(r.body[0].price, 80);
  assert.equal(r.body[0].regular_price, 100);
  assert.equal(r.body[0].member_discount, 20);
});
test('cart reads and batch merge are authenticated and owner scoped', async () => {
  assert.equal((await request('GET', '/1', null, null)).status, 401);
  assert.equal((await request('GET', '/2')).status, 404);
  const other = structuredClone(cart[1]);
  await request('PUT', '/set-items', { items: [{ product_id: 7, quantity: 3 }] });
  assert.deepEqual(
    cart.find((c) => c.user_id === 2),
    other,
  );
});
test('same absolute guest merge does not double quantity or modify stock', async () => {
  const body = { items: [{ product_id: 7, quantity: 3, price: 1 }] };
  for (let i = 0; i < 2; i++) assert.equal((await request('PUT', '/set-items', body)).status, 200);
  assert.equal(cart.filter((c) => c.user_id === 1).length, 1);
  assert.equal(cart.find((c) => c.user_id === 1).quantity, 3);
  assert.equal(products[0].stock, 5);
  assert.ok(!calls.some((c) => c.sql.includes('UPDATE products')));
});
test('unavailable or points-only products, bad quantities and duplicate IDs fail before writes', async () => {
  for (const items of [
    [{ product_id: 7, quantity: 6 }],
    [{ product_id: 7, quantity: -1 }],
    [
      { product_id: 7, quantity: 1 },
      { product_id: 7, quantity: 2 },
    ],
  ])
    assert.ok((await request('PUT', '/set-items', { items })).status >= 400);
  products[0].catalog_visibility = 'points_only';
  assert.equal(
    (await request('PUT', '/set-items', { items: [{ product_id: 7, quantity: 1 }] })).status,
    409,
  );
  assert.equal(cart[0].quantity, 1);
});
test('a failure on the second product rolls back every cart change', async () => {
  mode = 'fail-second';
  const prior = structuredClone(cart);
  assert.equal(
    (
      await request('PUT', '/set-items', {
        items: [
          { product_id: 7, quantity: 3 },
          { product_id: 8, quantity: 1 },
        ],
      })
    ).status,
    500,
  );
  assert.deepEqual(cart, prior);
});
