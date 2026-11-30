'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const P = require('../services/points-repository'), R = require('../services/points-redemption');
const { fixture } = require('./points-redemption-fixture.cjs');
const { createPointsRouters } = require('../routes/points');
const ENV = { POINTS_ENABLED: 'true', POINTS_REDEMPTION_ENABLED: 'true', IN_APP_NOTIFICATIONS_ENABLED: 'true' };
const NOW = new Date('2026-10-23T00:00:00Z'), KEY = 'redemption-key-0000001';
const body = (extra = {}) => ({ productId: '7', quantity: 1, addressId: '1', ...extra });
const run = (f, b = body(), key = KEY, user = 1) => P.runTransaction(f.pool, c => R.redeem(c, user, b, key, { env: ENV, now: NOW }));
const empty = s => { for (const k of ['orders', 'lines', 'redemptions', 'txns', 'allocations', 'requests', 'notices']) assert.equal(s[k].length, 0, k); assert.equal(s.product.stock, 3); };
test('points-only physical rewards remain redeemable without being cash-public',async()=>{
  const f=fixture();f.state.product.catalog_visibility='points_only';f.state.product.fulfillment_type='physical';const result=await run(f);assert.equal(result.value.pointsSpent,60);assert.equal(f.state.product.stock,2);
});
test('manual fulfillment is blocked even when an item is configured free and active',async()=>{
  const f=fixture();f.state.product.catalog_visibility='points_only';f.state.product.fulfillment_type='manual_review';
  const preview=await P.runTransaction(f.pool,c=>R.quote(c,1,body(),{now:NOW}));
  assert.ok(preview.value.blockers.includes('FULFILLMENT_POLICY_UNRESOLVED'));
  // Transaction paths use the same locked product metadata and must roll back every write.
  await assert.rejects(run(f),{status:409,code:'FULFILLMENT_POLICY_UNRESOLVED'});empty(f.state);
});
test('P3 free order uses existing orders/stock, real FEFO repository, address/name snapshots and one notification', async () => {
  const f = fixture(); const { value } = await run(f);
  assert.equal(value.pointsSpent, 60); assert.equal(value.shippingPaymentStatus, 'not_required');
  assert.deepEqual(f.state.allocations.map(a => [a.lotId, a.points]), [['10', 40], ['11', 20]]);
  assert.equal(f.state.product.stock, 2); assert.equal(f.state.orders[0].payment_status, '未付款');
  assert.equal(f.state.orders[0].payment_method, 'points'); assert.equal(f.state.lines[0].price, 0);
  f.state.product.name = '改名'; f.state.addresses[0].address_detail = '後來修改地址';
  assert.equal(f.state.redemptions[0].product_name_snapshot, '原始商品名稱');
  assert.ok(f.state.orders[0].receiver_address.includes('測試路123號'));
  assert.deepEqual(f.state.notices.map(n => n.kind), ['order_created']);
  assert.ok(R.freeOrderReady(f.state.orders[0], f.state.redemptions[0]));
  assert.ok(f.state.queries.some(s => /points_lots.*|FOR UPDATE/.test(s)));
  assert.ok(f.state.locks.indexOf('user:1') < f.state.locks.indexOf('product:7'));
});
test('P3 same key replays immutable result after item/address changes; changed content conflicts', async () => {
  const f = fixture(), first = (await run(f)).value;
  f.state.product.status = 'paused'; f.state.addresses = [];
  assert.deepEqual((await run(f)).value, { ...first, replayed: true });
  assert.equal(f.state.txns.length, 1); assert.equal(f.state.notices.length, 1);
  await assert.rejects(run(f, body({ quantity: 2 })), { code: 'REDEMPTION_IDEMPOTENCY_CONFLICT', status: 409 });
});
test('P3 concurrent same-member debits cannot overspend; concurrent different members cannot oversell', async () => {
  for (const stockRace of [false, true]) {
    const f = fixture(); f.state.product.stock = stockRace ? 1 : 4;
    const b = stockRace ? body() : body({ quantity: 2 });
    const outcomes = await Promise.allSettled([run(f, b), run(f, stockRace ? body({ addressId: '2' }) : b, 'redemption-key-0000002', stockRace ? 2 : 1)]);
    assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find(x => x.status === 'rejected').reason.code, stockRace ? 'OUT_OF_STOCK' : 'POINTS_INSUFFICIENT');
    assert.equal(f.state.orders.length, 1); assert.ok(f.state.product.stock >= 0);
  }
  const f = fixture(); await Promise.all([run(f), run(f)]); assert.equal(f.state.orders.length, 1); assert.equal(f.state.txns.length, 1);
});
test('P3 rejected quantity, address ownership, downlisted/disabled/expired items and insufficient balances roll back', async () => {
  const cases = [
    [f => {}, body({ quantity: 4 }), 'REDEMPTION_LIMIT'],
    [f => {}, body({ quantity: 0 }), 'REDEMPTION_QUANTITY_INVALID'],
    [f => {}, body({ addressId: '2' }), 'REDEMPTION_ADDRESS_NOT_FOUND'],
    [f => { f.state.product.stock = 0; }, body(), 'OUT_OF_STOCK'],
    [f => {}, body({ quantity: 3 }), 'POINTS_INSUFFICIENT'],
    [f => { f.state.product.status = 'paused'; }, body(), 'REDEMPTION_ITEM_UNAVAILABLE'],
    [f => { f.state.item.status = 'paused'; }, body(), 'REDEMPTION_ITEM_UNAVAILABLE'],
    [f => { f.state.item.ends_at = '2026-10-23 00:00:00.000'; }, body(), 'REDEMPTION_PERIOD_CLOSED'],
    [f => { f.state.item.starts_at = '2027-01-01 00:00:00.000'; }, body(), 'REDEMPTION_PERIOD_CLOSED'],
    [f => { f.state.debt = 1; }, body(), 'POINTS_DEBT'],
    [f => { f.state.users[0].is_deleted = 1; }, body(), 'REDEMPTION_MEMBER_INACTIVE'],
  ];
  for (const [edit, b, code] of cases) { const f = fixture(); edit(f); const initialStock = f.state.product.stock;
    await assert.rejects(run(f, b), { code }); assert.equal(f.state.orders.length, 0); assert.equal(f.state.txns.length, 0); assert.equal(f.state.notices.length, 0); assert.equal(f.state.product.stock, initialStock); }
});
test('P3 every write failure restores order/stock/points/request/notification atomically', async () => {
  for (const sql of ['INSERT INTO orders', 'INSERT INTO order_items', 'INSERT INTO points_transactions', 'INSERT INTO points_allocations', 'UPDATE products SET stock=stock-', 'INSERT INTO points_redemption_orders', 'INSERT INTO member_notifications', 'UPDATE order_requests']) {
    const f = fixture(); f.state.failOn = sql; await assert.rejects(run(f), { code: 'SYNTH_FAIL', pointsOutcome: 'rolled_back' }); empty(f.state);
  }
});
test('P3 COMMIT UNKNOWN never retries and resolves through owner-scoped request lookup', async () => {
  const f = fixture(); f.state.ackLoss = true;
  await assert.rejects(run(f), { code: 'POINTS_COMMIT_UNKNOWN', pointsOutcome: 'unknown' });
  assert.equal(f.state.commits, 1); assert.equal(f.state.orders.length, 1);
  const found = await R.byRequest(f.pool, 1, KEY); assert.equal(found.status, 'committed'); assert.equal(found.result.orderId, f.state.orders[0].id);
  assert.deepEqual(await R.byRequest(f.pool, 2, KEY), { status: 'not_found', retryAllowed: false });
  assert.equal((await run(f)).value.replayed, true); assert.equal(f.state.txns.length, 1);
  assert.equal((await R.history(f.pool, 1)).items.length, 1); assert.deepEqual((await R.history(f.pool, 2)).items, []);
});
test('P3 shipping modes fail closed; missing fees cannot turn into zero or paid', async () => {
  for (const [mode, fee, min, code] of [['fixed', 60, null, 'SHIPPING_POLICY_UNDECIDED'], ['free_over_points', 60, 100, 'SHIPPING_POLICY_UNDECIDED'], ['threshold_free', 60, 100, 'SHIPPING_POLICY_UNDECIDED'], ['restricted', null, null, 'SHIPPING_RESTRICTED'], ['fixed', null, null, 'SHIPPING_CONFIG_INVALID'], ['free', 1, null, 'SHIPPING_CONFIG_INVALID']]) {
    const f = fixture(); Object.assign(f.state.item, { shipping_mode: mode, shipping_fee: fee, free_shipping_min_points: min });
    await assert.rejects(run(f), { code }); empty(f.state);
  }
});
test('P3 rejects frontend prices/fees/points and disabled service never queries SQL', async () => {
  const f = fixture();
  for (const k of ['points', 'price', 'shippingFee', 'userId', 'paymentStatus']) await assert.rejects(run(f, body({ [k]: 0 })), { code: 'INVALID_FIELDS' });
  for (const key of [null, '', 'short', 'bad_key_1234567890123456']) await assert.rejects(run(f, body(), key), { code: 'INVALID_REQUEST_KEY' });
  await assert.rejects(P.runTransaction(f.pool, c => R.redeem(c, 1, body(), undefined, { env: ENV, now: NOW })), { code: 'INVALID_REQUEST_KEY' });
  await assert.rejects(R.redeem({ query() { throw Error('SQL touched'); } }, 1, body(), KEY, { env: {} }), { code: 'REDEMPTION_DISABLED' }); empty(f.state);
});
test('P3 redemption order completion/payment events never earn additional points', async () => {
  const f = fixture(), id = (await run(f)).value.orderId;
  const life = require('../services/points-lifecycle');
  for (const event of ['payment_confirmed', 'order_completed']) {
    const { value } = await P.runTransaction(f.pool, c => life.grantForOrderEvent(c, { orderId: id, event }, { env: ENV, now: NOW }));
    assert.deepEqual(value, { status: 'skipped', reason: 'REDEMPTION_ORDER' });
  }
  assert.equal(f.state.txns.length, 1); assert.equal(f.state.notices.length, 1);
  assert.equal(f.state.queries.filter(sql => sql === 'SELECT * FROM orders WHERE id=? FOR UPDATE').length, 2);
});
test('P3 HTTP sealed write path even with flags, read-only quote/history/result, auth/admin isolation', async () => {
  const express = require('express'), f = fixture();
  const routers = createPointsRouters({ pool: f.pool, env: ENV, now: () => NOW,
    verifyToken(req, res, next) { const id = Number(req.get('X-Test-User')); if (!id) return res.sendStatus(401); req.user = { id, role: req.get('X-Test-Role') || 'member' }; next(); },
    verifyAdmin(req, res, next) { req.user.role === 'admin' ? next() : res.sendStatus(403); } });
  const app = express(); app.use(express.json()); app.use('/member', routers.member); app.use('/admin', routers.admin);
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const call = (url, method = 'GET', user = '1', value) => fetch('http://127.0.0.1:' + server.address().port + url, { method, headers: { 'Content-Type': 'application/json', 'X-Test-User': user }, ...(value ? { body: JSON.stringify(value) } : {}) });
  try {
    assert.equal((await call('/member/redemptions', 'POST', '1', body())).status, 503); empty(f.state);
    assert.equal((await call('/member/redemptions', 'GET', '')).status, 401);
    assert.equal((await call('/admin/items')).status, 403);
    const preview = await (await call('/member/redemptions/quote', 'POST', '1', body())).json(); assert.equal(preview.pointsRequired, 60); assert.equal(preview.submissionEnabled, false); empty(f.state);
    assert.equal((await call('/member/redemptions/quote', 'POST', '2', body())).status, 404);
    await run(f);
    assert.equal((await (await call('/member/redemptions/by-request/' + KEY)).json()).status, 'committed');
    assert.equal((await (await call('/member/redemptions/by-request/' + KEY, 'GET', '2')).json()).status, 'not_found');
  } finally { await new Promise(r => server.close(r)); }
});
test('active mall reservation blocks the legacy redemption debit and rolls back every write', async () => {
  const f = fixture(); f.state.mallHolds = [{ userId: 1, orderId: '900' }];
  f.state.product.catalog_visibility = 'points_only'; f.state.product.fulfillment_type = 'physical';
  await assert.rejects(run(f), { status: 409, code: 'POINTS_ACTIVE_HOLD_LEGACY_WRITE_BLOCKED' }); empty(f.state);
  f.state.mallHolds = [{ userId: 2, orderId: '901' }];
  assert.equal((await run(f)).value.pointsSpent, 60);
});
