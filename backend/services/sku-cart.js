'use strict';
// One existing cart_item table. Caller owns transaction; never writes product/stock/order.
const V = require('./sku-validation'),
  C = require('./sku-public-catalog');
const M = require('./money');
const R = require('./promotion-rules');
const money = (n) => V.money(String(n).includes('.') ? String(n) : String(n) + '.00');
function items(input, allowZero = false) {
  if (!Array.isArray(input) || input.length > 100)
    V.fail('SKU_CART_INPUT_INVALID', '購物車最多 100 項');
  const seen = new Set();
  return input
    .map((x) => {
      V.fields(x, ['skuId', 'quantity']);
      const id = V.id(x.skuId, 'sku');
      if (seen.has(id)) V.fail('SKU_CART_DUPLICATE', '同一規格不可重複');
      seen.add(id);
      return { skuId: id, quantity: V.integer(x.quantity, allowZero ? 0 : 1) };
    })
    .sort((a, b) => Number(a.skuId) - Number(b.skuId));
}
async function actor(c, id, lock = false) {
  const [[u]] = await c.query(
    'SELECT id,role,status,is_deleted FROM users WHERE id=?' + (lock === 'share' ? ' FOR SHARE' : lock ? ' FOR UPDATE' : ''),
    [V.id(String(id), 'actor')],
  );
  if (!u || u.status !== 'active' || Number(u.is_deleted) !== 0)
    V.fail('SKU_BUYER_UNAVAILABLE', '請重新登入有效會員', 403);
  // 訪客結帳: a guest buyer (services/guest-buyers.js) buys at the regular price.
  if (u.role === 'guest') return { id: String(u.id), role: u.role, member: false };
  if (u.role !== 'member') V.fail('SKU_BUYER_NOT_APPROVED', '管理員買方資格尚未核准', 403);
  return { id: String(u.id), role: u.role, member: true };
}
async function rows(c, owner) {
  const [all] = await c.query(
    'SELECT CAST(id AS CHAR) AS cart_item_id,product_id,quantity FROM cart_item WHERE user_id=? ORDER BY product_id,id',
    [owner],
  );
  const seen = new Set();
  for (const r of all) {
    const id = V.id(String(r.product_id), 'sku');
    V.id(r.cart_item_id, 'sku');
    V.integer(r.quantity, 1);
    if (seen.has(id)) V.fail('SKU_CART_DATA_REVIEW', '購物車有重複規格，請由管理員覆核', 503);
    seen.add(id);
  }
  if (all.length > 100) V.fail('SKU_CART_DATA_REVIEW', '購物車項目超過可處理範圍', 503);
  return all;
}
const revision = (owner, all) =>
  V.digest({ owner, rows: all.map((r) => [r.cart_item_id, String(r.product_id), r.quantity]) });
async function line(c, r, settings, member = true) {
  const base = {
    cartItemId: r.cart_item_id,
    skuId: String(r.product_id),
    quantity: r.quantity,
    productKind: null,
    fulfillmentKind: null,
    status: 'unavailable',
    blocker: 'SKU_NOT_AVAILABLE',
    familyId: null,
    name: '此商品目前無法購買',
    label: '',
    imageUrl: null,
    maxQuantity: 0,
    regularPrice: null,
    memberPrice: null,
    unitPrice: null,
    subtotal: null,
  };
  const [[p]] = await c.query(
    'SELECT CAST(family_id AS CHAR) AS family_id FROM products WHERE id=?',
    [base.skuId],
  );
  if (!p?.family_id) return { ...base, blocker: 'SKU_NOT_MAPPED' };
  let f;
  try {
    f = await C.family(c, p.family_id, { quantityPreviewLimit: settings.maxQuantity });
  } catch (e) {
    if (e.status === 404) return base;
    throw e;
  }
  const s = f.skus.find((x) => x.skuId === base.skuId);
  if (!s) return base;
  // 行銷活動: the buyer pays the lowest of the regular price, the member price (members) and the best promotion
  // price they may have (會員限定 offers reach members only). The catalog attached the offers to the option.
  const offer = (member ? s.promotion?.members : s.promotion?.all) || null;
  const best = R.lowestUnit({
    regularCents: M.parseMoneyToCents(s.regularPrice),
    memberCents: s.memberPrice === null ? null : M.parseMoneyToCents(s.memberPrice),
    isMember: member,
    promotions: offer ? [{ promotionId: offer.promotionId, cents: M.parseMoneyToCents(offer.price), membersOnly: offer.membersOnly }] : [],
  });
  const unit = M.formatCents(best.cents);
  const promotion = typeof best.source === 'object' ? { promotionId: offer.promotionId, name: offer.name, badgeText: offer.badgeText, percentOff: offer.percentOff } : null;
  const n = M.parseMoneyToCents(unit) * BigInt(r.quantity);
  if (n > M.MAX_CENTS) V.fail('SKU_CART_TOTAL_OVERFLOW', '商品金額超出範圍', 409);
  return {
    ...base,
    familyId: f.familyId,
    name: f.name,
    label: s.label,
    code: s.code,
    specDigest: V.digest(s.options),
    imageUrl: s.imageUrl || f.imageUrl,
    productKind: f.productKind,
    fulfillmentKind: 'shipping',
    regularPrice: s.regularPrice,
    memberPrice: s.memberPrice,
    unitPrice: unit,
    promotion,
    subtotal: M.formatCents(n),
    maxQuantity: s.maxQuantity,
    status:
      r.quantity <= s.maxQuantity
        ? 'available'
        : s.availability === 'sold_out'
          ? 'sold_out'
          : 'insufficient_stock',
    blocker: r.quantity <= s.maxQuantity ? null : 'SKU_QUANTITY_UNAVAILABLE',
    familyVersion: f.version,
    skuVersion: s.skuVersion,
    stockVersion: s.stockVersion,
  };
}
async function get(c, owner, settings) {
  const u = await actor(c, owner),
    all = await rows(c, u.id),
    lines = [];
  for (const r of all) lines.push(await line(c, r, settings, u.member));
  return {
    ownerId: u.id,
    member: u.member,
    revision: revision(u.id, all),
    items: lines,
    checkoutAllowed: false,
    stockReserved: false,
  };
}
async function mutate(c, owner, input, expected, key, settings) {
  const requested = items(input, true);
  if (!/^[a-f0-9]{64}$/.test(expected || ''))
    V.fail('SKU_CART_REVISION_REQUIRED', '請先重新讀取購物車', 409);
  key = V.requestKey(key);
  owner = V.id(String(owner), 'actor');
  // Shared user lock serializes legacy cart writers/checkout; do not rewrite their transaction.
  await actor(c, owner, 'share');
  const scope = 'cart-sku-v2:' + owner,
    hash = V.digest({ requested, expected });
  const [[prior]] = await c.query(
    'SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE',
    [scope, key],
  );
  if (prior) {
    if (prior.payload_hash !== hash)
      V.fail('SKU_IDEMPOTENCY_CONFLICT', '同一請求鍵不可用於不同內容', 409);
    if (!prior.result_json) V.fail('SKU_REQUEST_UNRESOLVED', '原請求結果未確認，請查詢購物車', 503);
    return {
      ...(typeof prior.result_json === 'string'
        ? JSON.parse(prior.result_json)
        : prior.result_json),
      replayed: true,
    };
  }
  const all = await rows(c, owner);
  if (revision(owner, all) !== expected)
    V.fail('SKU_CART_VERSION_CONFLICT', '購物車已變更，請重新讀取', 409);
  if (
    new Set([
      ...all.map((r) => String(r.product_id)),
      ...requested.filter((i) => i.quantity).map((i) => i.skuId),
    ]).size > 100
  )
    V.fail('SKU_CART_INPUT_INVALID', '購物車最多 100 項');
  for (const i of requested) {
    if (!i.quantity) continue;
    const l = await line(
      c,
      { cart_item_id: '1', product_id: i.skuId, quantity: i.quantity },
      settings,
    );
    if (l.status !== 'available')
      V.fail(l.blocker || 'SKU_NOT_AVAILABLE', '此規格未開放或數量不足', 409);
  }
  await c.query('INSERT INTO order_requests(scope,request_key,payload_hash) VALUES(?,?,?)', [
    scope,
    key,
    hash,
  ]);
  for (const i of requested) {
    const existing = all.find((r) => String(r.product_id) === i.skuId);
    if (!i.quantity) {
      if (existing)
        await c.query('DELETE FROM cart_item WHERE id=? AND user_id=?', [
          existing.cart_item_id,
          owner,
        ]);
    } else if (existing)
      await c.query('UPDATE cart_item SET quantity=? WHERE id=? AND user_id=?', [
        i.quantity,
        existing.cart_item_id,
        owner,
      ]);
    else
      await c.query('INSERT INTO cart_item(user_id,product_id,quantity) VALUES(?,?,?)', [
        owner,
        i.skuId,
        i.quantity,
      ]);
  }
  const result = { ...(await get(c, owner, settings)), replayed: false };
  const [saved] = await c.query(
    'UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?',
    [JSON.stringify(result), scope, key],
  );
  if (saved.affectedRows !== 1) V.fail('SKU_CART_RESULT_UNSAVED', '購物車結果未能保存', 503);
  return result;
}
async function schema(c) {
  await require('./sku-schema-contract').assertSchema(c);
  const [cols] = await c.query(
    "SELECT COLUMN_NAME,COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cart_item'",
  );
  for (const name of ['id', 'user_id', 'product_id', 'quantity'])
    if (!cols.some((r) => r.COLUMN_NAME === name && /^int(?:\(\d+\))?$/.test(r.COLUMN_TYPE)))
      V.fail('SKU_CART_SCHEMA_NOT_READY', '購物車 Schema 尚未核對', 503);
}
async function lookup(c, owner, key) {
  await actor(c, owner);
  const [[r]] = await c.query(
    'SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=?',
    ['cart-sku-v2:' + V.id(String(owner), 'actor'), V.requestKey(key)],
  );
  return r?.result_json
    ? {
        status: 'committed',
        result: typeof r.result_json === 'string' ? JSON.parse(r.result_json) : r.result_json,
        retryAllowed: false,
      }
    : { status: r ? 'unresolved' : 'not_found', retryAllowed: false };
}
module.exports = { items, actor, rows, revision, line, get, mutate, schema, money, lookup };
