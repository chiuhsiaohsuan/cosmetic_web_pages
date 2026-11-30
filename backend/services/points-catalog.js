'use strict';
// Dedicated reward SKUs reuse the canonical product/order FK, never a cash SKU's stock.
const P = require('./points-repository');
const { validateRedemptionItem } = require('./points-rules');
function input(body, creating) {
  if (!body || typeof body !== 'object') P.fail(400, 'POINTS_CATALOG_INVALID', '商品格式錯誤');
  const allowed = [
    'name',
    'description',
    'stock',
    'expectedStock',
    'stockReason',
    'fulfillmentType',
    'categoryId',
    'pointsCost',
    'status',
    'perOrderLimit',
    'shippingMode',
    'shippingFee',
    'freeShippingMinPoints',
    'startsAt',
    'endsAt',
  ];
  for (const key of Object.keys(body))
    if (!allowed.includes(key)) P.fail(400, 'POINTS_CATALOG_INVALID', '商品含不支援欄位');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const description = body.description ?? '';
  if (
    !name ||
    name.length > 100 ||
    /[\u0000-\u001f\u007f]/.test(name) ||
    typeof description !== 'string' ||
    description.length > 5000
  )
    P.fail(400, 'POINTS_CATALOG_INVALID', '請填寫 1～100 字商品名稱及有效說明');
  if (!Number.isSafeInteger(body.stock) || body.stock < 0 || body.stock > 2147483647)
    P.fail(400, 'POINTS_CATALOG_INVALID', '商城庫存須為非負整數');
  if (!creating && (!Number.isSafeInteger(body.expectedStock) || body.expectedStock < 0))
    P.fail(400, 'POINTS_CATALOG_INVALID', '缺少庫存核對值，請重新載入');
  if (!['physical', 'manual_review'].includes(body.fulfillmentType))
    P.fail(400, 'POINTS_CATALOG_INVALID', '請選擇有效的履約類型');
  const config = Object.fromEntries(
    [
      'pointsCost',
      'status',
      'perOrderLimit',
      'shippingMode',
      'shippingFee',
      'freeShippingMinPoints',
      'startsAt',
      'endsAt',
    ]
      .filter((k) => Object.hasOwn(body, k))
      .map((k) => [k, body[k]]),
  );
  const stockReason = typeof body.stockReason === 'string' ? body.stockReason.trim() : '';
  if (stockReason.length > 200) P.fail(400, 'POINTS_STOCK_REASON_REQUIRED', '調整原因最多 200 字');
  return {
    name,
    description,
    stock: body.stock,
    expectedStock: body.expectedStock,
    stockReason,
    fulfillmentType: body.fulfillmentType,
    categoryId: body.categoryId == null ? null : P.parseId(String(body.categoryId)),
    item: validateRedemptionItem(config),
  };
}
async function save(c, body, { id = null, actor, imagePath = null }) {
  const b = input(body, id === null);
  let product = null;
  if (id !== null) {
    [[product]] = await c.query('SELECT * FROM products WHERE id=? FOR UPDATE', [id]);
    if(product)require('./sku-legacy-guard').product(product);
    if (!product || product.catalog_visibility !== 'points_only')
      P.fail(
        409,
        'POINTS_CATALOG_SEPARATION_REQUIRED',
        '此商品不屬於獨立商城，請新增商城商品，不可使用一般商品庫存',
      );
    if (Number(product.stock) !== b.expectedStock)
      P.fail(409, 'POINTS_STOCK_CHANGED', '商城庫存已變更，請重新載入核對，未覆寫庫存');
  }
  if (
    (product ? Number(product.stock) !== b.stock : b.stock > 0) &&
    (!b.stockReason || b.stockReason.length > 200)
  )
    P.fail(400, 'POINTS_STOCK_REASON_REQUIRED', '請填寫商城庫存配置或調整原因（最多 200 字）');
  // Category is optional. Do not move categories while holding product locks.
  let categoryName = product?.category || '';
  if (b.categoryId !== null) {
    const [[category]] = await c.query('SELECT name FROM product_categories WHERE id=?', [
      b.categoryId,
    ]);
    if (!category) P.fail(400, 'POINTS_CATEGORY_INVALID', '找不到分類');
    categoryName = category.name;
  }
  if (id === null) {
    const [r] = await c.query(
      "INSERT INTO products(name,price,category,category_id,stock,status,image,catalog_visibility,fulfillment_type,isHot,specification,storage,`usage`,notice) VALUES(?,0,?,?,?,'active','','points_only',?,0,?,'','','')",
      [b.name, categoryName, b.categoryId, b.stock, b.fulfillmentType, b.description],
    );
    id = P.parseIntId(r.insertId);
  } else
    await c.query(
      "UPDATE products SET name=?,specification=?,stock=?,fulfillment_type=? WHERE id=? AND catalog_visibility='points_only'",
      [b.name, b.description, b.stock, b.fulfillmentType, id],
    );
  const i = b.item;
  // Paths come exclusively from the validated/re-encoded uploader, never from the JSON body.
  if (imagePath !== null) {
    if (!/^products\/[a-zA-Z0-9_-]+\.(png|jpg|webp)$/.test(imagePath))
      P.fail(400, 'POINTS_IMAGE_INVALID', '圖片格式錯誤');
    await c.query("UPDATE products SET image=? WHERE id=? AND catalog_visibility='points_only'", [imagePath, id]);
  }
  await c.query(
    `INSERT INTO points_redemption_items(product_id,points_cost,status,per_order_limit,shipping_mode,shipping_fee,free_shipping_min_points,starts_at,ends_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE points_cost=VALUES(points_cost),status=VALUES(status),per_order_limit=VALUES(per_order_limit),shipping_mode=VALUES(shipping_mode),shipping_fee=VALUES(shipping_fee),free_shipping_min_points=VALUES(free_shipping_min_points),starts_at=VALUES(starts_at),ends_at=VALUES(ends_at),updated_by=VALUES(updated_by),updated_at=VALUES(updated_at)`,
    [
      id,
      i.pointsCost,
      i.status,
      i.perOrderLimit,
      i.shippingMode === 'free_over_points' ? 'threshold_free' : i.shippingMode,
      i.shippingFee,
      i.freeShippingMinPoints,
      i.startsAt === null ? null : P.sqlUtc(i.startsAt),
      i.endsAt === null ? null : P.sqlUtc(i.endsAt),
      actor,
    ],
  );
  await c.query(
    'INSERT INTO points_admin_audit(actor_user_id,action,target_type,target_ref,before_hash,after_hash,reason,created_at) VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
    [
      actor,
      product ? 'catalog_update' : 'catalog_create',
      'item',
      String(id),
      product ? P.sha256(JSON.stringify(product)) : null,
      P.sha256(JSON.stringify(imagePath === null ? b : { ...b, imagePath })),
      b.stockReason || null,
    ],
  );
  return { productId: String(id), stock: b.stock, ...(imagePath === null ? {} : { image: imagePath }) };
}
module.exports = { input, save };
