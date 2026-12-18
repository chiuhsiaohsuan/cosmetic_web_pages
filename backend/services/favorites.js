'use strict';
/**
 * 收藏清單 (schema 074): the products a member keeps in 我的收藏. The storefront reads the products themselves from the
 * public catalog, so a product taken off sale simply shows as unavailable there.
 */
const MAX = 200;
function fail(message, status = 400, code = 'FAVORITE_INVALID') { throw Object.assign(Error(message), { status, code }); }
const familyId = (v) => (/^[1-9][0-9]{0,18}$/.test(String(v ?? '')) ? String(v) : fail('找不到商品', 404, 'FAVORITE_NOT_FOUND'));
const missing = (e) => e?.code === 'ER_NO_SUCH_TABLE';
const unavailable = () => fail('收藏功能尚未開放', 503, 'FAVORITE_UNAVAILABLE');

/** The member's favourites, newest first. */
async function mine(c, userId) {
  try {
    const [rows] = await c.query('SELECT CAST(family_id AS CHAR) AS familyId FROM member_favorites WHERE user_id=? ORDER BY created_at DESC, family_id DESC', [userId]);
    return { familyIds: rows.map((r) => r.familyId) };
  } catch (e) { if (missing(e)) return { familyIds: [], unavailable: true }; throw e; }
}

async function add(c, userId, value, { now = new Date() } = {}) {
  const id = familyId(value);
  try {
    const [[f]] = await c.query("SELECT id FROM product_families WHERE id=? AND status='active'", [id]);
    if (!f) fail('找不到商品', 404, 'FAVORITE_NOT_FOUND');
    const [[n]] = await c.query('SELECT COUNT(*) AS n FROM member_favorites WHERE user_id=? AND family_id<>?', [userId, id]);
    if (Number(n.n) >= MAX) fail(`收藏最多 ${MAX} 項，請先移除不需要的商品`, 409, 'FAVORITE_LIMIT');
    await c.query('INSERT IGNORE INTO member_favorites(user_id,family_id,created_at) VALUES(?,?,?)', [userId, id, now]);
  } catch (e) { if (missing(e)) unavailable(); throw e; }
  return { familyId: id, favorite: true };
}

async function remove(c, userId, value) {
  const id = familyId(value);
  try { await c.query('DELETE FROM member_favorites WHERE user_id=? AND family_id=?', [userId, id]); }
  catch (e) { if (missing(e)) unavailable(); throw e; }
  return { familyId: id, favorite: false };
}

module.exports = { MAX, mine, add, remove };
