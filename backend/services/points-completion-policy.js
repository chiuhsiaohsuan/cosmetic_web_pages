'use strict';
const Calendar = require('./points-calendar');
// Release-policy preparation only. No database, environment flags or workers.
// An adapter must supply authoritative completion/refund state before activation.
const { MAX_CENTS } = require('./money');
const DAY_MS = 86400000;
const TAIPEI_OFFSET_MS = 8 * 3600000;
const POLICY = Object.freeze({
  version: 'order-completed-day8-v1',
  grantEvent: 'order_completed',
  maturityDays: 8,
  expiryMonths: 12,
  shipping: 'excluded',
  oldOrders: 'preserve',
});
function invalid(code) {
  throw Object.assign(new Error(code), { code, status: 400 });
}
function instant(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) invalid('POINTS_TIME_INVALID');
    return new Date(value.getTime());
  }
  // Raw MySQL DATETIME has no timezone. Require an explicit UTC adapter.
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))
    invalid('POINTS_TIME_INVALID');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value)
    invalid('POINTS_TIME_INVALID');
  return date;
}
function timeline(completedAt) {
  const completed = instant(completedAt);
  const completedTaipei = new Date(completed.getTime() + TAIPEI_OFFSET_MS);
  const effective = new Date(Date.UTC(
    completedTaipei.getUTCFullYear(),
    completedTaipei.getUTCMonth(),
    completedTaipei.getUTCDate() + POLICY.maturityDays,
  ) - TAIPEI_OFFSET_MS);
  // Preserve the exact clock time; clamp Feb 29 to Feb 28 next year.
  const expires = Calendar.expiresAt(effective, POLICY.expiryMonths);
  return { completedAt: completed.toISOString(), effectiveAt: effective.toISOString(), expiresAt: expires.toISOString() };
}
function earnedPoints(goodsPaidCents) {
  // Caller must supply the final integer-NTD merchandise payment, excluding freight.
  // Do not silently floor a pre-rounding discount amount or use JS floats.
  if (typeof goodsPaidCents !== 'bigint' || goodsPaidCents < 0n || goodsPaidCents > MAX_CENTS || goodsPaidCents % 100n !== 0n)
    invalid('POINTS_INTEGER_AMOUNT_REQUIRED');
  return Number(goodsPaidCents / 100n);
}
function activationDecision({ orderStatus, paymentStatus, completedAt, refundState, now }) {
  // Only an unresolved refund holds activation; a completed partial refund uses its net amount.
  if (!['none', 'partial'].includes(refundState)) return { status: 'held', reason: 'REFUND_REVIEW_REQUIRED' };
  if (orderStatus !== '已完成' || paymentStatus !== '已付款')
    return { status: 'held', reason: 'ORDER_NOT_ELIGIBLE' };
  const times = timeline(completedAt), clock = instant(now).getTime();
  if (clock < Date.parse(times.effectiveAt)) return { status: 'pending', ...times };
  if (clock >= Date.parse(times.expiresAt)) return { status: 'expired', ...times };
  return { status: 'eligible', ...times };
}
module.exports = { POLICY, timeline, earnedPoints, activationDecision };
