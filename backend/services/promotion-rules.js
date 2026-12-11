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

// ---------- 優惠組合 (phase 5: 組合價 bundle and 搭配優惠 mix_match) ----------
/** Whole NT$ shares of `dollars` by weight, leftover dollars to the largest remainders (lower index on a tie). */
function spreadDollars(dollars, weights) {
  const total = weights.reduce((n, w) => n + w, 0n);
  if (!total) return weights.map(() => 0n);
  const shares = weights.map((w, index) => ({ index, d: (dollars * w) / total, r: (dollars * w) % total }));
  let left = dollars - shares.reduce((n, x) => n + x.d, 0n);
  for (const x of [...shares].sort((a, b) => (a.r === b.r ? a.index - b.index : a.r > b.r ? -1 : 1))) {
    if (left <= 0n) break;
    x.d++;
    left--;
  }
  return shares.map((x) => x.d);
}

/** Is the line in one of these 事業部 / 分類 / 商品 / 商品標籤 targets ('family:1'…)? */
const inTargets = (targets, line) => targets.has(`family:${line.familyId}`) || targets.has(`category:${line.categoryId}`)
  || targets.has(`division:${line.divisionId}`) || (line.tagIds || []).some((t) => targets.has(`tag:${t}`)); // tag: 059
/** Does a 搭配優惠 cover this line? Whole site, or one of its targets (a 分區 one: any 區's). */
const covers = (deal, line) => deal.scope === 'all' || inTargets(deal.targets, line);

/**
 * 分區搭配 (065): units [{ mask }] (bit k = the unit may fill 區 k), 區 quantities [q…]. Returns how many full sets the
 * units make and which units to take: the most expensive first (units must come sorted), as long as every set can still
 * be completed. A unit fills one 區 of one set only; a unit in several 區 fills whichever makes the most sets.
 * Both use Hall's condition, exact for 1-3 區: for every group S of 區, the units able to fill S must cover S's demand.
 */
function zoneSets(units, quantities) {
  const all = (1 << quantities.length) - 1;
  const demand = (S, sets) => quantities.reduce((n, q, k) => (S & (1 << k) ? n + q * sets : n), 0);
  let sets = Infinity;
  for (let S = 1; S <= all; S++) sets = Math.min(sets, Math.floor(units.filter((u) => u.mask & S).length / demand(S, 1)));
  if (!Number.isFinite(sets) || sets < 1) return { sets: 0, chosen: [] };
  // Units taken so far, by mask: a set of units fits when, for every S, those that can only fill 區 in S are no more than S needs.
  const taken = new Array(all + 1).fill(0), chosen = [], total = demand(all, sets);
  const fits = (mask) => {
    for (let S = 1; S <= all; S++) {
      let only = (mask & ~S) === 0 ? 1 : 0;
      for (let m = 1; m <= all; m++) if ((m & ~S) === 0) only += taken[m];
      if (only > demand(S, sets)) return false;
    }
    return true;
  };
  for (const u of units) {
    if (chosen.length === total) break;
    if (fits(u.mask)) { taken[u.mask]++; chosen.push(u); }
  }
  return { sets, chosen };
}

/**
 * The 優惠組合 an order gets, and how much comes off each line (whole NT$, in cents).
 * deals: { id, name, kind 'bundle' | 'mix_match', membersOnly, minQuantity, percentOffBps, discountCents, setPriceCents,
 *          scope, targets: Set('family:1'…), items: [{ skuId, quantity }], zones?: [{ quantity, targets: Set }] (分區, 065) }
 * lines: { skuId, familyId, categoryId, divisionId, tagIds?, unitCents, quantity, eligible }
 *   eligible = false for a line priced by 打折 / 特價 (no stacking) or not available.
 * Rules, applied in this order so the result is the same every time:
 *   1. 組合價 first (lower id first): as many full sets as the cart holds; a set is worth it only if the buyer's unit prices
 *      add up to more than the set price.
 *   2. 搭配優惠 next, on the items left: the most expensive items first, in sets of min_quantity (分區: each 區's quantity).
 *   An item unit counts for one combo only. 會員限定 combos are skipped for guests.
 * Returns { applied: [{ promotionId, name, kind, sets, discountCents }], lineCents: bigint[] }.
 */
function comboDiscounts(deals, lines, { isMember = false } = {}) {
  const left = lines.map((l) => (l.eligible ? l.quantity : 0));
  const lineCents = lines.map(() => 0n);
  const applied = [];
  const usable = deals.filter((d) => isMember || !d.membersOnly)
    .sort((a, b) => (a.kind === b.kind ? Number(a.id) - Number(b.id) : a.kind === 'bundle' ? -1 : 1));
  for (const deal of usable) {
    const used = lines.map(() => 0); // units of each line this combo takes
    let value = 0n, discount = 0n, sets = 0;
    if (deal.kind === 'bundle') {
      if (!deal.items.length) continue;
      const parts = deal.items.map((it) => ({ ...it, index: lines.findIndex((l) => String(l.skuId) === String(it.skuId)) }));
      if (parts.some((p) => p.index < 0)) continue;
      sets = Math.min(...parts.map((p) => Math.floor(left[p.index] / p.quantity)));
      if (sets < 1) continue;
      const setValue = parts.reduce((n, p) => n + BigInt(lines[p.index].unitCents) * BigInt(p.quantity), 0n);
      if (setValue <= deal.setPriceCents) continue;
      for (const p of parts) used[p.index] = sets * p.quantity;
      value = setValue * BigInt(sets);
      discount = (setValue - deal.setPriceCents) * BigInt(sets);
    } else {
      const zones = deal.zones || [];
      const units = [];
      lines.forEach((l, index) => {
        if (left[index] <= 0) return;
        const mask = zones.length ? zones.reduce((m, z, k) => (inTargets(z.targets, l) ? m | (1 << k) : m), 0) : covers(deal, l) ? 1 : 0;
        if (mask) for (let i = 0; i < left[index]; i++) units.push({ index, cents: BigInt(l.unitCents), mask });
      });
      units.sort((a, b) => (a.cents === b.cents ? a.index - b.index : a.cents > b.cents ? -1 : 1));
      let chosen;
      if (zones.length) ({ sets, chosen } = zoneSets(units, zones.map((z) => z.quantity)));
      else {
        sets = Math.floor(units.length / deal.minQuantity);
        chosen = units.slice(0, sets * deal.minQuantity);
      }
      if (sets < 1) continue;
      for (const u of chosen) used[u.index]++;
      value = chosen.reduce((n, u) => n + u.cents, 0n);
      if (deal.percentOffBps) discount = ((value * BigInt(deal.percentOffBps)) / 1000000n) * 100n; // whole NT$, rounded down
      else if (deal.discountCents) discount = deal.discountCents * BigInt(sets) > value ? value : deal.discountCents * BigInt(sets);
      else discount = value > deal.setPriceCents * BigInt(sets) ? value - deal.setPriceCents * BigInt(sets) : 0n;
    }
    if (discount <= 0n) continue;
    // Spread over the lines this combo used, by the value each contributed.
    const shares = spreadDollars(discount / 100n, used.map((n, i) => BigInt(n) * BigInt(lines[i].unitCents)));
    shares.forEach((d, i) => { lineCents[i] += d * 100n; left[i] -= used[i]; });
    applied.push({ promotionId: String(deal.id), name: deal.name, kind: deal.kind, sets, discountCents: discount });
  }
  return { applied, lineCents };
}

module.exports = { covers, inTargets, zoneSets, percentPriceCents, lowestUnit, cents, formatCents: M.formatCents, spreadDollars, comboDiscounts };
