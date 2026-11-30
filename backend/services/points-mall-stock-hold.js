'use strict';
// Unmounted unit: the caller owns the transaction, authorization, catalog locks, idempotency,
// schema verification and the point-hold/order/audit writes. A partial unit must never commit.
// One stock hold exists per order item. Every operation locks, in this fixed order: order,
// point hold, all order items (id asc), all stock holds (item id asc), then products (id asc).
// Stock is decremented only by reserve and restored only by release; consume never touches stock.
const V = require('./sku-validation');
const R = require('./points-repository');
const Read = require('./points-mall-mysql-read-store');

function fail(code, status = 503) { throw Object.assign(Error(code), { code, status }); }
function nonnegative(value) {
  if (!/^(0|[1-9]\d*)$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647)
    fail('POINTS_STOCK_HOLD_DATA_INVALID');
  return Number(value);
}
function stockVersion(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(value) ||
      BigInt(value) > 18446744073709551615n) fail('POINTS_STOCK_HOLD_DATA_INVALID');
  return value;
}
function clockTime(clock) {
  const at = clock();
  if (!(at instanceof Date) || !Number.isFinite(at.getTime()) || at.getUTCFullYear() < 1000 || at.getUTCFullYear() > 9999)
    fail('POINTS_STOCK_HOLD_CLOCK_INVALID');
  return at;
}
const byId = key => (a, b) => (BigInt(a[key]) < BigInt(b[key]) ? -1 : BigInt(a[key]) > BigInt(b[key]) ? 1 : 0);
const holdKey = (orderId, itemId) => `points-mall-hold:${orderId}:${itemId}`;
const releaseKey = (orderId, itemId) => `points-mall-hold-release:${orderId}:${itemId}`;

function checkInput(requestHash, clock) {
  if (typeof requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(requestHash) || typeof clock !== 'function')
    fail('POINTS_STOCK_HOLD_INPUT_INVALID', 400);
}

async function lockContext(c, userId, orderId, expectedState) {
  const [[order]] = await c.query('SELECT CAST(user_id AS CHAR) AS userId,payment_method FROM orders WHERE id=? FOR UPDATE', [orderId]);
  if (!order || order.userId !== userId || order.payment_method !== 'points') fail('POINTS_STOCK_HOLD_ORDER_INVALID');
  const [[pointHold]] = await c.query(`SELECT CAST(user_id AS CHAR) AS userId,state,points,CAST(debit_txn_id AS CHAR) AS debitTxnId,
DATE_FORMAT(finalized_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS finalizedAt
FROM points_mall_point_holds WHERE order_id=? FOR UPDATE`, [orderId]);
  if (!pointHold || pointHold.userId !== userId || pointHold.state !== expectedState) fail('POINTS_STOCK_HOLD_POINTS_INVALID');
  return pointHold;
}

async function lockOrderItems(c, orderId) {
  const [rows] = await c.query(`SELECT CAST(id AS CHAR) AS itemId,CAST(order_id AS CHAR) AS orderId,CAST(product_id AS CHAR) AS skuId,quantity
FROM order_items WHERE order_id=? ORDER BY id FOR SHARE`, [orderId]);
  const items = (rows || []).map(row => {
    V.id(row.itemId, 'sku'); V.id(row.skuId, 'sku');
    if (row.orderId !== orderId) fail('POINTS_STOCK_HOLD_ITEM_INVALID');
    return { itemId: row.itemId, skuId: row.skuId, quantity: nonnegative(row.quantity) };
  }).sort(byId('itemId'));
  return items;
}

async function lockProducts(c, skuIds) {
  const products = new Map();
  for (const skuId of [...new Set(skuIds)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))) {
    const [[product]] = await c.query('SELECT stock,CAST(stock_version AS CHAR) AS stockVersion FROM products WHERE id=? FOR UPDATE', [skuId]);
    if (!product) fail('POINTS_STOCK_HOLD_PRODUCT_INVALID');
    products.set(skuId, { stock: nonnegative(product.stock), version: stockVersion(product.stockVersion) });
  }
  return products;
}

async function insertMovement(c, p, type, sign, item, key, requestHash, actorId, reason, at) {
  const before = p.stock, after = before + sign * item.quantity, next = V.increment(p.version);
  const [changed] = sign < 0
    ? await c.query('UPDATE products SET stock=stock-?,stock_version=stock_version+1 WHERE id=? AND stock>=? AND stock_version=?',
      [item.quantity, item.skuId, item.quantity, p.version])
    : await c.query('UPDATE products SET stock=stock+?,stock_version=stock_version+1 WHERE id=? AND stock_version=?',
      [item.quantity, item.skuId, p.version]);
  if (changed.affectedRows !== 1) fail('POINTS_STOCK_HOLD_CONFLICT', 409);
  const [movement] = await c.query(`INSERT INTO sku_inventory_movements
(product_id,movement_type,delta,stock_before,stock_after,stock_version_after,order_item_id,event_key,request_hash,actor_user_id,reason,created_at)
VALUES(?,'${type}',?,?,?,?,?,?,?,?,?,?)`,
  [item.skuId, sign * item.quantity, before, after, next, item.itemId, key, requestHash, actorId, reason, R.sqlUtc(at)]);
  if (movement.affectedRows !== 1) fail('POINTS_STOCK_HOLD_WRITE_UNCONFIRMED');
  const [[inserted]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
  p.stock = after; p.version = next;
  return { movementId: V.id(inserted?.id), stockVersion: next };
}

// Reserve one or several items of an order. Each item gets its own movement and stock hold.
// requireAll makes the call fail unless it covers every order item with the exact quantity.
async function reserveItems(c, { userId, orderId, items, requestHash }, clock, requireAll) {
  V.id(userId, 'actor'); V.id(orderId, 'sku');
  checkInput(requestHash, clock);
  if (!Array.isArray(items) || !items.length) fail('POINTS_STOCK_HOLD_INPUT_INVALID', 400);
  for (const item of items) { V.id(item?.itemId, 'sku'); V.id(item.skuId, 'sku'); V.integer(item.quantity, 1); }
  const wanted = [...items].sort(byId('itemId'));
  if (new Set(wanted.map(i => i.itemId)).size !== wanted.length) fail('POINTS_STOCK_HOLD_INPUT_INVALID', 400);
  await lockContext(c, userId, orderId, 'active');
  const orderItems = await lockOrderItems(c, orderId);
  const [prior] = await c.query(`SELECT CAST(order_item_id AS CHAR) AS itemId FROM points_mall_stock_holds
WHERE order_id=? ORDER BY order_item_id FOR UPDATE`, [orderId]);
  const held = new Set((prior || []).map(row => row.itemId));
  if (wanted.some(i => held.has(i.itemId))) fail('POINTS_STOCK_HOLD_ALREADY_EXISTS', 409);
  const known = new Map(orderItems.map(i => [i.itemId, i]));
  for (const item of wanted) {
    const row = known.get(item.itemId);
    if (!row || row.skuId !== item.skuId || row.quantity !== item.quantity) fail('POINTS_STOCK_HOLD_ITEM_INVALID');
  }
  if (requireAll && (wanted.length !== orderItems.length || held.size)) fail('POINTS_STOCK_HOLD_INCOMPLETE', 409);
  const products = await lockProducts(c, wanted.map(i => i.skuId));
  const need = new Map();
  for (const item of wanted) need.set(item.skuId, (need.get(item.skuId) || 0) + item.quantity);
  for (const [skuId, quantity] of need) if (products.get(skuId).stock < quantity) fail('OUT_OF_STOCK', 409);
  const at = clockTime(clock), out = [];
  for (const item of wanted) {
    const moved = await insertMovement(c, products.get(item.skuId), 'mall_hold', -1, item,
      holdKey(orderId, item.itemId), requestHash, userId, 'Points mall stock reservation', at);
    const [saved] = await c.query(`INSERT INTO points_mall_stock_holds
(order_id,user_id,order_item_id,product_id,quantity,hold_movement_id,state,created_at,finalized_at)
VALUES(?,?,?,?,?,?,'active',?,NULL)`, [orderId, userId, item.itemId, item.skuId, item.quantity, moved.movementId, R.sqlUtc(at)]);
    if (saved.affectedRows !== 1) fail('POINTS_STOCK_HOLD_WRITE_UNCONFIRMED');
    out.push({ orderId, itemId: item.itemId, skuId: item.skuId, quantity: item.quantity, movementId: moved.movementId,
      stockVersion: moved.stockVersion, createdAt: at.toISOString() });
  }
  return out;
}

// Single item; other items of the order may be reserved by later calls. The caller must then
// prove coverage with assertComplete before reporting the order as reserved.
async function reserve(c, { userId, orderId, itemId, skuId, quantity, requestHash }, { clock = () => new Date() } = {}) {
  const [hold] = await reserveItems(c, { userId, orderId, items: [{ itemId, skuId, quantity }], requestHash }, clock, false);
  return hold;
}

// Reserves every item of the order in one call (all-or-nothing within the caller's transaction).
async function reserveAll(c, { userId, orderId, items, requestHash }, { clock = () => new Date() } = {}) {
  return { orderId, holds: await reserveItems(c, { userId, orderId, items, requestHash }, clock, true) };
}

// Locks and verifies every stock hold of the order against its order items and original movement.
// All holds must share one state; a mixed order is never reported as complete.
async function loadHolds(c, userId, orderId, withProducts) {
  const items = await lockOrderItems(c, orderId);
  const [rows] = await c.query(`SELECT CAST(user_id AS CHAR) AS userId,CAST(order_item_id AS CHAR) AS itemId,
CAST(product_id AS CHAR) AS skuId,quantity,CAST(hold_movement_id AS CHAR) AS movementId,
CAST(debit_txn_id AS CHAR) AS debitTxnId,CAST(release_movement_id AS CHAR) AS releaseMovementId,state,
DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt
FROM points_mall_stock_holds WHERE order_id=? ORDER BY order_item_id FOR UPDATE`, [orderId]);
  const holds = [...(rows || [])].sort(byId('itemId'));
  if (!holds.length || holds.some(h => h.userId !== userId)) fail('POINTS_STOCK_HOLD_NOT_ACTIVE', 409);
  const state = holds[0].state;
  if (holds.some(h => h.state !== state)) fail('POINTS_STOCK_HOLD_PARTIAL', 409);
  if (!['active', 'consumed', 'released'].includes(state)) fail('POINTS_STOCK_HOLD_DATA_INVALID');
  if (holds.length !== items.length || holds.some((h, i) => h.itemId !== items[i].itemId)) fail('POINTS_STOCK_HOLD_INCOMPLETE', 409);
  const out = [];
  for (let i = 0; i < holds.length; i++) {
    const hold = holds[i], item = items[i];
    V.id(hold.skuId, 'sku'); V.id(hold.movementId);
    const quantity = nonnegative(hold.quantity), createdAt = Read.instant(hold.createdAt);
    if (!quantity || !createdAt) fail('POINTS_STOCK_HOLD_DATA_INVALID');
    if (item.skuId !== hold.skuId || item.quantity !== quantity) fail('POINTS_STOCK_HOLD_ITEM_INVALID');
    const debit = hold.debitTxnId ?? null, released = hold.releaseMovementId ?? null;
    if ((state === 'active' && (debit || released)) || (state === 'consumed' && (!debit || released)) ||
        (state === 'released' && (debit || !released))) fail('POINTS_STOCK_HOLD_DATA_INVALID');
    const [[original]] = await c.query(`SELECT CAST(product_id AS CHAR) AS skuId,movement_type AS type,delta,
stock_before AS stockBefore,stock_after AS stockAfter,CAST(order_item_id AS CHAR) AS itemId,event_key AS eventKey
FROM sku_inventory_movements WHERE id=? FOR SHARE`, [hold.movementId]);
    if (!original || original.skuId !== hold.skuId || original.itemId !== hold.itemId ||
        original.type !== 'mall_hold' || original.eventKey !== holdKey(orderId, hold.itemId) ||
        Number(original.delta) !== -quantity || nonnegative(original.stockBefore) - quantity !== nonnegative(original.stockAfter))
      fail('POINTS_STOCK_HOLD_MOVEMENT_INVALID');
    out.push({ itemId: hold.itemId, skuId: hold.skuId, quantity, createdAt, debitTxnId: debit });
  }
  const products = withProducts ? await lockProducts(c, out.map(h => h.skuId)) : null;
  return { holds: out, state, products };
}

// Proves the order's stock holds cover every order item exactly, all in the expected state.
async function assertComplete(c, { userId, orderId, state = 'active' }) {
  V.id(userId, 'actor'); V.id(orderId, 'sku');
  const result = await loadHolds(c, userId, orderId, false);
  if (result.state !== state) fail('POINTS_STOCK_HOLD_NOT_ACTIVE', 409);
  return { orderId, state, items: result.holds.map(({ itemId, skuId, quantity }) => ({ itemId, skuId, quantity })) };
}

// Caller must prove cancellation/expiry is allowed and atomically release points, correct any
// refund debt, update the order and record audit/idempotency; releasing stock alone is unsafe.
// Creates the single order-level release event, then releases every item with its own movement.
async function release(c, { userId, orderId, actorId, requestHash }, { clock = () => new Date() } = {}) {
  V.id(userId, 'actor'); V.id(orderId, 'sku');
  if (actorId !== null) V.id(actorId, 'actor');
  checkInput(requestHash, clock);
  await lockContext(c, userId, orderId, 'active');
  const { holds, state, products } = await loadHolds(c, userId, orderId, true);
  if (state !== 'active') fail('POINTS_STOCK_HOLD_NOT_ACTIVE', 409);
  const at = clockTime(clock);
  if (holds.some(h => at.toISOString() < h.createdAt)) fail('POINTS_STOCK_HOLD_CLOCK_INVALID');
  const back = new Map();
  for (const h of holds) back.set(h.skuId, (back.get(h.skuId) || 0) + h.quantity);
  for (const [skuId, quantity] of back) if (products.get(skuId).stock + quantity > 2147483647) fail('POINTS_STOCK_HOLD_DATA_INVALID');
  const [event] = await c.query(`INSERT INTO points_mall_hold_release_events(order_id,user_id,request_key,released_at)
VALUES(?,?,?,?)`, [orderId, userId, requestHash, R.sqlUtc(at)]);
  if (event.affectedRows !== 1) fail('POINTS_STOCK_HOLD_WRITE_UNCONFIRMED');
  const items = [];
  for (const h of holds) {
    const moved = await insertMovement(c, products.get(h.skuId), 'mall_hold_release', 1, h,
      releaseKey(orderId, h.itemId), requestHash, actorId, 'Points mall stock reservation released', at);
    const [saved] = await c.query(`UPDATE points_mall_stock_holds SET state='released',finalized_at=?,release_movement_id=?,release_order_id=?
WHERE order_item_id=? AND order_id=? AND user_id=? AND state='active' AND release_movement_id IS NULL`,
    [R.sqlUtc(at), moved.movementId, orderId, h.itemId, orderId, userId]);
    if (saved.affectedRows !== 1) fail('POINTS_STOCK_HOLD_CONFLICT', 409);
    items.push({ itemId: h.itemId, skuId: h.skuId, quantity: h.quantity, movementId: moved.movementId, stockVersion: moved.stockVersion });
  }
  return { orderId, items, releasedAt: at.toISOString() };
}

// Call only after consuming the points in the same transaction, before recording the receipt and
// final order state. Authorization, payment verification and idempotency remain caller-owned.
async function consume(c, { userId, orderId }, { clock = () => new Date() } = {}) {
  V.id(userId, 'actor'); V.id(orderId, 'sku');
  if (typeof clock !== 'function') fail('POINTS_STOCK_HOLD_INPUT_INVALID', 400);
  const pointHold = await lockContext(c, userId, orderId, 'consumed');
  const debitTxnId = V.id(pointHold.debitTxnId), points = nonnegative(pointHold.points), finalizedAt = Read.instant(pointHold.finalizedAt);
  if (!points || !finalizedAt) fail('POINTS_STOCK_HOLD_POINTS_INVALID');
  const { holds, state } = await loadHolds(c, userId, orderId, false);
  if (state !== 'active') fail('POINTS_STOCK_HOLD_NOT_ACTIVE', 409);
  const [[debit]] = await c.query(`SELECT CAST(user_id AS CHAR) AS userId,CAST(order_id AS CHAR) AS orderId,
type,pending_delta AS pendingDelta,available_delta AS availableDelta,debt_delta AS debtDelta
FROM points_transactions WHERE id=? FOR SHARE`, [debitTxnId]);
  if (!debit || debit.userId !== userId || debit.orderId !== orderId || debit.type !== 'redeem' ||
      Number(debit.pendingDelta) !== 0 || Number(debit.availableDelta) !== -points || Number(debit.debtDelta) !== 0)
    fail('POINTS_STOCK_HOLD_DEBIT_INVALID');
  const [original] = await c.query(`SELECT CAST(lot_id AS CHAR) AS lotId,points FROM points_mall_point_hold_lots
WHERE order_id=? AND user_id=? ORDER BY lot_id`, [orderId, userId]);
  const [allocations] = await c.query(`SELECT CAST(lot_id AS CHAR) AS lotId,points FROM points_allocations
WHERE txn_id=? ORDER BY lot_id`, [debitTxnId]);
  if (!original.length || original.length !== allocations.length) fail('POINTS_STOCK_HOLD_DEBIT_INVALID');
  let total = 0;
  for (let i = 0; i < original.length; i++) {
    V.id(original[i].lotId);
    const amount = nonnegative(original[i].points);
    if (!amount || original[i].lotId !== allocations[i].lotId || nonnegative(allocations[i].points) !== amount)
      fail('POINTS_STOCK_HOLD_DEBIT_INVALID');
    total += amount;
    if (total > 2147483647) fail('POINTS_STOCK_HOLD_DEBIT_INVALID');
  }
  if (total !== points) fail('POINTS_STOCK_HOLD_DEBIT_INVALID');
  const at = clockTime(clock), now = at.toISOString();
  if (now < finalizedAt || holds.some(h => now < h.createdAt)) fail('POINTS_STOCK_HOLD_CLOCK_INVALID');
  const items = [];
  for (const h of holds) {
    const [changed] = await c.query(`UPDATE points_mall_stock_holds SET state='consumed',finalized_at=?,debit_txn_id=?
WHERE order_item_id=? AND order_id=? AND user_id=? AND state='active' AND release_movement_id IS NULL AND debit_txn_id IS NULL`,
    [R.sqlUtc(at), debitTxnId, h.itemId, orderId, userId]);
    if (changed.affectedRows !== 1) fail('POINTS_STOCK_HOLD_CONFLICT', 409);
    items.push({ itemId: h.itemId, skuId: h.skuId, quantity: h.quantity });
  }
  return { orderId, items, debitTxnId, consumedAt: now };
}
// Member-limit usage for a SKU across single- and multi-SKU mall orders. Post-038 candidate only:
// it reads order_items (not the sidecar's product_id) and ignores cancelled/expired reservations.
// Pre-022 legacy rows without an order item fall back to the sidecar's own quantity.
async function memberUsage(c, { userId, productId }) {
  V.id(userId, 'actor'); V.id(productId, 'sku');
  const [[row]] = await c.query(`SELECT CAST(COUNT(*) AS CHAR) AS requests,CAST(COALESCE(SUM(u.units),0) AS CHAR) AS units FROM (
SELECT r.order_id,SUM(i.quantity) AS units FROM points_redemption_orders r JOIN orders o ON o.id=r.order_id
JOIN order_items i ON i.order_id=r.order_id
WHERE r.user_id=? AND i.product_id=? AND o.cancelled_at IS NULL AND r.payment_state NOT IN ('cancelled','expired','linked_released') GROUP BY r.order_id
UNION ALL
SELECT r.order_id,r.quantity FROM points_redemption_orders r
WHERE r.user_id=? AND r.product_id=? AND r.order_item_id IS NULL AND r.payment_state='legacy'
AND NOT EXISTS (SELECT 1 FROM order_items x WHERE x.order_id=r.order_id)) u`,
  [userId, productId, userId, productId]);
  return { requests: Number(row.requests), units: Number(row.units) };
}
// Authorized unshipped refund only; the caller refunds points and closes the order atomically.
// Consumed hold rows stay immutable. Stable per-item return movements prove the return once.
async function refund(c, { userId, orderId, actorId, requestHash }, { clock = () => new Date() } = {}) {
  V.id(userId, 'actor'); V.id(orderId, 'sku'); V.id(actorId, 'actor'); checkInput(requestHash, clock);
  const pointHold = await lockContext(c, userId, orderId, 'consumed');
  const { holds, state, products } = await loadHolds(c, userId, orderId, true);
  if (state !== 'consumed') fail('POINTS_STOCK_HOLD_NOT_CONSUMED', 409);
  const at = clockTime(clock), back = new Map();
  const finalizedAt = Read.instant(pointHold.finalizedAt);
  if (!finalizedAt || at.toISOString() < finalizedAt || holds.some(h => at.toISOString() < h.createdAt))
    fail('POINTS_STOCK_HOLD_CLOCK_INVALID');
  for (const h of holds) back.set(h.skuId, (back.get(h.skuId) || 0) + h.quantity);
  for (const [skuId, quantity] of back)
    if (products.get(skuId).stock + quantity > 2147483647) fail('POINTS_STOCK_HOLD_DATA_INVALID');
  const items = [];
  for (const h of holds) {
    const key = `points-mall-refund:${orderId}:${h.itemId}`;
    const [prior] = await c.query('SELECT id FROM sku_inventory_movements WHERE event_key=? FOR SHARE', [key]);
    if (prior.length) fail('POINTS_STOCK_REFUND_ALREADY_EXISTS', 409);
    items.push(await insertMovement(c, products.get(h.skuId), 'approved_return', 1, h, key, requestHash, actorId,
      'Unshipped points mall refund', at));
  }
  return { orderId, items };
}
module.exports = { reserve, reserveAll, assertComplete, release, consume, refund, memberUsage };
