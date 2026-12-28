'use strict';
// Handler-level regression: synthetic DB/mail only; no listeners or .env.
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { createAuthRouter } = require('../routes/auth');
const { actor } = require('../services/sku-cart');

test('verified registration fixes member role regardless of client role; login and buyer qualification agree', async () => {
  const email = 'registration-contract@example.invalid';
  const password = 'synthetic-registration-password';
  const secret = 'synthetic-offline-jwt-secret';
  let user, code, inserts = 0;
  const loginConnectionQueries = [];
  const database = { query(sql, args, cb) {
      if (sql.startsWith('INSERT')) {
        assert.equal(sql, "INSERT INTO users(name,birthday,password,phone,email,status,role,terms_accepted_at,terms_version,occupation,signup_source,signup_source_note,registered_at)VALUES(?,?,?,?,?,?,'member',?,?,?,?,?,?)");
        assert.equal(args.length, 12);
        assert.match(args[6], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/); // consent time (UTC)
        assert.equal(args[7], '2026-12-27'); // terms version agreed to
        inserts++;
        user = { id: 123, name: args[0], password: args[2], email: args[4], status: args[5], role: 'member', auth_version: 0, is_deleted: 0 };
        return cb(null, { insertId: user.id });
      }
      assert.equal(sql, 'SELECT * FROM users WHERE email_canonical=?');
      assert.equal(args[0], email);
      cb(null, user ? [user] : []);
    }, getConnection(cb) { cb(null, { query(sql, args, done) {
      loginConnectionQueries.push(sql);
      if (sql.startsWith('SELECT DATABASE()')) return done(null, [{ identity_db: 'cosmetic_v2', identity_server_uuid: '11111111-2222-4333-8444-555555555555' }]);
      database.query(sql, args, done);
    }, release() {} }); } };
  const router = createAuthRouter({
    database,
    mailer: { async sendMail(mail) { assert.equal(mail.to, email); code = mail.html.match(/<h1>(\d{6})<\/h1>/)[1]; } },
    env: { NODE_ENV: 'test', MEMBER_SECURITY_ENABLED: 'true', JWT_SECRET: secret },
    verifyToken: (_req, _res, next) => next(),
  });
  function invoke(route, body) {
    return new Promise((resolve, reject) => {
      const handler = router.stack.find(layer => layer.route?.path === route).route.stack[0].handle;
      const res = { statusCode: 200, cookies: {}, status(n) { this.statusCode = n; return this; },
        cookie(k, v, options) { this.cookies[k] = { value: v, options }; return this; },
        json(value) { this.body = value; resolve(this); return this; } };
      try { Promise.resolve(handler({ body }, res)).catch(reject); } catch (e) { reject(e); }
    });
  }
  const input = { email, password, name: 'Synthetic registration', birthday: '1990-01-01', phone: '0900000000', role: 'admin', acceptTerms: true };
  assert.equal((await invoke('/register', input)).statusCode, 400);
  assert.equal(inserts, 0);
  assert.equal((await invoke('/send-verification-code', { email })).body.success, true);
  assert.equal((await invoke('/verify-email', { email, code: '000000' })).statusCode, 400);
  assert.equal((await invoke('/verify-email', { email, code })).body.success, true);
  assert.equal((await invoke('/register', input)).body.success, true);
  assert.equal(inserts, 1);
  assert.equal(await bcrypt.compare(password, user.password), true);
  assert.equal((await invoke('/login', { email, password: 'wrong' })).statusCode, 401);
  const login = await invoke('/login', { email, password });
  assert.equal(loginConnectionQueries.length, 4);
  assert.match(loginConnectionQueries.at(-2), /^SELECT \* FROM users/);
  assert.equal(loginConnectionQueries.at(-1), 'SELECT DATABASE() AS identity_db, @@server_uuid AS identity_server_uuid');
  assert.equal(login.body.user.role, 'member');
  assert.equal(jwt.verify(login.cookies.token.value, secret).role, 'member');
  assert.equal(jwt.verify(login.cookies.token.value, secret).identity_db, 'cosmetic_v2');
  assert.equal(jwt.verify(login.cookies.token.value, secret).identity_server_uuid, '11111111-2222-4333-8444-555555555555');
  assert.equal(login.cookies.token.options.httpOnly, true);
  const buyer = await actor({ async query(sql, args) {
    assert.equal(sql, 'SELECT id,role,status,is_deleted FROM users WHERE id=?');
    assert.deepEqual(args, ['123']); return [[user]];
  } }, user.id);
  assert.equal(buyer.member, true);
  assert.equal((await invoke('/register', input)).statusCode, 400);
  assert.equal(inserts, 1);
});

test('legacy JWT without identity claims remains valid under the general site verifier', async () => {
  const { createVerifyToken } = require('../middleware/verifyToken');
  const secret = 'legacy-token-offline-secret';
  const verify = createVerifyToken({ database: { query(_sql, _args, cb) {
    cb(null, [{ status: 'active', is_deleted: 0, role: 'member' }]);
  } }, verify: jwt.verify, enabled: () => false, secret: () => secret });
  const token = jwt.sign({ id: 100, role: 'member' }, secret, { expiresIn: '2h' });
  const req = { cookies: { token } };
  let called = false;
  await new Promise((resolve, reject) => verify(req,
    { status(code) { reject(Error('unexpected status ' + code)); return this; }, json(body) { reject(Error(JSON.stringify(body))); } },
    () => { called = true; resolve(); }));
  assert.equal(called, true);
  assert.equal(req.user.id, 100);
  assert.equal(Object.hasOwn(req.user, 'identity_db'), false);
});

test('login refuses to issue a JWT when the same-connection identity query fails', async () => {
  const { createAuthRouter } = require('../routes/auth');
  const password = await bcrypt.hash('synthetic-password-for-identity', 4);
  const router = createAuthRouter({ database: { getConnection(cb) { cb(null, { query(sql, _args, done) {
    if (sql.startsWith('SELECT DATABASE()')) return done(Error('identity unavailable'));
    done(null, [{ id: 5, email: 'member@example.invalid', password, role: 'member', status: 'active', is_deleted: 0, auth_version: 0 }]);
  }, release() {} }); } }, mailer: { sendMail() {} }, env: { JWT_SECRET: 'identity-query-failure-secret', MEMBER_SECURITY_ENABLED: 'true' } });
  const handler = router.stack.find(layer => layer.route?.path === '/login').route.stack[0].handle;
  const response = await new Promise((resolve, reject) => {
    const res = { cookies: {}, status(code) { this.statusCode = code; return this; }, cookie(name, value) { this.cookies[name] = value; }, json(body) { this.body = body; resolve(this); } };
    Promise.resolve(handler({ body: { email: 'member@example.invalid', password: 'synthetic-password-for-identity' } }, res)).catch(reject);
  });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.cookies, {});
});

test('login callback failure is handled once and releases its connection', async () => {
  const { createAuthRouter } = require('../routes/auth');
  const password = await bcrypt.hash('synthetic-password-for-callback', 4);
  let releases = 0, responses = 0;
  const router = createAuthRouter({ database: { getConnection(cb) { cb(null, { query(sql, _args, done) {
    if (sql.startsWith('SELECT DATABASE()')) return done(null, [{ identity_db: 'cosmetic_v2', identity_server_uuid: '11111111-2222-4333-8444-555555555555' }]);
    done(null, [{ id: 5, email: 'member@example.invalid', password, role: 'member', status: 'active', is_deleted: 0, auth_version: 0 }]);
  }, release() { releases++; } }); } }, mailer: { sendMail() {} }, env: { MEMBER_SECURITY_ENABLED: 'true' } });
  const handler = router.stack.find(layer => layer.route?.path === '/login').route.stack[0].handle;
  const response = await new Promise((resolve, reject) => {
    const res = { headersSent: false, cookies: {}, status(code) { this.statusCode = code; return this; },
      cookie(name, value) { this.cookies[name] = value; }, json(body) { responses++; this.headersSent = true; this.body = body; resolve(this); } };
    Promise.resolve(handler({ body: { email: 'member@example.invalid', password: 'synthetic-password-for-callback' } }, res)).catch(reject);
    setTimeout(() => reject(Error('login response did not settle')), 1000).unref();
  });
  assert.equal(response.statusCode, 503);
  assert.equal(responses, 1);
  assert.equal(releases, 1);
  assert.deepEqual(response.cookies, {});
});
