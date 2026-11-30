'use strict';
// Binding started from the LINE member entrance returns to /liff/member (handler-level; no database or network).
const test = require('node:test');
const assert = require('node:assert/strict');

test('bind with returnTo liff sets a short-lived cookie; the callback returns to /liff/member and clears it', async () => {
  Object.assign(process.env, { LINE_CALLBACK_URL: 'https://site.test/api/line/callback', LINE_SITE_URL: 'https://site.test/', LINE_LOGIN_CHANNEL_ID: '123',
    LINE_LOGIN_CHANNEL_SECRET: 'synthetic', LINE_MESSAGING_CHANNEL_SECRET: 'synthetic', LINE_BOT_USER_ID: 'U' + 'a'.repeat(32), LINE_BINDING_ENABLED: 'false' });
  const { router } = require('../routes/line');
  const route = (path, method) => router.stack.find((l) => l.route?.path === path && l.route.methods[method]).route.stack;
  const response = () => ({ cookies: {}, cleared: [], redirected: null, statusCode: 200,
    cookie(k, v, o) { this.cookies[k] = { v, o }; return this; }, clearCookie(k, o) { this.cleared.push([k, o]); return this; },
    redirect(status, url) { this.statusCode = status; this.redirected = url; return this; }, set() { return this; },
    status(n) { this.statusCode = n; return this; }, type() { return this; }, send() { return this; }, json() { return this; } });

  const bind = route('/bind', 'post')[0].handle;
  let res = response(); let nexted = false;
  bind({ body: { consent: true, returnTo: 'liff' } }, res, () => { nexted = true; });
  assert.equal(nexted, true);
  assert.equal(res.cookies.line_return.v, 'liff');
  assert.equal(res.cookies.line_return.o.path, '/api/line');
  assert.equal(res.cookies.line_return.o.httpOnly, true);
  assert.equal(res.cookies.line_return.o.maxAge, 15 * 60 * 1000);
  res = response();
  bind({ body: { consent: true } }, res, () => {});
  assert.equal(res.cookies.line_return, undefined);
  assert.equal(res.cleared[0][0], 'line_return');

  const callback = route('/callback', 'get')[0].handle;
  const locals = { lineTestDependencies: { config: () => ({ enabled: false }) } };
  res = response();
  await callback({ cookies: { line_return: 'liff' }, query: {}, user: { id: 1 }, app: { locals } }, res);
  assert.equal(res.redirected, 'https://site.test/liff/member?line=failed');
  assert.deepEqual(res.cleared.map((c) => c[0]), ['line_return']);
  res = response();
  await callback({ cookies: {}, query: {}, user: { id: 1 }, app: { locals } }, res);
  assert.equal(res.redirected, 'https://site.test/member?line=failed');
});
