const router = require('express').Router();
const s = require('../services/orders');
router.use(require('../middleware/verifyToken'));
router.get(
  '/:user_id',
  s.run(async (req) => {
    if (Number(req.params.user_id) !== Number(req.user.id)) s.fail('找不到購物車', 404);
    const [rows] = await s.pool.query(
      "SELECT p.*,c.id AS id,p.id AS product_id,c.quantity FROM cart_item c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.catalog_visibility='public' AND p.fulfillment_type='physical'",
      [req.user.id],
    );
    return rows.map(row => ({...row,...require('../services/product-pricing').quote(row, true)}));
  }),
);
// Lock the member row, also used by checkout, to serialize inserts and checkout.
const mutate = (fn) =>
  s.run((req) =>
    s.transaction(async (c) => {
      await c.query('SELECT id FROM users WHERE id=? FOR UPDATE', [req.user.id]);
      return fn(c, req);
    }),
  );
// Absolute quantities make an explicitly repeated guest-cart merge safe from double addition.
router.put('/set-items', mutate(async (c, req) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 100) s.fail('購物車商品無效');
  const quantities = new Map();
  for (const item of items) {
    const id = Number(item?.product_id), q = item?.quantity;
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(q) || q <= 0 || quantities.has(id)) s.fail('商品及數量無效');
    quantities.set(id,q);
  }
  for (const [id,q] of [...quantities].sort((a,b)=>a[0]-b[0])) {
    const [[p]] = await c.query('SELECT * FROM products WHERE id=? FOR UPDATE',[id]);
    require('../services/sku-legacy-guard').product(p);
    if (!p || p.status !== 'active' || !require('../services/product-catalog').cashEligible(p) || p.stock < q) s.fail('商品未上架或庫存不足',409);
  }
  for (const [id,q] of [...quantities].sort((a,b)=>a[0]-b[0])) {
    await c.query('DELETE FROM cart_item WHERE user_id=? AND product_id=?',[req.user.id,id]);
    await c.query('INSERT INTO cart_item(user_id,product_id,quantity) VALUES (?,?,?)',[req.user.id,id,q]);
  }
  return {message:'購物車已合併'};
}));
router.post(
  '/add',
  mutate(async (c, req) => {
    const { product_id, quantity = 1 } = req.body;
    if (
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      !Number.isSafeInteger(Number(product_id)) ||
      Number(product_id) <= 0
    )
      s.fail('商品及數量無效');
    const [[p]] = await c.query("SELECT * FROM products WHERE id=? AND status='active' AND catalog_visibility='public' AND fulfillment_type='physical'", [
      product_id,
    ]);
    require('../services/sku-legacy-guard').product(p);
    const [rows] = await c.query(
      'SELECT id,quantity FROM cart_item WHERE user_id=? AND product_id=? FOR UPDATE',
      [req.user.id, product_id],
    );
    if (!p || quantity + rows.reduce((n, r) => n + r.quantity, 0) > p.stock) s.fail('庫存不足');
    if (rows.length)
      await c.query('UPDATE cart_item SET quantity=quantity+? WHERE id=? AND user_id=?', [
        quantity,
        rows[0].id,
        req.user.id,
      ]);
    else
      await c.query('INSERT INTO cart_item(user_id,product_id,quantity) VALUES (?,?,?)', [
        req.user.id,
        product_id,
        quantity,
      ]);
    return { message: '購物車已更新' };
  }),
);
router.put(
  '/update/:id',
  mutate(async (c, req) => {
    const q = req.body.quantity;
    if (!Number.isSafeInteger(q) || q <= 0) s.fail('數量必須為正整數');
    const [[item]] = await c.query(
      'SELECT p.stock,p.*,c.quantity FROM cart_item c JOIN products p ON p.id=c.product_id WHERE c.id=? AND c.user_id=?',
      [req.params.id, req.user.id],
    );
    if (!item) s.fail('找不到購物車項目', 404);
    require('../services/sku-legacy-guard').product(item);
    if(!require('../services/product-catalog').cashEligible(item))s.fail('此商品不提供一般現金結帳',409);
    if (q > item.stock) s.fail('庫存不足');
    await c.query('UPDATE cart_item SET quantity=? WHERE id=? AND user_id=?', [
      q,
      req.params.id,
      req.user.id,
    ]);
    return { message: '購物車已更新' };
  }),
);
router.delete(
  '/:id',
  mutate(async (c, req) => {
    const [r] = await c.query('DELETE FROM cart_item WHERE id=? AND user_id=?', [
      req.params.id,
      req.user.id,
    ]);
    if (!r.affectedRows) s.fail('找不到購物車項目', 404);
    return { message: '已刪除' };
  }),
);
module.exports = router;
