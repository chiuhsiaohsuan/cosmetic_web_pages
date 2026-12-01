const router = require('express').Router();
const s = require('../services/orders');
const M = require('../services/money');
router.use(require('../middleware/verifyToken'));
router.post(
  '/',
  s.run((req) =>
    s.transaction(async (c) => {
      if (req.paymentAmountLexicalValid === false) s.fail('Invalid payment amount format', 400);
      const b = req.body,
        o = await s.locked(c, b.order_id, req.user.id);
      if (o.payment_method === 'points') s.fail('點數兌換訂單不開放匯款申報', 409);
      if (o.payment_method === 'cash_on_delivery') s.fail('貨到付款訂單不需申報銀行匯款', 409);
      if (
        typeof b.payer_name !== 'string' ||
        !b.payer_name.trim() ||
        b.payer_name.length > 50 ||
        !/^\d{5}$/.test(b.account_last5) ||
        M.parseMoneyToCents(b.amount) !== M.parseMoneyToCents(o.total_amount)
      )
        s.fail('付款資料或金額錯誤');
      if (o.order_status !== '待付款' || o.payment_status !== '未付款')
        s.fail('此訂單不可重複申報付款', 409);
      const [r] = await c.query(
        "INSERT INTO payments (order_id,payer_name,account_last5,amount,status) VALUES (?,?,?,?,'待確認')",
        [o.id, b.payer_name, b.account_last5, M.formatCents(M.parseMoneyToCents(o.total_amount))],
      );
      await c.query("UPDATE orders SET payment_status='待確認' WHERE id=?", [o.id]);
      return { payment_id: r.insertId, order_id: o.id, message: '付款資訊已送出，等待後台確認' };
    }),
  ),
);
router.put(
  '/:id/confirm',
  require('../middleware/verifyAdmin'),
  s.run((req) =>
    s.transaction(async (c) => {
      const [rows] = await c.query('SELECT order_id FROM payments WHERE id=?', [req.params.id]);
      if (!rows.length) s.fail('找不到付款資料', 404);
      const o = await s.locked(c, rows[0].order_id);
      const [[p]] = await c.query('SELECT * FROM payments WHERE id=? FOR UPDATE', [req.params.id]);
      if (M.parseMoneyToCents(p.amount) !== M.parseMoneyToCents(o.total_amount) || !['待確認', '已確認'].includes(p.status))
        s.fail('付款狀態或金額不符');
      await s.confirmPayment(c, o);
      return { order_id: o.id, message: '付款確認成功' };
    }),
  ),
);
module.exports = router;
