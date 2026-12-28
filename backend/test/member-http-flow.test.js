'use strict';
// Real loopback HTTP + production Express routes/auth/CSRF/JWT. DB and Mailer are Mock.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  cookies = require('cookie-parser'),
  jwt = require('jsonwebtoken');
const { fixture } = require('./member-memory.cjs');
const { normalizeEmail } = require('../services/email-policy');
let f, server, base, mails, orders, requests, stock;
const secret = 'synthetic-http-only-secret',
  password = 'synthetic-password';
function resetDeadline(u) {
  return new Date(u.reset_token?.startsWith('u1:') ? u.reset_token_expiry.replace(' ', 'T')+'Z' : u.reset_token_expiry);
}
function databaseQuery(sql, args, cb) {
  try {
    sql = sql.replace(/\s+/g, ' ').trim();
    let value;
    if (sql.startsWith('SELECT')) {
      value = f.state.users.filter((u) =>
        sql.includes('reset_token = ?')
          ? (u.reset_token === args[0] || u.reset_token === args[1]) && resetDeadline(u) > new Date()
          : /WHERE id\s*=\s*\?/.test(sql)
            ? u.id === Number(args[0])
            : normalizeEmail(u.email) === args[0],
      );
    } else if (sql.startsWith('INSERT INTO users')) {
      if (f.state.users.some((u) => normalizeEmail(u.email) === args[4]))
        throw Object.assign(Error('synthetic duplicate'), { code: 'ER_DUP_ENTRY' });
      const id = Math.max(...f.state.users.map((u) => u.id)) + 1;
      f.state.users.push({
        id,
        name: args[0],
        birthday: args[1],
        password: args[2],
        phone: args[3],
        email: args[4],
        status: args[5],
        role: 'member',
        is_deleted: 0,
        auth_version: 0,
      });
      value = { insertId: id, affectedRows: 1 };
    } else if (sql.startsWith('UPDATE users SET reset_token = ?')) {
      const u = f.state.users.find((u) => u.id === args[2] && u.email === args[3]);
      if (u) {
        u.reset_token = args[0];
        u.reset_token_expiry = args[1];
      }
      value = { affectedRows: u ? 1 : 0 };
    } else if (sql.startsWith('UPDATE users SET password = ?')) {
      const u = f.state.users.find(
        (u) =>
          u.id === args[1] &&
          u.reset_token === args[2] &&
          resetDeadline(u) > new Date(),
      );
      if (u) {
        u.password = args[0];
        u.reset_token = null;
        u.reset_token_expiry = null;
        u.auth_version++;
      }
      value = { affectedRows: u ? 1 : 0 };
    } else throw Error('Unexpected Mock SQL');
    queueMicrotask(() => cb(null, value));
  } catch (e) {
    queueMicrotask(() => cb(e));
  }
}
async function orderQuery(sql, args) {
  if (sql.startsWith('INSERT INTO order_requests')) {
    requests.push({ payload_hash: args[2] });
    return [{}];
  }
  if (sql.startsWith('SELECT * FROM order_requests')) return [[requests.at(-1)]];
  if (sql.startsWith('SELECT id FROM users')) return [[{ id: 1 }]];
  if (sql.startsWith('SELECT product_id, quantity FROM cart_item'))
    return [[{ product_id: 1, quantity: 1 }]];
  if (sql.startsWith('SELECT * FROM products'))
    return [[{ id: 1, name: 'Synthetic', status: 'active', stock, price: 100 }]];
  if (sql.startsWith('INSERT INTO orders')) {
    orders.push({ id: orders.length + 1, email: args[3] });
    return [{ insertId: orders.length }];
  }
  if (sql.startsWith('UPDATE products SET stock')) {
    stock -= args[0];
    return [{ affectedRows: 1 }];
  }
  if (
    sql.startsWith('INSERT INTO order_items') ||
    sql.startsWith('DELETE FROM cart_item') ||
    sql.startsWith('UPDATE order_requests')
  )
    return [{ affectedRows: 1 }];
  throw Error('Unexpected order Mock SQL');
}
const db = {
  query: databaseQuery,
  getConnection(callback) {
    callback(null, { query(sql, args, done) {
      if (sql.startsWith('SELECT DATABASE()'))
        return queueMicrotask(() => done(null, [{ identity_db: 'cosmetic_v2', identity_server_uuid: '11111111-2222-4333-8444-555555555555' }]));
      databaseQuery(sql, args, done);
    }, release() {} });
  },
  promise: () => ({
    query: orderQuery,
    async getConnection() {
      return {
        query: orderQuery,
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
      };
    },
  }),
};
require.cache[require.resolve('../db')] = {
  id: require.resolve('../db'),
  filename: require.resolve('../db'),
  loaded: true,
  exports: db,
};
const verify = require('../middleware/verifyToken').createVerifyToken({
  database: db,
  enabled: () => true,
  secret: () => secret,
});
verify.securityEnabled = () => true;
require.cache[require.resolve('../middleware/verifyToken')].exports = verify;
const mailer = {
  sendMail(message, callback) {
    mails.push(message);
    const result = { accepted: [message.to] };
    if (callback) queueMicrotask(() => callback(null, result));
    return Promise.resolve(result);
  },
};
require.cache[require.resolve('../middleware/mailer')] = {
  id: require.resolve('../middleware/mailer'),
  filename: require.resolve('../middleware/mailer'),
  loaded: true,
  exports: mailer,
};
test.before(async () => {
  const app = express();
  app.use(express.json(), cookies());
  app.use('/api', require('../middleware/csrf'));
  app.use(
    '/api',
    require('../routes/auth').createAuthRouter({
      database: db,
      mailer,
      env: { JWT_SECRET: secret, MEMBER_SECURITY_ENABLED: 'true', NODE_ENV: 'test' },
    }),
  );
  app.use('/api', require('../routes/forgotPass'));
  const service = new Proxy(
    {},
    {
      get:
        (_, key) =>
        (...args) =>
          f.service[key](...args),
    },
  );
  app.use(
    '/api/member',
    require('../routes/member').createMemberRouter({
      service,
      verifyToken: verify,
      env: {
        MEMBER_SECURITY_ENABLED: 'true',
        MEMBER_EMAIL_CHANGE_ENABLED: 'true',
        MEMBER_ADDRESSES_ENABLED: 'true',
      },
    }).router,
  );
  app.use('/api/orders', require('../routes/order'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.beforeEach(() => {
  f = fixture();
  mails = [];
  orders = [];
  requests = [];
  stock = 10;
});
test.after(() => new Promise((r) => server.close(r)));
async function call(url, body, jar = {}, method = body === undefined ? 'GET' : 'POST', extra = {}) {
  const r = await fetch(base + '/api' + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: Object.entries(jar)
        .map(([k, v]) => k + '=' + v)
        .join('; '),
      'X-CSRF-Token': jar.csrf || '',
      'Idempotency-Key': 'synthetic-http-order-key-' + orders.length,
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const header of r.headers.getSetCookie()) {
    const [pair] = header.split(';');
    const i = pair.indexOf('=');
    jar[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return { status: r.status, body: await r.json(), headers: r.headers };
}
async function session() {
  const jar = {};
  await call('/csrf-token', undefined, jar);
  return jar;
}
async function login(email = 'member1@example.test', pass = password) {
  const jar = await session();
  const r = await call('/login', { email, password: pass }, jar);
  assert.equal(r.status, 200);
  return jar;
}
// Construct labels independently of validation, with bounded local/domain lengths.
function boundary(n) {
  let remaining = n - 65;
  const parts = [];
  while (remaining > 67) {
    parts.push('b'.repeat(63));
    remaining -= 64;
  }
  parts.push('c'.repeat(remaining - 5), 'test');
  const value = 'A'.repeat(64) + '@' + parts.join('.');
  assert.equal(value.length, n);
  return value;
}
test('HTTP registration verification, canonical storage and duplicate Email 409', async () => {
  const jar = await session(),
    email = ' New@Example.Test ';
  assert.equal((await call('/send-verification-code', { email }, jar)).status, 200);
  const code = mails.at(-1).html.match(/<h1>(\d{6})<\/h1>/)[1];
  assert.equal((await call('/verify-email', { email: 'NEW@example.test', code }, jar)).status, 200);
  const body = { email, name: 'Synthetic', birthday: '2000-01-01', phone: '0912345678', password, acceptTerms: true };
  assert.equal((await call('/register', body, jar)).status, 200);
  assert.equal(f.state.users.at(-1).email, 'new@example.test');
  await call('/send-verification-code', { email }, jar);
  const second = mails.at(-1).html.match(/<h1>(\d{6})<\/h1>/)[1];
  await call('/verify-email', { email, code: second }, jar);
  assert.equal((await call('/register', body, jar)).status, 409);
});
for (const n of [100, 101, 200, 201, 254, 255])
  test('HTTP registration Email boundary ' + n, async () => {
    const jar = await session(),
      email = boundary(n);
    const sent = await call('/send-verification-code', { email }, jar);
    assert.equal(sent.status, n <= 254 ? 200 : 400);
    if (n === 255) {
      assert.equal(mails.length, 0);
      return;
    }
    const code = mails.at(-1).html.match(/<h1>(\d{6})<\/h1>/)[1];
    assert.equal((await call('/verify-email', { email, code }, jar)).status, 200);
    assert.equal(
      (
        await call(
          '/register',
          { email, name: 'Synthetic', birthday: '2000-01-01', phone: '0912345678', password, acceptTerms: true },
          jar,
        )
      ).status,
      200,
    );
    const loggedIn = await login(email.toLowerCase());
    assert.equal((await call('/me', undefined, loggedIn)).status, 200);
  });
test('HTTP login returns HttpOnly versioned cookie, validates JWT and rejects bad passwords/CSRF', async () => {
  const jar = await login(' MEMBER1@EXAMPLE.TEST ');
  assert.equal(jwt.verify(jar.token, secret).auth_version, 0);
  const response = await call('/login', { email: 'member1@example.test', password }, jar);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/i);
  assert.equal((await call('/me', undefined, jar)).status, 200);
  assert.equal((await call('/me', undefined, { ...jar, token: jar.token + 'bad' })).status, 401);
  assert.equal(
    (await call('/login', { email: 'member1@example.test', password: 'wrong-password' }, jar)).status,
    401,
  );
  assert.equal(
    (
      await call('/login', { email: 'member1@example.test', password }, jar, 'POST', {
        'X-CSRF-Token': '',
      })
    ).status,
    403,
  );
});
test('HTTP Email change invalidates old cookie/reset URL, preserves LINE, and permits new Email login', async () => {
  const jar = await login(),
    old = { ...jar };
  assert.equal(
    (await call('/forgot-password', { email: ' MEMBER1@EXAMPLE.TEST ' }, jar)).status,
    200,
  );
  const reset = mails.at(-1).text.match(/token=([a-f0-9]{64})/)[1];
  const start = await call(
    '/member/email-change',
    { newEmail: ' Changed@Example.Test ', password },
    jar,
  );
  assert.equal(start.status, 200);
  const code = f.code(start.body.challengeId);
  const changed = await call(
    '/member/email-change/' + start.body.challengeId + '/verify',
    { code },
    jar,
  );
  assert.equal(changed.status, 200);
  assert.equal(changed.body.email, 'changed@example.test');
  assert.equal((await call('/me', undefined, old)).status, 401);
  assert.equal(
    (await call('/reset-password', { token: reset, newPassword: 'new-synthetic-password' }, old))
      .status,
    400,
  );
  assert.equal(
    (await call('/login', { email: 'member1@example.test', password }, old)).status,
    401,
  );
  const next = await login('CHANGED@example.test');
  assert.equal(jwt.verify(next.token, secret).auth_version, 1);
  assert.equal((await call('/me', undefined, next)).status, 200);
  assert.equal(f.state.bindings.length, 1);
});
test('HTTP forgot/reset uses Mock Mailer; consumed link and pre-reset session fail', async () => {
  const jar = await login(),
    old = { ...jar };
  await call('/forgot-password', { email: 'member1@example.test' }, jar);
  const token = mails.at(-1).text.match(/token=([a-f0-9]{64})/)[1];
  assert.equal(
    (await call('/reset-password', { token, newPassword: 'new-synthetic-password' }, jar)).status,
    200,
  );
  assert.equal((await call('/reset-password', { token, newPassword: 'again' }, jar)).status, 400);
  assert.equal((await call('/me', undefined, old)).status, 401);
  await login('member1@example.test', 'new-synthetic-password');
});
for (const n of [100, 101, 200, 201, 254, 255])
  test('HTTP checkout Email boundary ' + n, async () => {
    const jar = await login(),
      email = boundary(n);
    const r = await call(
      '/orders',
      {
        receiver_name: 'Synthetic',
        receiver_phone: '0912345678',
        receiver_address: 'Synthetic road 1',
        receiver_email: email,
        payment_method: 'bank_transfer',
      },
      jar,
    );
    assert.equal(r.status, n <= 254 ? 200 : 400);
    assert.equal(orders.length, n <= 254 ? 1 : 0);
    if (n <= 254) assert.equal(orders[0].email, email.toLowerCase());
  });
test('HTTP invalid/control-character Email is rejected before auth, mail or order SQL', async () => {
  const jar = await session();
  for (const path of ['/login', '/register', '/send-verification-code', '/forgot-password'])
    assert.equal((await call(path, { email: 'bad\r\n@example.test', password }, jar)).status, 400);
  assert.equal(mails.length, 0);
});
