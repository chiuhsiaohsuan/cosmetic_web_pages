'use strict';
/**
 * 低庫存提醒 (schema 072): product options on sale (physical, active, in an active product) whose stock is at or below
 * the admin's threshold. Stock 0 is listed as 已售完. Each row also says how many members wait for 到貨通知.
 * Before 072 the threshold is the default and cannot be saved.
 */
const DEFAULT_THRESHOLD = 5;
const MAX_THRESHOLD = 9999;
const MAX_ITEMS = 500;
const missing = (e) => e?.code === 'ER_NO_SUCH_TABLE';
function fail(message, status = 400) { throw Object.assign(Error(message), { status }); }

async function threshold(c) {
  try {
    const [[row]] = await c.query('SELECT threshold FROM stock_alert_settings WHERE id=1');
    return { threshold: row ? Number(row.threshold) : DEFAULT_THRESHOLD, saved: !!row, available: true };
  } catch (e) { if (missing(e)) return { threshold: DEFAULT_THRESHOLD, saved: false, available: false }; throw e; }
}

async function list(c) {
  const t = await threshold(c);
  const [rows] = await c.query(
    `SELECT CAST(p.id AS CHAR) AS skuId,CAST(p.family_id AS CHAR) AS familyId,f.name,p.variant_label AS label,p.product_code AS code,p.stock
     FROM products p JOIN product_families f ON f.id=p.family_id
     WHERE p.status='active' AND f.status='active' AND p.fulfillment_type='physical' AND p.stock<=?
     ORDER BY p.stock,f.name,p.id LIMIT ?`, [t.threshold, MAX_ITEMS + 1]);
  const waiting = new Map();
  if (rows.length && t.available) {
    try {
      const [w] = await c.query('SELECT CAST(sku_id AS CHAR) AS skuId,COUNT(*) AS n FROM restock_requests WHERE notified_at IS NULL AND sku_id IN (?) GROUP BY sku_id',
        [rows.map((r) => r.skuId)]);
      for (const r of w) waiting.set(r.skuId, Number(r.n));
    } catch (e) { if (!missing(e)) throw e; }
  }
  const items = rows.slice(0, MAX_ITEMS).map((r) => ({ ...r, stock: Number(r.stock), waiting: waiting.get(r.skuId) ?? 0 }));
  return { ...t, low: items.filter((i) => i.stock > 0).length, soldOut: items.filter((i) => i.stock <= 0).length, more: rows.length > MAX_ITEMS, items };
}

async function save(c, body, adminId, now = new Date()) {
  const v = body?.threshold;
  if (!Number.isInteger(v) || v < 0 || v > MAX_THRESHOLD) fail(`門檻請輸入 0 到 ${MAX_THRESHOLD} 的整數`);
  try {
    await c.query('INSERT INTO stock_alert_settings(id,threshold,updated_by,updated_at) VALUES(1,?,?,?) ON DUPLICATE KEY UPDATE threshold=VALUES(threshold),updated_by=VALUES(updated_by),updated_at=VALUES(updated_at)',
      [v, adminId, now]);
  } catch (e) { if (missing(e)) fail('低庫存門檻尚未開放設定', 503); throw e; }
  return { threshold: v, saved: true, available: true };
}

module.exports = { DEFAULT_THRESHOLD, MAX_THRESHOLD, threshold, list, save };
