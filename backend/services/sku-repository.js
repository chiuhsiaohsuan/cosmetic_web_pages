'use strict';
// Caller owns connection/transaction. No pool, retry, env, sender or filesystem imports.
const crypto = require('node:crypto'),
  V = require('./sku-validation');
const nowSql = (now) => {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    V.fail('SKU_TIME_INVALID', '伺服器時間無效', 503);
  return now.toISOString().replace('T', ' ').replace('Z', '');
};
const json = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
const familySelect =
  'SELECT CAST(id AS CHAR) AS id,CAST(division_id AS CHAR) AS division_id,CAST(category_id AS CHAR) AS category_id,name,description,slug,CAST(main_asset_id AS CHAR) AS main_asset_id,content_layout,product_kind,fulfillment_profile,status,CAST(version AS CHAR) AS version FROM product_families WHERE id=?';
const skuSelect =
  'SELECT id,CAST(family_id AS CHAR) AS family_id,product_code,variant_label,options_json,price,member_price,stock,status,catalog_visibility,image,CAST(variant_asset_id AS CHAR) AS variant_asset_id,sort_order,CAST(sku_version AS CHAR) AS sku_version,CAST(stock_version AS CHAR) AS stock_version FROM products';
function checkedVersion(actual, expected) {
  if (String(actual) !== expected)
    throw Object.assign(Error('資料已變更，請重新載入'), {
      status: 409,
      code: 'SKU_VERSION_CONFLICT',
      currentVersion: String(actual),
    });
  V.increment(String(actual));
}
function dtoSku(s) {
  try {
    const regularPrice = V.money(
      String(s.price).includes('.') ? String(s.price) : String(s.price) + '.00',
    );
    const memberPrice =
      s.member_price == null
        ? null
        : V.money(
            String(s.member_price).includes('.')
              ? String(s.member_price)
              : String(s.member_price) + '.00',
          );
    if (
      memberPrice !== null &&
      BigInt(memberPrice.replace('.', '')) > BigInt(regularPrice.replace('.', ''))
    )
      V.fail('SKU_DATA_INVALID', '會員價高於一般售價', 503);
    return {
      skuId: V.id(String(s.id), 'sku'),
      familyId: V.id(s.family_id),
      code: s.product_code,
      label: s.variant_label,
      options: json(s.options_json),
      regularPrice,
      memberPrice,
      stock: V.integer(Number(s.stock)),
      status: s.status,
      imageAssetId: s.variant_asset_id,
      sortOrder: Number(s.sort_order),
      skuVersion: V.version(s.sku_version),
      stockVersion: String(s.stock_version),
      // Points-mall SKUs are managed on the points mall page, not sold in the general catalog.
      pointsOnly: s.catalog_visibility === 'points_only',
    };
  } catch {
    V.fail('SKU_DATA_INVALID', 'SKU 資料與已核對的型別 / 價格契約不符', 503);
  }
}
async function family(c, id, lock = false) {
  const [[f]] = await c.query(
    familySelect + (lock === 'share' ? ' FOR SHARE' : lock ? ' FOR UPDATE' : ''),
    [V.id(id)],
  );
  if (!f) V.fail('SKU_FAMILY_NOT_FOUND', '找不到商品主檔', 404);
  return f;
}
async function familySkus(c, id, lock = false) {
  const [rows] = await c.query(
    skuSelect + ' WHERE family_id=? ORDER BY id' + (lock ? ' FOR UPDATE' : ''),
    [id],
  );
  return rows;
}
/** Product page content; only the current (version 2) format is returned. */
function layoutV2(value) {
  const v = deliveryProfile(value);
  return v && v.version === 2 ? v : null;
}
function deliveryProfile(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
}
async function get(c, id) {
  const f = await family(c, id);
  const [media] = await c.query(
    'SELECT CAST(asset_id AS CHAR) AS assetId,sort_order AS sortOrder FROM product_family_media WHERE family_id=? ORDER BY sort_order,asset_id',
    [id],
  );
  return {
    familyId: f.id,
    divisionId: f.division_id,
    categoryId: f.category_id,
    name: f.name,
    description: f.description,
    slug: f.slug,
    mainAssetId: f.main_asset_id,
    productKind: f.product_kind,
    // Delivery approved = the family carries a shipping profile (set by the commerce delivery approval).
    deliveryApproved: deliveryProfile(f.fulfillment_profile)?.kind === 'shipping',
    contentLayout: layoutV2(f.content_layout),
    status: f.status,
    version: f.version,
    mediaAssetIds: media.map((row) => V.id(row.assetId, 'asset')),
    skus: (await familySkus(c, id))
      .map(dtoSku)
      .sort((a, b) => a.sortOrder - b.sortOrder || Number(a.skuId) - Number(b.skuId)),
  };
}
async function lastId(c, kind = 'family') {
  const [[r]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
  return V.id(r.id, kind);
}
async function beginRequest(c, actor, key, operation, input) {
  actor = V.id(String(actor), 'actor');
  key = V.requestKey(key);
  const scope = (operation === 'stock' ? 'inventory-sku-v2:' : 'catalog-sku-v2:') + actor,
    hash = V.digest({ canonicalVersion: 1, operation, input });
  let inserted = true;
  try {
    await c.query('INSERT INTO order_requests(scope,request_key,payload_hash) VALUES(?,?,?)', [
      scope,
      key,
      hash,
    ]);
  } catch (e) {
    if (e.code !== 'ER_DUP_ENTRY') throw e;
    inserted = false;
  }
  const [[r]] = await c.query(
    'SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE',
    [scope, key],
  );
  if (!r || r.payload_hash !== hash)
    V.fail('SKU_IDEMPOTENCY_CONFLICT', '同一請求鍵不可用於不同內容', 409);
  if (!inserted && !r.result_json)
    throw Object.assign(Error('原請求沒有可確認的提交結果，請交由管理員查核'), {
      status: 503,
      code: 'SKU_REQUEST_UNRESOLVED',
      retryAllowed: false,
    });
  return { scope, key, result: r.result_json ? json(r.result_json) : null };
}
async function finish(c, r, result) {
  const [s] = await c.query(
    'UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?',
    [JSON.stringify(result), r.scope, r.key],
  );
  if (s.affectedRows !== 1) V.fail('SKU_RESULT_UNSAVED', '結果未能保存', 503);
  return { ...result, replayed: false };
}
async function lookup(c, actor, key, inventory = false) {
  const [[r]] = await c.query(
    'SELECT result_json FROM order_requests WHERE scope=? AND request_key=?',
    [
      (inventory ? 'inventory-sku-v2:' : 'catalog-sku-v2:') + V.id(String(actor), 'actor'),
      V.requestKey(key),
    ],
  );
  return r?.result_json
    ? { status: 'committed', result: json(r.result_json) }
    : { status: r ? 'unresolved' : 'not_found', retryAllowed: false };
}
async function taxonomy(c, divisionId, categoryId) {
  // Hints do not authorize; acquire division -> group -> category and revalidate.
  const [[hint]] = await c.query(
    'SELECT CAST(group_id AS CHAR) AS group_id FROM product_categories WHERE id=?',
    [categoryId],
  );
  if (!hint?.group_id) V.fail('SKU_CATEGORY_INVALID', '請選擇完整分類', 409);
  const [[d]] = await c.query(
    'SELECT CAST(id AS CHAR) AS id,is_active FROM business_divisions WHERE id=? FOR SHARE',
    [divisionId],
  );
  const [[g]] = await c.query(
    'SELECT CAST(id AS CHAR) AS id,CAST(division_id AS CHAR) AS division_id,is_active FROM product_category_groups WHERE id=? FOR SHARE',
    [hint.group_id],
  );
  const [[cat]] = await c.query(
    'SELECT CAST(id AS CHAR) AS id,CAST(division_id AS CHAR) AS division_id,CAST(group_id AS CHAR) AS group_id,name,is_active FROM product_categories WHERE id=? FOR SHARE',
    [categoryId],
  );
  if (
    Number(d?.is_active) !== 1 ||
    Number(g?.is_active) !== 1 ||
    Number(cat?.is_active) !== 1 ||
    g.division_id !== divisionId ||
    cat.division_id !== divisionId ||
    cat.group_id !== hint.group_id
  )
    V.fail('SKU_CATEGORY_CHANGED', '業務或分類已變更', 409);
  return cat;
}
async function asset(c, id, actor, current) {
  const [[a]] = await c.query(
    'SELECT CAST(id AS CHAR) AS id,stored_path,status,CAST(created_by AS CHAR) AS created_by FROM product_media_assets WHERE id=? FOR UPDATE',
    [id],
  );
  if (
    !a ||
    !['staged', 'attached'].includes(a.status) ||
    (a.created_by !== String(actor) && (a.status === 'staged' || a.id !== current))
  )
    V.fail('SKU_ASSET_FORBIDDEN', '圖片不可使用或不屬於您', 403);
  await c.query(
    "UPDATE product_media_assets SET status='attached',attached_at=COALESCE(attached_at,UTC_TIMESTAMP(3)),version=version+1 WHERE id=?",
    [id],
  );
  return a;
}
async function audit(
  c,
  {
    actor,
    familyId,
    skuId = null,
    key,
    action,
    before = null,
    after,
    beforeData,
    afterData,
    reason = null,
    now,
  },
) {
  await c.query(
    'INSERT INTO catalog_admin_audit(actor_user_id,action,family_id,product_id,request_key,before_version,after_version,before_hash,after_hash,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [
      actor,
      action,
      familyId,
      skuId,
      key,
      before,
      after,
      beforeData !== undefined ? V.digest(beforeData) : before !== null ? V.digest(before) : null,
      V.digest(afterData ?? after),
      reason,
      nowSql(now),
    ],
  );
}
async function insertSku(c, familyId, shared, s, actor, now) {
  const pic = s.imageAssetId ? await asset(c, s.imageAssetId, actor) : shared.asset;
  const [result] = await c.query(
    "INSERT INTO products(name,price,member_price,category,category_id,stock,status,image,catalog_visibility,fulfillment_type,product_code,variant_group,variant_label,family_id,options_json,spec_key,variant_asset_id,sort_order,sku_version,stock_version,sku_updated_at) VALUES(?,?,?,?,?,0,'inactive',?,'public','physical',?,?,?,?,?,?,?,0,1,0,?)",
    [
      shared.name,
      s.regularPrice,
      s.memberPrice,
      shared.category.name,
      shared.category.id,
      pic.stored_path,
      s.code,
      'FAM-' + familyId,
      s.label,
      familyId,
      JSON.stringify(s.options),
      s.key,
      s.imageAssetId,
      nowSql(now),
    ],
  );
  // products.id is the explicitly retained INT identity, never the family BIGINT.
  const skuId = V.id(String(result.insertId), 'sku');
  return skuId;
}
async function create(c, body, { actor, key, now = new Date() }) {
  const input = V.create(body),
    r = await beginRequest(c, actor, key, 'create', input);
  if (r.result) return { ...r.result, replayed: true };
  const cat = await taxonomy(c, input.divisionId, input.categoryId),
    pic = await asset(c, input.mainAssetId, actor);
  await c.query(
    "INSERT INTO product_families(division_id,category_id,name,description,slug,main_asset_id,product_kind,status,version,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'draft',1,?,?,?,?)",
    [
      input.divisionId,
      input.categoryId,
      input.name,
      input.description,
      input.slug || 'f-' + crypto.randomUUID(),
      input.mainAssetId,
      input.productKind,
      actor,
      actor,
      nowSql(now),
      nowSql(now),
    ],
  );
  const fid = await lastId(c);
  for (const s of input.skus)
    await insertSku(c, fid, { ...input, category: cat, asset: pic }, s, actor, now);
  await audit(c, {
    actor,
    familyId: fid,
    key: r.key,
    action: 'family_create',
    after: '1',
    afterData: input,
    now,
  });
  return finish(c, r, await get(c, fid));
}
async function patchFamily(c, id, body, { actor, key, now = new Date() }) {
  id = V.id(id);
  const input = V.familyPatch(body),
    r = await beginRequest(c, actor, key, 'family:' + id, input);
  if (r.result) return { ...r.result, replayed: true };
  const f = await family(c, id, true);
  checkedVersion(f.version, input.expectedVersion);
  const skus = await familySkus(c, id, true);
  for (const s of skus) V.increment(s.sku_version);
  const updated = { ...f, ...input },
    pic = await asset(c, updated.mainAssetId || f.main_asset_id, actor, f.main_asset_id);
  const [changed] = await c.query(
    'UPDATE product_families SET name=?,description=?,main_asset_id=?,version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?',
    [
      updated.name,
      updated.description,
      updated.mainAssetId || f.main_asset_id,
      actor,
      nowSql(now),
      id,
      input.expectedVersion,
    ],
  );
  if (changed.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '主檔版本衝突', 409);
  if (Object.hasOwn(input, 'contentLayout'))
    await c.query('UPDATE product_families SET content_layout=? WHERE id=?', [
      input.contentLayout === null ? null : JSON.stringify(input.contentLayout),
      id,
    ]);
  // Projection only. Never stock, stock_version, price or member_price.
  await c.query(
    'UPDATE products SET name=?,image=CASE WHEN variant_asset_id IS NULL THEN ? ELSE image END,sku_version=sku_version+1,sku_updated_at=? WHERE family_id=?',
    [updated.name, pic.stored_path, nowSql(now), id],
  );
  await audit(c, {
    actor,
    familyId: id,
    key: r.key,
    action: 'family_update',
    beforeData: f,
    afterData: input,
    before: f.version,
    after: V.increment(f.version),
    now,
  });
  return finish(c, r, await get(c, id));
}
/**
 * Move a product (family and every SKU row) to another category. General goods stay within the
 * beauty / food / agriculture divisions; treatments stay within the treatment division.
 * Orders keep their own snapshots, so past orders are not affected.
 */
async function moveCategory(c, id, body, { actor, key, now = new Date() }) {
  id = V.id(id);
  V.fields(body, ['expectedVersion', 'divisionId', 'categoryId']);
  const input = {
      expectedVersion: V.version(body.expectedVersion),
      divisionId: V.id(body.divisionId),
      categoryId: V.id(body.categoryId),
    },
    r = await beginRequest(c, actor, key, 'family-category:' + id, input);
  if (r.result) return { ...r.result, replayed: true };
  // Same lock order as addSku: taxonomy first, then the family row.
  const hint = await family(c, id),
    cat = await taxonomy(c, input.divisionId, input.categoryId),
    f = await family(c, id, true);
  checkedVersion(f.version, input.expectedVersion);
  if (f.division_id !== hint.division_id || f.category_id !== hint.category_id)
    V.fail('SKU_CATEGORY_CHANGED', '商品分類已變更，請重新載入', 409);
  if (f.category_id === input.categoryId && f.division_id === input.divisionId)
    V.fail('SKU_INPUT_INVALID', '新分類與目前分類相同');
  const [[d]] = await c.query('SELECT code FROM business_divisions WHERE id=?', [input.divisionId]);
  const allowed = f.product_kind === 'service' ? ['treatment'] : f.product_kind === 'fixed_physical' ? ['beauty', 'food', 'agriculture'] : [];
  if (!allowed.includes(d?.code))
    V.fail(
      'SKU_CATEGORY_KIND_MISMATCH',
      f.product_kind === 'service' ? '療程只能移到療程的分類' : '一般商品不能移到療程分類',
      409,
    );
  const skus = await familySkus(c, id, true);
  for (const s of skus) V.increment(s.sku_version);
  const [changed] = await c.query(
    'UPDATE product_families SET division_id=?,category_id=?,version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?',
    [input.divisionId, input.categoryId, actor, nowSql(now), id, input.expectedVersion],
  );
  if (changed.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '主檔版本衝突', 409);
  await c.query(
    'UPDATE products SET category=?,category_id=?,sku_version=sku_version+1,sku_updated_at=? WHERE family_id=?',
    [cat.name, input.categoryId, nowSql(now), id],
  );
  await audit(c, {
    actor,
    familyId: id,
    key: r.key,
    action: 'family_category',
    beforeData: { divisionId: f.division_id, categoryId: f.category_id },
    afterData: { divisionId: input.divisionId, categoryId: input.categoryId },
    before: f.version,
    after: V.increment(f.version),
    now,
  });
  return finish(c, r, await get(c, id));
}
async function addSku(c, id, body, { actor, key, now = new Date() }) {
  V.fields(body, ['expectedFamilyVersion', 'sku']);
  id = V.id(id);
  const input = {
      expectedFamilyVersion: V.version(body.expectedFamilyVersion),
      sku: V.sku(body.sku, true),
    },
    r = await beginRequest(c, actor, key, 'sku-add:' + id, input);
  if (r.result) return { ...r.result, replayed: true };
  // Revalidate taxonomy before family/SKU locks, without lock-order inversion.
  const hint = await family(c, id),
    cat = await taxonomy(c, hint.division_id, hint.category_id),
    f = await family(c, id, true);
  checkedVersion(f.version, input.expectedFamilyVersion);
  if (f.division_id !== hint.division_id || f.category_id !== hint.category_id)
    V.fail('SKU_CATEGORY_CHANGED', '主檔分類已變更', 409);
  if (f.product_kind !== 'fixed_physical')
    V.fail('SKU_SERVICE_MODEL_NOT_READY', '服務規格尚未開放', 409);
  const existingSkus = await familySkus(c, id, true);
  if (existingSkus.length >= 100) V.fail('SKU_LIMIT_REACHED', '單一商品最多100個規格', 409);
  const pic = await asset(c, f.main_asset_id, actor, f.main_asset_id);
  await insertSku(c, id, { name: f.name, category: cat, asset: pic }, input.sku, actor, now);
  await c.query(
    'UPDATE product_families SET version=version+1,updated_by=?,updated_at=? WHERE id=?',
    [actor, nowSql(now), id],
  );
  await audit(c, {
    actor,
    familyId: id,
    key: r.key,
    action: 'sku_add',
    afterData: input,
    before: f.version,
    after: V.increment(f.version),
    now,
  });
  return finish(c, r, await get(c, id));
}
async function patchSku(c, id, skuId, body, { actor, key, now = new Date(), activationAllowed = false }) {
  id = V.id(id);
  skuId = V.id(skuId, 'sku');
  const input = V.sku(body, false, { allowActive: activationAllowed }),
    r = await beginRequest(c, actor, key, 'sku:' + id + ':' + skuId, input);
  if (r.result) return { ...r.result, replayed: true };
  const f = await family(c, id, true);
  checkedVersion(f.version, input.expectedFamilyVersion);
  if (f.product_kind !== 'fixed_physical')
    V.fail('SKU_SERVICE_MODEL_NOT_READY', '服務規格尚未開放', 409);
  const rows = await familySkus(c, id, true),
    s = rows.find((s) => String(s.id) === skuId);
  if (!s) V.fail('SKU_NOT_FOUND', '規格不屬於此主檔', 404);
  checkedVersion(s.sku_version, input.expectedSkuVersion);
  if (
    rows.some(
      (x) =>
        String(x.id) !== skuId &&
        (x.product_code === input.code ||
          x.variant_label.toLowerCase() === input.label.toLowerCase()),
    )
  )
    V.fail('SKU_DUPLICATE_SPEC', '規格代碼或名稱重複', 409);
  const pic = await asset(
    c,
    input.imageAssetId || f.main_asset_id,
    actor,
    input.imageAssetId === s.variant_asset_id ? s.variant_asset_id : f.main_asset_id,
  );
  const [changed] = await c.query(
    'UPDATE products SET product_code=?,variant_label=?,options_json=?,spec_key=?,price=?,member_price=?,status=?,variant_asset_id=?,image=?,sku_version=sku_version+1,sku_updated_at=? WHERE id=? AND family_id=? AND sku_version=?',
    [
      input.code,
      input.label,
      JSON.stringify(input.options),
      input.key,
      input.regularPrice,
      input.memberPrice,
      input.status,
      input.imageAssetId,
      pic.stored_path,
      nowSql(now),
      skuId,
      id,
      input.expectedSkuVersion,
    ],
  );
  if (changed.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '規格版本衝突', 409);
  await c.query(
    'UPDATE product_families SET version=version+1,updated_by=?,updated_at=? WHERE id=?',
    [actor, nowSql(now), id],
  );
  await audit(c, {
    actor,
    familyId: id,
    skuId,
    key: r.key,
    action: 'sku_update',
    beforeData: s,
    afterData: input,
    before: s.sku_version,
    after: V.increment(s.sku_version),
    now,
  });
  return finish(c, r, await get(c, id));
}
async function stock(c, skuId, body, { actor, key, now = new Date() }) {
  skuId = V.id(skuId, 'sku');
  const input = V.stock(body),
    r = await beginRequest(c, actor, key, 'stock', { skuId, ...input });
  if (r.result) return { ...r.result, replayed: true };
  const [[hint]] = await c.query(skuSelect + ' WHERE id=?', [skuId]);
  if (!hint?.family_id) V.fail('SKU_NOT_FOUND', '找不到已映射的規格', 404);
  const f = await family(c, hint.family_id, 'share');
  if (f.product_kind !== 'fixed_physical')
    V.fail('SKU_SERVICE_STOCK_FORBIDDEN', '服務容量與套票權益不可使用商品庫存', 409);
  const [[s]] = await c.query(skuSelect + ' WHERE id=? FOR UPDATE', [skuId]);
  if (!s || s.family_id !== f.id) V.fail('SKU_FAMILY_CHANGED', '規格歸屬已變更', 409);
  checkedVersion(s.stock_version, input.expectedStockVersion);
  const before = V.integer(Number(s.stock)),
    after = V.integer(before + input.delta);
  const [changed] = await c.query(
    'UPDATE products SET stock=?,stock_version=stock_version+1 WHERE id=? AND stock_version=?',
    [after, skuId, input.expectedStockVersion],
  );
  if (changed.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '庫存版本衝突', 409);
  await c.query(
    "INSERT INTO sku_inventory_movements(product_id,movement_type,delta,stock_before,stock_after,stock_version_after,event_key,request_hash,actor_user_id,reason,created_at) VALUES(?,'adjustment',?,?,?,?,?,?,?,?,?)",
    [
      skuId,
      input.delta,
      before,
      after,
      V.increment(s.stock_version),
      r.scope + ':' + r.key,
      V.digest(input),
      actor,
      input.reason,
      nowSql(now),
    ],
  );
  const movementId = await lastId(c);
  await audit(c, {
    actor,
    familyId: s.family_id,
    skuId,
    key: r.key,
    action: 'stock_adjust',
    beforeData: { stock: before, stockVersion: s.stock_version },
    afterData: {
      stock: after,
      stockVersion: V.increment(s.stock_version),
      delta: input.delta,
      reason: input.reason,
    },
    before: s.stock_version,
    after: V.increment(s.stock_version),
    reason: input.reason,
    now,
  });
  return finish(c, r, {
    skuId,
    before,
    delta: input.delta,
    after,
    stockVersion: V.increment(s.stock_version),
    movementId,
  });
}
async function reorder(c, id, body, { actor, key, now = new Date() }) {
  V.fields(body, ['expectedVersion', 'skuIds']);
  id = V.id(id);
  if (!Array.isArray(body.skuIds) || body.skuIds.length < 1 || body.skuIds.length > 100)
    V.fail('SKU_ORDER_INVALID', '請提供完整規格清單');
  const input = {
    expectedVersion: V.version(body.expectedVersion),
    skuIds: body.skuIds.map((x) => V.id(x, 'sku')),
  };
  if (new Set(input.skuIds).size !== input.skuIds.length)
    V.fail('SKU_ORDER_INVALID', '規格不可重複');
  const r = await beginRequest(c, actor, key, 'sku-order:' + id, input);
  if (r.result) return { ...r.result, replayed: true };
  const f = await family(c, id, true);
  checkedVersion(f.version, input.expectedVersion);
  const rows = await familySkus(c, id, true);
  if (rows.length !== input.skuIds.length || rows.some((s) => !input.skuIds.includes(String(s.id))))
    V.fail('SKU_ORDER_INVALID', '規格清單不完整或包含其他商品', 409);
  for (const s of rows) {
    V.increment(s.sku_version);
    const [result] = await c.query(
      'UPDATE products SET sort_order=?,sku_version=sku_version+1,sku_updated_at=? WHERE id=? AND family_id=? AND sku_version=?',
      [input.skuIds.indexOf(String(s.id)), nowSql(now), String(s.id), id, s.sku_version],
    );
    if (result.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '規格版本衝突', 409);
  }
  await c.query(
    'UPDATE product_families SET version=version+1,updated_by=?,updated_at=? WHERE id=?',
    [actor, nowSql(now), id],
  );
  await audit(c, {
    actor,
    familyId: id,
    key: r.key,
    action: 'sku_reorder',
    beforeData: rows.map((s) => ({ skuId: String(s.id), sortOrder: s.sort_order })),
    afterData: input,
    before: f.version,
    after: V.increment(f.version),
    now,
  });
  return finish(c, r, await get(c, id));
}
async function setFamilyStatus(c, id, body, { actor, key, now = new Date(), activationAllowed = false }) {
  id = V.id(id);
  V.fields(body, ['expectedVersion', 'status']);
  if (!['active', 'inactive'].includes(body.status))
    V.fail('SKU_FAMILY_STATUS_INVALID', '主檔狀態不正確');
  if (body.status === 'active' && !activationAllowed)
    V.fail('SKU_ACTIVATION_NOT_OPEN', '商品上架尚未獲得獨立核准', 409);
  const input = { expectedVersion: V.version(body.expectedVersion), status: body.status };
  const request = await beginRequest(c, actor, key, 'family-status:' + id, input);
  if (request.result) return { ...request.result, replayed: true };
  const hint = await family(c, id);
  if (body.status === 'active') await taxonomy(c, hint.division_id, hint.category_id);
  const f = await family(c, id, true);
  checkedVersion(f.version, input.expectedVersion);
  if (f.division_id !== hint.division_id || f.category_id !== hint.category_id)
    V.fail('SKU_CATEGORY_CHANGED', '商品分類已變更，請重新載入', 409);
  if (body.status === 'active') {
    if (!f.main_asset_id) V.fail('SKU_FAMILY_ASSET_REQUIRED', '請先指定共用主圖', 409);
    const [[assetRow]] = await c.query('SELECT status FROM product_media_assets WHERE id=? FOR SHARE', [f.main_asset_id]);
    if (assetRow?.status !== 'attached') V.fail('SKU_FAMILY_ASSET_REQUIRED', '共用主圖尚未完成保存', 409);
    const rows = await familySkus(c, id, true);
    if (!rows.some((row) => row.status === 'active'))
      V.fail('SKU_ACTIVE_VARIANT_REQUIRED', '商品至少需要一個已上架 SKU', 409);
  }
  const [changed] = await c.query(
    'UPDATE product_families SET status=?,version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?',
    [body.status, actor, nowSql(now), id, input.expectedVersion],
  );
  if (changed.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '主檔版本衝突', 409);
  await audit(c, {
    actor,
    familyId: id,
    key: request.key,
    action: body.status === 'active' ? 'family_activate' : 'family_deactivate',
    before: f.version,
    after: V.increment(f.version),
    beforeData: { status: f.status },
    afterData: { status: body.status },
    now,
  });
  return finish(c, request, await get(c, id));
}
async function setFamilyMedia(c, id, body, { actor, key, now = new Date() }) {
  id = V.id(id);
  V.fields(body, ['expectedVersion', 'assetIds']);
  if (!Array.isArray(body.assetIds) || body.assetIds.length > 10)
    V.fail('SKU_MEDIA_INVALID', '商品介紹圖片最多 10 張');
  const input = {
      expectedVersion: V.version(body.expectedVersion),
      assetIds: body.assetIds.map((assetId) => V.id(assetId, 'asset')),
    };
  if (new Set(input.assetIds).size !== input.assetIds.length)
    V.fail('SKU_MEDIA_INVALID', '商品介紹圖片不可重複');
  const request = await beginRequest(c, actor, key, 'family-media:' + id, input);
  if (request.result) return { ...request.result, replayed: true };
  const f = await family(c, id, true);
  checkedVersion(f.version, input.expectedVersion);
  const [current] = await c.query(
    'SELECT CAST(asset_id AS CHAR) AS assetId FROM product_family_media WHERE family_id=? ORDER BY sort_order,asset_id FOR UPDATE',
    [id],
  );
  const currentIds = current.map((row) => row.assetId);
  for (const assetId of input.assetIds)
    if (!currentIds.includes(assetId)) await asset(c, assetId, actor);
  await c.query('DELETE FROM product_family_media WHERE family_id=?', [id]);
  for (const [sortOrder, assetId] of input.assetIds.entries())
    await c.query(
      "INSERT INTO product_family_media(family_id,asset_id,kind,sort_order) VALUES(?,?,'detail',?)",
      [id, assetId, sortOrder],
    );
  const nextVersion = V.increment(f.version);
  const [changed] = await c.query(
    'UPDATE product_families SET version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?',
    [actor, nowSql(now), id, input.expectedVersion],
  );
  if (changed.affectedRows !== 1) V.fail('SKU_VERSION_CONFLICT', '主檔版本衝突', 409);
  await audit(c, {
    actor,
    familyId: id,
    key: request.key,
    action: 'family_media_reorder',
    before: f.version,
    after: nextVersion,
    beforeData: currentIds,
    afterData: input.assetIds,
    now,
  });
  return finish(c, request, await get(c, id));
}
async function list(c, query) {
  V.fields(query, ['divisionId', 'categoryId', 'status', 'productKind', 'channel', 'q', 'skuId', 'page', 'limit']);
  const page = Number(query.page ?? 1),
    limit = Number(query.limit ?? 20);
  V.integer(page, 1, 10000);
  V.integer(limit, 1, 40);
  const where = [],
    args = [];
  for (const [field, column] of [
    ['divisionId', 'f.division_id'],
    ['categoryId', 'f.category_id'],
  ])
    if (query[field] != null) {
      where.push(column + '=?');
      args.push(V.id(query[field]));
    }
  if (query.status != null) {
    if (!['draft', 'active', 'inactive'].includes(query.status))
      V.fail('SKU_INPUT_INVALID', '主檔狀態不正確');
    where.push('f.status=?');
    args.push(query.status);
  }
  if (query.productKind != null) {
    if (!['fixed_physical', 'service'].includes(query.productKind))
      V.fail('SKU_INPUT_INVALID', '商品類型不正確');
    where.push('f.product_kind=?');
    args.push(query.productKind);
  }
  // channel=public: general catalog products only (points-mall families have only points-only SKUs).
  if (query.channel != null) {
    if (query.channel !== 'public') V.fail('SKU_INPUT_INVALID', '銷售通路不正確');
    where.push("EXISTS(SELECT 1 FROM products cp WHERE cp.family_id=f.id AND cp.catalog_visibility='public')");
  }
  if (query.q) {
    const q = V.text(query.q, 100).replace(/[!%_]/g, (x) => '!' + x);
    // product_code is an ASCII column: comparing it with non-ASCII text (e.g. a Chinese name) is a MySQL
    // collation error, and such text can never match a product number anyway.
    if (/^[\x20-\x7e]*$/.test(q)) {
      where.push(
        "(f.name LIKE ? ESCAPE '!' OR EXISTS(SELECT 1 FROM products p WHERE p.family_id=f.id AND p.product_code LIKE ? ESCAPE '!'))",
      );
      args.push('%' + q + '%', '%' + q + '%');
    } else {
      where.push("f.name LIKE ? ESCAPE '!'");
      args.push('%' + q + '%');
    }
  }
  if (query.skuId != null) {
    where.push('EXISTS(SELECT 1 FROM products p WHERE p.family_id=f.id AND p.id=?)');
    args.push(V.id(query.skuId, 'sku'));
  }
  const filter = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const [[count]] = await c.query(
    'SELECT CAST(COUNT(*) AS CHAR) AS total FROM product_families f' + filter,
    args,
  );
  if (!/^(0|[1-9][0-9]*)$/.test(String(count?.total)))
    V.fail('SKU_RESULT_INVALID', '查詢結果無效', 503);
  const [rows] = await c.query(
    'SELECT CAST(f.id AS CHAR) AS id FROM product_families f' +
      filter +
      ' ORDER BY f.id DESC LIMIT ? OFFSET ?',
    [...args, limit, (page - 1) * limit],
  );
  const items = [];
  for (const row of rows) items.push(await get(c, row.id));
  return { items, total: String(count.total), page, limit };
}
module.exports = {
  get,
  list,
  create,
  patchFamily,
  moveCategory,
  addSku,
  patchSku,
  setFamilyStatus,
  setFamilyMedia,
  reorder,
  stock,
  lookup,
  beginRequest,
  finish,
  lastId,
  nowSql,
  familySelect,
  skuSelect,
};
