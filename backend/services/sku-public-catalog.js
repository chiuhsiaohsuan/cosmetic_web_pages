'use strict';
const E = require('./promotion-engine');
const M = require('./money');
// SELECT-only, caller-owned connection. No checkout, inferred grouping or stock writer.
const crypto = require('node:crypto'),
  V = require('./sku-validation');
const DIVISIONS = ['beauty', 'food', 'agriculture'];
const joins = ` FROM product_families f
 JOIN business_divisions d ON d.id=f.division_id
 JOIN product_categories c ON c.id=f.category_id AND c.division_id=f.division_id
 JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=f.division_id
 JOIN product_media_assets main ON main.id=f.main_asset_id AND main.status='attached'
 JOIN products p ON p.family_id=f.id AND p.category_id=f.category_id`;
const publicWhere = `f.status='active' AND f.product_kind='fixed_physical'
 AND d.is_active=1 AND d.show_in_nav=1 AND d.code IN ('beauty','food','agriculture')
 AND c.is_active=1 AND g.is_active=1 AND p.status='active'
 AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND p.sku_version>0`;
const aggregate = `SELECT f.id AS family_id,COUNT(*) AS variant_count,
 SUM(CASE WHEN p.stock>0 THEN 1 ELSE 0 END) AS available_count,
 SUM(CASE WHEN p.price IS NULL OR p.price<0 OR p.stock IS NULL OR p.stock<0
 OR (p.member_price IS NOT NULL AND (p.member_price<0 OR p.member_price>p.price)) THEN 1 ELSE 0 END) AS invalid_count,
 MIN(CASE WHEN p.stock>0 THEN p.price END) AS regular_min,
 MAX(CASE WHEN p.stock>0 THEN p.price END) AS regular_max,
 MIN(CASE WHEN p.stock>0 THEN COALESCE(p.member_price,p.price) END) AS member_min,
 MAX(CASE WHEN p.stock>0 THEN COALESCE(p.member_price,p.price) END) AS member_max
 ${joins} WHERE ${publicWhere}`;
// Numeric IDs stay numeric INSIDE SQL for sorting; only the final transport projection is CHAR.
const aggregateColumns =
  'CAST(a.family_id AS CHAR) AS family_id,CAST(a.variant_count AS CHAR) AS variant_count,CAST(a.available_count AS CHAR) AS available_count,CAST(a.invalid_count AS CHAR) AS invalid_count,a.regular_min,a.regular_max,a.member_min,a.member_max';
/** Version-2 product page content only (attributes + text/gallery sections); anything else is ignored. */
function publicLayout(value) {
  let v = value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (!v || v.version !== 2 || !Array.isArray(v.sections) || !Array.isArray(v.attributes)) return null;
  const skinTypes = Array.isArray(v.skinTypes) ? V.SKIN_TYPES.filter((s) => v.skinTypes.includes(s)) : [];
  return {
    version: 2,
    attributes: v.attributes.filter((a) => a && typeof a.label === 'string' && typeof a.value === 'string').map((a) => ({ label: a.label, value: a.value })),
    sections: v.sections.filter((x) => x && typeof x.title === 'string' && ['text', 'gallery'].includes(x.kind))
      .map((x) => (x.kind === 'gallery' ? { title: x.title, kind: 'gallery' } : { title: x.title, kind: 'text', body: String(x.body ?? '') })),
    ...(skinTypes.length ? { skinTypes } : {}),
  };
}
function count(value) {
  if (!/^(0|[1-9][0-9]*)$/.test(String(value)))
    V.fail('SKU_CATALOG_DATA_INVALID', '商品資料暫時無法顯示', 503);
  return String(value);
}
function amount(value) {
  try {
    return V.money(String(value).includes('.') ? String(value) : String(value) + '.00');
  } catch {
    V.fail('SKU_CATALOG_DATA_INVALID', '商品價格資料暫時無法顯示', 503);
  }
}
const assetUrl = (id) => (id ? '/api/v2/catalog/assets/' + V.id(String(id), 'asset') : null);
function options(query) {
  V.fields(query, ['division', 'groupId', 'categoryId', 'q', 'sort', 'cursor', 'limit', 'featured', 'skinType', 'tag', 'combo']);
  const result = {
    division: query.division || '',
    groupId: query.groupId ? V.id(query.groupId) : '',
    categoryId: query.categoryId ? V.id(query.categoryId) : '',
    q: query.q ? V.text(query.q, 100) : '',
    sort: query.sort || 'default',
    limit: Number(query.limit ?? 8),
    // Optional: products marked "熱門" (home page) or suited to a skin type (skin test results).
    ...(query.featured ? { featured: query.featured } : {}),
    ...(query.skinType ? { skinType: query.skinType } : {}),
    // 前台展示: products carrying a 商品標籤 (快速選購 catalog).
    ...(query.tag ? { tag: V.id(query.tag) } : {}),
    // 行銷活動 搭配優惠 (058/059): the products a running 任選 promotion covers (its 選購 page).
    ...(query.combo ? { combo: V.id(query.combo) } : {}),
  };
  if ((result.featured && result.featured !== '1') || (result.skinType && !V.SKIN_TYPES.includes(result.skinType)))
    V.fail('SKU_QUERY_INVALID', '商品查詢條件不正確', 400);
  if (result.division && !DIVISIONS.includes(result.division))
    V.fail('SKU_DIVISION_INVALID', '找不到此業務專區', 400);
  if (
    !['default', 'price-asc', 'price-desc'].includes(result.sort) ||
    !Number.isSafeInteger(result.limit) ||
    result.limit < 1 ||
    result.limit > 40
  )
    V.fail('SKU_QUERY_INVALID', '商品查詢條件不正確', 400);
  return result;
}
function cursorCodec(key) {
  if (!Buffer.isBuffer(key) || key.length < 32)
    throw Error('Catalog cursor key must contain at least 32 bytes');
  const sign = (s) => crypto.createHmac('sha256', key).update(s).digest('base64url');
  return {
    encode: (value) => {
      const s = Buffer.from(JSON.stringify(value)).toString('base64url');
      return s + '.' + sign(s);
    },
    decode: (token) => {
      try {
        if (typeof token !== 'string' || token.length > 1500) throw Error();
        const [s, mac, ...extra] = token.split('.');
        if (
          extra.length ||
          !s ||
          !mac ||
          !/^[A-Za-z0-9_-]+$/.test(s) ||
          !/^[A-Za-z0-9_-]+$/.test(mac)
        )
          throw Error();
        const expected = Buffer.from(sign(s)),
          provided = Buffer.from(mac);
        if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided))
          throw Error();
        return JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
      } catch {
        V.fail('SKU_CURSOR_INVALID', '分頁已失效，請重新查詢', 400);
      }
    },
  };
}
async function validateFilters(c, o) {
  if (o.division) {
    const [[d]] = await c.query(
      'SELECT CAST(id AS CHAR) AS id FROM business_divisions WHERE code=? AND is_active=1 AND show_in_nav=1',
      [o.division],
    );
    if (!d) V.fail('SKU_DIVISION_UNAVAILABLE', '此業務專區尚未開放', 409);
  }
  if (o.groupId) {
    const [[g]] = await c.query(
      `SELECT CAST(g.id AS CHAR) AS id FROM product_category_groups g JOIN business_divisions d ON d.id=g.division_id WHERE g.id=CAST(? AS UNSIGNED) AND g.is_active=1 AND d.is_active=1 AND d.show_in_nav=1 AND d.code IN ('beauty','food','agriculture')${o.division ? ' AND d.code=?' : ''}`,
      [o.groupId, ...(o.division ? [o.division] : [])],
    );
    if (!g) V.fail('SKU_CATEGORY_UNAVAILABLE', '此分類尚未開放或不屬於此專區', 409);
  }
  if (o.categoryId) {
    const [[cat]] = await c.query(
      `SELECT CAST(c.id AS CHAR) AS id FROM product_categories c JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=c.division_id JOIN business_divisions d ON d.id=c.division_id WHERE c.id=CAST(? AS UNSIGNED) AND c.is_active=1 AND g.is_active=1 AND d.is_active=1 AND d.show_in_nav=1 AND d.code IN ('beauty','food','agriculture')${o.division ? ' AND d.code=?' : ''}${o.groupId ? ' AND g.id=CAST(? AS UNSIGNED)' : ''}`,
      [o.categoryId, ...(o.division ? [o.division] : []), ...(o.groupId ? [o.groupId] : [])],
    );
    if (!cat) V.fail('SKU_CATEGORY_UNAVAILABLE', '此分類尚未開放或不屬於此專區', 409);
  }
}
function filters(o) {
  let sql = '',
    args = [];
  for (const [value, column] of [
    [o.division, 'd.code'],
    [o.groupId, 'g.id'],
    [o.categoryId, 'c.id'],
  ])
    if (value) {
      sql += ' AND ' + column + (column === 'd.code' ? '=?' : '=CAST(? AS UNSIGNED)');
      args.push(value);
    }
  if (o.q) {
    // Shoppers search by name (any part of it). A product number counts only when typed in full: a partial match
    // ("7") would list products whose names have nothing to do with it. product_code is an ASCII column, so other
    // text is never compared with it (a MySQL collation error, and it could not match anyway).
    const name = '%' + o.q.replace(/[!%_]/g, (x) => '!' + x) + '%';
    if (/^[\x20-\x7e]+$/.test(o.q.trim())) {
      sql +=
        " AND (f.name LIKE ? ESCAPE '!' OR EXISTS(SELECT 1 FROM products search_sku WHERE search_sku.family_id=f.id AND search_sku.status='active' AND search_sku.catalog_visibility='public' AND search_sku.fulfillment_type='physical' AND search_sku.category_id=f.category_id AND search_sku.product_code=?))";
      args.push(name, o.q.trim());
    } else {
      sql += " AND f.name LIKE ? ESCAPE '!'";
      args.push(name);
    }
  }
  if (o.featured) sql += " AND JSON_EXTRACT(f.content_layout,'$.featured')=CAST('true' AS JSON)";
  if (o.tag) {
    sql += ' AND EXISTS(SELECT 1 FROM product_tag_items ti JOIN product_tags tt ON tt.id=ti.tag_id AND tt.is_active=1 WHERE ti.family_id=f.id AND ti.tag_id=CAST(? AS UNSIGNED))';
    args.push(o.tag);
  }
  if (o.combo) {
    // Same range rule as checkout (promotion-rules.covers): the whole site, or a 事業部 / 分類 / 商品 / 商品標籤 target.
    sql += ` AND EXISTS(SELECT 1 FROM promotions pm WHERE pm.id=CAST(? AS UNSIGNED) AND pm.kind='mix_match' AND pm.is_enabled=1
AND pm.starts_at<=UTC_TIMESTAMP(3) AND pm.ends_at>UTC_TIMESTAMP(3) AND (pm.scope='all' OR EXISTS(SELECT 1 FROM promotion_targets pt WHERE pt.promotion_id=pm.id
AND ((pt.target_type='family' AND pt.target_id=f.id) OR (pt.target_type='category' AND pt.target_id=f.category_id)
OR (pt.target_type='division' AND pt.target_id=f.division_id)
OR (pt.target_type='tag' AND EXISTS(SELECT 1 FROM product_tag_items cti WHERE cti.family_id=f.id AND cti.tag_id=pt.target_id))))))`;
    args.push(o.combo);
  }
  if (o.skinType) {
    sql += " AND JSON_CONTAINS(f.content_layout,JSON_QUOTE(?),'$.skinTypes')";
    args.push(o.skinType);
  }
  return { sql, args };
}
function skuDto(s, quantityPreviewLimit) {
  const regularPrice = amount(s.price),
    memberPrice = s.member_price == null ? null : amount(s.member_price);
  if (memberPrice !== null && BigInt(memberPrice.slice(0, -3)) > BigInt(regularPrice.slice(0, -3)))
    V.fail('SKU_CATALOG_DATA_INVALID', '商品價格資料暫時無法顯示', 503);
  const stock = Number(s.stock);
  if (!Number.isSafeInteger(stock) || stock < 0)
    V.fail('SKU_CATALOG_DATA_INVALID', '商品供應資料暫時無法顯示', 503);
  let parsed;
  try {
    parsed = typeof s.options_json === 'string' ? JSON.parse(s.options_json) : s.options_json;
    V.spec(parsed);
  } catch {
    V.fail('SKU_CATALOG_DATA_INVALID', '商品規格資料暫時無法顯示', 503);
  }
  return {
    skuId: V.id(String(s.id), 'sku'),
    code: s.product_code,
    label: s.variant_label,
    options: parsed,
    regularPrice,
    memberPrice,
    imageUrl: assetUrl(s.public_asset_id),
    status: 'active',
    availability: stock > 0 ? 'available' : 'sold_out',
    maxQuantity: Math.min(stock, quantityPreviewLimit),
    skuVersion: V.version(String(s.sku_version)),
    stockVersion: count(s.stock_version),
    checkoutAllowed: false,
    blocker: 'SKU_CHECKOUT_NOT_OPEN',
  };
}
function summary(row, skus) {
  if (count(row.invalid_count) !== '0')
    V.fail('SKU_CATALOG_DATA_INVALID', '商品價格或庫存資料需要確認', 503);
  if (count(row.available_count) === '0')
    return { kind: 'unavailable', basisSkuId: null, paired: false, regular: null, member: null };
  const regular = { min: amount(row.regular_min), max: amount(row.regular_max), from: false },
    member = { min: amount(row.member_min), max: amount(row.member_max), from: false };
  const basis = skus.find(
    (s) =>
      s.availability === 'available' &&
      s.regularPrice === regular.min &&
      (s.memberPrice ?? s.regularPrice) === member.min,
  );
  const different = regular.min !== regular.max || member.min !== member.max;
  if (basis && different) {
    regular.from = regular.min !== regular.max;
    member.from = member.min !== member.max;
  }
  return {
    kind: !basis ? 'range' : different ? 'from' : 'single',
    basisSkuId: basis?.skuId ?? null,
    paired: !!basis,
    regular,
    member,
  };
}
async function hydrate(c, rows, quantityPreviewLimit) {
  if (!rows.length) return [];
  // 行銷活動: the promotions running now, read once for the whole page; 前台展示: the products' 商品標籤.
  const promotions = await E.activePricePromotions(c);
  const tags = await require('./storefront').tagsForFamilies(c, rows.map((r) => String(r.family_id)));
  // 打折 by 商品標籤 (059) counts every tag a product carries, shown or not; read only when such a promotion runs.
  const tagIdsOf = new Map();
  if (promotions.some((p) => [...p.targets].some((t) => t.startsWith('tag:')))) {
    const [items] = await c.query('SELECT CAST(family_id AS CHAR) AS family_id,CAST(tag_id AS CHAR) AS tag_id FROM product_tag_items WHERE family_id IN (?)', [rows.map((r) => String(r.family_id))]);
    for (const i of items) tagIdsOf.set(i.family_id, [...(tagIdsOf.get(i.family_id) ?? []), i.tag_id]);
  }
  const ids = rows.map((r) => V.id(String(r.family_id))),
    marks = ids.map(() => 'CAST(? AS UNSIGNED)').join(',');
  const [families] = await c.query(
    `SELECT CAST(f.id AS CHAR) AS family_id,f.name,f.description,f.slug,f.content_layout,d.code AS division,CAST(d.id AS CHAR) AS division_id,CAST(g.id AS CHAR) AS group_id,g.name AS group_name,CAST(c.id AS CHAR) AS category_id,c.name AS category_name,f.product_kind,CAST(f.version AS CHAR) AS version,CAST(f.main_asset_id AS CHAR) AS main_asset_id ${joins} WHERE ${publicWhere} AND f.id IN (${marks}) GROUP BY f.id,d.code,d.id,g.id,c.id`,
    ids,
  );
  const [skus] = await c.query(
    `SELECT p.id,CAST(p.family_id AS CHAR) AS family_id,p.product_code,p.variant_label,p.options_json,p.price,p.member_price,p.stock,p.sort_order,CAST(p.sku_version AS CHAR) AS sku_version,CAST(p.stock_version AS CHAR) AS stock_version,CAST(CASE WHEN image.status='attached' THEN image.id ELSE f.main_asset_id END AS CHAR) AS public_asset_id ${joins} LEFT JOIN product_media_assets image ON image.id=p.variant_asset_id WHERE ${publicWhere} AND f.id IN (${marks}) ORDER BY p.family_id,p.sort_order,p.id`,
    ids,
  );
  const [media] = await c.query(
    `SELECT CAST(m.family_id AS CHAR) AS family_id,CAST(m.asset_id AS CHAR) AS asset_id FROM product_family_media m JOIN product_media_assets a ON a.id=m.asset_id AND a.status='attached' WHERE m.family_id IN (${marks}) ORDER BY m.family_id,m.sort_order,m.asset_id`,
    ids,
  );
  return rows.map((row) => {
    const f = families.find((f) => String(f.family_id) === String(row.family_id));
    if (!f) V.fail('SKU_CATALOG_DATA_INVALID', '商品查詢結果不一致', 503);
    // Treatments never take part in promotions; general goods get the best price on offer for everyone and for members.
    const general = f.product_kind === 'fixed_physical' && f.division !== 'treatment';
    const items = skus
      .filter((s) => String(s.family_id) === String(row.family_id))
      .map((s) => skuDto(s, quantityPreviewLimit))
      .map((sku) => ({ ...sku, promotion: general && promotions.length
        ? E.bestOffers(promotions, { skuId: sku.skuId, familyId: String(row.family_id), categoryId: String(f.category_id), divisionId: String(f.division_id), tagIds: tagIdsOf.get(String(row.family_id)) ?? [], regularCents: M.parseMoneyToCents(sku.regularPrice) })
        : { all: null, members: null } }));
    if (String(items.length) !== count(row.variant_count))
      V.fail('SKU_CATALOG_DATA_INVALID', '商品規格查詢結果不一致', 503);
    return {
      familyId: V.id(String(row.family_id)),
      name: f.name,
      description: f.description,
      // Product page tabs (version 2 layout); null shows the plain description and images.
      contentLayout: publicLayout(f.content_layout),
      slug: f.slug,
      division: f.division,
      group: { id: V.id(String(f.group_id)), name: f.group_name },
      category: { id: V.id(String(f.category_id)), name: f.category_name },
      productKind: f.product_kind,
      version: V.version(String(f.version)),
      imageUrl: assetUrl(f.main_asset_id),
      mediaUrls: media
        .filter((image) => String(image.family_id) === String(row.family_id))
        .map((image) => assetUrl(image.asset_id)),
      variantCount: items.length,
      labels: items.map((s) => s.label),
      priceSummary: summary(row, items),
      // The 商品標籤 shown on the card (or null), and every tag the product carries.
      tag: tags.get(String(row.family_id))?.shown ?? null,
      tagIds: tags.get(String(row.family_id))?.ids ?? [],
      availability: count(row.available_count) === '0' ? 'sold_out' : 'available',
      checkoutAllowed: false,
      skus: items,
    };
  });
}
/** 置頂商品 in order (060); none before 060. */
const MAX_PINS = 60;
async function pinnedFamilies(c) {
  try {
    const [rows] = await c.query(`SELECT CAST(family_id AS CHAR) AS family_id FROM product_family_pins ORDER BY sort_order,family_id LIMIT ${MAX_PINS}`);
    return rows.map((r) => String(r.family_id));
  } catch (e) {
    if (e && e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
}
async function list(c, query, { codec, quantityPreviewLimit = 0 }) {
  const { page: pageParam, ...rest } = query,
    o = options(rest),
    // Numbered pages (1-based) for the storefront's 1 2 3 … bar; `cursor` stays for callers that page forward.
    pageNo = Number(pageParam ?? 1);
  if (!Number.isSafeInteger(pageNo) || pageNo < 1 || pageNo > 10000 || (pageParam !== undefined && query.cursor))
    V.fail('SKU_QUERY_INVALID', '商品查詢條件不正確', 400);
  await validateFilters(c, o);
  const f = filters(o),
    grouped = aggregate + f.sql + ' GROUP BY f.id',
    filterHash = V.digest(o);
  const [[total]] = await c.query(
    `SELECT CAST(COUNT(*) AS CHAR) AS total,CAST(COALESCE(SUM(a.invalid_count),0) AS CHAR) AS invalid_count FROM (${grouped}) a`,
    f.args,
  );
  if (count(total.invalid_count) !== '0')
    V.fail('SKU_CATALOG_DATA_INVALID', '商品價格或庫存資料需要確認', 503);
  // 置頂商品 (060): when the storefront asks for 預設排序, the pinned products come first in the admin's order, then the
  // rest newest first. Paging is by page number here; cursor paging (the sitemap, no sort given) keeps plain id order.
  const pins = rest.sort === 'default' && !query.cursor ? await pinnedFamilies(c) : [];
  if (pins.length) {
    const start = (pageNo - 1) * o.limit;
    const [pinnedRows] = await c.query(`SELECT ${aggregateColumns} FROM (${grouped}) a WHERE a.family_id IN (?)`, [...f.args, pins]);
    const pinned = pins.map((id) => pinnedRows.find((r) => String(r.family_id) === id)).filter(Boolean);
    const head = pinned.slice(start, start + o.limit), need = o.limit - head.length, offset = Math.max(0, start - pinned.length);
    let tail = [];
    if (need > 0)
      [tail] = await c.query(
        `SELECT ${aggregateColumns} FROM (${grouped}) a WHERE a.family_id NOT IN (?) ORDER BY a.family_id DESC LIMIT ?${offset ? ' OFFSET ?' : ''}`,
        [...f.args, pins, need, ...(offset ? [offset] : [])],
      );
    return { items: await hydrate(c, [...head, ...tail], quantityPreviewLimit), total: count(total.total), nextCursor: null, checkoutAllowed: false };
  }
  let condition = '',
    params = [...f.args];
  if (query.cursor) {
    const last = codec.decode(query.cursor);
    V.fields(last, ['v', 'filterHash', 'id', 'price']);
    if (last.v !== 1 || last.filterHash !== filterHash)
      V.fail('SKU_CURSOR_INVALID', '分頁與查詢條件不符', 400);
    V.id(last.id);
    if (o.sort === 'default') {
      condition = ' WHERE a.family_id<CAST(? AS UNSIGNED)';
      params.push(last.id);
    } else if (last.price === null) {
      condition = ' WHERE a.regular_min IS NULL AND a.family_id>CAST(? AS UNSIGNED)';
      params.push(last.id);
    } else {
      const price = amount(last.price);
      condition = ` WHERE (a.regular_min${o.sort === 'price-asc' ? '>' : '<'}? OR (a.regular_min=? AND a.family_id>CAST(? AS UNSIGNED)) OR a.regular_min IS NULL)`;
      params.push(price, price, last.id);
    }
  }
  const order =
    o.sort === 'default'
      ? 'a.family_id DESC'
      : `a.regular_min IS NULL ASC,a.regular_min ${o.sort === 'price-asc' ? 'ASC' : 'DESC'},a.family_id ASC`;
  const [found] = await c.query(
    `SELECT ${aggregateColumns} FROM (${grouped}) a${condition} ORDER BY ${order} LIMIT ?${pageNo > 1 ? ' OFFSET ?' : ''}`,
    [...params, o.limit + 1, ...(pageNo > 1 ? [(pageNo - 1) * o.limit] : [])],
  );
  const page = found.slice(0, o.limit),
    last = page.at(-1),
    nextCursor =
      found.length > o.limit
        ? codec.encode({
            v: 1,
            filterHash,
            id: V.id(String(last.family_id)),
            price: last.regular_min == null ? null : amount(last.regular_min),
          })
        : null;
  return {
    items: await hydrate(c, page, quantityPreviewLimit),
    total: count(total.total),
    nextCursor,
    checkoutAllowed: false,
  };
}
async function family(c, id, { quantityPreviewLimit = 0 } = {}) {
  id = V.id(id);
  const [rows] = await c.query(
    `SELECT ${aggregateColumns} FROM (${aggregate} AND f.id=CAST(? AS UNSIGNED) GROUP BY f.id) a`,
    [id],
  );
  if (!rows.length) V.fail('SKU_FAMILY_NOT_PUBLIC', '此商品尚未公開或不存在', 404);
  return (await hydrate(c, rows, quantityPreviewLimit))[0];
}
async function exactSku(c, familyId, skuId, settings) {
  skuId = V.id(skuId, 'sku');
  const f = await family(c, familyId, settings),
    sku = f.skus.find((s) => s.skuId === skuId);
  if (!sku) V.fail('SKU_NOT_PUBLIC', '此規格尚未公開或不屬於此商品', 404);
  return { familyId: f.familyId, sku };
}
async function legacy(c, skuId, settings) {
  skuId = V.id(skuId, 'sku');
  const [[p]] = await c.query(
    "SELECT CAST(family_id AS CHAR) AS family_id FROM products WHERE id=? AND status='active' AND catalog_visibility='public' AND fulfillment_type='physical'",
    [skuId],
  );
  if (!p) V.fail('SKU_NOT_PUBLIC', '此商品尚未公開或不存在', 404);
  if (p.family_id == null) return { source: 'legacy', skuId };
  const f = await family(c, p.family_id, settings);
  if (!f.skus.some((s) => s.skuId === skuId)) V.fail('SKU_NOT_PUBLIC', '此規格尚未公開', 404);
  return { source: 'v2', family: f, selectedSkuId: skuId };
}
async function divisions(c) {
  const sql = (copy) =>
    `SELECT CAST(id AS CHAR) AS id,code,name,${copy},CAST(version AS CHAR) AS version FROM business_divisions WHERE is_active=1 AND show_in_nav=1 AND code IN ('beauty','food','agriculture') ORDER BY sort_order,id`;
  let rows;
  try {
    [rows] = await c.query(sql('eyebrow,intro'));
  } catch (e) {
    if (!(e && (e.code === 'ER_BAD_FIELD_ERROR' || e.errno === 1054))) throw e; // before 053: no page copy yet
    [rows] = await c.query(sql('NULL AS eyebrow,NULL AS intro'));
  }
  if (!rows.length) return { items: [] };
  const [groups] = await c.query(
    "SELECT CAST(g.id AS CHAR) AS id,CAST(g.division_id AS CHAR) AS division_id,g.name FROM product_category_groups g JOIN business_divisions d ON d.id=g.division_id WHERE g.is_active=1 AND d.is_active=1 AND d.show_in_nav=1 AND d.code IN ('beauty','food','agriculture') ORDER BY g.sort_order,g.id",
  );
  const [categories] = await c.query(
    'SELECT CAST(c.id AS CHAR) AS id,CAST(c.group_id AS CHAR) AS group_id,CAST(c.division_id AS CHAR) AS division_id,c.name FROM product_categories c JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=c.division_id WHERE c.is_active=1 AND g.is_active=1 ORDER BY c.sort_order,c.id',
  );
  return {
    items: rows.map((d) => ({
      divisionId: V.id(d.id),
      code: d.code,
      name: d.name,
      eyebrow: d.eyebrow || '',
      intro: d.intro || '',
      version: V.version(d.version),
      groups: groups
        .filter((g) => g.division_id === d.id)
        .map((g) => ({
          groupId: V.id(g.id),
          name: g.name,
          categories: categories
            .filter((c) => c.group_id === g.id && c.division_id === d.id)
            .map((c) => ({ categoryId: V.id(c.id), name: c.name })),
        })),
    })),
  };
}
// Treatments on sale (storefront treatment page): their main and introduction images are public too.
const serviceAsset = `SELECT 1 FROM product_families f JOIN products p ON p.family_id=f.id
 JOIN product_categories c ON c.id=f.category_id JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=c.division_id
 JOIN business_divisions d ON d.id=c.division_id
 WHERE f.product_kind='service' AND f.status='active' AND p.status='active' AND c.is_active=1 AND g.is_active=1 AND d.is_active=1 AND d.show_in_nav=1
 AND (f.main_asset_id=a.id OR EXISTS(SELECT 1 FROM product_family_media fm WHERE fm.family_id=f.id AND fm.asset_id=a.id))`;
/** Name, description and main picture of a product on sale, for share previews; null when it is not public. */
async function shareCard(c, id) {
  if (!/^[1-9]\d{0,18}$/.test(String(id))) return null;
  const [[f]] = await c.query(
    `SELECT CAST(f.id AS CHAR) AS id,f.name,f.description,CAST(f.main_asset_id AS CHAR) AS main_asset_id ${joins} WHERE ${publicWhere} AND f.id=CAST(? AS UNSIGNED) LIMIT 1`,
    [String(id)],
  );
  return f || null;
}
/** IDs of every product on sale, newest first (for the sitemap). */
async function publicFamilyIds(c, limit = 5000) {
  const [rows] = await c.query(`SELECT DISTINCT CAST(f.id AS CHAR) AS id,f.id AS n ${joins} WHERE ${publicWhere} ORDER BY n DESC LIMIT ?`, [limit]);
  return rows.map((r) => r.id);
}
async function publicAsset(c, id) {
  id = V.id(id, 'asset');
  const [[a]] = await c.query(
    `SELECT a.stored_path FROM product_media_assets a WHERE a.id=CAST(? AS UNSIGNED) AND a.status='attached' AND (EXISTS(SELECT 1 ${joins} WHERE ${publicWhere} AND (f.main_asset_id=a.id OR p.variant_asset_id=a.id OR EXISTS(SELECT 1 FROM product_family_media fm WHERE fm.family_id=f.id AND fm.asset_id=a.id))) OR EXISTS(${serviceAsset}))`,
    [id],
  );
  if (!a) V.fail('SKU_ASSET_NOT_PUBLIC', '找不到公開圖片', 404);
  return a.stored_path;
}
module.exports = {
  shareCard,
  publicFamilyIds,
  publicLayout,
  list,
  family,
  exactSku,
  legacy,
  divisions,
  publicAsset,
  cursorCodec,
  aggregate,
  publicWhere,
  options,
  summary,
  skuDto,
};
