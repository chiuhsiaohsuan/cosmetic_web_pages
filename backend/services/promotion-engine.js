'use strict';
// 行銷活動 phase 2: which price promotions (打折 / 特價) apply to a product option right now, and at what price.
// The public catalog attaches the result to every option; the cart, the quote and the order read it from there,
// so the storefront, the cart and the order always show the same price.
const R = require('./promotion-rules');
// 會員等級 (084): 滿額優惠 / 滿額贈 / 加價購 may be for 藍鑽以上 (audience 'blue') or 紅鑽 ('red'). viewer: false (guest),
// true or 'white' (member), 'blue' / 'red' (that tier). 'red' sees every offer: the public lists use it and label each.
const TIER_RANK = { white: 0, blue: 1, red: 2 };
function sees(audience, viewer) {
  if (audience === 'all') return true;
  if (!viewer) return false;
  if (audience === 'members') return true;
  return (TIER_RANK[viewer === true ? 'white' : viewer] ?? 0) >= (TIER_RANK[audience] ?? 3);
}
const tierOf = (audience) => (audience === 'blue' || audience === 'red' ? audience : null);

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
const APPLIED_KINDS = ['percent_off', 'sale_price', 'threshold', 'bonus_points', 'mix_match', 'bundle', 'gift', 'addon'];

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
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, membersOnly: r.audience !== 'all', tier: tierOf(r.audience),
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
  return rows.filter((r) => sees(r.audience, isMember)).map((r) => ({
    id: r.id, name: r.name, membersOnly: r.audience !== 'all', tier: tierOf(r.audience),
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

// ---------- 活動專區 (storefront page of running promotions) ----------
/**
 * The 打折, 特價, 滿額優惠 and 點數贈點 running now, for the 活動專區 page (no login). 點數贈點 are always members only.
 * 打折 carry their range by name; 特價 the products on sale at a special price (general goods only: treatments and the
 * points mall are never promoted), and are left out when none is. Before 054: none. (搭配優惠 come from publicCombos.)
 */
async function publicEvents(c, now = new Date()) {
  const [prices, others] = await Promise.all([publicPriceEvents(c, now), publicOtherEvents(c, now)]);
  return [...prices, ...others];
}
const EVENT_SALE_FAMILIES = 8;
async function publicPriceEvents(c, now) {
  const promos = await activePricePromotions(c, now);
  if (!promos.length) return [];
  const names = new Map();
  const want = (type) => [...new Set(promos.flatMap((p) => [...p.targets].filter((t) => t.startsWith(type + ':')).map((t) => t.slice(type.length + 1))))];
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
  const skuIds = [...new Set(promos.flatMap((p) => [...p.prices.keys()]))];
  let skus = [];
  if (skuIds.length) {
    [skus] = await c.query(`SELECT CAST(p.id AS CHAR) AS sku_id,CAST(f.id AS CHAR) AS family_id,f.name,p.price FROM products p JOIN product_families f ON f.id=p.family_id
WHERE p.id IN (?) AND f.status='active' AND p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.product_kind='fixed_physical' ORDER BY f.id,p.id`, [skuIds]);
  }
  const out = [];
  for (const p of promos) {
    const base = { id: p.id, name: p.name, kind: p.kind, membersOnly: p.membersOnly, sideTitle: '', sideText: '', endsAt: p.endsAt };
    if (p.kind === 'percent_off') {
      const targets = [...p.targets].map((t) => { const [type, id] = t.split(':'); return { type, id, name: names.get(t) || '' }; }).filter((t) => t.name);
      out.push({ ...base, percent: { percentOffBps: p.percentOffBps, scope: p.scope, targets } });
    } else {
      const families = [];
      for (const s of skus) {
        const cents = p.prices.get(s.sku_id);
        if (cents === undefined || cents >= R.cents(s.price) || families.some((f) => f.id === s.family_id)) continue;
        families.push({ id: s.family_id, name: s.name });
      }
      if (families.length) out.push({ ...base, sale: { count: families.length, families: families.slice(0, EVENT_SALE_FAMILIES) } });
    }
  }
  return out;
}
async function publicOtherEvents(c, now) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,kind,audience,min_amount,discount_amount,free_shipping,bonus_points,points_multiplier,side_title,side_text,
DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at FROM promotions
WHERE is_enabled=1 AND kind IN ('threshold','bonus_points') AND starts_at<=? AND ends_at>? ORDER BY ends_at,id LIMIT 50`, [at, at]);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
  const n = (v) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, membersOnly: r.kind === 'bonus_points' || r.audience !== 'all', tier: tierOf(r.audience),
    sideTitle: r.side_title || '', sideText: r.side_text || '', endsAt: new Date(r.ends_at).toISOString(),
    ...(r.kind === 'threshold'
      ? { threshold: { minAmount: n(r.min_amount) ?? 0, discountAmount: n(r.discount_amount) ?? 0, freeShipping: Number(r.free_shipping) === 1 } }
      : { bonus: { minAmount: n(r.min_amount) ?? 0, bonusPoints: n(r.bonus_points), pointsMultiplier: n(r.points_multiplier) } }),
  }));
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
  // 分區搭配 (065). Before 065 no 搭配優惠 is zoned: each works on its whole range, as before.
  let zones = [], zoneTargets = [];
  const mixIds = rows.filter((r) => r.kind === 'mix_match').map((r) => r.id);
  if (mixIds.length) {
    try {
      [zones] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,zone,quantity FROM promotion_zones WHERE promotion_id IN (?) ORDER BY promotion_id,zone', [mixIds]);
      if (zones.length) [zoneTargets] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,zone,target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_zone_targets WHERE promotion_id IN (?)', [mixIds]);
    } catch (e) {
      if (!notYet(e)) throw e;
    }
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
    zones: zones.filter((z) => z.promotion_id === r.id).map((z) => ({ zone: Number(z.zone), quantity: Number(z.quantity),
      targets: new Set(zoneTargets.filter((t) => t.promotion_id === r.id && Number(t.zone) === Number(z.zone)).map((t) => `${t.target_type}:${t.target_id}`)) })),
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
CAST(f.category_id AS CHAR) AS category_id,CAST(f.division_id AS CHAR) AS division_id,
CAST(CASE WHEN img.status='attached' THEN img.id WHEN main.status='attached' THEN main.id END AS CHAR) AS asset_id
FROM products p JOIN product_families f ON f.id=p.family_id
LEFT JOIN product_media_assets img ON img.id=p.variant_asset_id LEFT JOIN product_media_assets main ON main.id=f.main_asset_id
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
          imageUrl: p.s.asset_id ? '/api/v2/catalog/assets/' + p.s.asset_id : null, quantity: p.i.quantity, regularPrice: money(R.cents(p.s.price)), memberPrice: p.s.member_price === null ? null : money(R.cents(p.s.member_price)) })) });
    } else {
      if (place && !R.covers(d, { familyId: place.id, categoryId: place.category_id, divisionId: place.division_id, tagIds: place.tagIds || [] })) continue;
      // The products a ranged 搭配優惠 covers (for the cart's hint and the 優惠組合 page); the whole site needs no list.
      const familiesOf = async (targets) => {
        const of = (type) => [...targets].filter((t) => t.startsWith(type + ':')).map((t) => t.slice(type.length + 1));
        const [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id FROM product_families WHERE status='active' AND product_kind='fixed_physical'
AND (id IN (?) OR category_id IN (?) OR division_id IN (?) OR id IN (SELECT family_id FROM product_tag_items WHERE tag_id IN (?))) ORDER BY id LIMIT 500`,
          [[0, ...of('family')], [0, ...of('category')], [0, ...of('division')], [0, ...of('tag')]]);
        return rows.map((r) => r.id);
      };
      const named = (targets) => [...targets].map((t) => { const [type, id] = t.split(':'); return { type, id, name: names.get(t) || '' }; }).filter((t) => t.name);
      const familyIds = d.scope === 'all' ? null : await familiesOf(d.targets);
      // 分區搭配 (065): each 區 with its quantity, range and products, in 區 order (A, B, C).
      const zones = [];
      for (const z of d.zones || []) zones.push({ quantity: z.quantity, targets: named(z.targets), familyIds: await familiesOf(z.targets) });
      out.push({ ...base, minQuantity: d.minQuantity, scope: d.scope, familyIds, zones,
        reward: d.percentOffBps ? { type: 'percent', percentOffBps: d.percentOffBps } : d.discountCents ? { type: 'amount', amount: money(d.discountCents) } : { type: 'set_price', setPrice: money(d.setPriceCents) },
        targets: named(d.targets) });
    }
  }
  return out;
}

// ---------- 滿額贈 / 加價購 (075) ----------
// 滿額贈 (gift): goods reaching min_amount get gift_quantity of a gift named in the promotion (a sample or a small item
// packed by hand: it is not a product option and never touches products.stock). gift_stock, when set, is how many gifts
// are left; each order takes its quantity and a cancelled order gives it back. One gift per order: the highest threshold
// reached that still has stock (lower id on a tie), like 滿額優惠.
// 加價購 (addon): with goods (the add-on option itself not counted) reaching min_amount, up to addon_limit pieces of
// addon_sku_id cost addon_price each. The saving is a line discount like 優惠組合 (spread into the line's paid amount), so a
// refund returns what the line really cost. A line already priced by 打折 / 特價 or used by a 優惠組合 does not get it.
// Before 075 the columns do not exist: no gifts and no add-ons.
async function activeGifts(c, isMember, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,audience,min_amount,gift_name,gift_quantity,gift_stock FROM promotions
WHERE is_enabled=1 AND kind='gift' AND starts_at<=? AND ends_at>? ORDER BY id`, [at, at]);
  } catch (e) {
    if (notYet(e)) return [];
    throw e;
  }
  return rows.filter((r) => sees(r.audience, isMember)).map((r) => ({
    id: r.id, name: r.name, membersOnly: r.audience !== 'all', tier: tierOf(r.audience), minCents: BigInt(Number(r.min_amount)) * 100n,
    giftName: r.gift_name, quantity: Number(r.gift_quantity), stock: r.gift_stock === null ? null : Number(r.gift_stock),
  }));
}
/** The one gift an order gets (or null): the highest threshold the goods reach that still has stock. */
function bestGift(gifts, goodsCents) {
  let best = null;
  for (const g of gifts) {
    if (goodsCents < g.minCents || (g.stock !== null && g.stock < g.quantity)) continue;
    if (!best || g.minCents > best.minCents) best = g;
  }
  return best ? { promotionId: best.id, name: best.name, giftName: best.giftName, quantity: best.quantity, minAmount: R.formatCents(best.minCents) } : null;
}
async function activeAddons(c, isMember, now = new Date()) {
  const at = now.toISOString().replace('T', ' ').replace('Z', '');
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(id AS CHAR) AS id,name,audience,min_amount,CAST(addon_sku_id AS CHAR) AS sku_id,addon_price,addon_limit FROM promotions
WHERE is_enabled=1 AND kind='addon' AND starts_at<=? AND ends_at>? ORDER BY id`, [at, at]);
  } catch (e) {
    if (notYet(e)) return [];
    throw e;
  }
  return rows.filter((r) => sees(r.audience, isMember)).map((r) => ({
    id: r.id, name: r.name, membersOnly: r.audience !== 'all', tier: tierOf(r.audience), minCents: BigInt(Number(r.min_amount)) * 100n,
    skuId: r.sku_id, priceCents: BigInt(Number(r.addon_price)) * 100n, limit: Number(r.addon_limit),
  }));
}
/**
 * 加價購 for cart lines ({ skuId, quantity, unitPrice, promotion, status, subtotal }). goodsCents is the order's goods
 * (after 優惠組合); usedCents what 優惠組合 already took off each line. Each add-on line gets the best running offer.
 * Returns { applied: [{ promotionId, name, kind: 'addon', sets, discount }], lineCents: bigint[] }.
 */
function addonsFor(addons, lines, goodsCents, usedCents) {
  const lineCents = lines.map(() => 0n), applied = [];
  if (!addons.length) return { applied, lineCents };
  lines.forEach((l, i) => {
    if (l.status !== 'available' || !l.subtotal || !l.unitPrice || l.promotion || (usedCents[i] || 0n) > 0n) return;
    const unit = R.cents(l.unitPrice), lineTotal = R.cents(l.subtotal);
    let best = null, bestCents = 0n;
    for (const a of addons) {
      if (a.skuId !== String(l.skuId) || goodsCents - lineTotal < a.minCents || a.priceCents >= unit) continue;
      const pieces = BigInt(Math.min(l.quantity, a.limit)), off = (unit - a.priceCents) * pieces;
      if (off > bestCents) { best = { a, pieces }; bestCents = off; }
    }
    if (!best) return;
    lineCents[i] = bestCents;
    applied.push({ promotionId: best.a.id, name: best.a.name, kind: 'addon', sets: Number(best.pieces), discount: R.formatCents(bestCents) });
  });
  return { applied, lineCents };
}
/** 滿額贈 / 加價購 running now for the cart page (no login): what to reach, and the add-on options with their prices. */
async function publicCartOffers(c, now = new Date()) {
  const [gifts, addons] = await Promise.all([activeGifts(c, 'red', now), activeAddons(c, 'red', now)]);
  const ids = [...new Set(addons.map((a) => a.skuId))];
  let skus = [];
  if (ids.length) {
    [skus] = await c.query(`SELECT CAST(p.id AS CHAR) AS sku_id,CAST(f.id AS CHAR) AS family_id,f.name AS family_name,p.variant_label,p.price,p.stock,
CAST(CASE WHEN img.status='attached' THEN img.id WHEN main.status='attached' THEN main.id END AS CHAR) AS asset_id
FROM products p JOIN product_families f ON f.id=p.family_id
LEFT JOIN product_media_assets img ON img.id=p.variant_asset_id LEFT JOIN product_media_assets main ON main.id=f.main_asset_id
WHERE p.id IN (?) AND p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.status='active' AND f.product_kind='fixed_physical'`, [ids]);
  }
  return {
    gifts: gifts.filter((g) => g.stock === null || g.stock >= g.quantity)
      .map((g) => ({ id: g.id, name: g.name, membersOnly: g.membersOnly, tier: g.tier, minAmount: R.formatCents(g.minCents), giftName: g.giftName, quantity: g.quantity })),
    addons: addons.map((a) => ({ a, s: skus.find((x) => x.sku_id === a.skuId) })).filter(({ a, s }) => s && Number(s.stock) > 0 && a.priceCents < R.cents(s.price))
      .map(({ a, s }) => ({ id: a.id, name: a.name, membersOnly: a.membersOnly, tier: a.tier, minAmount: R.formatCents(a.minCents), addonPrice: R.formatCents(a.priceCents), limit: a.limit,
        sku: { skuId: s.sku_id, familyId: s.family_id, familyName: s.family_name, label: s.variant_label || '', regularPrice: R.formatCents(R.cents(s.price)),
          imageUrl: s.asset_id ? '/api/v2/catalog/assets/' + s.asset_id : null } })),
  };
}

/**
 * Storefront lists kept in memory for COMBO_TTL_MS (one API process: pm2 fork, 1 instance): publicCombos (per product)
 * and publicEvents (活動專區, 選購指南). Saving a promotion in 後台 clears them at once; a product listed or taken off
 * sale shows within the TTL. Checkout never reads these: combosFor and the quote always read the database. An entry
 * never outlives the earliest end of what it lists.
 */
const COMBO_TTL_MS = 30_000, COMBO_CACHE_MAX = 300;
const storefrontCache = new Map(); // 'combos:'+familyId | 'events' -> { until, promise }
let cacheGeneration = 0;
function cached(key, read) {
  const at = Date.now();
  const hit = storefrontCache.get(key);
  if (hit && hit.until > at) return hit.promise;
  if (storefrontCache.size >= COMBO_CACHE_MAX) storefrontCache.clear();
  const generation = cacheGeneration;
  const entry = { until: at + COMBO_TTL_MS, promise: null };
  entry.promise = read().then((items) => {
    const ends = items.map((x) => Date.parse(x.endsAt)).filter(Number.isFinite);
    if (ends.length) entry.until = Math.min(entry.until, ...ends);
    if (generation !== cacheGeneration && storefrontCache.get(key) === entry) storefrontCache.delete(key); // saved while reading
    return items;
  }, (e) => { if (storefrontCache.get(key) === entry) storefrontCache.delete(key); throw e; });
  storefrontCache.set(key, entry);
  return entry.promise;
}
function cachedPublicCombos(c, { familyId = null } = {}) {
  return cached('combos:' + (familyId === null ? '' : String(familyId)), () => publicCombos(c, { familyId }));
}
function cachedPublicEvents(c) { return cached('events', () => publicEvents(c)); }
function cachedCartOffers(c) { return cached('cart-offers', async () => { const o = await publicCartOffers(c); return Object.assign([], { offers: o }); }).then((x) => x.offers); }
/** Called after any promotion is saved, switched or deleted. */
function clearComboCache() { cacheGeneration += 1; storefrontCache.clear(); }

module.exports = { sees, tierOf, activePricePromotions, offersFor, bestOffers, activeAnnouncements, activeThresholds, bestThreshold, activeBonuses, bestBonus, pointsWithBonus, APPLIED_KINDS, activeCombos, combosFor, publicCombos,
  cachedPublicCombos, cachedPublicEvents, clearComboCache, activeGifts, bestGift, activeAddons, addonsFor, publicCartOffers, cachedCartOffers, COMBO_TTL_MS, publicEvents };
