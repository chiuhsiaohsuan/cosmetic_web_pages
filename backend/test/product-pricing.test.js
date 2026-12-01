const test = require('node:test'),
  assert = require('node:assert/strict');
const pricing = require('../services/product-pricing');
test('general and member quotes are calculated from server product values', () => {
  const p = { price: '1000.00', member_price: '800.00' };
  assert.deepEqual(pricing.quote(p, false), {
    price: 1000,
    regular_price: 1000,
    member_price: 800,
    member_discount: 0,
  });
  assert.deepEqual(pricing.quote(p, true), {
    price: 800,
    regular_price: 1000,
    member_price: 800,
    member_discount: 200,
  });
});
test('legacy null and equal member price do not invent a discount; explicit zero is respected', () => {
  assert.equal(pricing.quote({ price: 100, member_price: null }, true).price, 100);
  assert.equal(pricing.quote({ price: 100, member_price: 100 }, true).member_discount, 0);
  assert.equal(pricing.quote({ price: 100, member_price: 0 }, true).price, 0);
});
test('prices retain cents exactly through canonical SQL values and server quotes', () => {
  assert.equal(pricing.money('12.5'), '12.50');
  assert.equal(pricing.fromCents(1235), '12.35');
  assert.equal(pricing.fromCents(214748364700), '2147483647.00');
  assert.equal(pricing.memberInput({ price: '12.50', member_price: '10.25' }), '10.25');
  assert.equal(pricing.quote({ price: '12.50', member_price: '10.25' }, true).price, 10.25);
  assert.throws(() => pricing.money('12.501'));
});
test('bad prices, inverted member price and ambiguous inputs are rejected', () => {
  for (const member_price of [-1, 101, NaN, '', true, '  ', []])
    assert.throws(() => pricing.quote({ price: 100, member_price }));
  for (const member_price of ['', null, true, ' ', -1, 101, '100.01'])
    assert.throws(() => pricing.memberInput({ price: 100, member_price }));
});
test('member price persistence binds values and unprovisioned schema fails explicitly', async () => {
  let call;
  await pricing.save(
    {
      query: async (...args) => {
        call = args;
      },
    },
    7,
    { price: 100, member_price: 80 },
  );
  assert.deepEqual(call, ['UPDATE products SET member_price=? WHERE id=?', ['80.00', 7]]);
  await assert.rejects(
    pricing.save(
      {
        query: async () => {
          throw Object.assign(Error(), { code: 'ER_BAD_FIELD_ERROR' });
        },
      },
      7,
      { price: 100, member_price: 80 },
    ),
    (e) => e.status === 503,
  );
  assert.equal(pricing.memberInput({ price: 100 }), undefined);
});
