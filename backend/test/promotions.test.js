'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/promotion-rules');
const S = require('../services/promotions');

const base = { name: '開幕慶', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-31T23:59:59+08:00', enabled: true };

test('打折 rounds up to a whole NT$', () => {
  assert.equal(R.percentPriceCents(485000n, 1500), 412300n); // 4,850 × 0.85 = 4,122.5 → 4,123
  assert.equal(R.percentPriceCents(388000n, 1000), 349200n); // 3,880 × 0.9 = 3,492
  assert.equal(R.percentPriceCents(99900n, 9500), 5000n); // 999 × 0.05 = 49.95 → 50
  assert.throws(() => R.percentPriceCents(100000n, 50), /折扣/);
});

test('the buyer pays the lowest of regular, member (members only) and promotion prices — never stacked', () => {
  const promotions = [{ promotionId: '7', cents: 412300n }, { promotionId: '9', cents: 400000n }];
  assert.deepEqual(R.lowestUnit({ regularCents: 485000n, memberCents: 388000n, isMember: true, promotions }), { cents: 388000n, source: 'member' });
  assert.deepEqual(R.lowestUnit({ regularCents: 485000n, memberCents: 388000n, isMember: false, promotions }), { cents: 400000n, source: { promotionId: '9' } });
  assert.deepEqual(R.lowestUnit({ regularCents: 485000n }), { cents: 485000n, source: 'regular' });
});

test('a 會員限定 price is offered to members only', () => {
  const promotions = [{ promotionId: '3', cents: 350000n, membersOnly: true }];
  assert.deepEqual(R.lowestUnit({ regularCents: 485000n, memberCents: 388000n, isMember: true, promotions }), { cents: 350000n, source: { promotionId: '3' } });
  assert.deepEqual(R.lowestUnit({ regularCents: 485000n, memberCents: 388000n, isMember: false, promotions }), { cents: 485000n, source: 'regular' });
});

test('every promotion names who gets it; bonus points are always members only', () => {
  assert.equal(S.input({ ...base, audience: 'members', kind: 'percent_off', percentOffBps: 1000, scope: 'all' }).audience, 'members');
  assert.throws(() => S.input({ ...base, audience: undefined, kind: 'percent_off', percentOffBps: 1000, scope: 'all' }), /適用對象/);
  assert.throws(() => S.input({ ...base, audience: 'vip', kind: 'threshold', minAmount: 100, freeShipping: true }), /適用對象/);
  assert.equal(S.input({ ...base, audience: 'all', kind: 'bonus_points', minAmount: 0, pointsMultiplier: 2 }).audience, 'members');
});

test('each kind needs its own values and nothing else decides the money', () => {
  const pct = S.input({ ...base, kind: 'percent_off', percentOffBps: 1500, scope: 'targets', targets: [{ type: 'category', id: '3' }, { type: 'category', id: '3' }] });
  assert.equal(pct.percentOffBps, 1500);
  assert.deepEqual(pct.targets, [{ type: 'category', id: '3' }]); // duplicates collapse
  assert.equal(pct.startsAt.toISOString(), '2026-12-09T16:00:00.000Z'); // stored in UTC
  for (const bad of [
    { kind: 'percent_off', scope: 'all' }, // no percent
    { kind: 'percent_off', percentOffBps: 9600, scope: 'all' },
    { kind: 'percent_off', percentOffBps: 1000, scope: 'targets', targets: [] },
    { kind: 'sale_price', prices: [] },
    { kind: 'sale_price', prices: [{ skuId: '5', price: 100 }, { skuId: '5', price: 90 }] },
    { kind: 'threshold', minAmount: 3000, freeShipping: false },
    { kind: 'threshold', minAmount: 3000, discountAmount: 3000, freeShipping: false },
    { kind: 'bonus_points', minAmount: 0, bonusPoints: 100, pointsMultiplier: 2 },
    { kind: 'bonus_points', minAmount: 0 },
    { kind: 'percent_off', percentOffBps: 1000, scope: 'all', role: 'x' }, // unknown field
  ])
    assert.throws(() => S.input({ ...base, ...bad }), { code: 'PROMOTION_INVALID' }, JSON.stringify(bad));
  assert.throws(() => S.input({ ...base, kind: 'threshold', minAmount: 1, freeShipping: true, endsAt: base.startsAt }), /結束時間/);
  assert.throws(() => S.input({ ...base, kind: 'threshold', minAmount: 1, freeShipping: true, bannerText: '<script>' }), /公告列/);
  const t = S.input({ ...base, kind: 'threshold', minAmount: 3000, discountAmount: 300, freeShipping: true });
  assert.equal(t.scope, 'all'); // 滿額 always looks at the whole order
  const b = S.input({ ...base, kind: 'bonus_points', minAmount: 2000, pointsMultiplier: 2 });
  assert.deepEqual([b.bonusPoints, b.pointsMultiplier], [null, 2]);
  assert.throws(() => S.input({ ...base, kind: 'threshold', minAmount: 1, freeShipping: true }, { update: true }), /版本/);
});

test('status follows the switch and the time window', () => {
  const p = { enabled: true, startsAt: '2026-12-10T00:00:00Z', endsAt: '2026-12-20T00:00:00Z' };
  assert.equal(S.status(p, Date.parse('2026-12-09T23:59:59Z')), 'scheduled');
  assert.equal(S.status(p, Date.parse('2026-12-10T00:00:00Z')), 'active');
  assert.equal(S.status(p, Date.parse('2026-12-20T00:00:00Z')), 'ended');
  assert.equal(S.status({ ...p, enabled: false }, Date.parse('2026-12-15T00:00:00Z')), 'disabled');
});
