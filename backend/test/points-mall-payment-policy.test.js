'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const P = require('../services/points-mall-payment-policy');
const Calendar = require('../services/points-mall-review-calendar');

function calendar(year, changes = {}) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let at = Date.UTC(year, 0, 1); at < Date.UTC(year + 1, 0, 1); at += 86400000) {
    const date = new Date(at), day = date.toISOString().slice(0, 10), weekday = date.getUTCDay();
    const work = Object.hasOwn(changes, day) ? changes[day] : weekday !== 0 && weekday !== 6;
    rows.push(`${day.replaceAll('-', '')},${weekdays[weekday]},${work ? 0 : 2},`);
  }
  return Calendar.parseOfficialCalendar(rows.join('\n'), year);
}
const created = '2026-11-13T04:00:00.000Z';
const start = () => P.initial('post', created);
const report = { amount: '80.00', transferredAt: '2026-11-13T05:00:00.000Z', accountLast5: '00123' };
const submitAt = '2026-11-13T06:00:00.000Z';
const receipt = { amount: '80.00', bankReceivedAt: '2026-11-13T05:00:00.000Z', reference: 'bank-ref' };

test('submission enters review and snapshots the two-workday deadline', () => {
  const initial = start(), cal = calendar(2026, { '2026-11-16': false });
  const review = P.submit(initial, report, submitAt, [cal]);
  assert.equal(initial.status, 'awaiting_payment');
  assert.equal(review.status, 'awaiting_review');
  assert.equal(review.paymentDueAt, '2026-11-14T04:00:00.000Z');
  assert.equal(review.report.reviewDueAt, '2026-11-18T15:59:59.000Z');
  assert.equal(review.report.accountLast5, '00123');
  assert.match(review.report.calendarDigests[0].digest, /^[a-f0-9]{64}$/);
  const changedCalendar = calendar(2026);
  assert.notEqual(P.submit(initial, report, submitAt, [changedCalendar]).report.reviewDueAt, review.report.reviewDueAt);
  assert.equal(review.report.reviewDueAt, '2026-11-18T15:59:59.000Z');
});

test('exclusive 24-hour boundary rejects late submission and releases only unpaid reservations', () => {
  const initial = start(), cal = calendar(2026), deadline = initial.paymentDueAt;
  assert.equal(P.submit(initial, report, '2026-11-14T03:59:59.999Z', [cal]).status, 'awaiting_review');
  assert.throws(() => P.submit(initial, report, deadline, [cal]), { code: 'POINTS_MALL_PAYMENT_DEADLINE_PASSED' });
  assert.throws(() => P.cancelUnpaid(initial, '2026-11-14T03:59:59.999Z', true), { code: 'POINTS_MALL_PAYMENT_NOT_DUE' });
  assert.equal(P.cancelUnpaid(initial, deadline, true).status, 'expired');
  assert.equal(P.cancelUnpaid(initial, submitAt).status, 'cancelled');
  assert.throws(() => P.submit(P.cancelUnpaid(initial, deadline, true), report, submitAt, [cal]), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
});

test('reported transfers stay reserved after review deadline and require manual cancellation review', () => {
  const review = P.submit(start(), report, submitAt, [calendar(2026)]);
  assert.throws(() => P.reviewOverdue(review, '2026-11-13T05:59:59.999Z'), { code: 'POINTS_MALL_TIME_INVALID' });
  assert.equal(P.reviewOverdue(review, review.report.reviewDueAt), false);
  assert.equal(P.reviewOverdue(review, '2026-11-17T16:00:00.000Z'), true);
  assert.throws(() => P.cancelUnpaid(review, '2026-11-18T16:00:00.000Z', true), { code: 'POINTS_MALL_PAYMENT_MANUAL_REVIEW_REQUIRED' });
  assert.throws(() => P.cancelUnpaid(review, '2026-11-18T16:00:00.000Z'), { code: 'POINTS_MALL_PAYMENT_MANUAL_REVIEW_REQUIRED' });
  const paid = P.confirm(review, receipt, '2026-11-18T16:00:00.000Z', '1', 0);
  assert.equal(paid.status, 'paid'); assert.equal(P.reviewOverdue(paid, '2026-11-18T16:00:00.000Z'), false);
  assert.throws(() => P.confirm(paid, receipt, '2026-11-18T16:00:00.000Z', '1', 0), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
});

test('debt blocks confirmation for manual review without changing the reservation state', () => {
  const review = P.submit(start(), report, submitAt, [calendar(2026)]);
  const original = structuredClone(review);
  assert.throws(() => P.confirm(review, receipt, submitAt, '1', 5), { code: 'POINTS_MALL_DEBT_MANUAL_REVIEW_REQUIRED' });
  assert.deepEqual(review, original);
  for (const debt of [undefined, null, '0', -1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => P.confirm(review, receipt, submitAt, '1', debt), { code: 'POINTS_MALL_DEBT_STATE_INVALID' });
  assert.equal(P.confirm(review, receipt, submitAt, '1', 0).status, 'paid');
});

test('rejected report returns to awaiting payment without extending the original deadline', () => {
  const cal = calendar(2026), review = P.submit(start(), report, submitAt, [cal]);
  assert.throws(() => P.reject(start(), submitAt), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
  assert.throws(() => P.reject(review, '2026-11-13T05:59:59.999Z'), { code: 'POINTS_MALL_TIME_INVALID' });
  const back = P.reject(review, '2026-11-13T07:00:00.000Z');
  assert.equal(back.status, 'awaiting_payment'); assert.equal(back.report, null);
  assert.equal(back.paymentDueAt, review.paymentDueAt);
  assert.equal(P.submit(back, report, '2026-11-14T03:59:59.999Z', [cal]).status, 'awaiting_review');
  assert.throws(() => P.submit(back, report, back.paymentDueAt, [cal]), { code: 'POINTS_MALL_PAYMENT_DEADLINE_PASSED' });
});

test('zero shipping fee needs no transfer, review, deadline alert or cancellation path', () => {
  const Policy = require('../services/points-mall-policy'), original = Policy.shipping;
  Policy.shipping = code => ({ ...original('post'), code, fee: '0.00' });
  try {
    const free = P.initial('post', created);
    assert.equal(free.status, 'no_payment_required');
    assert.equal(free.paymentDueAt, null);
    assert.equal(P.validate(free), undefined);
    assert.throws(() => P.validate({ ...free, paymentDueAt: '2026-11-14T04:00:00.000Z' }), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
    assert.equal(P.reviewOverdue(free, '2026-12-01T00:00:00.000Z'), false);
    assert.throws(() => P.submit(free, { ...report, amount: '0.00' }, submitAt, [calendar(2026)]), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
    assert.throws(() => P.cancelUnpaid(free, submitAt), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
    assert.throws(() => P.validate({ ...free, status: 'awaiting_payment' }), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
  } finally { Policy.shipping = original; }
  assert.throws(() => P.validate({ ...start(), status: 'no_payment_required', paymentDueAt: null }), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
  assert.throws(() => P.validate({ ...start(), paymentDueAt: null }), { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
});

test('invalid amounts, account digits and transfer timestamps never enter review', () => {
  const cal = calendar(2026), initial = start();
  for (const body of [
    { ...report, amount: '80' }, { ...report, accountLast5: '1234' }, { ...report, accountLast5: 12345 },
    { ...report, transferredAt: '2026-11-13T03:59:59.999Z' },
    { ...report, transferredAt: '2026-11-13T06:00:00.001Z' },
    { ...report, transferredAt: initial.paymentDueAt },
  ]) assert.throws(() => P.submit(initial, body, submitAt, [cal]));
  assert.throws(() => P.submit(initial, report, submitAt, []), { code: 'POINTS_CALENDAR_INCOMPLETE' });
  const review = P.submit(initial, report, submitAt, [cal]);
  assert.throws(() => P.confirm({ ...review, report: { ...review.report, accountLast5: 12345 } }, receipt, submitAt, '1', 0),
    { code: 'POINTS_MALL_PAYMENT_STATE_INVALID' });
  assert.throws(() => P.confirm(review, { ...receipt, bankReceivedAt: initial.paymentDueAt }, '2026-11-14T05:00:00.000Z', '1', 0),
    { code: 'POINTS_MALL_TRANSFER_MANUAL_REVIEW_REQUIRED' });
});
