'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { report, buckets } = require('../services/sales-report');

function pool(handlers) {
  const log = [];
  return { log, query: async (sql, args) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  } };
}

test('every day (or month past 62 days) of the Taipei range is a bucket, so days without sales show as 0', () => {
  const { range } = require('../services/order-export');
  const r = range({ from: '2026-12-01', to: '2026-12-03' });
  assert.deepEqual(buckets(r.start, r.end, false), ['2026-12-01', '2026-12-02', '2026-12-03']);
  const y = range({ from: '2026-01-15', to: '2026-03-02' });
  assert.deepEqual(buckets(y.start, y.end, true), ['2026-01', '2026-02', '2026-03']);
});

test('銷售報表 counts paid, not cancelled, non-points orders on the Taipei day they were paid', async () => {
  const p = pool([
    [/FROM orders o LEFT JOIN users u/, () => [[
      { id: 1, user_id: 5, role: 'member', total_amount: '1200.00', paid_at: new Date('2026-12-01T17:30:00Z'), payment_method: 'bank_transfer' }, // 12/02 01:30 Taipei
      { id: 2, user_id: 5, role: 'member', total_amount: '800.00', paid_at: new Date('2026-12-02T03:00:00Z'), payment_method: 'cash_on_delivery' },
      { id: 3, user_id: 8, role: 'guest', total_amount: '500.50', paid_at: new Date('2026-12-03T03:00:00Z'), payment_method: 'bank_transfer' },
    ]]],
    [/SELECT DISTINCT o.user_id/, () => [[]]],
    [/FROM coupon_redemptions/, () => [[{ n: 1, revenue: '1200.00', discount: '100' }]]],
    [/ecpay_payments|order_payment_groups/, () => [[]]],
    [/FROM order_items oi JOIN orders o/, () => [[{ family_id: '7', name: 'PDRN 精華', quantity: '3', revenue: '2400.00' }]]],
    [/FROM commerce_refunds/, () => [[{ n: 1, amount: '300.00' }]]],
  ]);
  const r = await report(p, { from: '2026-12-01', to: '2026-12-03' });
  for (const want of [/payment_status='已付款'/, /order_status<>'已取消'/, /payment_method<>'points'/, /paid_at>=\? AND o\.paid_at<\?/])
    assert.match(p.log[0].sql, want);
  assert.deepEqual(r.totals, { revenue: 2500.5, orders: 3, average: 834, refunds: 300, refundCount: 1, net: 2200.5 });
  assert.equal(r.unit, 'day');
  assert.deepEqual(r.series, [
    { period: '2026-12-01', revenue: 0, orders: 0 },
    { period: '2026-12-02', revenue: 2000, orders: 2 },
    { period: '2026-12-03', revenue: 500.5, orders: 1 },
  ]);
  assert.deepEqual(r.methods.map((m) => [m.method, m.revenue, m.orders]), [['銀行轉帳', 1700.5, 2], ['超商取貨付款', 800, 1]]);
  assert.match(p.log.find((x) => /FROM order_items/.test(x.sql)).sql, /product_kind='fixed_physical'/); // 熱銷商品: general goods only
  assert.deepEqual(r.top, [{ familyId: '7', name: 'PDRN 精華', quantity: 3, revenue: 2400 }]);
  // 會員分析: member 5 bought twice in the range and never before (新客, counted as repeat); order 3 was a guest's.
  const c = r.customers;
  assert.equal(c.members, 1);
  assert.deepEqual([c.guestOrders, c.guestRevenue], [1, 500.5]);
  assert.deepEqual(c.newCustomers, { members: 1, orders: 2, revenue: 2000 });
  assert.deepEqual(c.returning, { members: 0, orders: 0, revenue: 0 });
  assert.equal(c.repeatRate, 100);
  assert.deepEqual(c.bands.map((b) => b.orders), [0, 2, 1, 0, 0, 0]);
  assert.deepEqual(c.coupons, { orders: 1, revenue: 1200, discount: 100 });
});

test('會員分析: a member who bought before the range is a 回購客', async () => {
  const p = pool([
    [/FROM orders o LEFT JOIN users u/, () => [[
      { id: 1, user_id: 5, role: 'member', total_amount: '1000.00', paid_at: new Date('2026-12-02T03:00:00Z'), payment_method: 'bank_transfer' },
      { id: 2, user_id: 6, role: 'member', total_amount: '600.00', paid_at: new Date('2026-12-02T04:00:00Z'), payment_method: 'bank_transfer' },
    ]]],
    [/SELECT DISTINCT o.user_id/, (_s, a) => { assert.deepEqual(a[0], ['5', '6']); return [[{ user_id: 5 }]]; }],
    [/FROM coupon_redemptions/, () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); }],
    [/ecpay_payments|order_payment_groups/, () => [[]]],
    [/FROM order_items oi JOIN orders o/, () => [[]]],
    [/FROM commerce_refunds/, () => [[{ n: 0, amount: 0 }]]],
  ]);
  const c = (await report(p, { from: '2026-12-01', to: '2026-12-03' })).customers;
  assert.deepEqual(c.returning, { members: 1, orders: 1, revenue: 1000 });
  assert.deepEqual(c.newCustomers, { members: 1, orders: 1, revenue: 600 });
  assert.equal(c.repeatRate, 50);
  assert.deepEqual(c.coupons, { orders: 0, revenue: 0, discount: 0 });
});

test('no sales: zero totals and no product query; a bad range is refused before any SQL', async () => {
  const p = pool([[/FROM orders o LEFT JOIN users u/, () => [[]]], [/FROM commerce_refunds/, () => [[{ n: 0, amount: 0 }]]]]);
  const r = await report(p, { from: '2026-12-01', to: '2026-12-01' });
  assert.equal(r.totals.average, 0);
  assert.equal(p.log.length, 2);
  await assert.rejects(report(p, { from: '2026-12-05', to: '2026-12-01' }), /結束日期/);
  await assert.rejects(report(p, { from: '2025-01-01', to: '2026-12-01' }), /366/);
});
