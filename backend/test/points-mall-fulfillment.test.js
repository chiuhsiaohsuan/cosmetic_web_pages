'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../services/points-mall-fulfillment');
const P = require('../services/points-mall-policy');
const { version, areas } = require('../services/data/taiwan-postal-areas.json');
const store = { recipientName: '測試會員', phone: '0912345678', storeId: '001234',
  storeName: '合成門市', storeAddress: '合成路一號' };
const address = { recipientName: store.recipientName, phone: store.phone,
  county: areas[0].county, district: areas[0].district, postalCode: areas[0].postalCode,
  detail: '合成路一號', dataVersion: version };

test('each carrier accepts its destination shape and preserves textual store identity', () => {
  for (const code of ['pelican', 'post']) {
    assert.equal(F.destination(code, address).kind, 'address');
    assert.throws(() => F.destination(code, store));
  }
  for (const code of ['seven_eleven', 'family_mart']) {
    const result = F.destination(code, store);
    assert.equal(result.kind, 'store');
    assert.equal(result.carrier, code);
    assert.equal(result.storeId, '001234');
    assert.throws(() => F.destination(code, address));
  }
  assert.deepEqual(store.storeId, '001234');
});

test('destinations reject unknown carriers, incomplete stores and injected fields', () => {
  assert.throws(() => F.destination('free', store), { code: 'POINTS_DELIVERY_INVALID' });
  for (const patch of [{ storeId: '' }, { storeId: 1234 }, { storeAddress: '' },
    { phone: 'invalid' }, { storeName: '<script>' }, { shippingFee: '0.00' }]) {
    assert.throws(() => F.destination('seven_eleven', { ...store, ...patch }));
  }
  assert.throws(() => F.destination('post', { ...address, postalCode: '000' }));
  assert.throws(() => F.destination('post', { ...address, dataVersion: 'old' }));
});

test('all carrier fees require payment before shipping and transitions do not mutate input', () => {
  for (const delivery of P.DELIVERY) {
    const state = Object.freeze(F.initialState(delivery.code));
    assert.equal(state.shippingFee, delivery.fee);
    assert.throws(() => F.transition(state, 'ship'), { code: 'POINTS_SHIPPING_UNPAID' });
    const paid = F.transition(state, 'confirm_payment');
    assert.equal(state.shippingPaymentStatus, 'unpaid');
    assert.equal(paid.shippingPaymentStatus, 'paid');
    assert.throws(() => F.transition(paid, 'confirm_payment'), { code: 'POINTS_SHIPPING_ALREADY_PAID' });
    const shipped = F.transition(paid, 'ship');
    assert.equal(shipped.fulfillmentStatus, 'shipped');
    for (const action of ['ship', 'cancel', 'confirm_payment'])
      assert.throws(() => F.transition(shipped, action), { code: 'POINTS_FULFILLMENT_TERMINAL' });
  }
});

test('cancellation is terminal and never turns paid shipping into a claimed refund', () => {
  const unpaid = F.initialState('post');
  for (const state of [unpaid, F.transition(unpaid, 'confirm_payment')]) {
    const cancelled = F.transition(state, 'cancel');
    assert.equal(cancelled.shippingPaymentStatus, state.shippingPaymentStatus);
    assert.equal(cancelled.fulfillmentStatus, 'cancelled');
    for (const action of ['ship', 'cancel', 'confirm_payment'])
      assert.throws(() => F.transition(cancelled, action), { code: 'POINTS_FULFILLMENT_TERMINAL' });
  }
});

test('untrusted or inconsistent state fails closed', () => {
  const state = F.initialState('post');
  for (const patch of [{ shippingFee: '60.00' }, { shippingFee: 80 },
    { policyVersion: 'old' }, { paymentMethod: 'points' }, { shippingPaymentStatus: 'not_required' },
    { shippingPaymentStatus: 'refunded' }, { fulfillmentStatus: 'unknown' },
    { fulfillmentStatus: 'shipped' }, { deliveryCode: 'unknown' }, { paid: true }]) {
    assert.throws(() => F.transition({ ...state, ...patch }, 'ship'));
  }
  assert.throws(() => F.transition(state, 'refund'), { code: 'POINTS_FULFILLMENT_ACTION_INVALID' });
});
