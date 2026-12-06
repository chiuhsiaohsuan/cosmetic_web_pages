'use strict';
// 行銷活動 phase 2: which price promotions (打折 / 特價) apply to a product option right now, and at what price.
// The public catalog attaches the result to every option; the cart, the quote and the order read it from there,
// so the storefront, the cart and the order always show the same price.
const R = require('./promotion-rules');

/**
 * Enabled 打折 / 特價 promotions running at `now`. Before schema 054 is applied the table does not exist:
 * that means "no promotions", never an error. Any other failure stops the caller (prices must not guess).
 */
async function activePricePromotions(c, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,kind,scope,audience,percent_off_bps,badge_text,
DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at FROM promotions
WHERE is_enabled=1 AND kind IN ('percent_off','sale_price') AND starts_at<=? AND ends_at>? ORDER BY id`, [at, at]);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [targets] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_targets WHERE promotion_id IN (?)', [ids]);
  const [prices] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,CAST(sku_id AS CHAR) AS sku_id,price FROM promotion_sku_prices WHERE promotion_id IN (?)', [ids]);
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, scope: r.scope, membersOnly: r.audience === 'members',
    percentOffBps: r.percent_off_bps === null ? null : Number(r.percent_off_bps),
    badgeText: r.badge_text || '', endsAt: new Date(r.ends_at).toISOString(),
    targets: new Set(targets.filter((t) => t.promotion_id === r.id).map((t) => `${t.target_type}:${t.target_id}`)),
    prices: new Map(prices.filter((x) => x.promotion_id === r.id).map((x) => [x.sku_id, BigInt(Number(x.price)) * 100n])),
  }));
}

/** Every promotion price on offer for one option of a general product, cheapest first. */
function offersFor(promotions, { skuId, familyId, categoryId, divisionId, regularCents }) {
  const offers = [];
  for (const p of promotions) {
    let cents = null;
    if (p.kind === 'sale_price') cents = p.prices.get(String(skuId)) ?? null;
    else if (p.scope === 'all' || p.targets.has(`family:${familyId}`) || p.targets.has(`category:${categoryId}`) || p.targets.has(`division:${divisionId}`))
      cents = R.percentPriceCents(regularCents, p.percentOffBps);
    if (cents !== null && cents < BigInt(regularCents)) offers.push({ promotionId: p.id, name: p.name, badgeText: p.badgeText, endsAt: p.endsAt, membersOnly: p.membersOnly, cents });
  }
  return offers.sort((a, b) => (a.cents < b.cents ? -1 : a.cents > b.cents ? 1 : Number(a.promotionId) - Number(b.promotionId)));
}

/** The public shape of the best offer: price as money, and % off against the regular price (rounded down). */
function publicOffer(o, regularCents) {
  if (!o) return null;
  const off = Number(((BigInt(regularCents) - o.cents) * 100n) / BigInt(regularCents));
  return { promotionId: o.promotionId, name: o.name, badgeText: o.badgeText, endsAt: o.endsAt, membersOnly: o.membersOnly, price: R.formatCents(o.cents), percentOff: off };
}

/**
 * The best promotion price for everyone (guests included) and for members (all + 會員限定).
 * Member price is NOT compared here: the buyer's final unit is R.lowestUnit, which also weighs the member price.
 */
function bestOffers(promotions, sku) {
  const offers = offersFor(promotions, sku);
  return {
    all: publicOffer(offers.find((o) => !o.membersOnly), sku.regularCents),
    members: publicOffer(offers[0], sku.regularCents),
  };
}

/**
 * Kinds that checkout applies so far. The storefront only announces these: a banner for 滿額免運 before checkout gives
 * free shipping would mislead buyers. Phase 3 adds 'threshold', phase 4 'bonus_points'.
 */
const APPLIED_KINDS = ['percent_off', 'sale_price', 'threshold', 'bonus_points'];

/** Storefront texts of the promotions running now (公告列 / 側邊提示卡), for applied kinds only. */
async function activeAnnouncements(c, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,kind,audience,banner_text,side_title,side_text,min_amount,discount_amount,free_shipping,
DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at FROM promotions
WHERE is_enabled=1 AND kind IN (?) AND starts_at<=? AND ends_at>? AND (kind='threshold' OR banner_text IS NOT NULL OR side_title IS NOT NULL OR side_text IS NOT NULL)
ORDER BY starts_at DESC,id DESC LIMIT 20`, [APPLIED_KINDS, at, at]);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, membersOnly: r.audience === 'members',
    bannerText: r.banner_text || '', sideTitle: r.side_title || '', sideText: r.side_text || '', endsAt: new Date(r.ends_at).toISOString(),
    ...(r.kind === 'threshold' ? { threshold: { minAmount: Number(r.min_amount), discountAmount: r.discount_amount === null ? 0 : Number(r.discount_amount), freeShipping: Number(r.free_shipping) === 1 } } : {}) }));
}

// ---------- 滿額優惠 (phase 3) ----------
/** Running 滿額 promotions this buyer may get (會員限定 ones for members only). Before 054: none. */
async function activeThresholds(c, isMember, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,audience,min_amount,discount_amount,free_shipping FROM promotions
WHERE is_enabled=1 AND kind='threshold' AND starts_at<=? AND ends_at>? ORDER BY id`, [at, at]);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
  return rows.filter((r) => isMember || r.audience !== 'members').map((r) => ({
    id: r.id, name: r.name, membersOnly: r.audience === 'members',
    minCents: BigInt(Number(r.min_amount)) * 100n,
    discountCents: r.discount_amount === null ? 0n : BigInt(Number(r.discount_amount)) * 100n,
    freeShipping: Number(r.free_shipping) === 1,
  }));
}
/**
 * The one 滿額 promotion an order gets: among those whose threshold the goods reach, the one worth most to the buyer
 * (discount + the shipping it waives); on a tie the lower id. Promotions of this kind never stack. Null if none.
 */
function bestThreshold(thresholds, goodsCents, shippingCents) {
  let best = null, bestValue = -1n;
  for (const t of thresholds) {
    if (goodsCents < t.minCents) continue;
    const value = t.discountCents + (t.freeShipping ? shippingCents : 0n);
    if (value > bestValue) { best = t; bestValue = value; }
  }
  return best && bestValue > 0n ? best : null;
}

// ---------- 點數贈點 (phase 4) ----------
/** Running 點數贈點 promotions (always members only: guests earn no points). Before 054: none. */
async function activeBonuses(c, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,min_amount,bonus_points,points_multiplier FROM promotions
WHERE is_enabled=1 AND kind='bonus_points' AND starts_at<=? AND ends_at>? ORDER BY id`, [at, at]);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
  return rows.map((r) => ({ promotionId: r.id, name: r.name, minAmount: Number(r.min_amount ?? 0),
    bonusPoints: r.bonus_points === null ? null : Number(r.bonus_points), pointsMultiplier: r.points_multiplier === null ? null : Number(r.points_multiplier) }));
}
/** Points an order earns: NT$1 of goods = 1 point (base), plus the pinned 點數贈點 when the goods still reach its threshold. */
function pointsWithBonus(basePoints, goodsCents, bonus) {
  if (!bonus || goodsCents < BigInt(bonus.minAmount) * 100n || basePoints <= 0) return basePoints;
  return bonus.pointsMultiplier ? basePoints * bonus.pointsMultiplier : basePoints + bonus.bonusPoints;
}
/** The one 點數贈點 an order gets: the one adding most points to these goods (lower id on a tie); null if none applies. */
function bestBonus(bonuses, goodsCents) {
  const base = Number(goodsCents / 100n);
  let best = null, extra = 0;
  for (const b of bonuses) {
    const more = pointsWithBonus(base, goodsCents, b) - base;
    if (more > extra) { best = b; extra = more; }
  }
  return best;
}

module.exports = { activePricePromotions, offersFor, bestOffers, activeAnnouncements, activeThresholds, bestThreshold, activeBonuses, bestBonus, pointsWithBonus, APPLIED_KINDS };
