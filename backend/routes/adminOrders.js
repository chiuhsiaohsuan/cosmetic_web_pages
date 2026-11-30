const router = require('express').Router();
const s = require('../services/orders');
router.use(require('../middleware/verifyToken'), require('../middleware/verifyAdmin'));
router.get(
  '/',
  s.run(async (req) => {
    const page = Math.max(1, parseInt(req.query.page) || 1),
      limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 10));
    const filters = { all: '1=1', ongoing: "order_status NOT IN ('已完成','已取消')", history: "order_status='已完成'", cancelled: "order_status='已取消'" };
    const scope = req.query.scope || 'all';
    if (!Object.hasOwn(filters, scope)) s.fail('無效訂單分區');
    const type = req.query.type || 'all';
    if (!['all', 'points_redemption', 'cash'].includes(type)) s.fail('無效訂單類型');
    let where = filters[scope] + (type === 'points_redemption' ? " AND payment_method='points'" : type === 'cash' ? " AND payment_method<>'points'" : '');
    const args=[];
    if(req.query.order_id){where+=' AND id=?';args.push(require('../services/admin-id-filter').adminId(req.query.order_id));}
    const [[count]] = args.length ? await s.pool.query(`SELECT COUNT(*) AS total FROM orders WHERE ${where}`,args) : await s.pool.query(`SELECT COUNT(*) AS total FROM orders WHERE ${where}`);
    const [rows] = await s.pool.query(
      `SELECT id FROM orders WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
      [...args,limit, (page - 1) * limit],
    );
    return {
      data: await Promise.all(rows.map((o) => s.detail(o.id))),
      total: count.total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(count.total / limit)),
    };
  }),
);
router.get(
  '/:id',
  s.run((req) => s.detail(req.params.id)),
);
router.post(
  '/',
  s.run((req) =>
    s.create(req.body, req.body.user_id || null, true, req.get('Idempotency-Key'), req.user.id),
  ),
);
router.put(
  '/:id/status',
  s.run((req) => s.status(req.params.id, req.body, undefined, true)),
);
router.put(
  '/:id/shipment',
  s.run((req) => s.shipment(req.params.id, req.body)),
);
router.post(
  '/:id/dispatch',
  s.run((req) => s.shipment(req.params.id, { expected_dispatch_version: req.body?.expected_dispatch_version }, true)),
);
module.exports = router;
