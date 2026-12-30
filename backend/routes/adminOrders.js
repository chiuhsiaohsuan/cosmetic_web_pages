const router = require('express').Router();
const s = require('../services/orders');
router.use(require('../middleware/verifyToken'), require('../middleware/verifyAdmin'));
// The customer's delivery method lives in the order item snapshots: general orders under
// shipping.delivery, points-mall orders under delivery. Older orders have none.
const DELIVERY_CODE = `COALESCE(JSON_UNQUOTE(JSON_EXTRACT(oi.product_snapshot,'$.shipping.delivery.code')),JSON_UNQUOTE(JSON_EXTRACT(oi.product_snapshot,'$.delivery.code')))`;
const DELIVERY_LABEL = `COALESCE(JSON_UNQUOTE(JSON_EXTRACT(oi.product_snapshot,'$.shipping.delivery.label')),JSON_UNQUOTE(JSON_EXTRACT(oi.product_snapshot,'$.delivery.label')))`;
const DELIVERY_CODE_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;
// The 寄送方式 filter: every open shipping method (one carrier per row, in the 配送方式 order, 0 when no order uses
// it), then methods that only old orders used, then orders without a recorded method.
async function deliveryList(rows) {
  const counts = new Map(rows.map((r) => [r.code ?? 'none', { label: r.label, total: Number(r.total) }]));
  let methods = [];
  try {
    [methods] = await s.pool.query('SELECT code,label FROM shipping_methods WHERE is_active=1 ORDER BY sort_order,id');
  } catch (e) { if (e.code && e.code !== 'ER_NO_SUCH_TABLE') throw e; } // before schema 050: counts only
  const list = methods.map((m) => ({ code: m.code, label: m.label, total: counts.get(m.code)?.total ?? 0 }));
  for (const [code, r] of counts)
    if (code !== 'none' && !list.some((x) => x.code === code)) list.push({ code, label: r.label, total: r.total });
  if (counts.has('none')) list.push({ code: 'none', label: '未記錄寄送方式', total: counts.get('none').total });
  return list;
}
// 綠界物流, several orders at once: the list to work through, booking one by one, one label page per carrier.
const Logistics = require('../services/ecpay-orders');
router.get('/logistics/pending', s.run(() => Logistics.pending(s.pool)));
// 代收對帳: 超商取貨付款 collected (picked up) in a Taipei date range, to check against ECPay's payouts.
router.get('/cod-collections', s.run((req) => Logistics.codCollections(s.pool, req.query)));
// 代收對帳 checked against ECPay (one query per parcel; read only).
router.post('/cod-collections/reconcile', s.run((req) => Logistics.codReconcile(s.pool, req.body || {})));
router.post('/logistics/book-batch', s.run((req) => Logistics.bookMany(s.pool, req.body)));
router.post('/logistics/print-batch', s.run((req) => Logistics.printMany(s.pool, req.body)));
// 訂單匯出: orders placed in a Taipei date range, one row each, for the admin's CSV / Excel file (read only).
router.get('/export', s.run((req) => require('../services/order-export').exportOrders(s.pool, req.query)));
// 銷售報表: paid, not cancelled orders in a Taipei date range — totals, each day / month, payment methods, best sellers.
router.get('/sales-report', s.run((req) => require('../services/sales-report').report(s.pool, req.query)));
// 出貨單 / 揀貨單: ?ids=1,2,3 or every order ready to ship (at most 100).
router.get('/packing-slips', s.run((req) => require('../services/packing-slips').slips(s.pool, req.query)));
router.get(
  '/',
  s.run(async (req) => {
    const page = Math.max(1, parseInt(req.query.page) || 1),
      limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 10));
    const filters = {
      all: '1=1',
      ongoing: "order_status NOT IN ('已完成','已取消')",
      // Ready to pack: established, paid (or cash on delivery / points), not yet handed to the carrier.
      // Treatment orders are never shipped, so they are not listed here.
      to_ship: "order_status='已成立' AND (payment_status='已付款' OR payment_method IN ('cash_on_delivery','points')) AND NOT EXISTS (SELECT 1 FROM commerce_order_terms ct WHERE ct.order_id=orders.id AND ct.kind='service')",
      history: "order_status='已完成'",
      cancelled: "order_status='已取消'",
    };
    const scope = req.query.scope || 'all';
    if (!Object.hasOwn(filters, scope)) s.fail('無效訂單分區');
    const type = req.query.type || 'all';
    // 超商取貨付款: all of them, those still to be collected (not yet picked up), and those returned unclaimed.
    const types = {
      all: '', points_redemption: " AND payment_method='points'", cash: " AND payment_method<>'points'",
      cod: " AND payment_method='cash_on_delivery'",
      cod_awaiting: " AND payment_method='cash_on_delivery' AND payment_status='未付款' AND order_status IN ('已成立','已出貨')",
      cod_returned: " AND payment_method='cash_on_delivery' AND order_status='已取消' AND cancel_reason=?",
    };
    if (!Object.hasOwn(types, type)) s.fail('無效訂單類型');
    let where = filters[scope] + types[type];
    const args = type === 'cod_returned' ? [require('../services/payment-settings').COD_RETURN_REASON] : [];
    if(req.query.order_id){const no=require('../services/admin-id-filter').orderNoPrefix(req.query.order_id);if(no){where+=' AND order_no LIKE ?';args.push(no+'%');}else{where+=' AND id=?';args.push(require('../services/admin-id-filter').adminId(req.query.order_id));}}
    // Delivery counts follow every filter except the delivery one, so the chips show what each choice would list.
    const baseWhere = where, baseArgs = [...args];
    const delivery = req.query.delivery;
    if (delivery !== undefined && delivery !== '') {
      if (delivery === 'none') where += ` AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=orders.id AND ${DELIVERY_CODE} IS NOT NULL)`;
      else {
        if (typeof delivery !== 'string' || !DELIVERY_CODE_PATTERN.test(delivery)) s.fail('無效寄送方式');
        where += ` AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=orders.id AND ${DELIVERY_CODE}=?)`;
        args.push(delivery);
      }
    }
    const [[count]] = await s.pool.query(`SELECT COUNT(*) AS total FROM orders WHERE ${where}`, args);
    const [rows] = await s.pool.query(
      `SELECT id FROM orders WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
      [...args,limit, (page - 1) * limit],
    );
    const [deliveryRows] = await s.pool.query(
      `SELECT d.code,COALESCE((SELECT sm.label FROM shipping_methods sm WHERE sm.code=d.code LIMIT 1),MAX(d.label)) AS label,COUNT(*) AS total FROM (SELECT orders.id,(SELECT ${DELIVERY_CODE} FROM order_items oi WHERE oi.order_id=orders.id AND ${DELIVERY_CODE} IS NOT NULL LIMIT 1) AS code,(SELECT ${DELIVERY_LABEL} FROM order_items oi WHERE oi.order_id=orders.id AND ${DELIVERY_CODE} IS NOT NULL LIMIT 1) AS label FROM orders WHERE ${baseWhere}) d GROUP BY d.code ORDER BY d.code IS NULL,d.code`,
      baseArgs,
    );
    return {
      data: await withOnline(await Promise.all(rows.map((o) => s.detail(o.id)))),
      total: count.total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(count.total / limit)),
      deliveries: await deliveryList(deliveryRows),
    };
  }),
);
router.get(
  '/:id',
  s.run(async (req) => (await withOnline([await s.detail(req.params.id)]))[0]),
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
// 綠界金流 (066): how each order was paid online (paid, or an ATM account / 超商代碼 still waiting), and its 合併付款
// group (052), for 付款方式.
// Display only: if it cannot be read, the orders are listed without it.
async function withOnline(orders) {
  let online = new Map(), groups = new Map(), stored = new Map();
  const ids = orders.map((o) => String(o.id));
  try {
    online = await require('../services/ecpay-payments').latestForOrders(s.pool, ids);
    groups = await require('../services/payment-groups').forOrders(s.pool, ids);
    stored = await require('../services/stored-value').usesFor(s.pool, ids);
  } catch (e) { console.error({ event: 'admin_orders_online_payment_failed', code: e.code || 'UNKNOWN' }); }
  return orders.map((o) => ({ ...o, online_payment: online.get(String(o.id)) || null, payment_group: groups.get(String(o.id)) || null, stored_value: stored.get(String(o.id)) || null }));
}
// 綠界物流: book the parcel, the label form (posted by the admin's browser to ECPay), the latest status.
const L = require('../services/ecpay-orders');
const orderId = (v) => { if (!/^[1-9]\d{0,9}$/.test(String(v))) s.fail('找不到訂單', 404); return Number(v); };
router.post('/:id/logistics/book', s.run((req) => L.book(s.pool, orderId(req.params.id), req.body)));
router.post('/:id/logistics/print', s.run((req) => L.printForm(s.pool, orderId(req.params.id))));
router.post('/:id/logistics/refresh', s.run((req) => L.refresh(s.pool, orderId(req.params.id))));
// The pickup store closed: send the member's new store to ECPay again, or record one changed in ECPay's back office.
router.post('/:id/logistics/store', s.run((req) => L.changeStore(s.pool, orderId(req.params.id), req.body, { admin: true })));
router.post(
  '/:id/dispatch',
  s.run((req) => s.shipment(req.params.id, { expected_dispatch_version: req.body?.expected_dispatch_version }, true)),
);
module.exports = router;
