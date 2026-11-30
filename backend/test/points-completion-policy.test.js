'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../services/points-completion-policy');
const completedAt = '2026-11-09T07:00:00.000Z'; // Taipei 15:00.
const base = { orderStatus: '已完成', paymentStatus: '已付款', completedAt, refundState: 'none' };

test('new completion policy waits until Taipei day 8, excludes freight and preserves old orders', () => {
  assert.equal(P.POLICY.grantEvent, 'order_completed');
  assert.equal(P.POLICY.maturityDays, 8);
  assert.equal(P.POLICY.expiryMonths, 12);
  assert.equal(P.POLICY.shipping, 'excluded');
  assert.equal(P.POLICY.oldOrders, 'preserve');
  assert.equal(Object.isFrozen(P.POLICY), true);
});
test('points activate at midnight on Taipei calendar day 8; the anniversary day expires after it ends', () => {
  assert.equal(P.activationDecision({ ...base, now: '2026-11-16T15:59:59.999Z' }).status, 'pending');
  const result = P.activationDecision({ ...base, now: '2026-11-16T16:00:00.000Z' });
  assert.equal(result.status, 'eligible');
  assert.equal(result.effectiveAt, '2026-11-16T16:00:00.000Z');
  assert.equal(result.expiresAt, '2027-11-17T16:00:00.000Z');
});
test('late worker execution never shifts activation or expiry', () => {
  const result = P.activationDecision({ ...base, now: '2026-12-01T07:00:00.000Z' });
  assert.equal(result.effectiveAt, '2026-11-16T16:00:00.000Z');
  assert.equal(result.expiresAt, '2027-11-17T16:00:00.000Z');
  assert.equal(P.activationDecision({ ...base, now: result.expiresAt }).status, 'expired');
});
test('paid, shipped, cancelled and unpaid completed orders cannot activate', () => {
  for (const orderStatus of ['待付款', '已成立', '已出貨', '已取消'])
    assert.equal(P.activationDecision({ ...base, orderStatus, now: '2026-12-01T07:00:00.000Z' }).status, 'held');
  assert.equal(P.activationDecision({ ...base, paymentStatus: '未付款', now: '2026-12-01T07:00:00.000Z' }).status, 'held');
});
test('only unresolved refunds hold activation; completed partial refunds use the net grant', () => {
  for (const refundState of ['requested', 'processing', 'full', 'approved', 'refunded', undefined, null, 'unrecognized']) {
    const result = P.activationDecision({ ...base, refundState, now: '2026-12-01T07:00:00.000Z' });
    assert.equal(result.status, 'held');
    assert.equal(result.reason, 'REFUND_REVIEW_REQUIRED');
  }
  assert.equal(P.activationDecision({ ...base, refundState: 'partial', now: '2026-12-01T07:00:00.000Z' }).status, 'eligible');
});
test('day 8 is Taipei midnight and expiry follows the full anniversary day', () => {
  assert.deepEqual(P.timeline('2024-02-22T08:15:12.345Z'), {
    completedAt: '2024-02-22T08:15:12.345Z',
    effectiveAt: '2024-02-29T16:00:00.000Z',
    expiresAt: '2025-03-01T16:00:00.000Z',
  });
  // UTC Feb 28 evening is already Taipei Feb 29; clamp in the business timezone.
  assert.equal(P.timeline('2024-02-21T18:15:12.345Z').expiresAt, '2025-03-01T16:00:00.000Z');
});
test('integer merchandise amount earns one point per NTD; fractional input is rejected', () => {
  assert.equal(P.earnedPoints(17000n), 170); // 170 merchandise + 80 freight = 250 paid.
  assert.equal(P.earnedPoints(0n), 0);
  for (const amount of [16915n, -100n, 170, '17000', 214748364800n])
    assert.throws(() => P.earnedPoints(amount), { code: 'POINTS_INTEGER_AMOUNT_REQUIRED' });
});
test('ambiguous database dates and impossible timestamps cannot authorize activation', () => {
  for (const value of ['2026-11-09 15:00:00', '2026-02-30T07:00:00.000Z', '', null, new Date(NaN)])
    assert.throws(() => P.timeline(value), { code: 'POINTS_TIME_INVALID' });
  const date = new Date(completedAt), original = date.getTime(); P.timeline(date);
  assert.equal(date.getTime(), original);
});
