'use strict';
// 行銷活動 price rules, shared by the admin preview and (from phase 2) checkout, so both always agree.
// Money is handled in cents (BigInt); every promotion price is a whole NT$ amount.
const M = require('./money');

/** 打折 price: regular price × (1 − percent off), rounded UP to a whole NT$ (4,850 at 15% off → 4,123). */
function percentPriceCents(regularCents, percentOffBps) {
  const cents = BigInt(regularCents), bps = BigInt(percentOffBps);
  if (cents < 0n || bps < 100n || bps > 9500n) throw Object.assign(Error('折扣設定不正確'), { code: 'PROMOTION_INVALID', status: 400 });
  const scaled = cents * (10000n - bps); // cents × 10000
  return ((scaled + 999999n) / 1000000n) * 100n;
}

/**
 * The unit price a buyer pays: the lowest of the regular price, the member price (members only) and every
 * price promotion that covers the option. Promotions never stack on each other or on the member price.
 * A 會員限定 promotion (membersOnly) is only offered to members.
 * Returns { cents, source } with source 'regular' | 'member' | { promotionId }.
 */
function lowestUnit({ regularCents, memberCents = null, isMember = false, promotions = [] }) {
  let best = { cents: BigInt(regularCents), source: 'regular' };
  if (isMember && memberCents !== null && BigInt(memberCents) < best.cents) best = { cents: BigInt(memberCents), source: 'member' };
  for (const p of promotions) if ((isMember || !p.membersOnly) && BigInt(p.cents) < best.cents) best = { cents: BigInt(p.cents), source: { promotionId: String(p.promotionId) } };
  return best;
}

/** '4850.00' → 485000n. */
const cents = (money) => M.parseMoneyToCents(String(money));

module.exports = { percentPriceCents, lowestUnit, cents, formatCents: M.formatCents };
