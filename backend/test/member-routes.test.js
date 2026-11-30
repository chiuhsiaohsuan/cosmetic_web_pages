'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  cookieParser = require('cookie-parser'),
  jwt = require('jsonwebtoken');
// Stub the module before importing middleware; never read a real .env or create a DB pool.
require.cache[require.resolve('../db')] = {
  id: require.resolve('../db'),
  filename: require.resolve('../db'),
  loaded: true,
  exports: {
    query() {
      throw Error('No default DB in member Mock tests');
    },
  },
};
const { createVerifyToken } = require('../middleware/verifyToken');
const { createMemberRouter } = require('../routes/member');
const { fixture } = require('./member-memory.cjs');
const { DATA_VERSION } = require('../services/member-validation');
const { createMemberRepository } = require('../services/member-repository');
const secret = 'synthetic-member-jwt-only',
  csrf = 'a'.repeat(64);
const address = {
  recipientName: '合成收件人',
  phone: '0912345678',
  county: '臺北市',
  district: '中正區',
  detail: '合成路一號',
  postalCode: '100',
  dataVersion: DATA_VERSION,
};
let f, env, server, base;
test.before(async () => {
  const database = {
    query(sql, args, cb) {
      const user = f.state.users.find((u) => u.id === Number(args[0]));
      cb(null, user ? [{ ...user }] : []);
    },
  };
  const verifyToken = createVerifyToken({ database, enabled: () => true, secret: () => secret });
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api', require('../middleware/csrf'));
  // Forward each call to the current test fixture, while keeping the real routing/auth stack.
  const service = new Proxy(
    {},
    {
      get:
        (_, key) =>
        (...args) =>
          f.service[key](...args),
    },
  );
  env = {
    MEMBER_SECURITY_ENABLED: 'true',
    MEMBER_PROFILE_ENABLED: 'true',
    MEMBER_ADDRESSES_ENABLED: 'true',
    MEMBER_EMAIL_CHANGE_ENABLED: 'true',
  };
  const routes = createMemberRouter({ service, verifyToken, env });
  app.use('/api/member', routes.router);
  app.put('/api/user/update', verifyToken, routes.legacyProfile);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.beforeEach(() => {
  f = fixture();
  Object.assign(env, {
    MEMBER_SECURITY_ENABLED: 'true',
    MEMBER_PROFILE_ENABLED: 'true',
    MEMBER_ADDRESSES_ENABLED: 'true',
    MEMBER_EMAIL_CHANGE_ENABLED: 'true',
  });
});
test.after(() => new Promise((r) => server.close(r)));
async function request(path, method = 'GET', body, options = {}) {
  const token = options.anonymous
    ? ''
    : jwt.sign(
        {
          id: options.user || 1,
          role: 'member',
          ...(options.legacy ? {} : { auth_version: options.version || 0 }),
        },
        secret,
      );
  return fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': options.noCsrf ? '' : csrf,
      'Idempotency-Key': options.key || 'synthetic-address-key-001',
      Cookie: `csrf=${csrf}; token=${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
test('anonymous address/profile/email requests are rejected before private reads or writes', async () => {
  for (const [path, method, body] of [
    ['/api/member/addresses', 'GET'],
    ['/api/member/profile', 'PATCH', {}],
    ['/api/member/email-change', 'POST', {}],
  ])
    assert.equal((await request(path, method, body, { anonymous: true })).status, 401);
  assert.equal(f.traces.length, 0);
});
test('legacy update explicitly rejects even unchanged Email and sensitive fields, without silent success', async () => {
  const r = await request('/api/user/update', 'PUT', {
    name: '測試',
    phone: '0912345678',
    email: 'member1@example.test',
  });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, 'EMAIL_CHANGE_REQUIRED');
  assert.equal(f.state.users[0].name, 'Synthetic');
  assert.equal(
    (
      await request('/api/member/profile', 'PATCH', {
        name: '測試',
        phone: '0912345678',
        role: 'admin',
      })
    ).status,
    400,
  );
});
test('PATCH supports only本人 name/phone with CSRF and no-store', async () => {
  assert.equal(
    (
      await request(
        '/api/member/profile',
        'PATCH',
        { name: '合成更新', phone: '0912345678' },
        { noCsrf: true },
      )
    ).status,
    403,
  );
  const r = await request('/api/member/profile', 'PATCH', {
    name: '合成更新',
    phone: '0912345678',
  });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal((await r.json()).name, '合成更新');
});
test('address HTTP lifecycle enforces versions, ownership and default deletion', async () => {
  const first = await request('/api/member/addresses', 'POST', address);
  assert.equal(first.status, 200);
  const a = await first.json();
  assert.equal(a.isDefault, true);
  assert.equal(
    (
      await request(
        '/api/member/addresses/' + a.id,
        'PUT',
        { ...address, expectedVersion: 1 },
        { user: 2 },
      )
    ).status,
    404,
  );
  const put = await request('/api/member/addresses/' + a.id, 'PUT', {
    ...address,
    detail: '更正合成地址',
    expectedVersion: 1,
  });
  assert.equal(put.status, 200);
  assert.equal(
    (await request('/api/member/addresses/' + a.id, 'PUT', { ...address, expectedVersion: 1 }))
      .status,
    409,
  );
  assert.equal(
    (await request('/api/member/addresses/' + a.id, 'DELETE', { expectedVersion: 2 })).status,
    200,
  );
  assert.deepEqual(await (await request('/api/member/addresses')).json(), []);
  assert.equal(
    (await (await request('/api/member/addresses/by-request/synthetic-address-key-001')).json())
      .status,
    'committed',
  );
});
test('address idempotency rejects bad keys, scopes results by authenticated owner', async () => {
  assert.equal(
    (await request('/api/member/addresses', 'POST', address, { key: 'short' })).status,
    400,
  );
  const a = await (await request('/api/member/addresses', 'POST', address)).json();
  const b = await (await request('/api/member/addresses', 'POST', address)).json();
  assert.equal(a.id, b.id);
  assert.equal(
    (
      await (
        await request(
          '/api/member/addresses/by-request/synthetic-address-key-001',
          'GET',
          undefined,
          { user: 2 },
        )
      ).json()
    ).status,
    'not_found',
  );
});
test('security and schema readiness are fail-closed, flags default disabled', async () => {
  env.MEMBER_ADDRESSES_ENABLED = 'false';
  assert.equal((await request('/api/member/addresses')).status, 503);
  env.MEMBER_ADDRESSES_ENABLED = 'true';
  delete f.state.users[0].auth_version;
  assert.equal((await request('/api/member/addresses')).status, 401);
  assert.equal(f.state.addresses.length, 0);
});
test('email HTTP success clears the cookie and rejects all old/legacy sessions', async () => {
  const start = await request('/api/member/email-change', 'POST', {
    newEmail: 'new@example.test',
    password: 'synthetic-password',
  });
  const c = await start.json();
  assert.equal(start.status, 200);
  const done = await request('/api/member/email-change/' + c.challengeId + '/verify', 'POST', {
    code: f.code(c.challengeId),
  });
  assert.equal(done.status, 200);
  assert.equal((await done.json()).sessionInvalidated, true);
  assert.match(done.headers.get('set-cookie'), /token=;/);
  assert.equal((await request('/api/member/addresses')).status, 401);
  assert.equal(
    (await request('/api/member/addresses', 'GET', undefined, { legacy: true })).status,
    401,
  );
  assert.equal(
    (await request('/api/member/addresses', 'GET', undefined, { version: 1 })).status,
    200,
  );
});
test('safe API failures never include raw persistence errors', async () => {
  f.fail('lockUser');
  const r = await request('/api/member/addresses');
  assert.equal(r.status, 500);
  const text = await r.text();
  assert.equal(text.includes('synthetic injected'), false);
  assert.equal(text.includes('password'), false);
});
test('SQL adapter locks users first and serializes UTC dates without changing legacy pool config', async () => {
  const calls = [];
  let commits = 0,
    released = 0;
  const connection = {
    beginTransaction: async () => calls.push('begin'),
    query: async (sql, args) => {
      calls.push({ sql, args });
      return [[{ id: 1, auth_version: 0 }]];
    },
    commit: async () => commits++,
    rollback: async () => calls.push('rollback'),
    release: () => released++,
  };
  const repository = createMemberRepository({ getConnection: async () => connection });
  await repository.transaction(async (r) => {
    await r.lockUser(1);
    await r.countAddresses(1);
    await r.consumeChallenge(1, 'synthetic', new Date('2026-10-22T00:00:00Z'));
  });
  assert.match(calls[1].sql, /users.*FOR UPDATE/);
  assert.equal(calls[3].args[0], '2026-10-22 00:00:00.000');
  assert.equal(commits, 1);
  assert.equal(released, 1);
});
test('SQL adapter does not retry an unknown commit and always releases its connection', async () => {
  let work = 0,
    released = 0,
    commits = 0;
  const repo = createMemberRepository({
    getConnection: async () => ({
      beginTransaction: async () => {},
      query: async () => [[]],
      commit: async () => {
        commits++;
        throw Error('lost ack');
      },
      rollback: async () => {},
      release: () => released++,
    }),
  });
  await assert.rejects(
    repo.transaction(async () => {
      work++;
    }),
    (e) => e.code === 'COMMIT_UNKNOWN',
  );
  assert.equal(work, 1);
  assert.equal(commits, 1);
  assert.equal(released, 1);
});
