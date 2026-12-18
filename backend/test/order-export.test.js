'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exportOrders, range, MAX_ROWS } = require('../services/order-export');

function pool(orders, items = [], coupons = []) {
  const sqls = [];
  return {
    sqls,
    async query(sql, args) {
      sqls.push({ sql, args });
      if (sql.includes('FROM orders o')) return [orders];
      if (sql.includes('FROM order_items')) return [items];
      if (sql.includes('FROM coupon_redemptions')) return [coupons];
      if (sql.includes('FROM order_payment_groups')) return [[]];
      if (sql.includes('FROM ecpay_payments')) return [[{ scope: 'order', order_id: '2', choose_payment: 'Credit', status: 'paid' }]];
      return [[]];
    },
  };
}

test('the range is whole Taipei days, at most 366, and refuses bad dates', () => {
  const r = range({ from: '2026-12-01', to: '2026-12-17' });
  assert.equal(r.start.toISOString(), '2026-11-30T16:00:00.000Z');
  assert.equal(r.end.toISOString(), '2026-12-17T16:00:00.000Z');
  assert.throws(() => range({ from: '2026-02-30', to: '2026-03-01' }), /開始日期/);
  assert.throws(() => range({ from: '2026-12-17', to: '2026-12-01' }), /不可早於/);
  assert.throws(() => range({ from: '2025-01-01', to: '2026-12-31' }), /366/);
  assert.throws(() => range({ from: '2026-12-01' }), /結束日期/);
});

test('one row per order: items, shipping fee, discount, how it was paid, buyer and coupon', async () => {
  const created = new Date('2026-12-16T17:30:00Z');
  const p = pool([
    { id: 1, order_no: '261217K7Q4M2', role: 'member', user_name: '王小美', receiver_name: '王小美', receiver_phone: '0912345678', receiver_email: 'a@example.test',
      receiver_address: '高雄市前鎮區演練路1號', total_amount: '1640.00', payment_method: 'bank_transfer', order_status: '已成立', payment_status: '已付款',
      cancel_reason: null, created_at: created, paid_at: null, completed_at: null, shipped_at: null },
    { id: 2, order_no: '261217NJUHZG', role: 'guest', user_name: 'guest', receiver_name: '李先生', receiver_phone: '0922', receiver_email: '', receiver_address: '',
      total_amount: '880.00', payment_method: 'bank_transfer', order_status: '已出貨', payment_status: '已付款', cancel_reason: null,
      created_at: created, paid_at: created, completed_at: null, shipped_at: '2026-12-17 02:00:00' },
  ], [
    { order_id: 1, quantity: 2, price: '790.00', name: '玫瑰保濕精華液', label: '30ml', product_snapshot: JSON.stringify({ shipping: { fee: '80.00', delivery: { label: '郵寄' } } }) },
    { order_id: 1, quantity: 1, price: '100.00', name: '化妝棉', label: null, product_snapshot: JSON.stringify({ shipping: { fee: '80.00' } }) },
    { order_id: 2, quantity: 1, price: '880.00', name: '玫瑰保濕精華液', label: '50ml', product_snapshot: null },
  ], [{ order_id: 1, code: 'WELCOME100' }]);
  const { items } = await exportOrders(p, { from: '2026-12-17', to: '2026-12-17' });
  assert.equal(items.length, 2);
  const [a, b] = items;
  assert.equal(a.orderNo, '261217K7Q4M2');
  assert.equal(a.createdAt, '2026-12-17 01:30');
  assert.equal(a.items, '玫瑰保濕精華液（30ml） ×2；化妝棉 ×1');
  assert.equal(a.quantity, 3);
  assert.equal(a.goods, 1680);
  assert.equal(a.shippingFee, 80);
  assert.equal(a.discount, 120);
  assert.equal(a.total, 1640);
  assert.equal(a.paymentMethod, '銀行轉帳');
  assert.equal(a.buyer, '會員');
  assert.equal(a.delivery, '郵寄');
  assert.equal(a.coupon, 'WELCOME100');
  assert.equal(b.paymentMethod, '信用卡');
  assert.equal(b.buyer, '訪客');
  assert.equal(b.memberName, '');
  assert.equal(b.shippedAt, '2026-12-17 10:00');
  assert.equal(b.discount, 0);
  // Filters by the given Taipei day, oldest first.
  assert.deepEqual(p.sqls[0].args.slice(0, 2).map((d) => d.toISOString()), ['2026-12-16T16:00:00.000Z', '2026-12-17T16:00:00.000Z']);
  assert.match(p.sqls[0].sql, /ORDER BY o\.created_at,o\.id LIMIT \?/);
});

test('payment and status filters', async () => {
  const row = { id: 2, order_no: 'X', role: 'member', total_amount: '880.00', payment_method: 'bank_transfer', order_status: '已成立', payment_status: '已付款', created_at: new Date() };
  const online = await exportOrders(pool([row], []), { from: '2026-12-17', to: '2026-12-17', payment: 'online', status: 'paid' });
  assert.equal(online.items.length, 1);
  const transfer = await exportOrders(pool([row], []), { from: '2026-12-17', to: '2026-12-17', payment: 'bank_transfer' });
  assert.equal(transfer.items.length, 0, 'an order paid by card is not a bank transfer');
  const p = pool([], []);
  await exportOrders(p, { from: '2026-12-17', to: '2026-12-17', payment: 'cash_on_delivery', status: 'cancelled' });
  assert.match(p.sqls[0].sql, /o\.payment_method=\?/);
  assert.match(p.sqls[0].sql, /order_status='已取消'/);
  assert.equal(p.sqls[0].args[2], 'cash_on_delivery');
  await assert.rejects(exportOrders(pool([]), { from: '2026-12-17', to: '2026-12-17', payment: 'cash' }), /付款方式/);
  await assert.rejects(exportOrders(pool([]), { from: '2026-12-17', to: '2026-12-17', status: 'x' }), /訂單狀態/);
});

test('too many orders asks for a shorter range', async () => {
  const many = Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ id: i + 1 }));
  await assert.rejects(exportOrders(pool(many), { from: '2026-01-01', to: '2026-12-17' }), /縮短日期範圍/);
});
