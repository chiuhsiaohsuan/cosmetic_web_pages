const express = require('express');
const { pool, transaction, fail, run } = require('../services/orders');
const { input } = require('../services/categories');
const { groupId, lockGroup } = require('../services/category-groups');
const publicRouter = express.Router(),
  adminRouter = express.Router();
const fields =
  'c.id,c.name,c.slug,c.sort_order,c.is_active,c.show_in_nav,c.created_at,c.updated_at,c.group_id,g.name AS group_name,g.slug AS group_slug,g.is_active AS group_is_active,g.show_in_nav AS group_show_in_nav,g.sort_order AS group_sort_order';
const from = 'product_categories c LEFT JOIN product_category_groups g ON g.id=c.group_id';
const list = async (admin) => {
  const [rows] = await pool.query(
    `SELECT ${fields},(SELECT COUNT(*) FROM products p WHERE p.category_id=c.id ${admin ? '' : "AND p.status='active' AND p.catalog_visibility='public' AND p.fulfillment_type='physical'"}) AS product_count FROM ${from} ${admin ? '' : 'WHERE c.is_active=1 AND (g.id IS NULL OR g.is_active=1)'} ORDER BY c.sort_order,c.id`,
  );
  return rows.map((row) => ({
    ...row,
    product_count: Number(row.product_count),
    is_active: !!row.is_active,
    show_in_nav: !!row.show_in_nav,
  }));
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
    const [[row]] = await pool.query(`SELECT ${fields} FROM ${from} WHERE c.slug=?`, [
      req.params.slug,
    ]);
    if (!row) fail('找不到商品分類', 404);
    return { ...row, is_active: !!row.is_active && (row.group_id == null || !!row.group_is_active), show_in_nav: !!row.show_in_nav };
  }),
);
adminRouter.use(require('../middleware/verifyToken'), require('../middleware/verifyAdmin'));
adminRouter.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
adminRouter.get(
  '/unmapped',
  run(async () => {
    const [rows] = await pool.query(
      'SELECT id,name,category FROM products WHERE category_id IS NULL ORDER BY id',
    );
    return rows;
  }),
);
adminRouter.get(
  '/',
  run(() => list(true)),
);
function mutation(fn) {
  return run(async (req) => {
    try {
      return await transaction((c) => fn(c, req));
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') fail('商品分類名稱或 slug 已存在', 409);
      throw err;
    }
  });
}
adminRouter.post(
  '/',
  mutation(async (c, req) => {
    const b = input(req.body, true);
    const group = groupId(req.body.group_id);
    await lockGroup(c, group);
    const [r] = await c.query(
      'INSERT INTO product_categories(name,slug,sort_order,is_active,show_in_nav,group_id) VALUES(?,?,?,?,?,?)',
      [b.name, b.slug, b.sort_order, b.is_active, b.show_in_nav, group],
    );
    return { id: r.insertId, message: '商品分類已新增' };
  }),
);
adminRouter.put(
  '/:id',
  mutation(async (c, req) => {
    if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id)))
      fail('商品分類編號無效');
    const b = input(req.body, false);
    // Read old parent without locking, lock requested parent first, then verify snapshot.
    const [[snapshot]] = await c.query('SELECT group_id FROM product_categories WHERE id=?', [req.params.id]);
    if (!snapshot) fail('找不到商品分類', 404);
    const group = req.body.group_id === undefined ? groupId(snapshot.group_id) : groupId(req.body.group_id);
    await lockGroup(c, group, snapshot.group_id);
    const [[row]] = await c.query('SELECT * FROM product_categories WHERE id=? FOR UPDATE', [
      req.params.id,
    ]);
    if (!row) fail('找不到商品分類', 404);
    if (String(row.group_id) !== String(snapshot.group_id)) fail('分類已被修改，請重新載入',409);
    await require('../services/sku-legacy-guard').taxonomy(c,row.id);
    if (req.body.slug !== undefined && req.body.slug !== row.slug) fail('既有 slug 不可修改');
    await c.query(
      'UPDATE product_categories SET name=?,sort_order=?,is_active=?,show_in_nav=?,group_id=? WHERE id=?',
      [b.name, b.sort_order, b.is_active, b.show_in_nav, group, row.id],
    );
    await c.query(
      'UPDATE products SET category=? WHERE category_id=? AND BINARY category<>BINARY ?',
      [b.name, row.id, b.name],
    );
    return { id: row.id, message: '商品分類已儲存' };
  }),
);
adminRouter.delete(
  '/:id',
  mutation(async (c, req) => {
    if (!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(Number(req.params.id)))
      fail('商品分類編號無效');
    // Same parent lock as product creation/reassignment: serialize the emptiness check.
    const [[category]] = await c.query('SELECT id FROM product_categories WHERE id=? FOR UPDATE', [
      req.params.id,
    ]);
    if (!category) fail('找不到商品分類', 404);
    await require('../services/sku-legacy-guard').taxonomy(c,category.id);
    const [products] = await c.query(
      'SELECT id FROM products WHERE category_id=? LIMIT 1 FOR UPDATE',
      [category.id],
    );
    if (products.length)
      fail('此分類仍有商品引用（包含已下架商品），請先移轉商品分類，或保留並停用此分類', 409);
    try {
      await c.query('DELETE FROM product_categories WHERE id=?', [category.id]);
    } catch (err) {
      if (err.code === 'ER_ROW_IS_REFERENCED_2') fail('此分類仍有商品引用，無法刪除', 409);
      throw err;
    }
    return { id: category.id, message: '商品分類已刪除' };
  }),
);
module.exports = { publicRouter, adminRouter };
