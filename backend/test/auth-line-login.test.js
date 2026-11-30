'use strict';
// Handler-level: LINE one-tap login for the LIFF member entrance (synthetic DB and verifier; no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createAuthRouter } = require('../routes/auth');

const secret = 'synthetic-offline-jwt-secret';
const LINE = 'U' + 'a'.repeat(32);
const env = { NODE_ENV: 'test', MEMBER_SECURITY_ENABLED: 'true', JWT_SECRET: secret,
  LINE_LIFF_LOGIN_ENABLED: 'true', LINE_LIFF_MEMBER_ID: '1234567890-member', LINE_LIFF_CHANNEL_ID: '1234567890' };

function setup({ users = [], envOverride = {}, verifier } = {}) {
  const queries = [];
  const database = { getConnection(cb) { cb(null, { query(sql, args, done) {
    queries.push([sql, args]);
    if (sql.startsWith('SELECT DATABASE()')) return done(null, [{ identity_db: 'cosmetic_v2', identity_server_uuid: '11111111-2222-4333-8444-555555555555' }]);
    done(null, users.filter((u) => u.line === args[0]));
  }, release() {} }); } };
  const router = createAuthRouter({ database, mailer: {}, env: { ...env, ...envOverride }, verifyToken: (_q, _s, n) => n(),
    lineVerifier: verifier || (async (token) => { if (token !== 'good-token') throw Object.assign(Error('bad'), { status: 401 }); return LINE; }) });
  const invoke = (method, route, body) => new Promise((resolve, reject) => {
    const layer = router.stack.find((l) => l.route?.path === route && l.route.methods[method]);
    const res = { statusCode: 200, cookies: {}, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(n) { this.statusCode = n; return this; },
      cookie(k, v, options) { this.cookies[k] = { value: v, options }; return this; }, json(value) { this.body = value; resolve(this); return this; } };
    Promise.resolve(layer.route.stack[0].handle({ body }, res)).catch(reject);
  });
  return { invoke, queries };
}

test('LINE login: a bound member gets the normal website session; others are refused without a session', async () => {
  const member = { id: 7, name: '王小美', email: 'm@example.invalid', role: 'member', status: 'active', is_deleted: 0, auth_version: 2, line: LINE };
  const { invoke, queries } = setup({ users: [member] });
  const cap = await invoke('get', '/line-login/capabilities');
  assert.equal(cap.body.enabled, true);
  assert.equal(cap.body.liffId, '1234567890-member');

  const ok = await invoke('post', '/line-login', { idToken: 'good-token' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.user.name, '王小美');
  const claims = jwt.verify(ok.cookies.token.value, secret);
  assert.equal(claims.id, 7);
  assert.equal(claims.auth_version, 2);
  assert.equal(claims.identity_db, 'cosmetic_v2');
  assert.equal(ok.cookies.token.options.httpOnly, true);
  assert.equal(ok.cookies.token.options.maxAge, undefined);
  assert.match(queries[0][0], /JOIN line_bindings b ON b.user_id=u.id WHERE b.line_user_id=\? AND b.consent_at IS NOT NULL/);

  const bad = await invoke('post', '/line-login', { idToken: 'forged' });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.cookies.token, undefined);
});

test('LINE login: unbound, disabled and admin accounts get no session; switched off when not configured', async () => {
  const unbound = setup();
  const r = await unbound.invoke('post', '/line-login', { idToken: 'good-token' });
  assert.equal(r.statusCode, 404);
  assert.equal(r.body.code, 'LINE_NOT_BOUND');
  assert.equal(r.cookies.token, undefined);

  for (const [user, code] of [[{ role: 'member', status: 'disabled', is_deleted: 0 }, 'ACCOUNT_UNAVAILABLE'], [{ role: 'admin', status: 'active', is_deleted: 0 }, 'LINE_LOGIN_MEMBERS_ONLY']]) {
    const { invoke } = setup({ users: [{ id: 9, auth_version: 0, line: LINE, ...user }] });
    const res = await invoke('post', '/line-login', { idToken: 'good-token' });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, code);
    assert.equal(res.cookies.token, undefined);
  }

  for (const envOverride of [{ LINE_LIFF_LOGIN_ENABLED: 'false' }, { LINE_LIFF_MEMBER_ID: '' }, { LINE_LIFF_MEMBER_ID: '999-other' }]) {
    const off = setup({ envOverride });
    assert.equal((await off.invoke('get', '/line-login/capabilities')).body.enabled, false);
    const res = await off.invoke('post', '/line-login', { idToken: 'good-token' });
    assert.equal(res.statusCode, 503);
    assert.equal(off.queries.length, 0);
  }

  const down = setup({ verifier: async () => { throw Object.assign(Error('down'), { status: 503 }); } });
  assert.equal((await down.invoke('post', '/line-login', { idToken: 'good-token' })).statusCode, 503);
});
