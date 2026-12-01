'use strict';
// Offline assembly from server-loaded metadata. Digests are not authenticated tokens.
const crypto = require('node:crypto');
const P = require('./points-mall-policy');
const F = require('./points-mall-fulfillment');
const M = require('./money');
const V = require('./member-validation');
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function id(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) ||
      BigInt(value) > 18446744073709551615n) fail('POINTS_SNAPSHOT_ID_INVALID');
  return value;
}
function digest(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function feeToWhole(deliveryCode, value) {
  const expected = P.shipping(deliveryCode).fee;
  if (value !== expected || !M.isCanonicalMoney(value)) fail('POINTS_SHIPPING_FEE_MISMATCH');
  return Number(M.parseMoneyToCents(value) / 100n);
}
function feeFromWhole(deliveryCode, value) {
  if (!Number.isSafeInteger(value) || value < 0) fail('POINTS_SHIPPING_FEE_MISMATCH');
  const expected = P.shipping(deliveryCode).fee;
  if (BigInt(value) * 100n !== M.parseMoneyToCents(expected)) fail('POINTS_SHIPPING_FEE_MISMATCH');
  return expected;
}

function assemble(input) {
  V.fields(input, ['ownerId', 'authVersion', 'skuId', 'offerVersion', 'familyVersion',
    'skuVersion', 'specDigest', 'pointsEach', 'quantity', 'availablePoints',
    'deliveryCode', 'destination', 'addressId', 'addressVersion']);
  if (!Number.isSafeInteger(input.authVersion) || input.authVersion < 0 ||
      typeof input.specDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.specDigest))
    fail('POINTS_SNAPSHOT_METADATA_INVALID');
  const recipient = F.destination(input.deliveryCode, input.destination);
  let addressId = null, addressVersion = null;
  if (recipient.kind === 'address') {
    addressId = id(input.addressId);
    addressVersion = id(input.addressVersion);
  } else if (input.addressId !== undefined || input.addressVersion !== undefined) {
    fail('POINTS_SNAPSHOT_ADDRESS_INVALID');
  }
  const quote = P.quote(input);
  const envelope = {
    canonicalVersion: 1, mode: 'points-mall-shipping-confirmation',
    ownerId: id(input.ownerId), authVersion: input.authVersion,
    skuId: id(input.skuId), offerVersion: id(input.offerVersion),
    familyVersion: id(input.familyVersion), skuVersion: id(input.skuVersion),
    specDigest: input.specDigest, pointsEach: quote.pointsEach,
    quantity: quote.quantity, requiredPoints: quote.requiredPoints,
    policyVersion: P.VERSION, deliveryCode: input.deliveryCode,
    destination: recipient, addressId, addressVersion,
    goodsCash: '0.00', shippingFee: quote.shipping.fee,
    paymentMethod: 'bank_transfer', earnPoints: 0,
  };
  return { envelope, confirmationDigest: digest(envelope),
    shippingFeeWhole: feeToWhole(input.deliveryCode, envelope.shippingFee),
    quote, submissionEnabled: false };
}

function assertConfirmation(previous, current) {
  // previous must come from a verified, purpose/expiry/owner-bound token.
  // current must be freshly assembled from locked server records at submission.
  if (!previous || !current || previous.mode !== 'points-mall-shipping-confirmation' ||
      previous.canonicalVersion !== 1 || digest(previous) !== digest(current))
    fail('POINTS_MALL_CONFIRMATION_CHANGED');
}
function canonicalEnvelope(value) {
  require('./sku-validation').fields(value, ['canonicalVersion', 'mode', 'ownerId', 'authVersion',
    'skuId', 'offerVersion', 'familyVersion', 'skuVersion', 'specDigest', 'pointsEach',
    'quantity', 'requiredPoints', 'policyVersion', 'deliveryCode', 'destination', 'addressId',
    'addressVersion', 'goodsCash', 'shippingFee', 'paymentMethod', 'earnPoints']);
  const { kind, carrier, ...recipient } = value.destination || {};
  const source = { ownerId: value.ownerId, authVersion: value.authVersion, skuId: value.skuId,
    offerVersion: value.offerVersion, familyVersion: value.familyVersion, skuVersion: value.skuVersion,
    specDigest: value.specDigest, pointsEach: value.pointsEach, quantity: value.quantity,
    availablePoints: 0, deliveryCode: value.deliveryCode, destination: recipient };
  if (kind === 'address') Object.assign(source, { addressId: value.addressId, addressVersion: value.addressVersion });
  const expected = assemble(source).envelope;
  // Compare selected values in canonical field order; reject unknown destination fields too.
  const ordered = Object.fromEntries(Object.keys(expected).map(k => [k, value[k]]));
  if (!require('node:util').isDeepStrictEqual(ordered, expected)) fail('POINTS_MALL_CONFIRMATION_CHANGED');
  return expected;
}
module.exports = { assemble, feeToWhole, feeFromWhole, assertConfirmation, canonicalEnvelope };
