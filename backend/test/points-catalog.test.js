'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const P = require('../services/points-repository'),
  C = require('../services/points-catalog');
const body = (extra = {}) => ({
  name: '獨立試用包',
  description: 'Synthetic',
  stock: 0,
  stockReason: '',
  fulfillmentType: 'physical',
  pointsCost: 20,
  status: 'draft',
  perOrderLimit: 2,
  shippingMode: 'free',
  shippingFee: null,
  freeShippingMinPoints: null,
  startsAt: null,
  endsAt: null,
  ...extra,
});
function fixture() {
  const state = {
    products: [
      { id: 1, name: '現金商品', stock: 10, catalog_visibility: 'public' },
      { id: 2, name: '商城商品', stock: 3, catalog_visibility: 'points_only' },
    ],
    items: [],
    audit: [],
  };
  let fail = false,
    seq = 2,
    snapshot;
  const query = async (sql, a = []) => {
    if (sql.startsWith('SET TRANSACTION')) return [{}];
    if (sql.startsWith('SELECT * FROM products'))
      return [state.products.filter((p) => p.id === a[0])];
    if (sql.startsWith('INSERT INTO products')) {
      const id = ++seq;
      state.products.push({
        id,
        name: a[0],
        stock: a[3],
        catalog_visibility: 'points_only',
        fulfillment_type: a[4],
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE products SET name=')) {
      const p = state.products.find((p) => p.id === a[4]);
      Object.assign(p, { name: a[0], stock: a[2], fulfillment_type: a[3] });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO points_redemption_items')) {
      if (fail) throw Object.assign(Error('injected'), { code: 'TEST_ITEM_WRITE_FAILURE' });
      state.items.push({ id: a[0], points: a[1] });
      return [{}];
    }
    if (sql.startsWith('INSERT INTO points_admin_audit')) {
      state.audit.push(a);
      return [{}];
    }
    throw Error(sql);
  };
  const pool = {
    getConnection: async () => ({
      query,
      beginTransaction: async () => (snapshot = structuredClone(state)),
      commit: async () => {},
      rollback: async () => {
        Object.assign(state, snapshot);
      },
      release() {},
    }),
  };
  return { state, pool, query, setFailure: () => (fail = true) };
}
const save = (f, b, options) =>
  P.runTransaction(f.pool, (c) => C.save(c, b, { actor: 9, ...options }));
test('new reward allocates zero by default with a new SKU; cash stock never copied', async () => {
  const f = fixture(),
    cash = structuredClone(f.state.products[0]);
  const r = await save(f, body());
  assert.equal(r.value.productId, '3');
  assert.equal(f.state.products[2].stock, 0);
  assert.deepEqual(f.state.products[0], cash);
  assert.equal(f.state.audit[0][1], 'catalog_create');
});

test('old points catalog cannot configure mapped SKUs or service/package products',async()=>{
 for(const extra of [{family_id:'123',sku_version:'1'},{product_kind:'appointment_service'},{product_kind:'service_package'}]){const f=fixture();Object.assign(f.state.products[1],extra);const before=structuredClone(f.state);await assert.rejects(save(f,body({expectedStock:3,stock:3}),{id:2}));assert.deepEqual(f.state,before);}
});
test('stock allocation and adjustment require reason and optimistic stock comparison', async () => {
  const f = fixture();
  await assert.rejects(save(f, body({ stock: 5 })), { code: 'POINTS_STOCK_REASON_REQUIRED' });
  await assert.rejects(
    save(f, body({ stock: 4, expectedStock: 2, stockReason: 'allocation' }), { id: 2 }),
    { code: 'POINTS_STOCK_CHANGED' },
  );
  await save(f, body({ stock: 5, expectedStock: 3, stockReason: '實際配給商城' }), { id: 2 });
  assert.equal(f.state.products[1].stock, 5);
  assert.equal(f.state.products[0].stock, 10);
});
test('ordinary SKU cannot be edited as a reward or have its stock repurposed', async () => {
  const f = fixture();
  await assert.rejects(
    save(f, body({ stock: 2, expectedStock: 10, stockReason: 'invalid' }), { id: 1 }),
    { code: 'POINTS_CATALOG_SEPARATION_REQUIRED' },
  );
  assert.equal(f.state.products[0].stock, 10);
  assert.equal(f.state.items.length, 0);
});
test('config failure rolls back product insertion and leaves no audit or cash stock change', async () => {
  const f = fixture(),
    before = structuredClone(f.state);
  f.setFailure();
  await assert.rejects(save(f, body({ stock: 2, stockReason: '商城配額' })), {
    code: 'TEST_ITEM_WRITE_FAILURE',
  });
  assert.deepEqual(f.state, before);
});
test('same-snapshot concurrent stock edits permit only the first writer', async () => {
  const f = fixture();
  await save(f, body({ stock: 2, expectedStock: 3, stockReason: 'first' }), { id: 2 });
  await assert.rejects(
    save(f, body({ stock: 1, expectedStock: 3, stockReason: 'stale' }), { id: 2 }),
    { code: 'POINTS_STOCK_CHANGED' },
  );
  assert.equal(f.state.products[1].stock, 2);
});
test('rejects invalid stock, unknown identity/pricing fields and malformed quantities', () => {
  for (const extra of [
    { stock: -1 },
    { stock: 0.5 },
    { stock: 2147483648 },
    { userId: 1 },
    { price: 1 },
    { perOrderLimit: 0 },
  ])
    assert.throws(() => C.input(body(extra), true));
});
