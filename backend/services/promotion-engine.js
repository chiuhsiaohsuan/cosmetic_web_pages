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
function offersFor(promotions, { skuId, familyId, categoryId, divisionId, tagIds, regularCents }) {
  const offers = [];
  for (const p of promotions) {
    let cents = null;
    if (p.kind === 'sale_price') cents = p.prices.get(String(skuId)) ?? null;
    else if (R.covers(p, { familyId, categoryId, divisionId, tagIds })) // tagIds: every 商品標籤 the product carries (059)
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
 * free shipping would mislead buyers. Phase 3 adds 'threshold', phase 4 'bonus_points', phase 5 the two 優惠組合 kinds.
 */
const APPLIED_KINDS = ['percent_off', 'sale_price', 'threshold', 'bonus_points', 'mix_match', 'bundle'];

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

// ---------- 優惠組合 (phase 5: 組合價 bundle, 搭配優惠 mix_match) ----------
/** Before 058 the kinds, columns or the bundle table do not exist: that means "no combos", never an error. */
const notYet = (e) => e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR';
/** Running 組合價 / 搭配優惠 promotions, in the shape R.comboDiscounts reads. Before 058: none. */
async function activeCombos(c, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows, targets = [], items = [];
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,kind,scope,audience,min_quantity,percent_off_bps,discount_amount,set_price,badge_text,
DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at FROM promotions
WHERE is_enabled=1 AND kind IN ('mix_match','bundle') AND starts_at<=? AND ends_at>? ORDER BY id`, [at, at]);
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    [targets] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_targets WHERE promotion_id IN (?)', [ids]);
    [items] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,CAST(sku_id AS CHAR) AS sku_id,quantity FROM promotion_bundle_items WHERE promotion_id IN (?) ORDER BY sku_id', [ids]);
  } catch (e) {
    if (notYet(e)) return [];
    throw e;
  }
  const cents = (v) => (v === null || v === undefined ? null : BigInt(Number(v)) * 100n);
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, scope: r.scope, membersOnly: r.audience === 'members',
    minQuantity: r.min_quantity === null ? null : Number(r.min_quantity),
    percentOffBps: r.percent_off_bps === null ? null : Number(r.percent_off_bps),
    discountCents: cents(r.discount_amount), setPriceCents: cents(r.set_price),
    badgeText: r.badge_text || '', endsAt: new Date(r.ends_at).toISOString(),
    targets: new Set(targets.filter((t) => t.promotion_id === r.id).map((t) => `${t.target_type}:${t.target_id}`)),
    items: items.filter((x) => x.promotion_id === r.id).map((x) => ({ skuId: x.sku_id, quantity: Number(x.quantity) })),
  }));
}

/**
 * The combos an order gets. lines are cart lines ({ skuId, familyId, quantity, unitPrice, promotion, status, subtotal });
 * 搭配優惠 by 事業部 / 分類 need each product's place in the catalog, read here only when such a combo runs.
 * Returns { applied: [{ promotionId, name, kind, sets, discount }], lineCents: bigint[] } (lineCents in cart order).
 */
async function combosFor(c, lines, { isMember, now = new Date() } = {}) {
  const deals = await activeCombos(c, now);
  if (!deals.length) return { applied: [], lineCents: lines.map(() => 0n) };
  const place = new Map();
  const ids = [...new Set(lines.map((l) => String(l.familyId)))];
  if (ids.length && deals.some((d) => [...d.targets].some((t) => t.startsWith('category:') || t.startsWith('division:')))) {
    const [rows] = await c.query('SELECT CAST(id AS CHAR) AS id,CAST(category_id AS CHAR) AS category_id,CAST(division_id AS CHAR) AS division_id FROM product_families WHERE id IN (?)', [ids]);
    for (const r of rows) place.set(r.id, r);
  }
  // 搭配優惠 by 商品標籤 (059): the tags each product carries.
  const tagsOf = new Map();
  if (ids.length && deals.some((d) => [...d.targets].some((t) => t.startsWith('tag:')))) {
    const [rows] = await c.query('SELECT CAST(family_id AS CHAR) AS family_id,CAST(tag_id AS CHAR) AS tag_id FROM product_tag_items WHERE family_id IN (?)', [ids]);
    for (const r of rows) tagsOf.set(r.family_id, [...(tagsOf.get(r.family_id) || []), r.tag_id]);
  }
  const shaped = lines.map((l) => ({
    skuId: String(l.skuId), familyId: String(l.familyId), categoryId: place.get(String(l.familyId))?.category_id ?? null,
    divisionId: place.get(String(l.familyId))?.division_id ?? null, tagIds: tagsOf.get(String(l.familyId)) || [], quantity: l.quantity,
    unitCents: l.unitPrice ? R.cents(l.unitPrice) : 0n,
    // Items priced by 打折 / 特價 keep that price only: promotions never stack on the same item.
    eligible: l.status === 'available' && !!l.subtotal && !!l.unitPrice && !l.promotion,
  }));
  const r = R.comboDiscounts(deals, shaped, { isMember });
  return { applied: r.applied.map((a) => ({ promotionId: a.promotionId, name: a.name, kind: a.kind, sets: a.sets, discount: R.formatCents(a.discountCents) })), lineCents: r.lineCents };
}

/**
 * 優惠組合 for the storefront (no login): what each running combo is, with the options of a 組合價 and the range of a
 * 搭配優惠. A 組合價 is listed only while every option in it is on sale. familyId narrows the list to one product.
 */
async function publicCombos(c, { familyId = null, now = new Date() } = {}) {
  const deals = await activeCombos(c, now);
  if (!deals.length) return [];
  const skuIds = [...new Set(deals.flatMap((d) => d.items.map((i) => i.skuId)))];
  let skus = [];
  if (skuIds.length) {
    [skus] = await c.query(`SELECT CAST(p.id AS CHAR) AS sku_id,CAST(f.id AS CHAR) AS family_id,f.name AS family_name,f.slug,p.variant_label,p.price,p.member_price,
CAST(f.category_id AS CHAR) AS category_id,CAST(f.division_id AS CHAR) AS division_id
FROM products p JOIN product_families f ON f.id=p.family_id
WHERE p.id IN (?) AND p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.status='active' AND f.product_kind='fixed_physical'`, [skuIds]);
  }
  const names = new Map();
  const want = (type) => [...new Set(deals.flatMap((d) => [...d.targets].filter((t) => t.startsWith(type + ':')).map((t) => t.slice(type.length + 1))))];
  for (const [type, sql] of [
    ['division', 'SELECT CAST(id AS CHAR) AS id,name FROM business_divisions WHERE id IN (?)'],
    ['category', 'SELECT CAST(id AS CHAR) AS id,name FROM product_categories WHERE id IN (?)'],
    ['family', "SELECT CAST(id AS CHAR) AS id,name FROM product_families WHERE id IN (?) AND status='active'"],
    ['tag', 'SELECT CAST(id AS CHAR) AS id,name FROM product_tags WHERE id IN (?) AND is_active=1'],
  ]) {
    const ids = want(type);
    if (!ids.length) continue;
    const [rows] = await c.query(sql, [ids]);
    for (const r of rows) names.set(`${type}:${r.id}`, r.name);
  }
  let place = null;
  if (familyId !== null) {
    const [[f]] = await c.query('SELECT CAST(id AS CHAR) AS id,CAST(category_id AS CHAR) AS category_id,CAST(division_id AS CHAR) AS division_id FROM product_families WHERE id=?', [String(familyId)]);
    if (!f) return [];
    place = f;
    if (want('tag').length) {
      const [t] = await c.query('SELECT CAST(tag_id AS CHAR) AS tag_id FROM product_tag_items WHERE family_id=?', [String(familyId)]);
      place.tagIds = t.map((x) => x.tag_id);
    }
  }
  const money = (cents) => R.formatCents(cents);
  const out = [];
  for (const d of deals) {
    const base = { id: d.id, name: d.name, kind: d.kind, membersOnly: d.membersOnly, badgeText: d.badgeText, endsAt: d.endsAt };
    if (d.kind === 'bundle') {
      const parts = d.items.map((i) => ({ i, s: skus.find((x) => x.sku_id === i.skuId) }));
      if (!parts.length || parts.some((p) => !p.s)) continue; // an option is off sale: the set cannot be bought
      if (place && !parts.some((p) => p.s.family_id === place.id)) continue;
      const regular = parts.reduce((n, p) => n + R.cents(p.s.price) * BigInt(p.i.quantity), 0n);
      if (regular <= d.setPriceCents) continue;
      out.push({ ...base, setPrice: money(d.setPriceCents), regularTotal: money(regular),
        items: parts.map((p) => ({ skuId: p.s.sku_id, familyId: p.s.family_id, familyName: p.s.family_name, slug: p.s.slug || '', label: p.s.variant_label || '',
          quantity: p.i.quantity, regularPrice: money(R.cents(p.s.price)), memberPrice: p.s.member_price === null ? null : money(R.cents(p.s.member_price)) })) });
    } else {
      if (place && !R.covers(d, { familyId: place.id, categoryId: place.category_id, divisionId: place.division_id, tagIds: place.tagIds || [] })) continue;
      // The products a ranged 搭配優惠 covers (for the cart's hint and the 優惠組合 page); the whole site needs no list.
      let familyIds = null;
      if (d.scope !== 'all') {
        const of = (type) => [...d.targets].filter((t) => t.startsWith(type + ':')).map((t) => t.slice(type.length + 1));
        const [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id FROM product_families WHERE status='active' AND product_kind='fixed_physical'
AND (id IN (?) OR category_id IN (?) OR division_id IN (?) OR id IN (SELECT family_id FROM product_tag_items WHERE tag_id IN (?))) ORDER BY id LIMIT 500`,
          [[0, ...of('family')], [0, ...of('category')], [0, ...of('division')], [0, ...of('tag')]]);
        familyIds = rows.map((r) => r.id);
      }
      out.push({ ...base, minQuantity: d.minQuantity, scope: d.scope, familyIds,
        reward: d.percentOffBps ? { type: 'percent', percentOffBps: d.percentOffBps } : d.discountCents ? { type: 'amount', amount: money(d.discountCents) } : { type: 'set_price', setPrice: money(d.setPriceCents) },
        targets: [...d.targets].map((t) => { const [type, id] = t.split(':'); return { type, id, name: names.get(t) || '' }; }).filter((t) => t.name) });
    }
  }
  return out;
}

module.exports = { activePricePromotions, offersFor, bestOffers, activeAnnouncements, activeThresholds, bestThreshold, activeBonuses, bestBonus, pointsWithBonus, APPLIED_KINDS, activeCombos, combosFor, publicCombos };
