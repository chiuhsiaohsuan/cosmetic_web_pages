'use strict';
// Pure policy only: callers must authorize, lock, persist and audit each transition atomically.
const V = require('./member-validation');
const SV = require('./sku-validation');
const Shipping = require('./points-mall-policy');
const Calendar = require('./points-mall-review-calendar');
const { calendarDigest } = require('./points-mall-calendar-version');

const DAY_MS = 86400000;
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function time(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    fail('POINTS_MALL_TIME_INVALID');
  return Date.parse(value);
}
function dueAt(createdAt) {
  const due = new Date(time(createdAt) + DAY_MS);
  if (!Number.isFinite(due.getTime()) || due.getUTCFullYear() > 9999) fail('POINTS_MALL_TIME_INVALID');
  return due.toISOString();
}
function paymentTime(value, state, at) {
  const transferred = time(value), created = time(state.createdAt), deadline = time(state.paymentDueAt);
  if (transferred < created || transferred >= deadline || transferred > time(at))
    fail('POINTS_MALL_TRANSFER_MANUAL_REVIEW_REQUIRED');
}
const validCode = (code) => typeof code === 'string' && /^[a-z][a-z0-9_]{1,31}$/.test(code);
const feeString = (fee) => typeof fee === 'string' && /^(0|[1-9]\d{0,5})\.00$/.test(fee) && Number(fee) <= 100000;
function check(state) {
  V.fields(state, ['status', 'deliveryCode', 'shippingFee', 'createdAt', 'paymentDueAt', 'report', 'receipt']);
  // The fee is the order's own snapshot (shipping methods are admin-managed and may change later),
  // so validate its form rather than comparing it with today's fee table.
  const fee = state.shippingFee, free = fee === '0.00';
  if (!validCode(state.deliveryCode) || !feeString(fee)) fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (state.shippingFee !== fee || state.paymentDueAt !== (free ? null : dueAt(state.createdAt)) ||
      !['awaiting_payment', 'awaiting_review', 'paid', 'cancelled', 'expired', 'no_payment_required'].includes(state.status) ||
      (state.status === 'no_payment_required') !== free)
    fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (free) time(state.createdAt);
  if (['awaiting_payment', 'cancelled', 'expired', 'no_payment_required'].includes(state.status)) {
    if (state.report !== null || state.receipt !== null) fail('POINTS_MALL_PAYMENT_STATE_INVALID');
    return;
  }
  const report = state.report;
  V.fields(report, ['amount', 'transferredAt', 'accountLast5', 'submittedAt', 'reviewDueAt', 'calendarDigests']);
  if (report.amount !== fee || typeof report.accountLast5 !== 'string' || !/^\d{5}$/.test(report.accountLast5) ||
      time(report.submittedAt) < time(state.createdAt) || time(report.submittedAt) >= time(state.paymentDueAt) ||
      time(report.reviewDueAt) <= time(report.submittedAt) || !Array.isArray(report.calendarDigests) ||
      !report.calendarDigests.length || report.calendarDigests.some(item =>
        !item || !Number.isInteger(item.year) || typeof item.digest !== 'string' || !/^[a-f0-9]{64}$/.test(item.digest)) ||
      new Set(report.calendarDigests.map(item => item.year)).size !== report.calendarDigests.length)
    fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  paymentTime(report.transferredAt, state, report.submittedAt);
  if (state.status === 'awaiting_review') {
    if (state.receipt !== null) fail('POINTS_MALL_PAYMENT_STATE_INVALID');
    return;
  }
  const receipt = state.receipt;
  V.fields(receipt, ['amount', 'bankReceivedAt', 'reference', 'confirmedAt', 'confirmedBy']);
  if (receipt.amount !== fee || time(receipt.confirmedAt) < time(report.submittedAt))
    fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  paymentTime(receipt.bankReceivedAt, state, receipt.confirmedAt);
  V.text(receipt.reference, 1, 100, '入帳參考碼');
  SV.id(receipt.confirmedBy, 'actor');
}
function initial(deliveryCode, createdAt, { freeShipping = false, fee = undefined } = {}) {
  if (typeof freeShipping !== 'boolean') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  // fee: the admin-managed method's fee at checkout; without it, the original fixed table applies.
  if (fee !== undefined && (!feeString(fee) || !validCode(deliveryCode))) fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  const standardFee = fee !== undefined ? fee : Shipping.shipping(deliveryCode).fee;
  const shippingFee = freeShipping ? '0.00' : standardFee, free = shippingFee === '0.00';
  // Free shipping has no payment deadline; the caller must debit points and consume holds in the same transaction.
  return { status: free ? 'no_payment_required' : 'awaiting_payment', deliveryCode, shippingFee, createdAt,
    paymentDueAt: free ? null : dueAt(createdAt), report: null, receipt: null };
}
function reject(state, at) {
  check(state);
  if (state.status !== 'awaiting_review') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (time(at) < time(state.report.submittedAt)) fail('POINTS_MALL_TIME_INVALID');
  // Original deadline is kept; history lives in immutable payment rows/events, not this state.
  return { ...state, status: 'awaiting_payment', report: null };
}
function submit(state, body, submittedAt, calendars) {
  check(state);
  if (state.status !== 'awaiting_payment') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  V.fields(body, ['amount', 'transferredAt', 'accountLast5']);
  const now = time(submittedAt);
  if (now < time(state.createdAt)) fail('POINTS_MALL_TIME_INVALID');
  if (now >= time(state.paymentDueAt)) fail('POINTS_MALL_PAYMENT_DEADLINE_PASSED');
  if (body.amount !== state.shippingFee || typeof body.accountLast5 !== 'string' || !/^\d{5}$/.test(body.accountLast5))
    fail('POINTS_MALL_PAYMENT_DETAILS_INVALID');
  paymentTime(body.transferredAt, state, submittedAt);
  const reviewDueAt = Calendar.reviewDeadline(submittedAt, calendars);
  const calendarDigests = calendars.map(calendar => ({
    year: calendar.year,
    digest: calendarDigest(calendar),
  })).sort((a, b) => a.year - b.year);
  if (new Set(calendarDigests.map(item => item.year)).size !== calendarDigests.length)
    fail('POINTS_MALL_CALENDAR_DUPLICATE');
  return { ...state, status: 'awaiting_review', report: { amount: body.amount, transferredAt: body.transferredAt,
    accountLast5: body.accountLast5, submittedAt, reviewDueAt, calendarDigests } };
}
function confirm(state, body, confirmedAt, actorId, debtPoints) {
  check(state);
  if (state.status !== 'awaiting_review') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (!Number.isSafeInteger(debtPoints) || debtPoints < 0) fail('POINTS_MALL_DEBT_STATE_INVALID');
  if (debtPoints > 0) fail('POINTS_MALL_DEBT_MANUAL_REVIEW_REQUIRED');
  V.fields(body, ['amount', 'bankReceivedAt', 'reference']);
  if (body.amount !== state.shippingFee) fail('POINTS_MALL_PAYMENT_DETAILS_INVALID');
  if (time(confirmedAt) < time(state.report.submittedAt)) fail('POINTS_MALL_TIME_INVALID');
  paymentTime(body.bankReceivedAt, state, confirmedAt);
  const receipt = { amount: body.amount, bankReceivedAt: body.bankReceivedAt,
    reference: V.text(body.reference, 1, 100, '入帳參考碼'), confirmedAt, confirmedBy: SV.id(actorId, 'actor') };
  return { ...state, status: 'paid', receipt };
}
function cancelUnpaid(state, at, automatic = false) {
  check(state);
  if (typeof automatic !== 'boolean') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (state.status === 'awaiting_review' || state.status === 'paid') fail('POINTS_MALL_PAYMENT_MANUAL_REVIEW_REQUIRED');
  if (state.status !== 'awaiting_payment') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (time(at) < time(state.createdAt)) fail('POINTS_MALL_TIME_INVALID');
  if (automatic && time(at) < time(state.paymentDueAt)) fail('POINTS_MALL_PAYMENT_NOT_DUE');
  return { ...state, status: automatic ? 'expired' : 'cancelled' };
}
function reviewOverdue(state, at) {
  check(state);
  const now = time(at);
  if (now < time(state.createdAt)) fail('POINTS_MALL_TIME_INVALID');
  if (state.status === 'awaiting_review' && now < time(state.report.submittedAt)) fail('POINTS_MALL_TIME_INVALID');
  return state.status === 'awaiting_review' && now > time(state.report.reviewDueAt);
}
module.exports = { initial, submit, reject, confirm, cancelUnpaid, reviewOverdue, validate: check };
