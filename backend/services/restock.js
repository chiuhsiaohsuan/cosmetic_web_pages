'use strict';
/**
 * 到貨通知 (schema 072): a member asks to be told when a sold-out product variant (SKU, a products row) is back.
 * The commerce worker sends one notice (in-app; LINE only if COMMERCE_LINE_KINDS lists restock_available) when the SKU
 * is on sale and in stock again, and records notified_at; asking again later starts a new request.
 */
const MAX_OPEN = 50;
const ON_SALE = "p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical' AND f.status='active'";
function fail(message, status = 400, code = 'RESTOCK_INVALID') { throw Object.assign(Error(message), { status, code }); }
const skuId = (v) => /^[1-9][0-9]{0,9}$/.test(String(v ?? '')) ? Number(v) : fail('找不到商品', 404, 'RESTOCK_SKU_NOT_FOUND');
const missing = (e) => e?.code === 'ER_NO_SUCH_TABLE';

/** The SKUs this member waits for (not yet notified). */
async function mine(c, userId) {
  try {
    const [rows] = await c.query('SELECT CAST(sku_id AS CHAR) AS skuId FROM restock_requests WHERE user_id=? AND notified_at IS NULL ORDER BY id', [userId]);
    return { skuIds: rows.map((r) => r.skuId) };
  } catch (e) { if (missing(e)) return { skuIds: [], unavailable: true }; throw e; }
}

async function subscribe(c, userId, value, { now = new Date() } = {}) {
  const id = skuId(value);
  const [[p]] = await c.query(`SELECT p.stock FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND ${ON_SALE}`, [id]);
  if (!p) fail('找不到商品', 404, 'RESTOCK_SKU_NOT_FOUND');
  if (Number(p.stock) > 0) fail('這個規格目前有現貨，可以直接購買', 409, 'RESTOCK_IN_STOCK');
  try {
    const [[open]] = await c.query('SELECT COUNT(*) AS n FROM restock_requests WHERE user_id=? AND notified_at IS NULL AND sku_id<>?', [userId, id]);
    if (Number(open.n) >= MAX_OPEN) fail(`到貨通知最多登記 ${MAX_OPEN} 項，請先取消不需要的項目`, 409, 'RESTOCK_LIMIT');
    await c.query('INSERT INTO restock_requests(user_id,sku_id,created_at) VALUES(?,?,?) ON DUPLICATE KEY UPDATE created_at=IF(notified_at IS NULL,created_at,VALUES(created_at)),notified_at=NULL',
      [userId, id, now]);
  } catch (e) { if (missing(e)) fail('到貨通知尚未開放', 503, 'RESTOCK_UNAVAILABLE'); throw e; }
  return { skuId: String(id), subscribed: true };
}

async function unsubscribe(c, userId, value) {
  const id = skuId(value);
  try { await c.query('DELETE FROM restock_requests WHERE user_id=? AND sku_id=?', [userId, id]); }
  catch (e) { if (missing(e)) fail('到貨通知尚未開放', 503, 'RESTOCK_UNAVAILABLE'); throw e; }
  return { skuId: String(id), subscribed: false };
}

/** Worker: notify the requests whose SKU is back (at most `limit` per run). Returns how many were sent. */
async function notifyBack(c, { now = new Date(), limit = 100 } = {}) {
  let rows;
  try {
    [rows] = await c.query(`SELECT r.id,r.user_id AS userId,CAST(p.family_id AS CHAR) AS familyId,f.name,p.variant_label AS label,
DATE_FORMAT(r.created_at,'%Y%m%d%H%i%s%f') AS stamp FROM restock_requests r JOIN products p ON p.id=r.sku_id JOIN product_families f ON f.id=p.family_id
JOIN users u ON u.id=r.user_id WHERE r.notified_at IS NULL AND p.stock>0 AND ${ON_SALE} AND u.status='active' AND u.is_deleted=0 ORDER BY r.id LIMIT ? FOR UPDATE`, [limit]);
  } catch (e) { if (missing(e)) return 0; throw e; }
  const N = require('./commerce-notifications');
  for (const r of rows) {
    await N.enqueue(c, { userId: r.userId, kind: 'restock_available', eventKey: `restock:${r.id}:${r.stamp}`,
      details: { familyId: r.familyId, productName: r.label ? `${r.name}（${r.label}）` : r.name } });
    await c.query('UPDATE restock_requests SET notified_at=? WHERE id=?', [now, r.id]);
  }
  return rows.length;
}

module.exports = { MAX_OPEN, mine, subscribe, unsubscribe, notifyBack };
