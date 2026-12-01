const express = require('express');
const { pool, run, transaction, fail } = require('../services/orders');
const { groupId, input } = require('../services/category-groups');
const publicRouter = express.Router(),
  adminRouter = express.Router();
const booleanRow = (row) => ({
  ...row,
  is_active: !!row.is_active,
  show_in_nav: !!row.show_in_nav,
  ...(row.category_count === undefined ? {} : { category_count: Number(row.category_count) }),
});
const list = async (admin) => {
  const [rows] = await pool.query(
    `SELECT g.*,(SELECT COUNT(*) FROM product_categories c WHERE c.group_id=g.id) AS category_count FROM product_category_groups g ${admin ? '' : 'WHERE g.is_active=1'} ORDER BY g.sort_order,g.id`,
  );
  return rows.map(booleanRow);
};
publicRouter.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
publicRouter.get(
  '/',
  run(() => list(false)),
);
publicRouter.get(
  '/:slug',
  run(async (req) => {
    const [[row]] = await pool.query('SELECT * FROM product_category_groups WHERE slug=?', [
      req.params.slug,
    ]);
    if (!row) fail('找不到母分類', 404);
    return booleanRow(row);
  }),
);
adminRouter.use(require('../middleware/verifyToken'), require('../middleware/verifyAdmin'));
adminRouter.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
adminRouter.get(
  '/',
  run(() => list(true)),
);
const mutation = (fn) =>
  run(async (req) => {
    try {
      return await transaction((c) => fn(c, req));
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') fail('母分類名稱或 slug 已存在', 409);
      if (err.code === 'ER_ROW_IS_REFERENCED_2') fail('母分類仍有子分類，請先移轉子分類', 409);
      throw err;
    }
  });
adminRouter.post(
  '/',
  mutation(async (c, req) => {
    const b = input(req.body, true);
    const [r] = await c.query(
      'INSERT INTO product_category_groups(name,slug,sort_order,is_active,show_in_nav) VALUES(?,?,?,?,?)',
      [b.name, b.slug, b.sort_order, b.is_active, b.show_in_nav],
    );
    return { id: r.insertId, message: '母分類已新增' };
  }),
);
adminRouter.put(
  '/:id',
  mutation(async (c, req) => {
    const id = groupId(req.params.id),
      b = input(req.body, false);
    const [[row]] = await c.query('SELECT * FROM product_category_groups WHERE id=? FOR UPDATE', [
      id,
    ]);
    if (!row) fail('找不到母分類', 404);
    await require('../services/sku-legacy-guard').taxonomy(c,id,'group');
    if (req.body.slug !== undefined && req.body.slug !== row.slug) fail('既有 slug 不可修改');
    await c.query(
      'UPDATE product_category_groups SET name=?,sort_order=?,is_active=?,show_in_nav=? WHERE id=?',
      [b.name, b.sort_order, b.is_active, b.show_in_nav, id],
    );
    return { id, message: '母分類已儲存' };
  }),
);
adminRouter.delete(
  '/:id',
  mutation(async (c, req) => {
    const id = groupId(req.params.id);
    const [[row]] = await c.query('SELECT id FROM product_category_groups WHERE id=? FOR UPDATE', [
      id,
    ]);
    if (!row) fail('找不到母分類', 404);
    // Same group -> category lock order as reassignment. FK also protects concurrent insert.
    await require('../services/sku-legacy-guard').taxonomy(c,id,'group');
    const [children] = await c.query(
      'SELECT id FROM product_categories WHERE group_id=? LIMIT 1 FOR UPDATE',
      [id],
    );
    if (children.length) fail('母分類仍有子分類（包含已停用），請先移轉子分類', 409);
    await c.query('DELETE FROM product_category_groups WHERE id=?', [id]);
    return { id, message: '母分類已刪除' };
  }),
);
module.exports = { publicRouter, adminRouter };
