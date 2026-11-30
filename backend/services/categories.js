const { fail } = require('./orders');
function input(body, creating) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || [...name].length > 50 || /[\u0000-\u001f\u007f]/.test(name))
    fail('商品分類名稱需為 1–50 字，不可含控制字元');
  if (
    creating &&
    (typeof body.slug !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.slug) ||
      body.slug.length > 80)
  )
    fail('slug 需為 1–80 字小寫英文、數字與連字號');
  if (!Number.isSafeInteger(body.sort_order) || body.sort_order < 0 || body.sort_order > 2147483647)
    fail('排序需為非負整數');
  if (typeof body.is_active !== 'boolean' || typeof body.show_in_nav !== 'boolean')
    fail('啟用與導覽設定需為布林值');
  return {
    name,
    slug: body.slug,
    sort_order: body.sort_order,
    is_active: body.is_active,
    show_in_nav: body.show_in_nav,
  };
}
// Lock the category before product writes, matching category rename lock ordering.
async function forProduct(c, id, productId) {
  if (!/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)))
    fail('請選擇有效的商品分類');
  const [[snapshot]] = await c.query('SELECT group_id FROM product_categories WHERE id=?', [id]);
  let group;
  if (snapshot?.group_id != null) {
    [[group]] = await c.query('SELECT * FROM product_category_groups WHERE id=? FOR UPDATE', [snapshot.group_id]);
  }
  const [[category]] = await c.query('SELECT * FROM product_categories WHERE id=? FOR UPDATE', [
    id,
  ]);
  if (!category) fail('商品分類不存在');
  if (String(snapshot?.group_id ?? null) !== String(category.group_id ?? null)) fail('分類已被修改，請重新載入',409);
  let current;
  if (productId !== undefined) {
    [[current]] = await c.query('SELECT * FROM products WHERE id=? FOR UPDATE', [productId]);
    if (!current) fail('找不到商品', 404);
  }
  if ((!category.is_active || (category.group_id != null && !group?.is_active)) && Number(current?.category_id) !== Number(category.id))
    fail('此商品分類已停用，請選擇啟用分類');
  return { category, current };
}
module.exports = { input, forProduct };
