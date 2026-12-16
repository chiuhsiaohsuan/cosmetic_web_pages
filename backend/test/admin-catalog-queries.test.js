'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
const calls = [];
const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status });
};
const run = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    res.status(e.status || 500).json({ message: e.message });
  }
};
const query = async (sql, args = []) => {
  calls.push({ sql, args });
  if (sql.startsWith('SELECT COUNT')) return [[{ total: 1 }]];
  if (sql.startsWith('SELECT id FROM orders')) return [[{ id: '9007199254740993' }]];
  if (sql.startsWith('SELECT d.code')) return [[{ code: 'post', label: '郵局', total: 1 }, { code: null, label: null, total: 2 }]];
  if (sql.startsWith('SELECT code,label FROM shipping_methods')) return [[{ code: 'seven_eleven', label: '7-11' }, { code: 'post', label: '郵局' }]];
  if (sql.startsWith('SELECT * FROM products'))
    return [[{ id: '9007199254740993', name: 'Synthetic' }]];
  throw Error(sql);
};
function stub(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('../services/orders', { fail, run, pool: { query }, detail: async (id) => ({ id }) });
stub('../middleware/verifyToken', (req, res, next) =>
  req.headers['x-role'] ? next() : res.sendStatus(401),
);
stub('../middleware/verifyAdmin', (req, res, next) =>
  req.headers['x-role'] === 'admin' ? next() : res.sendStatus(403),
);
stub('../services/uploads', {
  uploader: () => (req, res, next) => next(),
  operation: () => (req, res) => res.sendStatus(503),
});
const { adminId } = require('../services/admin-id-filter');
const {catalogInput,cashEligible,physical}=require('../services/product-catalog');
test('catalog display and fulfillment are independent from active status and stock',()=>{
  assert.deepEqual(catalogInput({}),{visibility:'public',fulfillment:'physical'});
  assert.deepEqual(catalogInput({},{catalog_visibility:'points_only',fulfillment_type:'manual_review'}),{visibility:'points_only',fulfillment:'manual_review'});
  assert.equal(cashEligible({catalog_visibility:'points_only',fulfillment_type:'physical'}),false);
  assert.equal(physical({fulfillment_type:'manual_review'}),false);
  for(const body of [{catalog_visibility:'bad'},{fulfillment_type:'coupon'},{catalog_visibility:'public',fulfillment_type:'manual_review'}])assert.throws(()=>catalogInput(body));
});
const orders = require('../routes/adminOrders'),
  products = require('../routes/adminProducts');
async function server(t) {
  const app = express();
  app.use('/orders', orders);
  app.use('/products', products);
  const s = app.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  t.after(
    () =>
      new Promise((r) => {
        s.closeAllConnections();
        s.close(r);
      }),
  );
  return async (url, role = 'admin') => {
    const r = await fetch(`http://127.0.0.1:${s.address().port}${url}`, {
      headers: role ? { 'x-role': role } : {},
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}
test.beforeEach(() => (calls.length = 0));
test('exact ID input preserves BIGINT precision and rejects injection or invalid values', () => {
  assert.equal(adminId('#9007199254740993'), '9007199254740993');
  for (const id of ['0', '-1', '1.5', '1 OR 1', '18446744073709551616', [], true])
    assert.throws(() => adminId(id));
});
test('order exact ID is bound to both count and page query alongside scope/type', async (t) => {
  const req = await server(t);
  const r = await req('/orders?order_id=%239007199254740993&scope=history&type=points_redemption');
  assert.equal(r.status, 200);
  assert.equal(r.body.data[0].id, '9007199254740993');
  // count, page, delivery chips, then the display-only 付款方式 lookups (online payment, 合併付款 group).
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[0].args, ['9007199254740993']);
  assert.deepEqual(calls[1].args, ['9007199254740993', 10, 0]);
  assert.deepEqual(calls[2].args, ['9007199254740993']);
  assert.match(calls[0].sql, /order_status='已完成'.*payment_method='points'.*id=\?/);
  assert.deepEqual(r.body.deliveries, [{ code: 'seven_eleven', label: '7-11', total: 0 }, { code: 'post', label: '郵局', total: 1 }, { code: 'none', label: '未記錄寄送方式', total: 2 }]);
});
test('待出貨 scope and delivery filter are parameterized; a malformed delivery code is refused', async (t) => {
  const req = await server(t);
  const r = await req('/orders?scope=to_ship&delivery=seven_eleven');
  assert.equal(r.status, 200);
  assert.match(calls[0].sql, /order_status='已成立' AND \(payment_status='已付款' OR payment_method IN \('cash_on_delivery','points'\)\)/);
  assert.match(calls[0].sql, /NOT EXISTS \(SELECT 1 FROM commerce_order_terms ct WHERE ct\.order_id=orders\.id AND ct\.kind='service'\)/);
  assert.match(calls[0].sql, /EXISTS \(SELECT 1 FROM order_items oi WHERE oi\.order_id=orders\.id AND .*=\?\)/);
  assert.deepEqual(calls[0].args, ['seven_eleven']);
  assert.deepEqual(calls[2].args, []);
  calls.length = 0;
  assert.equal((await req("/orders?scope=to_ship&delivery=x'%20OR%201")).status, 400);
  assert.equal(calls.length, 0);
});
test('超商取貨付款 filters: all, still to collect, returned unclaimed (reason bound before the ID); unknown types refused', async (t) => {
  const req = await server(t);
  assert.equal((await req('/orders?type=cod')).status, 200);
  assert.match(calls[0].sql, /payment_method='cash_on_delivery'/);
  calls.length = 0;
  assert.equal((await req('/orders?type=cod_awaiting')).status, 200);
  assert.match(calls[0].sql, /payment_method='cash_on_delivery' AND payment_status='未付款' AND order_status IN \('已成立','已出貨'\)/);
  calls.length = 0;
  assert.equal((await req('/orders?type=cod_returned&order_id=12&delivery=seven_eleven')).status, 200);
  assert.match(calls[0].sql, /order_status='已取消' AND cancel_reason=\? AND id=\?/);
  assert.deepEqual(calls[0].args, ['超商取貨付款未取件，包裹已退回', '12', 'seven_eleven']);
  assert.deepEqual(calls[2].args, ['超商取貨付款未取件，包裹已退回', '12']);
  calls.length = 0;
  assert.equal((await req("/orders?type=cod'%20OR%201")).status, 400);
  assert.equal(calls.length, 0);
});
test('product exact ID remains parameterized with name and category/status filters', async (t) => {
  const req = await server(t);
  assert.equal(
    (await req('/products?product_id=9007199254740993&category=Care&status=active')).status,
    200,
  );
  assert.deepEqual(calls[0].args, ['%%', '9007199254740993', 'Care', 'active']);
  assert.match(calls[1].sql, /id=\?.*category=\?.*status=\?/);
});
test('invalid IDs fail before querying and both APIs retain login/admin middleware', async (t) => {
  const req = await server(t);
  for (const base of ['orders', 'products']) {
    const key = base === 'orders' ? 'order_id' : 'product_id';
    assert.equal((await req('/' + base + '?' + key + '=1%20OR%201')).status, 400);
    assert.equal((await req('/' + base, null)).status, 401);
    assert.equal((await req('/' + base, 'member')).status, 403);
  }
  assert.equal(calls.length, 0);
});
test('operator codes are normalized and parameterized without changing the system ID contract',async t=>{
  const req=await server(t);assert.equal((await req('/products?product_code=cy-30')).status,200);
  assert.deepEqual(calls[0].args,['%%','CY-30']);assert.match(calls[1].sql,/product_code=\?/);
  calls.length=0;assert.equal((await req('/products?product_code=x%20OR%201')).status,400);assert.equal(calls.length,0);
  assert.equal((await req('/products?product_code=CY-30','member')).status,403);
});
