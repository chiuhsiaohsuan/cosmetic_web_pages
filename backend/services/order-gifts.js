'use strict';
// 滿額贈 (schema 075): the gift an order got, and the gift's stock. The order takes the gift's quantity in the same
// transaction (the quote already chose a gift that had stock; if it ran out meanwhile the buyer confirms again); a
// cancelled order gives it back once. Before 075 nothing is recorded (no gift is ever offered then).
const V = require('./sku-validation');

const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');

async function record(c, orderId, gift) {
  const [r] = await c.query('UPDATE promotions SET gift_stock=gift_stock-? WHERE id=? AND kind=\'gift\' AND (gift_stock IS NULL OR gift_stock>=?)',
    [gift.quantity, gift.promotionId, gift.quantity]);
  if (r.affectedRows !== 1) V.fail('SKU_ORDER_TOTAL_MISMATCH', '滿額贈品已送完，請重新確認', 409);
  await c.query('INSERT INTO order_gifts(order_id,promotion_id,gift_name,quantity,created_at) VALUES(?,?,?,?,UTC_TIMESTAMP(3))',
    [orderId, gift.promotionId, gift.giftName, gift.quantity]);
}

/** Gives the gift of a cancelled order back to its stock, once. */
async function release(c, orderId) {
  let rows;
  try {
    [rows] = await c.query('SELECT CAST(promotion_id AS CHAR) AS promotion_id,quantity FROM order_gifts WHERE order_id=? AND returned_at IS NULL FOR UPDATE', [orderId]);
  } catch (e) {
    if (missing(e)) return { released: false };
    throw e;
  }
  for (const g of rows) {
    await c.query('UPDATE order_gifts SET returned_at=UTC_TIMESTAMP(3) WHERE order_id=? AND promotion_id=? AND returned_at IS NULL', [orderId, g.promotion_id]);
    await c.query('UPDATE promotions SET gift_stock=gift_stock+? WHERE id=? AND gift_stock IS NOT NULL', [Number(g.quantity), g.promotion_id]);
  }
  return { released: rows.length > 0 };
}

/** Gifts of these orders (for 後台 lists and 出貨單): Map orderId -> [{ name, quantity, returned }]. */
async function forOrders(c, orderIds) {
  const out = new Map();
  if (!orderIds.length) return out;
  let rows;
  try {
    [rows] = await c.query('SELECT CAST(order_id AS CHAR) AS order_id,gift_name,quantity,returned_at FROM order_gifts WHERE order_id IN (?) ORDER BY order_id,promotion_id', [orderIds.map(String)]);
  } catch (e) {
    if (missing(e)) return out;
    throw e;
  }
  for (const r of rows) out.set(r.order_id, [...(out.get(r.order_id) || []), { name: r.gift_name, quantity: Number(r.quantity), returned: !!r.returned_at }]);
  return out;
}

module.exports = { record, release, forOrders };
