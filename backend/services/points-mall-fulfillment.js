'use strict';
// Offline contract only. Callers must authorize, lock, audit and persist atomically.
const Policy = require('./points-mall-policy');
const V = require('./member-validation');
function fail(code) { throw Object.assign(new Error(code), { code, status: 409 }); }

function destination(deliveryCode, body) {
  return destinationFor(Policy.shipping(deliveryCode), body);
}
// delivery: { code, destination } from the fixed table or an admin-managed shipping method.
function destinationFor(delivery, body) {
  const deliveryCode = delivery.code;
  if (delivery.destination === 'address') {
    return { kind: 'address', ...V.address(body) };
  }
  V.fields(body, ['recipientName', 'phone', 'storeId', 'storeName', 'storeAddress']);
  // A submitted store snapshot is not proof of an active carrier pickup location.
  return {
    kind: 'store', carrier: deliveryCode,
    recipientName: V.text(body.recipientName, 1, 50, '姓名'),
    phone: V.phone(body.phone),
    storeId: V.text(body.storeId, 1, 32, '門市代碼'),
    storeName: V.text(body.storeName, 1, 100, '門市名稱'),
    storeAddress: V.text(body.storeAddress, 3, 200, '門市地址'),
  };
}

function validate(state) {
  V.fields(state, ['policyVersion', 'deliveryCode', 'shippingFee', 'paymentMethod',
    'shippingPaymentStatus', 'fulfillmentStatus']);
  const delivery = Policy.shipping(state.deliveryCode);
  if (state.policyVersion !== Policy.VERSION) fail('POINTS_SHIPPING_POLICY_CHANGED');
  // Use the policy's canonical decimal string; never coerce floats or client amounts.
  if (state.shippingFee !== delivery.fee) fail('POINTS_SHIPPING_FEE_MISMATCH');
  if (state.paymentMethod !== 'bank_transfer') fail('POINTS_SHIPPING_PAYMENT_INVALID');
  if (!['unpaid', 'paid'].includes(state.shippingPaymentStatus) ||
      !['pending', 'shipped', 'cancelled'].includes(state.fulfillmentStatus) ||
      (state.fulfillmentStatus === 'shipped' && state.shippingPaymentStatus !== 'paid'))
    fail('POINTS_FULFILLMENT_STATE_INVALID');
  return state;
}

function initialState(deliveryCode) {
  const delivery = Policy.shipping(deliveryCode);
  return { policyVersion: Policy.VERSION, deliveryCode, shippingFee: delivery.fee,
    paymentMethod: 'bank_transfer', shippingPaymentStatus: 'unpaid', fulfillmentStatus: 'pending' };
}

function transition(state, action) {
  validate(state);
  if (!['confirm_payment', 'ship', 'cancel'].includes(action)) fail('POINTS_FULFILLMENT_ACTION_INVALID');
  if (state.fulfillmentStatus !== 'pending') fail('POINTS_FULFILLMENT_TERMINAL');
  const next = { ...state };
  if (action === 'confirm_payment') {
    if (state.shippingPaymentStatus !== 'unpaid') fail('POINTS_SHIPPING_ALREADY_PAID');
    next.shippingPaymentStatus = 'paid';
  } else if (action === 'ship') {
    if (state.shippingPaymentStatus !== 'paid') fail('POINTS_SHIPPING_UNPAID');
    next.fulfillmentStatus = 'shipped';
  } else {
    next.fulfillmentStatus = 'cancelled';
  }
  // Cancellation preserves payment facts; this function does not issue a refund.
  return next;
}

module.exports = { destination, destinationFor, initialState, validate, transition };
