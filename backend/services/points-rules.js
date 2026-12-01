'use strict';

function fail(code, message, status = 400) {
  throw Object.assign(new Error(message), { code, status });
}
const uint = (v, max = 2147483647) => Number.isSafeInteger(v) && v >= 0 && v <= max;

const GRANT_EVENTS = ['payment_confirmed', 'order_completed'];
const SHIPPING_MODES = ['free', 'fixed', 'free_over_points', 'threshold_free', 'restricted'];

// Earn rule fields come from the admin console. Nothing here fixes a ratio, event or delay.
function validateRule(input) {
  if (!input || typeof input !== 'object') fail('POINTS_RULE_INVALID', '點數規則格式錯誤');
  const allowed = ['name', 'earnPoints', 'perAmount', 'minOrderAmount', 'grantEvent', 'maturityDays'];
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) fail('POINTS_RULE_INVALID', '點數規則含不支援欄位');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 100) fail('POINTS_RULE_INVALID', '請填寫規則名稱（100 字內）');
  if (!uint(input.earnPoints, 1000000) || input.earnPoints < 1)
    fail('POINTS_RULE_INVALID', '發放點數須為正整數');
  if (!uint(input.perAmount, 100000000) || input.perAmount < 1)
    fail('POINTS_RULE_INVALID', '計算金額基準須為正整數');
  if (!uint(input.minOrderAmount, 100000000)) fail('POINTS_RULE_INVALID', '最低訂單金額無效');
  if (!GRANT_EVENTS.includes(input.grantEvent)) fail('POINTS_RULE_INVALID', '無效的發放事件');
  if (!uint(input.maturityDays, 3650)) fail('POINTS_RULE_INVALID', '生效等待天數無效');
  return {
    name,
    earnPoints: input.earnPoints,
    perAmount: input.perAmount,
    minOrderAmount: input.minOrderAmount,
    grantEvent: input.grantEvent,
    maturityDays: input.maturityDays,
  };
}

// Points are proportional to the product subtotal in cents and rounded down. Shipping fees and
// points-redemption orders never earn; callers pass the eligible product subtotal only.
function calculateEarn(rule, subtotalCents) {
  if (!(typeof subtotalCents === 'bigint' ? subtotalCents >= 0n && subtotalCents <= require('./money').MAX_CENTS : Number.isSafeInteger(subtotalCents) && subtotalCents >= 0)) fail('POINTS_AMOUNT_INVALID', '金額無效');
  if (BigInt(subtotalCents) < BigInt(rule.minOrderAmount) * 100n) return 0;
  const points = (BigInt(subtotalCents) * BigInt(rule.earnPoints)) / (BigInt(rule.perAmount) * 100n);
  if (points > 2147483647n) fail('POINTS_AMOUNT_INVALID', '點數超出範圍');
  return Number(points);
}

function validateRedemptionItem(input) {
  if (!input || typeof input !== 'object') fail('POINTS_ITEM_INVALID', '兌換商品設定格式錯誤');
  const allowed = [
    'pointsCost',
    'status',
    'perOrderLimit',
    'shippingMode',
    'shippingFee',
    'freeShippingMinPoints',
    'startsAt',
    'endsAt',
  ];
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) fail('POINTS_ITEM_INVALID', '兌換商品設定含不支援欄位');
  if (!uint(input.pointsCost) || input.pointsCost < 1) fail('POINTS_ITEM_INVALID', '所需點數須為正整數');
  if (!['draft', 'active', 'paused'].includes(input.status)) fail('POINTS_ITEM_INVALID', '無效上架狀態');
  if (!uint(input.perOrderLimit, 99) || input.perOrderLimit < 1)
    fail('POINTS_ITEM_INVALID', '單筆兌換上限須為 1–99');
  if (!SHIPPING_MODES.includes(input.shippingMode)) fail('POINTS_ITEM_INVALID', '無效運費模式');
  const fee = input.shippingFee ?? null;
  const min = input.freeShippingMinPoints ?? null;
  const needsFee = ['fixed', 'threshold_free', 'free_over_points'].includes(input.shippingMode);
  if (needsFee ? !uint(fee, 1000000) : fee !== null) fail('POINTS_ITEM_INVALID', '運費金額與運費模式不符');
  if (['threshold_free', 'free_over_points'].includes(input.shippingMode) ? !uint(min) || min < 1 : min !== null)
    fail('POINTS_ITEM_INVALID', '免運點數門檻與運費模式不符');
  const start = input.startsAt ?? null;
  const end = input.endsAt ?? null;
  for (const v of [start, end]) if (v !== null && Number.isNaN(Date.parse(v))) fail('POINTS_ITEM_INVALID', '兌換期間無效');
  if (start !== null && end !== null && Date.parse(end) <= Date.parse(start))
    fail('POINTS_ITEM_INVALID', '結束時間須晚於開始時間');
  return { ...input, shippingFee: fee, freeShippingMinPoints: min, startsAt: start, endsAt: end };
}

// Whole redemption order is priced from the item snapshot. `restricted` fails closed: special
// delivery restrictions are not defined yet, so such items cannot be redeemed online.
function shippingFor(item, totalPoints) {
  switch (item.shippingMode) {
    case 'free':
      return { shippingFee: 0 };
    case 'fixed':
      return { shippingFee: Number(item.shippingFee) };
    case 'threshold_free':
    case 'free_over_points':
      return { shippingFee: totalPoints >= item.freeShippingMinPoints ? 0 : Number(item.shippingFee) };
    default:
      return fail('POINTS_SHIPPING_RESTRICTED', '此商品目前無法線上兌換', 409);
  }
}

module.exports = { GRANT_EVENTS, SHIPPING_MODES, validateRule, calculateEarn, validateRedemptionItem, shippingFor };
