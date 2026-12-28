'use strict';
// Points-mall products for checkout-v2: a product family with one points-only SKU, an approved
// shipping profile and a points offer. Created and listed in one place so admins never enter IDs.
const crypto = require('crypto');
const V = require('./sku-validation');
const R = require('./sku-repository');
const MallPolicy = require('./points-mall-policy');

const sub = (key, part) => {
  // Deterministic child request key (UUID shape) so a replayed create replays its steps too.
  const h = crypto.createHash('sha256').update(`mall-product:${key}:${part}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};
// 限定兌換 (084): lowest member tier that may redeem. Omitted = unchanged (update) or 白鑽 / every member (create).
const minTier = (value) => {
  if (value === undefined) return undefined;
  if (!['white', 'blue', 'red'].includes(value)) V.fail('MALL_TIER_INVALID', '限定等級不正確');
  return value;
};
async function setMinTier(c, skuId, tier) {
  try { await c.query('UPDATE points_redemption_items SET min_tier=? WHERE product_id=?', [tier, skuId]); }
  catch (e) {
    if (e.code !== 'ER_BAD_FIELD_ERROR') throw e;
    if (tier !== 'white') V.fail('MALL_SCHEMA_MISSING', '資料庫尚未套用 084（會員等級）', 503);
  }
}
const int = (value, min, max, code, message) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) V.fail(code, message);
  return value;
};

async function create(c, body, { actor, key, now = new Date() }) {
  V.fields(body, ['name', 'description', 'categoryId', 'mainAssetId', 'pointsCost', 'perOrderLimit', 'stock', 'active', 'minTier']);
  const tier = minTier(body.minTier) ?? 'white';
  const name = V.text(body.name, 100);
  const description = typeof body.description === 'string' ? body.description : '';
  if (description.length > 5000) V.fail('SKU_INPUT_INVALID', '商品說明最多 5000 字');
  const pointsCost = int(body.pointsCost, 1, 10000000, 'MALL_POINTS_INVALID', '所需點數須為正整數');
  const perOrderLimit = int(body.perOrderLimit, 1, 99, 'MALL_LIMIT_INVALID', '每筆上限須為 1 至 99');
  const stock = int(body.stock, 0, 1000000, 'MALL_STOCK_INVALID', '庫存須為 0 以上的整數');
  if (typeof body.active !== 'boolean') V.fail('SKU_INPUT_INVALID', '請指定是否上架');
  const [[cat]] = await c.query('SELECT CAST(division_id AS CHAR) AS division_id FROM product_categories WHERE id=?', [V.id(body.categoryId)]);
  if (!cat?.division_id) V.fail('SKU_CATEGORY_INVALID', '請選擇完整分類', 409);
  const code = 'PM' + crypto.randomBytes(5).toString('hex').toUpperCase();
  // 1. Family + one SKU through the ordinary catalog path (draft, inactive, zero stock).
  const created = await R.create(c, {
    name, description, divisionId: cat.division_id, categoryId: String(body.categoryId), mainAssetId: String(body.mainAssetId),
    status: 'draft', productKind: 'fixed_physical',
    skus: [{ code, label: '標準', options: { schemaVersion: 1, variant: '標準' }, regularPrice: '0.00', memberPrice: null, status: 'inactive', imageAssetId: null, initialStock: 0 }],
  }, { actor, key, now });
  if (created.replayed) return mallResult(c, created.familyId);
  const familyId = created.familyId, skuId = created.skus[0].skuId;
  // 2. Points-only channel and the approved mall shipping profile.
  await c.query("UPDATE products SET catalog_visibility='points_only',fulfillment_type='physical' WHERE id=? AND family_id=?", [skuId, familyId]);
  const profile = { kind: 'shipping', temperature: 'ambient', policyVersion: MallPolicy.VERSION };
  // 3. Opening stock as an inventory movement.
  if (stock > 0) await R.stock(c, skuId, { expectedStockVersion: '0', delta: stock, reason: '商城商品期初庫存' }, { actor, key: sub(key, 'stock'), now });
  // 4. Points offer (unlimited per member, SKU lifetime scope as required by checkout-v2).
  await c.query(`INSERT INTO points_redemption_items(product_id,points_cost,per_order_limit,status,shipping_mode,shipping_fee,free_shipping_min_points,
starts_at,ends_at,member_limit_unit,per_member_limit,member_limit_scope,offer_version,updated_by,updated_at) VALUES(?,?,?,?,'fixed',0,NULL,NULL,NULL,'unlimited',NULL,'sku_lifetime',1,?,?)`,
  [skuId, pointsCost, perOrderLimit, body.active ? 'active' : 'inactive', actor, R.nowSql(now)]);
  if (tier !== 'white') await setMinTier(c, skuId, tier);
  // 5. Publish family and SKU (the family stays hidden from the general catalog: its only SKU is points-only).
  await c.query("UPDATE products SET status='active',sku_version=sku_version+1 WHERE id=?", [skuId]);
  await c.query("UPDATE product_families SET status='active',fulfillment_profile=?,version=version+1,updated_by=?,updated_at=? WHERE id=?",
    [JSON.stringify(profile), actor, R.nowSql(now), familyId]);
  return mallResult(c, familyId);
}

async function mallResult(c, familyId) {
  const f = await R.get(c, familyId);
  return { familyId: f.familyId, skuId: f.skus[0]?.skuId ?? null, name: f.name };
}

/** Admin list: every family whose SKU is points-only, with its offer and stock. */
async function list(c) {
  const query = (tiered) => c.query(`SELECT CAST(f.id AS CHAR) AS familyId,f.name,f.description,f.status AS familyStatus,CAST(f.main_asset_id AS CHAR) AS mainAssetId,
CAST(f.category_id AS CHAR) AS categoryId,CAST(p.id AS CHAR) AS skuId,p.stock,CAST(p.stock_version AS CHAR) AS stockVersion,p.status AS skuStatus,
i.points_cost AS pointsCost,i.per_order_limit AS perOrderLimit,i.status AS offerStatus,CAST(i.offer_version AS CHAR) AS offerVersion${tiered ? ',i.min_tier AS minTier' : ''}
FROM product_families f JOIN products p ON p.family_id=f.id AND p.catalog_visibility='points_only'
LEFT JOIN points_redemption_items i ON i.product_id=p.id WHERE f.product_kind='fixed_physical' ORDER BY f.id DESC LIMIT 200`);
  let rows;
  try { [rows] = await query(true); }
  catch (e) { if (e.code !== 'ER_BAD_FIELD_ERROR') throw e; [rows] = await query(false); }
  return { items: rows.map((r) => ({ ...r, minTier: r.minTier || 'white', stock: Number(r.stock), pointsCost: r.pointsCost == null ? null : Number(r.pointsCost),
    perOrderLimit: r.perOrderLimit == null ? null : Number(r.perOrderLimit) })) };
}

/** Change points, per-order limit or on/off, guarded by the offer version. */
async function updateOffer(c, skuId, body, { actor, key, now = new Date() }) {
  skuId = V.id(skuId, 'sku');
  V.fields(body, ['expectedOfferVersion', 'pointsCost', 'perOrderLimit', 'active', 'minTier']);
  const tier = minTier(body.minTier);
  const pointsCost = int(body.pointsCost, 1, 10000000, 'MALL_POINTS_INVALID', '所需點數須為正整數');
  const perOrderLimit = int(body.perOrderLimit, 1, 99, 'MALL_LIMIT_INVALID', '每筆上限須為 1 至 99');
  if (typeof body.active !== 'boolean') V.fail('SKU_INPUT_INVALID', '請指定是否上架');
  const r = await R.beginRequest(c, actor, key, 'mall-offer:' + skuId, { skuId, ...body });
  if (r.result) return { ...r.result, replayed: true };
  const [[o]] = await c.query(`SELECT CAST(i.offer_version AS CHAR) AS v FROM points_redemption_items i JOIN products p ON p.id=i.product_id
WHERE i.product_id=? AND p.catalog_visibility='points_only' FOR UPDATE`, [skuId]);
  if (!o) V.fail('SKU_NOT_FOUND', '找不到商城商品', 404);
  if (o.v !== String(body.expectedOfferVersion)) V.fail('SKU_VERSION_CONFLICT', '資料已被更新，請重新整理', 409);
  await c.query(`UPDATE points_redemption_items SET points_cost=?,per_order_limit=?,status=?,offer_version=offer_version+1,updated_by=?,updated_at=?
WHERE product_id=? AND offer_version=?`, [pointsCost, perOrderLimit, body.active ? 'active' : 'inactive', actor, R.nowSql(now), skuId, o.v]);
  if (tier !== undefined) await setMinTier(c, skuId, tier);
  return R.finish(c, r, { skuId, offerVersion: V.increment(o.v) });
}

module.exports = { create, list, updateOffer };
