'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../services/orders');

test('legacy product DELETE answers 409 PRODUCT_DELETE_DISABLED before any SQL and stays behind admin auth', async () => {
  const queries = [];
  const original = { query: orders.pool.query, getConnection: orders.pool.getConnection };
  orders.pool.query = async (...a) => { queries.push(a[0]); throw Error('no SQL expected'); };
  orders.pool.getConnection = async () => { queries.push('getConnection'); throw Error('no SQL expected'); };
  try {
    const router = require('../routes/adminProducts');
    // Router-level auth (verifyToken, verifyAdmin) precedes every route.
    const authLayers = router.stack.filter(l => !l.route).map(l => l.handle.name);
    assert.deepEqual(authLayers.slice(0, 2), ['verifyToken', 'verifyAdmin']);
    const layer = router.stack.find(l => l.route?.path === '/:id' && l.route.methods.delete);
    assert.ok(layer, 'DELETE /:id route present');
    assert.equal(layer.route.stack.length, 1);
    let status, body;
    const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
    await layer.route.stack[0].handle({ params: { id: '10' }, user: { id: 1, role: 'admin' } }, res, () => {});
    assert.equal(status, 409);
    assert.deepEqual(body, { code: 'PRODUCT_DELETE_DISABLED', message: '商品不提供刪除，請改為下架' });
    assert.deepEqual(queries, []);
    const src = require('node:fs').readFileSync(require.resolve('../routes/adminProducts'), 'utf8');
    assert.doesNotMatch(src, /DELETE FROM products/);
  } finally { Object.assign(orders.pool, original); }
});
