'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const T = require('../services/points-mall-token'), S = require('../services/points-mall-snapshot');
function envelope() {
  return S.assemble({ ownerId: '9', authVersion: 1, skuId: '12', offerVersion: '2',
    familyVersion: '3', skuVersion: '4', specDigest: 'a'.repeat(64), pointsEach: 100,
    quantity: 2, availablePoints: 300, deliveryCode: 'seven_eleven',
    destination: { recipientName: '合成會員', phone: '0912345678', storeId: '001234',
      storeName: '合成門市', storeAddress: '合成路一號' } }).envelope;
}
const actor = { ownerId: '9', authVersion: 1 };
test('authenticated encrypted confirmations bind purpose, owner, login version and exact expiry', () => {
  let now = 1000;
  const key = crypto.randomBytes(32), codec = T.codec(key, () => now), value = envelope();
  const token = codec.issue(value, 1);
  assert.notEqual(codec.issue(value, 1), token);
  assert.ok(!Buffer.from(token, 'base64url').includes(Buffer.from('合成會員')));
  assert.deepEqual(codec.read(token, actor), value);
  for (const who of [null, { ...actor, ownerId: '10' }, { ...actor, authVersion: 2 }])
    assert.throws(() => codec.read(token, who), { code: 'POINTS_MALL_TOKEN_INVALID' });
  now = 1999; assert.deepEqual(codec.read(token, actor), value);
  now = 2000; assert.throws(() => codec.read(token, actor));
  now = 999; assert.throws(() => codec.read(token, actor));
});
test('malformed, tampered, wrong-key and other-purpose tokens are rejected uniformly', () => {
  const key = crypto.randomBytes(32), codec = T.codec(key, () => 1000), value = envelope();
  const token = codec.issue(value);
  const damaged = Buffer.from(token, 'base64url'); damaged[damaged.length - 1] ^= 1;
  const otherPurpose = require('../services/sku-quote').codec(key, () => 1000).issue(value, 300);
  for (const candidate of ['', null, {}, token + '=', 'x'.repeat(16001),
    damaged.toString('base64url'), otherPurpose])
    assert.throws(() => codec.read(candidate, actor), { code: 'POINTS_MALL_TOKEN_INVALID' });
  assert.throws(() => T.codec(crypto.randomBytes(32), () => 1000).read(token, actor));
  key.fill(0); // The derived key is independent of caller-owned mutable memory.
  assert.deepEqual(codec.read(token, actor), value);
});
test('issuance rejects invalid TTL, clock and noncanonical confirmation fields', () => {
  const key = crypto.randomBytes(32), codec = T.codec(key, () => 1000), value = envelope();
  for (const ttl of [0, -1, 3601, 1.5, '300', NaN]) assert.throws(() => codec.issue(value, ttl));
  for (const patch of [{ shippingFee: '0.00' }, { requiredPoints: 1 }, { goodsCash: '1.00' },
    { extra: true }, { destination: { ...value.destination, carrier: 'post' } }])
    assert.throws(() => codec.issue({ ...value, ...patch }));
  for (const now of [-1, NaN, Infinity, 1.5]) assert.throws(() => T.codec(key, () => now).issue(value));
  assert.throws(() => T.codec(Buffer.alloc(31)));
});
