'use strict';
// 行銷活動 (schema 054): admin maintenance and the affected-products preview.
// Checkout applies every kind (phases 2-5); 058 adds 搭配優惠 (mix_match) and 組合價 (bundle).
// Promotions are switched off (is_enabled = 0); a switched-off one may be deleted from 後台 (064: deleted_at, the row is
// kept for orders). Times are stored in UTC. 065 lets a 搭配優惠 be split into 2-3 區 (分區搭配, e.g. A 區 1 件 + B 區 1 件).
const R = require('./promotion-rules');
const T = require('./campaign-tags');

const KINDS = ['percent_off', 'sale_price', 'threshold', 'bonus_points', 'mix_match', 'bundle', 'gift', 'addon']; // gift / addon: 075
const MAX_BUNDLE_ITEMS = 10;
const TARGET_TYPES = ['division', 'category', 'family', 'tag']; // tag: 打折 and 搭配優惠 (059)
const MAX_TARGETS = 200, MAX_PRICES = 500, PREVIEW_ROWS = 500, MAX_ZONES = 3;
const ID = /^[1-9]\d{0,18}$/;
// Preview lists options on sale now (products listed later are covered too). General goods only: treatments (division code 'treatment') and points-mall products are never promoted.
const GENERAL_SKU = "f.status='active' AND p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.product_kind='fixed_physical'";

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }
const invalid = (message) => fail('PROMOTION_INVALID', message);

// ---------- reading ----------
const ROW = `SELECT CAST(id AS CHAR) AS id,name,kind,scope,audience,percent_off_bps,min_amount,min_quantity,discount_amount,set_price,free_shipping,bonus_points,points_multiplier,
badge_text,banner_text,side_title,side_text,is_enabled,CAST(version AS CHAR) AS version,
DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS starts_at,DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at,
DATE_FORMAT(updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updated_at`;
// 064 adds campaign_tag and deleted_at; deleted promotions are not listed or edited in 後台.
const rowSql = (tagged, extras = false) => {
  const cols = extras ? `${ROW},gift_name,gift_quantity,gift_stock,CAST(addon_sku_id AS CHAR) AS addon_sku_id,addon_price,addon_limit` : ROW;
  return tagged ? `${cols},campaign_tag FROM promotions WHERE deleted_at IS NULL` : `${cols} FROM promotions WHERE 1=1`;
};
// 滿額贈 / 加價購 (075): their columns exist once 075 is applied.
let extrasReady = false;
async function has075(c) {
  if (extrasReady) return true;
  try {
    await c.query('SELECT gift_name FROM promotions LIMIT 0');
    extrasReady = true;
    return true;
  } catch (e) {
    if (e.code === 'ER_BAD_FIELD_ERROR') return false;
    throw e;
  }
}
const schema075 = () => Object.assign(Error('資料庫尚未套用 075（滿額贈與加價購）'), { code: 'PROMOTION_SCHEMA_MISSING', status: 503 });
const iso = (v) => new Date(v).toISOString();
const num = (v) => (v === null || v === undefined ? null : Number(v));

function status(p, now) {
  if (!p.enabled) return 'disabled';
  if (now < Date.parse(p.startsAt)) return 'scheduled';
  if (now >= Date.parse(p.endsAt)) return 'ended';
  return 'active';
}
function toPromotion(r, targets, prices, now, items = [], zones = []) {
  const p = {
    id: r.id, name: r.name, campaignTag: r.campaign_tag || '', kind: r.kind, scope: r.scope, audience: r.audience,
    percentOffBps: num(r.percent_off_bps), minAmount: num(r.min_amount), discountAmount: num(r.discount_amount),
    freeShipping: Number(r.free_shipping) === 1, bonusPoints: num(r.bonus_points), pointsMultiplier: num(r.points_multiplier),
    minQuantity: num(r.min_quantity), setPrice: num(r.set_price),
    giftName: r.gift_name || '', giftQuantity: num(r.gift_quantity), giftStock: num(r.gift_stock),
    addonSkuId: r.addon_sku_id || null, addonPrice: num(r.addon_price), addonLimit: num(r.addon_limit), addonSku: r.addonSku || null,
    badgeText: r.badge_text || '', bannerText: r.banner_text || '', sideTitle: r.side_title || '', sideText: r.side_text || '',
    startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), enabled: Number(r.is_enabled) === 1, version: r.version, updatedAt: iso(r.updated_at),
    targets: targets.map((t) => ({ type: t.target_type, id: String(t.target_id) })),
    // 分區搭配 (065): each 區's quantity and range, in 區 order; empty = not zoned.
    zones: zones.map((z) => ({ quantity: Number(z.quantity), targets: z.targets.map((t) => ({ type: t.target_type, id: String(t.target_id) })) })),
    prices: prices.map((x) => ({ skuId: String(x.sku_id), price: Number(x.price) })),
    // 組合價 options with their names and current prices, for the editor.
    items: items.map((x) => ({ skuId: String(x.sku_id), quantity: Number(x.quantity), familyName: x.family_name || '', label: x.variant_label || '',
      regularPrice: x.price === undefined || x.price === null ? null : Number(R.cents(x.price) / 100n), memberPrice: x.member_price === undefined || x.member_price === null ? null : Number(R.cents(x.member_price) / 100n) })),
  };
  p.status = status(p, now);
  return p;
}

async function list(c, { now = Date.now() } = {}) {
  const [rows] = await c.query(`${rowSql(await T.has064(c, 'promotions'), await has075(c))} ORDER BY starts_at DESC,id DESC`);
  if (!rows.length) return [];
  await addonNames(c, rows);
  const ids = rows.map((r) => r.id);
  const [targets] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_targets WHERE promotion_id IN (?) ORDER BY target_type,target_id', [ids]);
  const [prices] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,sku_id,price FROM promotion_sku_prices WHERE promotion_id IN (?) ORDER BY sku_id', [ids]);
  const [items] = await c.query(`SELECT CAST(b.promotion_id AS CHAR) AS promotion_id,b.sku_id,b.quantity,f.name AS family_name,p.variant_label,p.price,p.member_price
FROM promotion_bundle_items b JOIN products p ON p.id=b.sku_id JOIN product_families f ON f.id=p.family_id WHERE b.promotion_id IN (?) ORDER BY b.sku_id`, [ids]);
  const zones = await readZones(c, ids);
  const out = rows.map((r) => toPromotion(r, targets.filter((t) => t.promotion_id === r.id), prices.filter((x) => x.promotion_id === r.id), now, items.filter((x) => x.promotion_id === r.id),
    zones.filter((z) => z.promotion_id === r.id)));
  await markNotShown(c, out);
  return out;
}

/**
 * 後台 hint: a running or scheduled promotion the storefront cannot show or use today, because the products it needs
 * are not on sale: 特價 with no option on sale below its price, 打折 / 搭配優惠 (or one 區) with no product on sale in
 * range, 組合價 with an option off sale. Sets notShown to the reason (else null). Advice only: a failure adds none.
 */
async function markNotShown(c, promos) {
  for (const p of promos) p.notShown = null;
  const live = promos.filter((p) => (p.status === 'active' || p.status === 'scheduled') &&
    (p.kind === 'sale_price' || p.kind === 'bundle' || p.kind === 'mix_match' || (p.kind === 'percent_off' && p.scope === 'targets')));
  if (!live.length) return;
  try {
    const [skus] = await c.query(`SELECT CAST(p.id AS CHAR) AS sku_id,CAST(f.id AS CHAR) AS family_id,CAST(f.category_id AS CHAR) AS category_id,CAST(f.division_id AS CHAR) AS division_id,p.price
FROM products p JOIN product_families f ON f.id=p.family_id
WHERE ${GENERAL_SKU} AND NOT EXISTS (SELECT 1 FROM business_divisions d WHERE d.id=f.division_id AND d.code='treatment')`);
    const onSale = new Map(skus.map((s) => [s.sku_id, s]));
    const familyIds = [...new Set(skus.map((s) => s.family_id))];
    const tags = new Map();
    if (familyIds.length && live.some((p) => [...p.targets, ...p.zones.flatMap((z) => z.targets)].some((t) => t.type === 'tag'))) {
      const [rows] = await c.query('SELECT CAST(family_id AS CHAR) AS family_id,CAST(tag_id AS CHAR) AS tag_id FROM product_tag_items WHERE family_id IN (?)', [familyIds]);
      for (const r of rows) tags.set(r.family_id, [...(tags.get(r.family_id) || []), r.tag_id]);
    }
    const families = familyIds.map((id) => { const s = skus.find((x) => x.family_id === id); return { familyId: id, categoryId: s.category_id, divisionId: s.division_id, tagIds: tags.get(id) || [] }; });
    const anyIn = (targets) => { const set = new Set(targets.map((t) => `${t.type}:${t.id}`)); return families.some((f) => R.inTargets(set, f)); };
    for (const p of live) {
      if (p.kind === 'sale_price') {
        if (!p.prices.some((x) => onSale.has(x.skuId) && R.cents(x.price) < R.cents(onSale.get(x.skuId).price))) p.notShown = '特價的規格目前都沒有上架，前台不會顯示。';
      } else if (p.kind === 'bundle') {
        if (!p.items.length || p.items.some((x) => !onSale.has(x.skuId))) p.notShown = '組合中有商品未上架，前台不會顯示這個組合。';
      } else if (p.kind === 'mix_match' && p.zones.length) {
        const empty = p.zones.findIndex((z) => !anyIn(z.targets));
        if (empty >= 0) p.notShown = `${'ABC'[empty]} 區目前沒有上架商品，顧客無法湊成一組。`;
      } else if (p.kind === 'mix_match') {
        if (p.scope === 'all' ? !families.length : !anyIn(p.targets)) p.notShown = '適用範圍內目前沒有上架商品，顧客無法湊成一組。';
      } else if (!anyIn(p.targets)) p.notShown = '適用範圍內目前沒有上架商品。';
    }
  } catch (e) {
    console.error('promotion hints skipped:', e.code || e.message);
    for (const p of promos) p.notShown = null;
  }
}
async function get(c, id, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  const [[r]] = await c.query(`${rowSql(await T.has064(c, 'promotions'), await has075(c))} AND id=?`, [id]);
  if (!r) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  await addonNames(c, [r]);
  const [targets] = await c.query('SELECT target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_targets WHERE promotion_id=? ORDER BY target_type,target_id', [id]);
  const [prices] = await c.query('SELECT sku_id,price FROM promotion_sku_prices WHERE promotion_id=? ORDER BY sku_id', [id]);
  const [items] = await c.query(`SELECT CAST(b.promotion_id AS CHAR) AS promotion_id,b.sku_id,b.quantity,f.name AS family_name,p.variant_label,p.price,p.member_price
FROM promotion_bundle_items b JOIN products p ON p.id=b.sku_id JOIN product_families f ON f.id=p.family_id WHERE b.promotion_id=? ORDER BY b.sku_id`, [id]);
  return toPromotion(r, targets, prices, now, items, await readZones(c, [id]));
}

/** 加價購: the add-on option's product name, option label and current price, for the editor and the list. */
async function addonNames(c, rows) {
  const ids = [...new Set(rows.map((r) => r.addon_sku_id).filter(Boolean))];
  if (!ids.length) return;
  const [skus] = await c.query(`SELECT CAST(p.id AS CHAR) AS id,f.name AS family_name,p.variant_label,p.price FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id IN (?)`, [ids]);
  for (const r of rows) {
    const s = skus.find((x) => x.id === r.addon_sku_id);
    if (s) r.addonSku = { skuId: s.id, familyName: s.family_name, label: s.variant_label || '', regularPrice: Number(R.cents(s.price) / 100n) };
  }
}

// ---------- 分區搭配 (065) ----------
let zonesReady = false; // once the tables exist they stay
async function has065(c) {
  if (zonesReady) return true;
  try {
    await c.query('SELECT zone FROM promotion_zones LIMIT 0');
    zonesReady = true;
    return true;
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
}
/** The 區 of these promotions: [{ promotion_id, zone, quantity, targets: [{ target_type, target_id }] }]. Before 065: none. */
async function readZones(c, ids) {
  if (!ids.length || !(await has065(c))) return [];
  const [zones] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,zone,quantity FROM promotion_zones WHERE promotion_id IN (?) ORDER BY promotion_id,zone', [ids]);
  if (!zones.length) return [];
  const [targets] = await c.query(`SELECT CAST(promotion_id AS CHAR) AS promotion_id,zone,target_type,CAST(target_id AS CHAR) AS target_id FROM promotion_zone_targets
WHERE promotion_id IN (?) ORDER BY target_type,target_id`, [ids]);
  return zones.map((z) => ({ ...z, targets: targets.filter((t) => t.promotion_id === z.promotion_id && Number(t.zone) === Number(z.zone)) }));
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
    'badgeText', 'bannerText', 'sideTitle', 'sideText', 'startsAt', 'endsAt', 'enabled', 'targets', 'prices', 'minQuantity', 'setPrice', 'items', 'campaignTag', 'zones',
    'giftName', 'giftQuantity', 'giftStock', 'addonSkuId', 'addonPrice', 'addonLimit', ...(update ? ['expectedVersion'] : [])];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) invalid(`不支援的欄位：${k}`);
  if (update && (typeof body.expectedVersion !== 'string' || !ID.test(body.expectedVersion))) invalid('缺少版本資訊，請重新整理後再試');
  if (!KINDS.includes(body.kind)) invalid('請選擇活動類型');
  const startsAt = time(body.startsAt, '開始時間'), endsAt = time(body.endsAt, '結束時間');
  if (endsAt <= startsAt) invalid('結束時間須晚於開始時間');
  if (typeof body.enabled !== 'boolean') invalid('啟用狀態格式不正確');
  const p = {
    name: text(body.name, 60, '活動名稱', { required: true }), campaignTag: T.tag(body.campaignTag, invalid), kind: body.kind, scope: 'all', audience: 'all',
    percentOffBps: null, minAmount: null, discountAmount: null, freeShipping: false, bonusPoints: null, pointsMultiplier: null, minQuantity: null, setPrice: null,
    giftName: null, giftQuantity: null, giftStock: null, addonSkuId: null, addonPrice: null, addonLimit: null,
    badgeText: text(body.badgeText, 20, '商品標籤'), bannerText: text(body.bannerText, 80, '公告列文字'),
    sideTitle: text(body.sideTitle, 30, '提示卡標題'), sideText: text(body.sideText, 60, '提示卡內容'),
    startsAt, endsAt, enabled: body.enabled, targets: [], prices: [], items: [], zones: [],
  };
  // 會員限定 or everyone (guest buyers too). Bonus points only ever reach members (guests earn no points).
  if (p.kind === 'bonus_points') p.audience = 'members';
  // 藍鑽以上 / 紅鑽 (084) only for 滿額 / 贈品 / 加價購: price kinds stay everyone-or-members.
  else if (['blue', 'red'].includes(body.audience) && !['threshold', 'gift', 'addon'].includes(p.kind)) invalid('會員等級限定只適用於滿額優惠、贈品與加價購');
  else if (!['all', 'members', 'blue', 'red'].includes(body.audience)) invalid('請選擇適用對象（所有人、會員或會員等級）');
  else p.audience = body.audience;
  const zoned = p.kind === 'mix_match' && Array.isArray(body.zones) && body.zones.length > 0;
  if (body.zones !== undefined && body.zones !== null && !Array.isArray(body.zones)) invalid('分區格式不正確');
  if (Array.isArray(body.zones) && body.zones.length && p.kind !== 'mix_match') invalid('只有搭配優惠可以分區');
  if (p.kind === 'percent_off' || p.kind === 'mix_match') {
    if (p.kind === 'percent_off') p.percentOffBps = int(body.percentOffBps, 100, 9500, '折扣（萬分比）');
    else {
      // 搭配優惠: buy minQuantity items of the range; per set, exactly one of: % off, NT$ off, or a set price.
      // 分區: a set is each 區's quantity; minQuantity is their sum (so 058-only code still reads a valid 搭配優惠).
      if (!zoned) p.minQuantity = int(body.minQuantity, 2, 20, '件數');
      const given = ['percentOffBps', 'discountAmount', 'setPrice'].filter((k) => body[k] !== null && body[k] !== undefined);
      if (given.length !== 1) invalid('請設定折扣、折抵金額或組合價（擇一）');
      if (given[0] === 'percentOffBps') p.percentOffBps = int(body.percentOffBps, 100, 9500, '折扣（萬分比）');
      else if (given[0] === 'discountAmount') p.discountAmount = int(body.discountAmount, 1, 1000000, '每組折抵金額');
      else p.setPrice = int(body.setPrice, 1, 10000000, '每組價格');
    }
    if (zoned) {
      if (body.zones.length < 2 || body.zones.length > MAX_ZONES) invalid(`分區搭配請設定 2～${MAX_ZONES} 區`);
      const seen = new Set();
      body.zones.forEach((z, k) => {
        const label = String.fromCharCode(65 + k) + ' 區';
        if (!z || typeof z !== 'object' || Array.isArray(z)) invalid('分區格式不正確');
        const quantity = int(z.quantity, 1, 20, label + '件數');
        if (!Array.isArray(z.targets) || !z.targets.length) invalid(`請選擇 ${label}的適用範圍`);
        const targets = parseTargets(z.targets, p.kind);
        p.zones.push({ quantity, targets });
        for (const t of targets) { const key = t.type + ':' + t.id; if (!seen.has(key)) { seen.add(key); p.targets.push(t); } }
      });
      p.minQuantity = p.zones.reduce((n, z) => n + z.quantity, 0);
      if (p.minQuantity > 20) invalid('各區件數合計不能超過 20 件');
      if (p.zones.reduce((n, z) => n + z.targets.length, 0) > MAX_TARGETS) invalid(`各區適用範圍合計不能超過 ${MAX_TARGETS} 個`);
      p.scope = 'targets';
    } else {
      if (!['all', 'targets'].includes(body.scope)) invalid('請選擇適用範圍');
      p.scope = body.scope;
      if (p.scope === 'targets') {
        if (!Array.isArray(body.targets) || !body.targets.length || body.targets.length > MAX_TARGETS) invalid(`請選擇 1～${MAX_TARGETS} 個適用的事業部、分類或商品`);
        p.targets = parseTargets(body.targets, p.kind);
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
  } else if (p.kind === 'gift') {
    // 滿額贈: a gift packed by hand (not a product option); giftStock empty = no limit.
    p.minAmount = int(body.minAmount, 1, 10000000, '滿額門檻');
    p.giftName = text(body.giftName, 60, '贈品名稱', { required: true });
    p.giftQuantity = int(body.giftQuantity ?? 1, 1, 10, '每筆贈送數量');
    if (body.giftStock !== null && body.giftStock !== undefined) p.giftStock = int(body.giftStock, 0, 1000000, '贈品數量');
  } else if (p.kind === 'addon') {
    // 加價購: one product option at addonPrice (up to addonLimit pieces) when the rest of the goods reach minAmount.
    p.minAmount = int(body.minAmount ?? 0, 0, 10000000, '滿額門檻');
    if (typeof body.addonSkuId !== 'string' || !ID.test(body.addonSkuId)) invalid('請選擇加購的商品規格');
    p.addonSkuId = body.addonSkuId;
    p.addonPrice = int(body.addonPrice, 1, 1000000, '加購價');
    p.addonLimit = int(body.addonLimit ?? 1, 1, 10, '每筆可加購數量');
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

/** A list of 事業部 / 分類 / 商品 / 商品標籤 targets, duplicates dropped. */
function parseTargets(list, kind) {
  if (list.length > MAX_TARGETS) invalid(`請選擇 1～${MAX_TARGETS} 個適用的事業部、分類或商品`);
  const seen = new Set(), out = [];
  for (const t of list) {
    if (!t || !TARGET_TYPES.includes(t.type) || typeof t.id !== 'string' || !ID.test(t.id)) invalid('適用範圍格式不正確');
    if (t.type === 'tag' && !['mix_match', 'percent_off'].includes(kind)) invalid('商品標籤範圍只適用於打折與搭配優惠');
    const key = t.type + ':' + t.id;
    if (!seen.has(key)) { seen.add(key); out.push({ type: t.type, id: t.id }); }
  }
  return out;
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
  if (p.addonSkuId) {
    const [[row]] = await c.query(`SELECT p.price FROM products p JOIN product_families f ON f.id=p.family_id
WHERE p.id=? AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.product_kind='fixed_physical'`, [p.addonSkuId]);
    if (!row) invalid('加購的規格不存在或不能參加活動（療程與點數商城商品不適用）');
    if (BigInt(p.addonPrice) * 100n >= R.cents(row.price)) invalid(`加購價須低於原價（NT$ ${R.formatCents(R.cents(row.price)).replace(/\.00$/, '')}）`);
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
/** The storefront's 優惠組合 list is cached (promotion-engine): drop it after every change. */
function changed() { require('./promotion-engine').clearComboCache(); }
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
const extraColumns = (p) => [p.giftName, p.giftQuantity, p.giftStock, p.addonSkuId === null ? null : Number(p.addonSkuId), p.addonPrice, p.addonLimit];
/** Whether 075's columns are written: before 075 a 滿額贈 / 加價購 cannot be saved (others save as before). */
async function extrasColumns(c, p) {
  if (await has075(c)) return true;
  if (p.kind === 'gift' || p.kind === 'addon') throw schema075();
  return false;
}
async function writeLists(c, id, p) {
  await c.query('DELETE FROM promotion_targets WHERE promotion_id=?', [id]);
  await c.query('DELETE FROM promotion_sku_prices WHERE promotion_id=?', [id]);
  // Only a 組合價 has items (the kind never changes after creation).
  if (p.kind === 'bundle') await c.query('DELETE FROM promotion_bundle_items WHERE promotion_id=?', [id]);
  if (p.items.length) await c.query('INSERT INTO promotion_bundle_items(promotion_id,sku_id,quantity) VALUES ?', [p.items.map((x) => [id, Number(x.skuId), x.quantity])]);
  if (p.targets.length) await c.query('INSERT INTO promotion_targets(promotion_id,target_type,target_id) VALUES ?', [p.targets.map((t) => [id, t.type, t.id])]);
  if (p.prices.length) await c.query('INSERT INTO promotion_sku_prices(promotion_id,sku_id,price) VALUES ?', [p.prices.map((x) => [id, Number(x.skuId), x.price])]);
  // 分區搭配 (065): only a 搭配優惠 has 區; saving without 區 makes it a plain 搭配優惠 again.
  if (p.kind === 'mix_match' && (await has065(c))) {
    await c.query('DELETE FROM promotion_zone_targets WHERE promotion_id=?', [id]);
    await c.query('DELETE FROM promotion_zones WHERE promotion_id=?', [id]);
    if (p.zones.length) {
      await c.query('INSERT INTO promotion_zones(promotion_id,zone,quantity) VALUES ?', [p.zones.map((z, k) => [id, k + 1, z.quantity])]);
      await c.query('INSERT INTO promotion_zone_targets(promotion_id,zone,target_type,target_id) VALUES ?', [p.zones.flatMap((z, k) => z.targets.map((t) => [id, k + 1, t.type, t.id]))]);
    }
  } else if (p.zones.length) throw Object.assign(Error('資料庫尚未套用 065（分區搭配）'), { code: 'PROMOTION_SCHEMA_MISSING', status: 503 });
}

async function create(pool, body, { now = Date.now() } = {}) {
  const p = input(body);
  const id = await transaction(pool, async (c) => {
    await checkReferences(c, p);
    const tagged = await tagColumns(c, p), extras = await extrasColumns(c, p);
    const [r] = await c.query(`INSERT INTO promotions(${tagged ? 'campaign_tag,' : ''}name,kind,scope,audience,percent_off_bps,min_amount,min_quantity,discount_amount,set_price,free_shipping,bonus_points,points_multiplier,
badge_text,banner_text,side_title,side_text,starts_at,ends_at,is_enabled,${extras ? 'gift_name,gift_quantity,gift_stock,addon_sku_id,addon_price,addon_limit,' : ''}version,created_at,updated_at)
VALUES(${tagged ? '?,' : ''}?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${extras ? '?,?,?,?,?,?,' : ''}1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [...(tagged ? [p.campaignTag] : []), ...columns(p), ...(extras ? extraColumns(p) : [])]);
    const newId = String(r.insertId);
    await writeLists(c, newId, p);
    return newId;
  });
  changed();
  return get(pool, id, { now });
}

async function update(pool, id, body, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  const p = input(body, { update: true });
  await transaction(pool, async (c) => {
    const tagged = await tagColumns(c, p), extras = await extrasColumns(c, p);
    const [[row]] = await c.query(`SELECT kind,CAST(version AS CHAR) AS version FROM promotions WHERE id=?${tagged ? ' AND deleted_at IS NULL' : ''} FOR UPDATE`, [id]);
    if (!row) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
    if (row.version !== body.expectedVersion) fail('PROMOTION_VERSION_CONFLICT', '活動已被修改，請重新整理後再試', 409);
    // Orders will name the promotion they used: changing what kind of promotion it is would rewrite that history.
    if (row.kind !== p.kind) invalid('活動類型建立後不能變更，請另建新活動');
    await checkReferences(c, p);
    await c.query(`UPDATE promotions SET ${tagged ? 'campaign_tag=?,' : ''}name=?,kind=?,scope=?,audience=?,percent_off_bps=?,min_amount=?,min_quantity=?,discount_amount=?,set_price=?,free_shipping=?,bonus_points=?,points_multiplier=?,
badge_text=?,banner_text=?,side_title=?,side_text=?,starts_at=?,ends_at=?,is_enabled=?,${extras ? 'gift_name=?,gift_quantity=?,gift_stock=?,addon_sku_id=?,addon_price=?,addon_limit=?,' : ''}version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,
      [...(tagged ? [p.campaignTag] : []), ...columns(p), ...(extras ? extraColumns(p) : []), id]);
    await writeLists(c, id, p);
  });
  changed();
  return get(pool, id, { now });
}

/** 啟用 / 停用 without opening the editor. */
async function setEnabled(pool, id, body, { now = Date.now() } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  if (!body || typeof body.enabled !== 'boolean' || typeof body.expectedVersion !== 'string' || !ID.test(body.expectedVersion)) invalid('資料格式不正確');
  const live = (await T.has064(pool, 'promotions')) ? ' AND deleted_at IS NULL' : '';
  const [r] = await pool.query(`UPDATE promotions SET is_enabled=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?${live}`,
    [body.enabled ? 1 : 0, id, body.expectedVersion]);
  if (r.affectedRows !== 1) {
    const [[exists]] = await pool.query(`SELECT 1 AS ok FROM promotions WHERE id=?${live}`, [id]);
    if (!exists) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
    fail('PROMOTION_VERSION_CONFLICT', '活動已被修改，請重新整理後再試', 409);
  }
  changed();
  return get(pool, id, { now });
}

/** Deletes a switched-off promotion from 後台 (064). The row stays for the orders that used it; it is never listed again. */
async function remove(pool, id, expectedVersion) {
  if (typeof id !== 'string' || !ID.test(id)) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  if (typeof expectedVersion !== 'string' || !ID.test(expectedVersion)) invalid('缺少版本資訊，請重新整理後再試');
  if (!(await T.has064(pool, 'promotions'))) throw T.schemaMissing('PROMOTION_SCHEMA_MISSING');
  const [r] = await pool.query('UPDATE promotions SET deleted_at=UTC_TIMESTAMP(3),version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=? AND is_enabled=0 AND deleted_at IS NULL',
    [id, expectedVersion]);
  if (r.affectedRows === 1) { changed(); return { deleted: true }; }
  const [[row]] = await pool.query('SELECT is_enabled,CAST(version AS CHAR) AS version FROM promotions WHERE id=? AND deleted_at IS NULL', [id]);
  if (!row) fail('PROMOTION_NOT_FOUND', '找不到活動', 404);
  if (row.version !== expectedVersion) fail('PROMOTION_VERSION_CONFLICT', '活動已被修改，請重新整理後再試', 409);
  fail('PROMOTION_ENABLED', '請先停用活動再刪除', 409);
}

/** Whether the tag can be written: before 064 only an untagged promotion can be saved. */
async function tagColumns(c, p) {
  if (await T.has064(c, 'promotions')) return true;
  if (p.campaignTag) throw T.schemaMissing('PROMOTION_SCHEMA_MISSING');
  return false;
}

// ---------- preview ----------
/**
 * Products a price promotion (打折 / 特價) would change, with regular, member and promotion prices, plus other enabled
 * price promotions whose time overlaps (the buyer gets the lowest price, so the admin should know about them).
 */
async function preview(c, body) {
  const { id: self = null, ...rest } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const p = input({ ...rest, name: rest.name || '預覽', enabled: true });
  if (p.kind === 'mix_match') { await checkReferences(c, p); return { rows: [], total: 0, overlaps: [], coverage: await mixCoverage(c, p) }; }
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

const _reset = () => { zonesReady = false; extrasReady = false; };
/**
 * 搭配優惠 range check for 後台 (065): for the whole range or each 區, how many products are on sale now, a few of their
 * names, and how many are priced by a running 打折 / 特價 for everyone or for members (those items never count toward a
 * combo). Also the products in more than one 區. Products not on sale yet are not counted.
 */
const COVERAGE_NAMES = 6;
async function mixCoverage(c, p) {
  const [skus] = await c.query(`SELECT CAST(f.id AS CHAR) AS family_id,f.name,CAST(f.category_id AS CHAR) AS category_id,CAST(f.division_id AS CHAR) AS division_id,
CAST(p.id AS CHAR) AS sku_id,p.price FROM products p JOIN product_families f ON f.id=p.family_id
WHERE ${GENERAL_SKU} AND NOT EXISTS (SELECT 1 FROM business_divisions d WHERE d.id=f.division_id AND d.code='treatment') ORDER BY f.name,f.id`);
  const familyIds = [...new Set(skus.map((s) => s.family_id))];
  const tags = new Map();
  if (familyIds.length) {
    const [rows] = await c.query('SELECT CAST(family_id AS CHAR) AS family_id,CAST(tag_id AS CHAR) AS tag_id FROM product_tag_items WHERE family_id IN (?)', [familyIds]);
    for (const r of rows) tags.set(r.family_id, [...(tags.get(r.family_id) || []), r.tag_id]);
  }
  const E = require('./promotion-engine'); // loaded here: the engine is not needed by the rest of this file
  const priced = await E.activePricePromotions(c);
  const families = familyIds.map((id) => {
    const own = skus.filter((s) => s.family_id === id), f = own[0];
    const place = { familyId: id, categoryId: f.category_id, divisionId: f.division_id, tagIds: tags.get(id) || [] };
    const offers = own.map((s) => E.bestOffers(priced, { ...place, skuId: s.sku_id, regularCents: R.cents(s.price) }));
    return { ...place, name: f.name, guests: offers.every((o) => o.all), members: offers.every((o) => o.members) };
  });
  const ranges = p.zones.length ? p.zones.map((z) => z.targets) : [p.scope === 'all' ? null : p.targets];
  const inRange = ranges.map((targets) => {
    const set = targets && new Set(targets.map((t) => `${t.type}:${t.id}`));
    return families.filter((f) => !set || R.inTargets(set, f));
  });
  return {
    zones: inRange.map((list) => ({
      count: list.length, names: list.slice(0, COVERAGE_NAMES).map((f) => f.name),
      discounted: list.filter((f) => f.guests).length, membersDiscounted: list.filter((f) => f.members).length,
    })),
    overlap: p.zones.length ? families.filter((f) => inRange.filter((list) => list.includes(f)).length > 1).map((f) => f.name) : [],
  };
}

module.exports = { _reset, list, get, create, update, setEnabled, remove, preview, input, status, KINDS };
