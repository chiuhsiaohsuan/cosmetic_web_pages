'use strict';
// 行銷活動 (schema 054): admin maintenance and the affected-products preview.
// Checkout applies every kind (phases 2-5); 058 adds 搭配優惠 (mix_match) and 組合價 (bundle).
// Promotions are switched off (is_enabled = 0), never deleted. Times are stored in UTC.
const R = require('./promotion-rules');

const KINDS = ['percent_off', 'sale_price', 'threshold', 'bonus_points', 'mix_match', 'bundle'];
const MAX_BUNDLE_ITEMS = 10;
const TARGET_TYPES = ['division', 'category', 'family', 'tag']; // tag: 打折 and 搭配優惠 (059)
const MAX_TARGETS = 200, MAX_PRICES = 500, PREVIEW_ROWS = 500;
const ID = /^[1-9]\d{0,18}$/;
// Preview lists options on sale now (products listed later are covered too). General goods only: treatments (division code 'treatment') and points-mall products are never promoted.
const GENERAL_SKU = "f.status='active' AND p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.product_kind='fixed_physical'";

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }
const invalid = (message) => fail('PROMOTION_INVALID', message);

// ---------- reading ----------
const ROW = `SELECT CAST(id AS CHAR) AS id,name,kind,scope,audience,percent_off_bps,min_amount,min_quantity,discount_amount,set_price,free_shipping,bonus_points,points_multiplier,
badge_text,banner_text,side_title,side_text,is_enabled,CAST(version AS CHAR) AS version,
DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS starts_at,DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at,
DATE_FORMAT(updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at FROM promotions`;
const iso = (v) => new Date(v).toISOString();
const num = (v) => (v === null || v === undefined ? null : Number(v));

function status(p, now) {
  if (!p.enabled) return 'disabled';
  if (now < Date.parse(p.startsAt)) return 'scheduled';
  if (now >= Date.parse(p.endsAt)) return 'ended';
  return 'active';
}
function toPromotion(r, targets, prices, now, items = []) {
  const p = {
    id: r.id, name: r.name, kind: r.kind, scope: r.scope, audience: r.audience,
    percentOffBps: num(r.percent_off_bps), minAmount: num(r.min_amount), discountAmount: num(r.discount_amount),
    freeShipping: Number(r.free_shipping) === 1, bonusPoints: num(r.bonus_points), pointsMultiplier: num(r.points_multiplier),
    minQuantity: num(r.min_quantity), setPrice: num(r.set_price),
    badgeText: r.badge_text || '', bannerText: r.banner_text || '', sideTitle: r.side_title || '', sideText: r.side_text || '',
    startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), enabled: Number(r.is_enabled) === 1, version: r.version, updatedAt: iso(r.updated_at),
    targets: targets.map((t) => ({ type: t.target_type, id: String(t.target_id) })),
    prices: prices.map((x) => ({ skuId: String(x.sku_id), price: Number(x.price) })),
    // 組合價 options with their names and current prices, for the editor.
    items: items.map((x) => ({ skuId: String(x.sku_id), quantity: Number(x.quantity), familyName: x.family_name || '', label: x.variant_label || '',
      regularPrice: x.price === undefined || x.price === null ? null : Number(R.cents(x.price) / 100n), memberPrice: x.member_price === undefined || x.member_price === null ? null : Number(R.cents(x.member_price) / 100n) })),
  };
  p.status = status(p, now);
  return p;
}

async function list(c, { now = Date.now() } = {}) {
  const [rows] = await c.query(`${ROW} ORDER BY starts_at DESC,id DESC`);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [targets] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_targets WHERE promotion_id IN (?) ORDER BY target_type,target_id', [ids]);
  const [prices] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,sku_id,price FROM promotion_sku_prices WHERE promotion_id IN (?) ORDER BY sku_id', [ids]);
  const [items] = await c.query(`SELECT CAST(b.promotion_id AS CHAR) AS promotion_id,b.sku_id,b.quantity,f.name AS family_name,p.variant_label,p.price,p.member_price
FROM promotion_bundle_items b JOIN products p ON p.id=b.sku_id JOIN product_families f ON f.id=p.family_id WHERE b.promotion_id IN (?) ORDER BY b.sku_id`, [ids]);
  return rows.map((r) => toPromotion(r, targets.filter((t) => t.promotion_id === r.id), prices.filter((x) => x.promotion_id === r.id), now, items.filter((x) => x.promotion_id === r.id)));
}
async function get(c, id, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  const [[r]] = await c.query(`${ROW} WHERE id=?`, [id]);
  if (!r) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  const [targets] = await c.query('SELECT target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_targets WHERE promotion_id=? ORDER BY target_type,target_id', [id]);
  const [prices] = await c.query('SELECT sku_id,price FROM promotion_sku_prices WHERE promotion_id=? ORDER BY sku_id', [id]);
  const [items] = await c.query(`SELECT CAST(b.promotion_id AS CHAR) AS promotion_id,b.sku_id,b.quantity,f.name AS family_name,p.variant_label,p.price,p.member_price
FROM promotion_bundle_items b JOIN products p ON p.id=b.sku_id JOIN product_families f ON f.id=p.family_id WHERE b.promotion_id=? ORDER BY b.sku_id`, [id]);
  return toPromotion(r, targets, prices, now, items);
}

// ---------- input ----------
function text(v, max, label, { required = false } = {}) {
  if (v === undefined || v === null || v === '') { if (required) invalid(`請填寫${label}`); return null; }
  if (typeof v !== 'string' || v.trim().length > max || /[\u0000-\u001f\u007f<>]/.test(v)) invalid(`${label}須為 ${max} 字以內，不可包含 < >`);
  const t = v.trim();
  if (required && !t) invalid(`請填寫${label}`);
  return t || null;
}
function int(v, min, max, label) {
  if (!Number.isSafeInteger(v) || v < min || v > max) invalid(`${label}須為 ${min.toLocaleString()}～${max.toLocaleString()} 的整數`);
  return v;
}
function time(v, label) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) || Number.isNaN(Date.parse(v)))
    invalid(`${label}格式不正確`);
  return new Date(v);
}
const sqlTime = (d) => d.toISOString().replace('T', ' ').replace('Z', '');

/** Checks the shape of a promotion; existence of targets / options is checked against the database separately. */
function input(body, { update = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('資料格式不正確');
  const allowed = ['name', 'kind', 'scope', 'audience', 'percentOffBps', 'minAmount', 'discountAmount', 'freeShipping', 'bonusPoints', 'pointsMultiplier',
    'badgeText', 'bannerText', 'sideTitle', 'sideText', 'startsAt', 'endsAt', 'enabled', 'targets', 'prices', 'minQuantity', 'setPrice', 'items', ...(update ? ['expectedVersion'] : [])];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) invalid(`不支援的欄位：${k}`);
  if (update && (typeof body.expectedVersion !== 'string' || !ID.test(body.expectedVersion))) invalid('缺少版本資訊，請重新整理後再試');
  if (!KINDS.includes(body.kind)) invalid('請選擇活動類型');
  const startsAt = time(body.startsAt, '開始時間'), endsAt = time(body.endsAt, '結束時間');
  if (endsAt <= startsAt) invalid('結束時間須晚於開始時間');
  if (typeof body.enabled !== 'boolean') invalid('啟用狀態格式不正確');
  const p = {
    name: text(body.name, 60, '活動名稱', { required: true }), kind: body.kind, scope: 'all', audience: 'all',
    percentOffBps: null, minAmount: null, discountAmount: null, freeShipping: false, bonusPoints: null, pointsMultiplier: null, minQuantity: null, setPrice: null,
    badgeText: text(body.badgeText, 20, '商品標籤'), bannerText: text(body.bannerText, 80, '公告列文字'),
    sideTitle: text(body.sideTitle, 30, '提示卡標題'), sideText: text(body.sideText, 60, '提示卡內容'),
    startsAt, endsAt, enabled: body.enabled, targets: [], prices: [], items: [],
  };
  // 會員限定 or everyone (guest buyers too). Bonus points only ever reach members (guests earn no points).
  if (p.kind === 'bonus_points') p.audience = 'members';
  else if (!['all', 'members'].includes(body.audience)) invalid('請選擇適用對象（所有人或僅限會員）');
  else p.audience = body.audience;
  if (p.kind === 'percent_off' || p.kind === 'mix_match') {
    if (p.kind === 'percent_off') p.percentOffBps = int(body.percentOffBps, 100, 9500, '折扣（萬分比）');
    else {
      // 搭配優惠: buy minQuantity items of the range; per set, exactly one of: % off, NT$ off, or a set price.
      p.minQuantity = int(body.minQuantity, 2, 20, '件數');
      const given = ['percentOffBps', 'discountAmount', 'setPrice'].filter((k) => body[k] !== null && body[k] !== undefined);
      if (given.length !== 1) invalid('請設定折扣、折抵金額或組合價（擇一）');
      if (given[0] === 'percentOffBps') p.percentOffBps = int(body.percentOffBps, 100, 9500, '折扣（萬分比）');
      else if (given[0] === 'discountAmount') p.discountAmount = int(body.discountAmount, 1, 1000000, '每組折抵金額');
      else p.setPrice = int(body.setPrice, 1, 10000000, '每組價格');
    }
    if (!['all', 'targets'].includes(body.scope)) invalid('請選擇適用範圍');
    p.scope = body.scope;
    if (p.scope === 'targets') {
      if (!Array.isArray(body.targets) || !body.targets.length || body.targets.length > MAX_TARGETS) invalid(`請選擇 1～${MAX_TARGETS} 個適用的事業部、分類或商品`);
      const seen = new Set();
      for (const t of body.targets) {
        if (!t || !TARGET_TYPES.includes(t.type) || typeof t.id !== 'string' || !ID.test(t.id)) invalid('適用範圍格式不正確');
        if (t.type === 'tag' && !['mix_match', 'percent_off'].includes(p.kind)) invalid('商品標籤範圍只適用於打折與搭配優惠');
        const key = t.type + ':' + t.id;
        if (!seen.has(key)) { seen.add(key); p.targets.push({ type: t.type, id: t.id }); }
      }
    }
  } else if (p.kind === 'sale_price') {
    if (!Array.isArray(body.prices) || !body.prices.length || body.prices.length > MAX_PRICES) invalid(`請設定 1～${MAX_PRICES} 個規格的特價`);
    const seen = new Set();
    for (const x of body.prices) {
      if (!x || typeof x.skuId !== 'string' || !ID.test(x.skuId)) invalid('特價規格格式不正確');
      if (seen.has(x.skuId)) invalid('同一規格只能設定一個特價');
      seen.add(x.skuId);
      p.prices.push({ skuId: x.skuId, price: int(x.price, 1, 1000000, '特價') });
    }
  } else if (p.kind === 'bundle') {
    // 組合價: a fixed set of options (each with a quantity) for one price.
    p.setPrice = int(body.setPrice, 1, 10000000, '組合價');
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_BUNDLE_ITEMS) invalid(`請加入 1～${MAX_BUNDLE_ITEMS} 個組合內容`);
    const seen = new Set();
    for (const x of body.items) {
      if (!x || typeof x.skuId !== 'string' || !ID.test(x.skuId)) invalid('組合內容格式不正確');
      if (seen.has(x.skuId)) invalid('同一規格在組合中只能出現一次（請調整數量）');
      seen.add(x.skuId);
      p.items.push({ skuId: x.skuId, quantity: int(x.quantity, 1, 20, '組合數量') });
    }
    if (p.items.length === 1 && p.items[0].quantity === 1) invalid('組合至少要有 2 件商品');
  } else if (p.kind === 'threshold') {
    p.minAmount = int(body.minAmount, 1, 10000000, '滿額門檻');
    if (typeof body.freeShipping !== 'boolean') invalid('免運設定格式不正確');
    p.freeShipping = body.freeShipping;
    if (body.discountAmount !== null && body.discountAmount !== undefined) p.discountAmount = int(body.discountAmount, 1, 1000000, '折抵金額');
    if (!p.discountAmount && !p.freeShipping) invalid('滿額優惠請設定折抵金額或免運');
    if (p.discountAmount && p.discountAmount >= p.minAmount) invalid('折抵金額須小於滿額門檻');
  } else {
    p.minAmount = int(body.minAmount ?? 0, 0, 10000000, '滿額門檻');
    const bonus = body.bonusPoints ?? null, times = body.pointsMultiplier ?? null;
    if ((bonus === null) === (times === null)) invalid('請設定加贈點數或點數倍數（擇一）');
    if (bonus !== null) p.bonusPoints = int(bonus, 1, 100000, '加贈點數');
    else p.pointsMultiplier = int(times, 2, 10, '點數倍數');
  }
  return p;
}

/** Targets and sale-price options must exist and be general goods (never treatments or points-mall products). */
async function checkReferences(c, p) {
  const byType = (type) => p.targets.filter((t) => t.type === type).map((t) => t.id);
  const expect = async (ids, sql, message) => {
    if (!ids.length) return;
    const [rows] = await c.query(sql, [ids]);
    if (rows.length !== new Set(ids).size) invalid(message);
  };
  await expect(byType('division'), "SELECT id FROM business_divisions WHERE id IN (?) AND code<>'treatment'", '有適用的事業部不存在或不能參加活動');
  await expect(byType('category'), "SELECT c.id FROM product_categories c JOIN business_divisions d ON d.id=c.division_id WHERE c.id IN (?) AND d.code<>'treatment'", '有適用的分類不存在或不能參加活動');
  await expect(byType('tag'), 'SELECT id FROM product_tags WHERE id IN (?)', '有適用的商品標籤不存在，請重新整理後再試');
  await expect(byType('family'), "SELECT id FROM product_families WHERE id IN (?) AND product_kind='fixed_physical'", '有適用的商品不存在或不能參加活動（療程不適用）');
  if (p.prices.length) {
    const ids = p.prices.map((x) => x.skuId);
    const [rows] = await c.query(`SELECT CAST(p.id AS CHAR) AS id,p.price FROM products p JOIN product_families f ON f.id=p.family_id
WHERE p.id IN (?) AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.product_kind='fixed_physical'`, [ids]);
    if (rows.length !== ids.length) invalid('有特價規格不存在或不能參加活動（療程與點數商城商品不適用）');
    for (const x of p.prices) {
      const regular = R.cents(rows.find((r) => r.id === x.skuId).price);
      if (BigInt(x.price) * 100n >= regular) invalid(`特價須低於原價（規格 #${x.skuId}）`);
    }
  }
  if (p.items.length) {
    const ids = p.items.map((x) => x.skuId);
    const [rows] = await c.query(`SELECT CAST(p.id AS CHAR) AS id,p.price FROM products p JOIN product_families f ON f.id=p.family_id
WHERE p.id IN (?) AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.product_kind='fixed_physical'`, [ids]);
    if (rows.length !== ids.length) invalid('有組合商品不存在或不能參加活動（療程與點數商城商品不適用）');
    const regular = p.items.reduce((n, x) => n + R.cents(rows.find((r) => r.id === x.skuId).price) * BigInt(x.quantity), 0n);
    if (BigInt(p.setPrice) * 100n >= regular) invalid(`組合價須低於組合內容的原價合計（NT$ ${R.formatCents(regular).replace(/\.00$/, '')}）`);
  }
}

// ---------- writing ----------
async function transaction(pool, work) {
  if (typeof pool.getConnection !== 'function') return work(pool);
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const result = await work(c);
    await c.commit();
    return result;
  } catch (e) {
    try { await c.rollback(); } catch { /* keep the original error */ }
    throw e;
  } finally { c.release(); }
}
const columns = (p) => [p.name, p.kind, p.scope, p.audience, p.percentOffBps, p.minAmount, p.minQuantity, p.discountAmount, p.setPrice, p.freeShipping ? 1 : 0, p.bonusPoints, p.pointsMultiplier,
  p.badgeText, p.bannerText, p.sideTitle, p.sideText, sqlTime(p.startsAt), sqlTime(p.endsAt), p.enabled ? 1 : 0];
async function writeLists(c, id, p) {
  await c.query('DELETE FROM promotion_targets WHERE promotion_id=?', [id]);
  await c.query('DELETE FROM promotion_sku_prices WHERE promotion_id=?', [id]);
  // Only a 組合價 has items (the kind never changes after creation).
  if (p.kind === 'bundle') await c.query('DELETE FROM promotion_bundle_items WHERE promotion_id=?', [id]);
  if (p.items.length) await c.query('INSERT INTO promotion_bundle_items(promotion_id,sku_id,quantity) VALUES ?', [p.items.map((x) => [id, Number(x.skuId), x.quantity])]);
  if (p.targets.length) await c.query('INSERT INTO promotion_targets(promotion_id,target_type,target_id) VALUES ?', [p.targets.map((t) => [id, t.type, t.id])]);
  if (p.prices.length) await c.query('INSERT INTO promotion_sku_prices(promotion_id,sku_id,price) VALUES ?', [p.prices.map((x) => [id, Number(x.skuId), x.price])]);
}

async function create(pool, body, { now = Date.now() } = {}) {
  const p = input(body);
  const id = await transaction(pool, async (c) => {
    await checkReferences(c, p);
    const [r] = await c.query(`INSERT INTO promotions(name,kind,scope,audience,percent_off_bps,min_amount,min_quantity,discount_amount,set_price,free_shipping,bonus_points,points_multiplier,
badge_text,banner_text,side_title,side_text,starts_at,ends_at,is_enabled,version,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, columns(p));
    const newId = String(r.insertId);
    await writeLists(c, newId, p);
    return newId;
  });
  return get(pool, id, { now });
}

async function update(pool, id, body, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  const p = input(body, { update: true });
  await transaction(pool, async (c) => {
    const [[row]] = await c.query('SELECT kind,CAST(version AS CHAR) AS version FROM promotions WHERE id=? FOR UPDATE', [id]);
    if (!row) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
    if (row.version !== body.expectedVersion) fail('PROMOTION_VERSION_CONFLICT', '活動已被修改，請重新整理後再試', 409);
    // Orders will name the promotion they used: changing what kind of promotion it is would rewrite that history.
    if (row.kind !== p.kind) invalid('活動類型建立後不能變更，請另建新活動');
    await checkReferences(c, p);
    await c.query(`UPDATE promotions SET name=?,kind=?,scope=?,audience=?,percent_off_bps=?,min_amount=?,min_quantity=?,discount_amount=?,set_price=?,free_shipping=?,bonus_points=?,points_multiplier=?,
badge_text=?,banner_text=?,side_title=?,side_text=?,starts_at=?,ends_at=?,is_enabled=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [...columns(p), id]);
    await writeLists(c, id, p);
  });
  return get(pool, id, { now });
}

/** 啟用 / 停用 without opening the editor. */
async function setEnabled(pool, id, body, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  if (!body || typeof body.enabled !== 'boolean' || typeof body.expectedVersion !== 'string' || !ID.test(body.expectedVersion)) invalid('資料格式不正確');
  const [r] = await pool.query('UPDATE promotions SET is_enabled=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?',
    [body.enabled ? 1 : 0, id, body.expectedVersion]);
  if (r.affectedRows !== 1) {
    const [[exists]] = await pool.query('SELECT 1 AS ok FROM promotions WHERE id=?', [id]);
    if (!exists) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
    fail('PROMOTION_VERSION_CONFLICT', '活動已被修改，請重新整理後再試', 409);
  }
  return get(pool, id, { now });
}

// ---------- preview ----------
/**
 * Products a price promotion (打折 / 特價) would change, with regular, member and promotion prices, plus other enabled
 * price promotions whose time overlaps (the buyer gets the lowest price, so the admin should know about them).
 */
async function preview(c, body) {
  const { id: self = null, ...rest } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const p = input({ ...rest, name: rest.name || '預覽', enabled: true });
  if (!['percent_off', 'sale_price'].includes(p.kind)) return { rows: [], total: 0, overlaps: [] };
  await checkReferences(c, p);
  let where = GENERAL_SKU, args = [];
  if (p.kind === 'sale_price') { where += ' AND p.id IN (?)'; args.push(p.prices.map((x) => x.skuId)); }
  else if (p.scope === 'targets') {
    const parts = [];
    for (const [type, column] of [['division', 'f.division_id'], ['category', 'f.category_id'], ['family', 'f.id']]) {
      const ids = p.targets.filter((t) => t.type === type).map((t) => t.id);
      if (ids.length) { parts.push(`${column} IN (?)`); args.push(ids); }
    }
    const tagIds = p.targets.filter((t) => t.type === 'tag').map((t) => t.id);
    if (tagIds.length) { parts.push('f.id IN (SELECT family_id FROM product_tag_items WHERE tag_id IN (?))'); args.push(tagIds); }
    where += ` AND (${parts.join(' OR ')})`;
  } else where += " AND NOT EXISTS (SELECT 1 FROM business_divisions d WHERE d.id=f.division_id AND d.code='treatment')";
  const [[{ total }]] = await c.query(`SELECT COUNT(*) AS total FROM products p JOIN product_families f ON f.id=p.family_id WHERE ${where}`, args);
  const [rows] = await c.query(`SELECT CAST(f.id AS CHAR) AS family_id,f.name AS family_name,CAST(p.id AS CHAR) AS sku_id,p.product_code,p.variant_label,p.price,p.member_price
FROM products p JOIN product_families f ON f.id=p.family_id WHERE ${where} ORDER BY f.name,p.sort_order,p.id LIMIT ${PREVIEW_ROWS}`, args);
  const [overlaps] = await c.query(`SELECT CAST(id AS CHAR) AS id,name FROM promotions WHERE is_enabled=1 AND kind IN ('percent_off','sale_price')
AND starts_at<? AND ends_at>? ORDER BY starts_at,id`, [sqlTime(p.endsAt), sqlTime(p.startsAt)]);
  return {
    total: Number(total),
    rows: rows.map((r) => {
      const regular = R.cents(r.price);
      const promo = p.kind === 'percent_off' ? R.percentPriceCents(regular, p.percentOffBps) : BigInt(p.prices.find((x) => x.skuId === r.sku_id).price) * 100n;
      return { familyId: r.family_id, familyName: r.family_name, skuId: r.sku_id, code: r.product_code || '', label: r.variant_label || '',
        regularPrice: R.formatCents(regular), memberPrice: r.member_price === null ? null : R.formatCents(R.cents(r.member_price)), promotionPrice: R.formatCents(promo) };
    }),
    overlaps: overlaps.filter((o) => o.id !== self),
  };
}

module.exports = { list, get, create, update, setEnabled, preview, input, status, KINDS };
