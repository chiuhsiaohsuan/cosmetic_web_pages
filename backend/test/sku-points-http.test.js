'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  cookie = require('cookie-parser'),
  { fixture } = require('./sku-points-memory.cjs'),
  { createSkuPointsRouter } = require('../routes/sku-points');
async function setup(t, approved = true) {
  const f = fixture(),
    app = express();
  app.use(express.json(), cookie(), require('../middleware/csrf'));
  const verifyToken = (req, res, next) => {
      const who = req.get('X-Mock-User');
      if (!who) return res.sendStatus(401);
      req.user = { id: who };
      next();
    },
    verifyAdmin = (req, res, next) => (req.user.id === '1' ? next() : res.sendStatus(403));
  app.use(
    '/api/v2',
    createSkuPointsRouter({
      pool: f.pool,
      verifyToken,
      verifyAdmin,
      readApproved: approved,
      lookupApproved: approved,
      offerWriteApproved: approved,
      env: {
        SKU_POINTS_READ_ENABLED: 'true',
        SKU_POINTS_OFFER_WRITE_ENABLED: 'true',
        SKU_POINTS_ADAPTER_ENABLED: 'true',
      },
      pointsKey: Buffer.alloc(32, 21),
      policyVersion: 'mock-only-v1',
      ttlSeconds: 300,
    }),
  );
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  t.after(
    () =>
      new Promise((r) => {
        srv.closeAllConnections();
        srv.close(r);
      }),
  );
  return {
    f,
    call: (
      path,
      { method = 'GET', body, user = '1000', csrf = true, key = 'http-offer-key-0001' } = {},
    ) =>
      fetch('http://127.0.0.1:' + srv.address().port + '/api/v2' + path, {
        method,
        headers: {
          ...(user ? { 'X-Mock-User': user } : {}),
          ...(csrf ? { Cookie: 'csrf=' + 'a'.repeat(64), 'X-CSRF-Token': 'a'.repeat(64) } : {}),
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
  };
}
test('formal POST fixed 503 even all flags and trusted read/manage capabilities true', async (t) => {
  const h = await setup(t);
  for (const body of [{}, { demo: true, execute: true }]) {
    const r = await h.call('/member/points/sku-redemptions', { method: 'POST', body });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).submissionEnabled, false);
  }
  assert.equal(h.f.state.orders.length, 0);
});
test('default approvals reject before DB; query/localStorage claims cannot grant capability', async (t) => {
  const h = await setup(t, false);
  const r = await h.call('/points-mall/families?demo=true&SKU_POINTS_READ_ENABLED=true');
  assert.equal(r.status, 503);
  assert.equal(h.f.calls.length, 0);
});
test('member quote authentication and real CSRF guard, admin list verifyAdmin', async (t) => {
  const h = await setup(t);
  assert.equal(
    (await h.call('/member/points/sku-quote', { method: 'POST', body: {}, user: '' })).status,
    401,
  );
  assert.equal(
    (await h.call('/member/points/sku-quote', { method: 'POST', body: {}, csrf: false })).status,
    403,
  );
  assert.equal((await h.call('/admin/points/sku-offers')).status, 403);
  assert.equal((await h.call('/admin/points/sku-offers', { user: '1' })).status, 200);
});
test('owner result unknown/not_found remain no retry; assets never disclose staged/private paths', async (t) => {
  const h = await setup(t);
  const r = await h.call('/member/points/sku-redemptions/by-request/unknown-request-key-0001');
  assert.deepEqual(await r.json(), { status: 'not_found', retryAllowed: false });
  assert.equal((await h.call('/points-mall/assets/102')).status, 404);
  assert.equal((await h.call('/points-mall/families')).status, 200);
});
test('missing FK contract blocks all new DB reads', async (t) => {
  const h = await setup(t);
  h.f.fail('INFORMATION_SCHEMA.KEY_COLUMN_USAGE');
  assert.equal((await h.call('/points-mall/families')).status, 503);
  assert.equal(h.f.state.orders.length, 0);
});
test('admin Offer commit acknowledgement loss returns unknown; original actor lookup resolves without retry', async (t) => {
  const h = await setup(t);
  h.f.unknown();
  const body = {
    expectedOfferVersion: '1',
    pointsCost: 50,
    perOrderLimit: 2,
    status: 'active',
    shippingMode: 'free',
    shippingFee: null,
    freeShippingMinPoints: null,
    startsAt: null,
    endsAt: null,
    memberLimitUnit: 'unlimited',
    perMemberLimit: null,
    memberLimitScope: 'sku_lifetime',
  };
  const r = await h.call('/admin/points/sku-offers/901', { method: 'PUT', user: '1', body });
  assert.equal(r.status, 503);
  const unknown = await r.json();
  assert.equal(unknown.outcome, 'unknown');
  assert.equal(unknown.retryAllowed, false);
  const result = await h.call('/admin/points/sku-offers/by-request/http-offer-key-0001', {
    user: '1',
  });
  assert.equal((await result.json()).status, 'committed');
  assert.equal(h.f.state.audits.length, 1);
  assert.equal(
    (await h.call('/admin/points/sku-offers/by-request/http-offer-key-0001')).status,
    403,
  );
});
