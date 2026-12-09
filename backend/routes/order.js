const router = require('express').Router();
const s = require('../services/orders');
const { categoryFor, validCategory } = require('../services/member-order-category');
router.use(require('../middleware/verifyToken'));
router.post(
  '/',
  s.run((req) => s.create(req.body, req.user.id, false, req.get('Idempotency-Key'))),
);
router.get(
  '/my',
  s.run(async (req) => {
    const category = req.query.category ?? 'all';
    if (!validCategory(category)) s.fail('無效訂單分類', 400);
    const [rows] = await s.pool.query(
      'SELECT id FROM orders WHERE user_id=? ORDER BY created_at DESC',
      [req.user.id],
    );
    const orders = await Promise.all(rows.map((o) => s.detail(o.id, req.user.id)));
    return orders
      .map((o) => ({ ...o, member_category: categoryFor(o) }))
      .filter((o) => category === 'all' || o.member_category === category);
  }),
);
router.get(
  '/:id',
  s.run((req) => s.detail(req.params.id, req.user.id)),
);
router.get(
  '/:id/shipments',
  s.run(async (req) => (await s.detail(req.params.id, req.user.id)).shipments),
);
// 綠界物流: the pickup store closed and the member picked another one on the store map.
router.post(
  '/:id/logistics/store',
  s.run((req) => {
    if (!/^[1-9]\d{0,9}$/.test(String(req.params.id))) s.fail('找不到訂單', 404);
    return require('../services/ecpay-orders').changeStore(s.pool, Number(req.params.id), req.body, { userId: req.user.id });
  }),
);
router.put(
  '/:id/status',
  s.run((req) => s.status(req.params.id, req.body, req.user.id)),
);
module.exports = router;
