'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const S = require('../services/points-mall-snapshot');
const P = require('../services/points-mall-policy');
const { version, areas } = require('../services/data/taiwan-postal-areas.json');
function input() {
  return { ownerId: '9', authVersion: 1, skuId: '12', offerVersion: '2',
    familyVersion: '3', skuVersion: '4', specDigest: 'a'.repeat(64),
    pointsEach: 100, quantity: 2, availablePoints: 300, deliveryCode: 'seven_eleven',
    destination: { recipientName: '合成會員', phone: '0912345678', storeId: '001234',
      storeName: '合成門市', storeAddress: '合成路一號' } };
}
test('fee adapter round-trips all approved fees and rejects coercion or fractional amounts', () => {
  for (const d of P.DELIVERY) {
    const whole = S.feeToWhole(d.code, d.fee);
    assert.equal(S.feeFromWhole(d.code, whole), d.fee);
    for (const value of [String(whole), whole + 0.5, -1, NaN, Infinity, null])
      assert.throws(() => S.feeFromWhole(d.code, value));
    for (const value of [whole, String(whole), '060.00', '60.01', '0.00', null])
      assert.throws(() => S.feeToWhole(d.code, value));
  }
  assert.throws(() => S.feeFromWhole('unknown', 60));
});
test('assembly is deterministic, copies destinations, and carries no claim of authorization', () => {
  const source = input(), a = S.assemble(source);
  const reordered = Object.fromEntries(Object.entries(source).reverse());
  reordered.destination = Object.fromEntries(Object.entries(source.destination).reverse());
  assert.equal(S.assemble(reordered).confirmationDigest, a.confirmationDigest);
  assert.equal(a.envelope.destination.storeId, '001234');
  assert.equal(a.envelope.shippingFee, '60.00');
  assert.equal(a.envelope.goodsCash, '0.00');
  assert.equal(a.envelope.earnPoints, 0);
  assert.equal(a.submissionEnabled, false);
  source.destination.storeId = '999999';
  assert.equal(a.envelope.destination.storeId, '001234');
  S.assertConfirmation(a.envelope, S.assemble(input()).envelope);
});
test('confirmation changes with actor, metadata, quantities, carrier or any destination field', () => {
  const before = S.assemble(input()).envelope;
  for (const patch of [{ ownerId: '10' }, { authVersion: 2 }, { skuId: '13' },
    { offerVersion: '3' }, { familyVersion: '4' }, { skuVersion: '5' },
    { specDigest: 'b'.repeat(64) }, { pointsEach: 101 }, { quantity: 1 },
    { deliveryCode: 'family_mart' }]) {
    assert.throws(() => S.assertConfirmation(before, S.assemble({ ...input(), ...patch }).envelope),
      { code: 'POINTS_MALL_CONFIRMATION_CHANGED' });
  }
  for (const [key, value] of Object.entries({ recipientName: '另一會員', phone: '0987654321',
    storeId: '001235', storeName: '另一門市', storeAddress: '另一合成路一號' })) {
    const next = input(); next.destination[key] = value;
    assert.throws(() => S.assertConfirmation(before, S.assemble(next).envelope));
  }
  for (const changed of [{ ...before, policyVersion: 'old' }, { ...before, shippingFee: '0.00' },
    { ...before, mode: 'cash' }, { ...before, canonicalVersion: 2 }, null])
    assert.throws(() => S.assertConfirmation(changed, before));
});
test('address identity and version bind confirmation without fabricating store address IDs', () => {
  const source = { ...input(), deliveryCode: 'post', addressId: '8', addressVersion: '1',
    destination: { recipientName: '合成會員', phone: '0912345678', ...areas[0],
      detail: '合成路一號', dataVersion: version } };
  // Explicitly select address fields; postal data may include unrelated metadata.
  source.destination = Object.fromEntries(['recipientName','phone','county','district','postalCode','detail','dataVersion']
    .map(k => [k, source.destination[k]]));
  const before = S.assemble(source).envelope;
  for (const patch of [{ addressId: '9' }, { addressVersion: '2' },
    { destination: { ...source.destination, detail: '另一合成路一號' } }])
    assert.throws(() => S.assertConfirmation(before, S.assemble({ ...source, ...patch }).envelope));
  assert.equal(S.assemble(input()).envelope.addressId, null);
  assert.throws(() => S.assemble({ ...input(), addressId: '8' }));
});
test('insufficient balance blocks eligibility without changing accepted prices', () => {
  const a = S.assemble(input()), b = S.assemble({ ...input(), availablePoints: 199 });
  assert.equal(b.quote.sufficientPoints, false);
  assert.equal(a.confirmationDigest, b.confirmationDigest);
  // Balance is revalidated at submit, not a locked promise in the confirmation.
  assert.equal(b.submissionEnabled, false);
});
test('metadata requires canonical string identities and refuses injected prices', () => {
  for (const patch of [{ skuId: 12 }, { offerVersion: '0' }, { ownerId: '09' },
    { familyVersion: '18446744073709551616' }, { authVersion: -1 },
    { specDigest: 'bad' }, { shippingFee: '0.00' }, { policyVersion: 'old' }])
    assert.throws(() => S.assemble({ ...input(), ...patch }));
  const large = S.assemble({ ...input(), skuVersion: '18446744073709551615' });
  assert.equal(large.envelope.skuVersion, '18446744073709551615');
});
