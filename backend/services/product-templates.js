'use strict';
const content = require('./product-content');
const { fail } = require('./orders');
function input(body) {
  if (
    !body ||
    Object.keys(body).some((k) => !['name', 'layout'].includes(k)) ||
    typeof body.name !== 'string' ||
    !body.name.trim() ||
    body.name.trim().length > 80 ||
    /[\u0000-\u001f\u007f]/.test(body.name)
  )
    fail('請填寫 1～80 字的範本名稱');
  const layout = content.parse(body.layout);
  if (!layout) fail('請提供範本內容');
  return { name: body.name.trim(), layout };
}
async function query(pool, sql, args = []) {
  try {
    return await pool.query(sql, args);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') fail('範本儲存尚未完成資料庫準備', 503);
    if (e.code === 'ER_DUP_ENTRY') fail('範本名稱已存在，請使用其他名稱', 409);
    throw e;
  }
}
async function list(pool) {
  const [rows] = await query(
    pool,
    'SELECT CAST(id AS CHAR) AS id,name,layout FROM product_content_templates ORDER BY created_at DESC,id DESC LIMIT 200',
  );
  return { items: rows.map((r) => ({ ...r, layout: content.parse(r.layout) })) };
}
async function save(pool, body, actor) {
  const b = input(body);
  const [r] = await query(
    pool,
    'INSERT INTO product_content_templates(name,layout,created_by,created_at) VALUES(?,?,?,UTC_TIMESTAMP(3))',
    [b.name, JSON.stringify(b.layout), actor],
  );
  return { id: String(r.insertId), ...b };
}
async function remove(pool, id) {
  const [r] = await query(pool, 'DELETE FROM product_content_templates WHERE id=?', [id]);
  if (!r.affectedRows) fail('找不到範本', 404);
  return { message: '範本已刪除' };
}
module.exports = { input, list, save, remove };
