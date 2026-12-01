'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const { fixture } = require('./points-mall-memory.cjs');
const { create } = require('../services/points-mall-application');
const { codec } = require('../services/points-mall-token');
const member = { ownerId: '9', authVersion: 1 }, admin = { ownerId: '1', authVersion: 1 };
const key = 'synthetic-request-0001';
function setup() {
  const f = fixture(); let at = Date.parse('2026-11-13T00:00:00.000Z');
  const service = create({ store: f.store, tokens: codec(crypto.randomBytes(32), () => at), clock: () => new Date(at) });
  const request = { skuId: '12', quantity: 2, deliveryCode: 'seven_eleven',
    destination: { recipientName: '合成會員', phone: '0912345678', storeId: '001234', storeName: '合成門市', storeAddress: '合成路一號' } };
  async function redeem() {
    const quote = await service.quote(member, request);
    const body = { request, confirmationToken: quote.confirmationToken };
    return { body, result: await service.command(member, 'redeem', body, key) };
  }
  return { f, service, request, redeem, time: value => { at = Date.parse(value); } };
}
const payment = id => ({ orderId: id, expectedVersion: '1', amount: '60.00',
  bankReceivedAt: '2026-11-12T23:00:00.000Z', reference: '合成人工核款' });
test('full quote/redeem/manual receipt/shipping flow preserves points and snapshots', async () => {
  const { f, service, request, redeem } = setup();
  const { result, body } = await redeem();
  assert.equal(result.pointsSpent, 200); assert.equal(f.state.offers['12'].stock, 8);
  assert.deepEqual(f.state.orders['1'].allocations, [{ lotId: '21', points: 150 }, { lotId: '22', points: 50 }]);
  assert.equal(f.state.orders['1'].envelope.destination.storeId, '001234');
  const replay = await service.command(member, 'redeem', body, key);
  assert.equal(replay.replayed, true); assert.equal(Object.keys(f.state.orders).length, 1);
  const ship = { orderId: '1', expectedVersion: '1', carrierCode: request.deliveryCode, trackingNumber: 'SYNTHETIC-001' };
  await assert.rejects(service.command(admin, 'ship', ship, 'synthetic-ship-0001'), { code: 'POINTS_SHIPPING_UNPAID' });
  const paid = await service.command(admin, 'confirm_payment', payment('1'), 'synthetic-pay-0001');
  assert.equal(paid.version, '2'); assert.equal(f.state.ledger.length, 1); // Neither goods nor shipping earns points.
  const shipped = await service.command(admin, 'ship', { ...ship, expectedVersion: '2' }, 'synthetic-ship-0002');
  assert.equal(shipped.fulfillmentStatus, 'shipped'); assert.equal(shipped.version, '3');
  await assert.rejects(service.command(member, 'cancel', { orderId: '1', expectedVersion: '3', reason: '合成取消' },
    'synthetic-cancel-0001'), { code: 'POINTS_FULFILLMENT_TERMINAL' });
  assert.equal(f.state.audits.length, 3);
});
test('cancellation restores only live lots and is idempotent without extending expiry', async () => {
  const { f, service, redeem, time } = setup(); await redeem();
  time('2026-11-14T00:00:00.000Z');
  const body = { orderId: '1', expectedVersion: '1', reason: '合成取消' };
  const result = await service.command(member, 'cancel', body, 'synthetic-cancel-0001');
  assert.equal(result.restoredPoints, 50); assert.equal(result.expiredPoints, 150);
  assert.equal(result.refundReviewRequired, false); assert.equal(f.state.offers['12'].stock, 10);
  assert.equal(f.state.lots[0].allocated, 150); assert.equal(f.state.lots[1].allocated, 0);
  assert.equal(f.state.lots[0].expiresAt, '2026-11-14T00:00:00.000Z');
  const before = structuredClone(f.state);
  assert.equal((await service.command(member, 'cancel', body, 'synthetic-cancel-0001')).replayed, true);
  assert.deepEqual(f.state, before);
});
test('paid cancellation keeps receipt and raises manual refund review without claiming refund', async () => {
  const { f, service, redeem } = setup(); await redeem();
  await service.command(admin, 'confirm_payment', payment('1'), 'synthetic-pay-0001');
  const result = await service.command(member, 'cancel', { orderId: '1', expectedVersion: '2', reason: '合成取消' }, 'synthetic-cancel-0001');
  assert.equal(result.shippingPaymentStatus, 'paid'); assert.equal(result.refundReviewRequired, true);
  assert.equal(f.state.receipts['1'].amount, '60.00'); assert.equal(f.state.ledger.filter(r => r.type === 'reversal').length, 2);
});
test('server state, owner, auth version and idempotency content cannot be bypassed', async () => {
  const { f, service, request, redeem } = setup(); const { body } = await redeem();
  await assert.rejects(service.command(member, 'redeem', { ...body, request: { ...request, quantity: 1 } }, key), { code: 'POINTS_MALL_IDEMPOTENCY_CONFLICT' });
  await assert.rejects(service.command({ ownerId: '10', authVersion: 1 }, 'cancel',
    { orderId: '1', expectedVersion: '1', reason: '合成取消' }, 'synthetic-cancel-0001'), { code: 'POINTS_MALL_NOT_FOUND' });
  await assert.rejects(service.command(member, 'confirm_payment', payment('1'), 'synthetic-pay-0001'), { code: 'POINTS_MALL_FORBIDDEN' });
  f.state.members['9'].authVersion = 2;
  await assert.rejects(service.command(member, 'redeem', body, key), { code: 'POINTS_MALL_FORBIDDEN' });
  await assert.rejects(service.lookup(member, 'redeem', key), { code: 'POINTS_MALL_FORBIDDEN' });
});
test('changed quote, expired token, stock and points are rechecked before writes', async () => {
  for (const scenario of ['offer', 'address', 'stock', 'balance', 'expiry', 'debt', 'limit']) {
    const { f, service, request, time } = setup();
    const quote = await service.quote(member, request);
    if (scenario === 'offer') f.state.offers['12'].offerVersion = '3';
    if (scenario === 'address') request.destination.storeId = '001235';
    if (scenario === 'stock') f.state.offers['12'].stock = 0;
    if (scenario === 'balance') f.state.lots.forEach(l => { l.allocated = l.points; });
    if (scenario === 'expiry') time('2026-11-13T00:05:00.000Z');
    if (scenario === 'debt') f.state.members['9'].debtPoints = 1;
    if (scenario === 'limit') Object.assign(f.state.offers['12'], { memberLimitUnit: 'units', memberLimit: 1 });
    const before = structuredClone(f.state);
    await assert.rejects(service.command(member, 'redeem', { request, confirmationToken: quote.confirmationToken }, key));
    assert.deepEqual(f.state, before, scenario);
  }
});
test('each redemption write failure rolls back order, stock, ledger, audit and idempotent result', async () => {
  for (const fault of ['request', 'createOrder', 'debitPoints', 'takeStock', 'attachDebit', 'audit', 'finish']) {
    const { f, service, request } = setup();
    const quote = await service.quote(member, request), before = structuredClone(f.state);
    f.control.fault = fault;
    await assert.rejects(service.command(member, 'redeem', { request, confirmationToken: quote.confirmationToken }, key), { code: 'INJECTED' });
    assert.deepEqual(f.state, before, fault); assert.equal(f.control.releases, 1);
  }
});
test('receipt, shipping and cancellation partial writes roll back atomically', async () => {
  for (const [action, faults] of [['confirm_payment', ['insertReceipt', 'updateOrder', 'audit', 'finish']],
    ['ship', ['insertShipment', 'updateOrder', 'audit', 'finish']],
    ['cancel', ['restorePoints', 'returnStock', 'insertCancellation', 'updateOrder', 'audit', 'finish']]]) {
    for (const fault of faults) {
      const { f, service, redeem } = setup(); await redeem();
      if (action === 'ship') await service.command(admin, 'confirm_payment', payment('1'), 'synthetic-pay-0001');
      const body = action === 'confirm_payment' ? payment('1') : action === 'ship'
        ? { orderId: '1', expectedVersion: '2', carrierCode: 'seven_eleven', trackingNumber: 'SYNTHETIC-001' }
        : { orderId: '1', expectedVersion: '1', reason: '合成取消' };
      const before = structuredClone(f.state); f.control.fault = fault;
      await assert.rejects(service.command(action === 'cancel' ? member : admin, action, body, 'synthetic-action-0001'), { code: 'INJECTED' });
      assert.deepEqual(f.state, before, action + ':' + fault);
    }
  }
});
test('lost COMMIT ACK and rollback uncertainty return UNKNOWN without retry; lookup confirms persisted result', async () => {
  for (const mode of ['before', 'after']) {
    const { f, service, request } = setup(); const quote = await service.quote(member, request);
    f.control.commit = mode;
    await assert.rejects(service.command(member, 'redeem', { request, confirmationToken: quote.confirmationToken }, key),
      { code: 'POINTS_MALL_TRANSACTION_UNKNOWN',outcome:'unknown',retryAllowed:false });
    const found = await service.lookup(member, 'redeem', key);
    assert.equal(found.status, mode === 'after' ? 'committed' : 'not_found');
    assert.equal(found.retryAllowed, false); assert.equal(f.control.releases, 1);
    await assert.rejects(service.command(member, 'redeem', { request, confirmationToken: quote.confirmationToken }, key),
      { code: 'POINTS_MALL_SESSION_HALTED' });
  }
  const { f, service, request } = setup(), quote = await service.quote(member, request);
  f.control.fault = 'debitPoints'; f.control.rollbackFail = true;
  await assert.rejects(service.command(member, 'redeem', { request, confirmationToken: quote.confirmationToken }, key),
    { code: 'POINTS_MALL_TRANSACTION_UNKNOWN',outcome:'unknown',retryAllowed:false });
  assert.equal(Object.keys(f.state.orders).length, 0);
});
test('serial mock competitors cannot duplicate a request or both cancel and ship', async () => {
  const { f, service, request } = setup(), quote = await service.quote(member, request);
  const body = { request, confirmationToken: quote.confirmationToken };
  const responses = await Promise.all([service.command(member, 'redeem', body, key), service.command(member, 'redeem', body, key)]);
  assert.equal(responses.filter(r => r.replayed).length, 1); assert.equal(Object.keys(f.state.orders).length, 1);
  await service.command(admin, 'confirm_payment', payment('1'), 'synthetic-pay-0001');
  const competitors = await Promise.allSettled([
    service.command(member, 'cancel', { orderId: '1', expectedVersion: '2', reason: '合成取消' }, 'synthetic-cancel-0001'),
    service.command(admin, 'ship', { orderId: '1', expectedVersion: '2', carrierCode: 'seven_eleven', trackingNumber: 'SYNTHETIC-001' }, 'synthetic-ship-0001'),
  ]);
  assert.equal(competitors.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(!(f.state.shipments['1'] && f.state.cancellations['1']));
});
test('voided sources, debt and already recovered grants block cancellation without returning stock', async () => {
  for (const scenario of ['voided', 'recovered', 'debt']) {
    const { f, service, redeem } = setup(); await redeem();
    if (scenario === 'voided') f.state.lots[0].voidedAt = '2026-11-13T00:00:00.000Z';
    if (scenario === 'recovered') f.state.lots[0].sourceReversed = true;
    if (scenario === 'debt') f.state.members['9'].debtPoints = 1;
    const before = structuredClone(f.state);
    await assert.rejects(service.command(member, 'cancel', { orderId: '1', expectedVersion: '1', reason: '合成取消' }, 'synthetic-cancel-0001'));
    assert.deepEqual(f.state, before);
  }
});
test('bad payment evidence, wrong carrier and stale versions do not change order state', async () => {
  const { f, service, redeem } = setup(); await redeem();
  for (const patch of [{ amount: 60 }, { amount: '60' }, { amount: '80.00' },
    { bankReceivedAt: '2026-11-14T00:00:00.000Z' }, { bankReceivedAt: '2026-11-12' },
    { expectedVersion: '2' }]) {
    const before = structuredClone(f.state);
    await assert.rejects(service.command(admin, 'confirm_payment', { ...payment('1'), ...patch }, 'synthetic-pay-0001'));
    assert.deepEqual(f.state, before);
  }
  await service.command(admin, 'confirm_payment', payment('1'), 'synthetic-pay-0001');
  const before = structuredClone(f.state);
  await assert.rejects(service.command(admin, 'ship', { orderId: '1', expectedVersion: '2',
    carrierCode: 'post', trackingNumber: 'SYNTHETIC-001' }, 'synthetic-ship-0001'), { code: 'POINTS_DELIVERY_INVALID' });
  assert.deepEqual(f.state, before);
  delete f.state.receipts['1'];
  await assert.rejects(service.command(admin, 'ship', { orderId: '1', expectedVersion: '2',
    carrierCode: 'seven_eleven', trackingNumber: 'SYNTHETIC-001' }, 'synthetic-ship-0001'), { code: 'POINTS_SHIPPING_RECEIPT_MISSING' });
});
test('address quote uses only server-owned address and rechecks its version', async () => {
  const { f, service, request } = setup();
  const { areas, version } = require('../services/data/taiwan-postal-areas.json');
  f.state.addresses['9:5'] = { version: '1', destination: { recipientName: '合成會員', phone: '0912345678',
    county: areas[0].county, district: areas[0].district, postalCode: areas[0].postalCode,
    detail: '合成路一號', dataVersion: version } };
  const { destination, ...rest } = request;
  const body = { ...rest, deliveryCode: 'post', addressId: '5', addressVersion: '1' };
  const quote = await service.quote(member, body); assert.equal(quote.cashTotal, '80.00');
  await assert.rejects(service.quote(member, { ...body, destination }));
  await assert.rejects(service.quote({ ownerId: '10', authVersion: 1 }, body));
  f.state.addresses['9:5'].version = '2';
  await assert.rejects(service.command(member, 'redeem', { request: body, confirmationToken: quote.confirmationToken }, key),
    { code: 'SKU_POINTS_ADDRESS_CHANGED' });
  assert.equal(Object.keys(f.state.orders).length, 0);
});
test('quote rejects unavailable offers and configuration; insufficient points cannot get a token', async () => {
  for (const patch of [{ active: false }, { kind: 'service' }, { temperature: 'cold' },
    { policyVersion: 'old' }, { deliveryCodes: [] }, { pointsEach: 2147483647 },
    { startsAt: '2026-11-14T00:00:00.000Z' }, { endsAt: '2026-11-13T00:00:00.000Z' },
    { startsAt: '2026-11-12' }, { memberLimitScope: null }]) {
    const { f, service, request } = setup(); Object.assign(f.state.offers['12'], patch);
    await assert.rejects(service.quote(member, request));
  }
  const { f, service, request } = setup();
  f.state.lots.forEach(l => { l.allocated = l.points; });
  const quote = await service.quote(member, request);
  assert.equal(quote.sufficientPoints, false); assert.equal(quote.confirmationToken, null);
  assert.equal(quote.submissionEnabled, false);
  await assert.rejects(service.quote(admin, request), { code: 'SKU_BUYER_NOT_APPROVED' });
});
test('cancelled orders continue counting against lifetime member limits', async () => {
  const { f, service, request, redeem } = setup(); await redeem();
  await service.command(member, 'cancel', { orderId: '1', expectedVersion: '1', reason: '合成取消' }, 'synthetic-cancel-0001');
  Object.assign(f.state.offers['12'], { memberLimitUnit: 'requests', memberLimit: 1 });
  await assert.rejects(service.quote(member, request), { code: 'MEMBER_LIMIT' });
});
test('inspection enforces ownership, redacts member receipt and reports cancellation without claiming refund', async () => {
  const { f, service, redeem } = setup(); await redeem();
  const other = { ownerId: '10', authVersion: 1 };
  await assert.rejects(service.inspect(other, '1'), { code: 'POINTS_MALL_NOT_FOUND' });
  await assert.rejects(service.inspect(member, '1', true), { code: 'POINTS_MALL_FORBIDDEN' });
  const pending = await service.inspect(member, '1');
  assert.equal(pending.receipt, null); assert.equal(pending.submissionEnabled, false);
  await service.command(admin, 'confirm_payment', payment('1'), 'synthetic-pay-0001');
  assert.equal((await service.inspect(member, '1')).receipt.reference, undefined);
  assert.equal((await service.inspect(admin, '1', true)).receipt.reference, '合成人工核款');
  await service.command(member, 'cancel', { orderId: '1', expectedVersion: '2', reason: '合成取消' }, 'synthetic-cancel-0001');
  const cancelled = await service.inspect(admin, '1', true);
  assert.equal(cancelled.refundReviewRequired, true); assert.equal(cancelled.cancellation.restoredPoints, 200);
  delete f.state.cancellations['1'];
  await assert.rejects(service.inspect(admin, '1', true), { code: 'POINTS_CANCELLATION_DATA_INVALID' });
});
test('lock waits cannot carry an expired token or expired point lot into a new order', async () => {
  for (const scenario of ['token','lot']) {
    const {f,service,request,time}=setup();
    if (scenario==='lot') f.state.lots[0].expiresAt='2026-11-13T00:00:02.000Z';
    const quote=await service.quote(member,request),begin=f.store.begin.bind(f.store);let waited=false;
    f.store.begin=async()=>{
      const unit=await begin(),original=unit.repo;
      unit.repo={...original,async offer(...args){const result=await original.offer(...args);
        if(!waited){waited=true;time(scenario==='token'?'2026-11-13T00:05:00.000Z':'2026-11-13T00:00:03.000Z');}return result;}};
      return unit;
    };
    const operation=service.command(member,'redeem',{request,confirmationToken:quote.confirmationToken},key);
    if(scenario==='token') {await assert.rejects(operation,{code:'POINTS_MALL_TOKEN_INVALID'});assert.equal(Object.keys(f.state.orders).length,0);}
    else {await operation;assert.deepEqual(f.state.orders['1'].allocations,[{lotId:'22',points:200}]);}
  }
});
