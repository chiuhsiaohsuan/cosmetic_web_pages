'use strict';
// Earn policy is separate from currency and redemption. No configuration is activated here.
const M = require('./money');
const LEGACY_VERSION = 'spend-ntd-1-point-v1';
const VERSION = 'spend-ntd-1-point-day8-v2';
function pending() { throw Object.assign(Error('Earn policy is pending approval'), { code: 'POINTS_EARN_POLICY_PENDING', status: 503 }); }
function calculateEarnedPoints(eligibleAmountCents) {
  if (typeof eligibleAmountCents !== 'bigint' || eligibleAmountCents < 0n || eligibleAmountCents > M.MAX_CENTS)
    throw Object.assign(Error('Invalid eligible amount'), { code: 'POINTS_AMOUNT_INVALID', status: 400 });
  const points = eligibleAmountCents / 100n;
  if (points > 2147483647n) throw Error('Points overflow');
  return Number(points);
}
function testPolicyApproved(env) {
  return env.NODE_ENV === 'test' && env.POINTS_EARN_POLICY_TEST_APPROVED === 'true' &&
    env.POINTS_EARN_POLICY_VERSION === VERSION && env.POINTS_EARN_POLICY_SHIPPING === 'excluded' &&
    env.POINTS_EARN_POLICY_OLD_ORDERS === 'preserve';
}
function isApprovedRule(rule) {
  const equals = (value, expected) => (typeof value === 'number' || typeof value === 'string') &&
    String(value) === String(expected);
  return !!rule && equals(rule.earnPoints, 1) && equals(rule.perAmount, 1) &&
    equals(rule.minOrderAmount, 0) && rule.grantEvent === 'order_completed' &&
    equals(rule.maturityDays, 8);
}
function validateSnapshot(raw) {
  let p; try { p = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { pending(); }
  const legacy = p?.version === LEGACY_VERSION;
  if (!p || (!legacy && p.version !== VERSION) || p.shipping !== 'excluded' || p.oldOrders !== 'preserve' ||
      !/^[1-9]\d{0,19}$/.test(p.ruleId)) pending();
  if (legacy) {
    if (!['payment_confirmed','order_completed'].includes(p.grantEvent) ||
        !Number.isSafeInteger(p.minOrderAmount) || p.minOrderAmount < 0 || p.minOrderAmount > 100000000 ||
        !Number.isSafeInteger(p.maturityDays) || p.maturityDays < 0 || p.maturityDays > 3650) pending();
  } else if (p.grantEvent !== 'order_completed' || p.minOrderAmount !== 0 || p.maturityDays !== 8) pending();
  return p;
}
async function captureForNewOrder(c, orderId, { env = process.env } = {}) {
  if (!env.POINTS_EARN_POLICY_VERSION) return null; // Legacy behavior untouched; no new schema query.
  if (!testPolicyApproved(env)) pending(); // Production cutover is deliberately unavailable pending policy/DB review.
  if (env.POINTS_ENABLED !== 'true') return null;
  const [[rule]] = await c.query("SELECT CAST(id AS CHAR) AS id,earn_points AS earnPoints,per_amount AS perAmount,min_order_amount AS minOrderAmount,grant_event AS grantEvent,maturity_days AS maturityDays FROM points_rules WHERE status='active' FOR SHARE");
  if (!isApprovedRule(rule)) pending();
  const snapshot = validateSnapshot({ version: VERSION, ruleId: String(rule.id), grantEvent: rule.grantEvent,
    minOrderAmount: rule.minOrderAmount, maturityDays: rule.maturityDays, shipping: 'excluded', oldOrders: 'preserve' });
  const [saved] = await c.query('UPDATE orders SET points_earn_policy=? WHERE id=? AND points_earn_policy IS NULL', [JSON.stringify(snapshot), orderId]);
  if (saved.affectedRows !== 1) pending();
  return snapshot;
}
module.exports = { VERSION, calculateEarnedPoints, testPolicyApproved, isApprovedRule, validateSnapshot, captureForNewOrder };
