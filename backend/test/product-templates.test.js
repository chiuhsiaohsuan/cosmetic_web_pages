const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express');
let calls = [],
  rows = [],
  error = '';
const fail = (message, status = 400) => {
  throw Object.assign(Error(message), { status });
};
const query = async (sql, args = []) => {
  calls.push({ sql, args });
  if (error) throw Object.assign(Error('synthetic'), { code: error });
  if (sql.startsWith('SELECT CAST')) return [rows];
  if (sql.startsWith('INSERT')) {
    rows.push({ id: '42', name: args[0], layout: args[1] });
    return [{ insertId: 42 }];
  }
  if (sql.startsWith('DELETE')) {
    const found = rows.some((r) => r.id === args[0]);
    rows = rows.filter((r) => r.id !== args[0]);
    return [{ affectedRows: found ? 1 : 0 }];
  }
  throw Error(sql);
};
const stub = (p, exports) => {
  const id = require.resolve(p);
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
});
stub('../middleware/verifyToken', (req, res, next) => {
  if (!req.get('X-Role')) return res.sendStatus(401);
  req.user = { id: 9 };
  next();
});
stub('../middleware/verifyAdmin', (req, res, next) =>
  req.get('X-Role') === 'admin' ? next() : res.sendStatus(403),
);
stub('../services/uploads', { uploader: () => () => {}, operation: () => () => {} });
const router = require('../routes/adminProducts');
const layout = () => ({
  version: 1,
  template: 'general',
  showSkinTypes: false,
  attributes: [{ label: '容量', value: '' }],
  sections: [{ title: '系列介紹', body: '' }],
});
test.beforeEach(() => {
  calls = [];
  rows = [];
  error = '';
});
async function app(t) {
  const a = express();
  a.use(express.json());
  a.use('/products', router);
  const s = a.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  t.after(() => new Promise((r) => s.close(r)));
  return async (method, url, data, role = 'admin') => {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/products/content-templates${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(role ? { 'X-Role': role } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}
test('named template saves and reloads as an independent layout without any product writes', async (t) => {
  const request = await app(t);
  const r = await request('POST', '', { name: ' 同系列 ', layout: layout() });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, '同系列');
  assert.deepEqual((await request('GET', '')).body.items[0].layout, layout());
  assert.equal(calls[0].args[2], 9);
  assert.ok(calls.every((c) => !c.sql.includes('UPDATE products')));
});
test('deleting a saved template does not modify a product or stored layout copy', async (t) => {
  const request = await app(t),
    copy = layout();
  await request('POST', '', { name: '可刪除', layout: copy });
  assert.equal((await request('DELETE', '/42')).status, 200);
  assert.deepEqual((await request('GET', '')).body.items, []);
  assert.deepEqual(copy, layout());
  assert.equal((await request('DELETE', '/42')).status, 404);
});
test('missing schema and duplicate name produce explicit errors, not false success', async (t) => {
  const request = await app(t);
  error = 'ER_NO_SUCH_TABLE';
  assert.equal((await request('GET', '')).status, 503);
  error = 'ER_DUP_ENTRY';
  assert.equal((await request('POST', '', { name: '重名', layout: layout() })).status, 409);
});
test('admin verification, input bounds and ID binding cannot be bypassed', async (t) => {
  const request = await app(t);
  assert.equal((await request('GET', '', null, null)).status, 401);
  assert.equal((await request('POST', '', { name: 'x', layout: layout() }, 'member')).status, 403);
  assert.equal(
    (await request('POST', '', { name: 'x', layout: layout(), created_by: 1 })).status,
    400,
  );
  assert.equal((await request('DELETE', '/1%20OR%201')).status, 400);
  assert.deepEqual(calls, []);
});
