'use strict';
// 活動標籤與刪除 (schema 064) for 行銷活動 and 優惠券: campaign_tag (a short 後台-only label such as 開幕慶) and
// deleted_at (a switched-off row the admin deleted: kept for orders and redemptions, hidden from 後台 lists).
// Before 064 is applied the admin pages keep working without tags; saving a tag or deleting says the database is old.
const TABLES = new Set(['promotions', 'coupons']);
const ready = new Set(); // once a table has the columns it keeps them

async function has064(c, table) {
  if (!TABLES.has(table)) throw Error('unknown table');
  if (ready.has(table)) return true;
  try {
    await c.query(`SELECT campaign_tag,deleted_at FROM ${table} LIMIT 0`);
    ready.add(table);
    return true;
  } catch (e) {
    if (e.code === 'ER_BAD_FIELD_ERROR') return false;
    throw e;
  }
}

const schemaMissing = (code) => Object.assign(Error('資料庫尚未套用 064（活動標籤）'), { code, status: 503 });

/** An optional tag: 1-20 characters, no control characters or < >; empty means none. */
function tag(value, invalid) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalid('活動標籤格式不正確');
  const t = value.trim().replace(/\s+/g, ' ');
  if (!t) return null;
  if (Array.from(t).length > 20 || /[\u0000-\u001f\u007f<>]/.test(t)) invalid('活動標籤須為 20 字以內，不可包含 < >');
  return t;
}

/** Every tag in use on 行銷活動 and 優惠券 (not deleted), so both editors suggest the same names. Empty before 064. */
async function inUse(c) {
  if (!(await has064(c, 'promotions')) || !(await has064(c, 'coupons'))) return [];
  const [rows] = await c.query(`SELECT campaign_tag AS tag FROM promotions WHERE campaign_tag IS NOT NULL AND deleted_at IS NULL
UNION SELECT campaign_tag FROM coupons WHERE campaign_tag IS NOT NULL AND deleted_at IS NULL`);
  return [...new Set(rows.map((r) => r.tag))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
}

module.exports = { has064, schemaMissing, tag, inUse, _reset: () => ready.clear() };
