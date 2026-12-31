'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { report, buckets } = require('../services/sales-report');

const noTreatments = [/FROM orders o JOIN service_entitlements e/, () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); }];
function pool(handlers) {
  const log = [];
  return { log, query: async (sql, args) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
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
    [/tier AS k FROM users/, () => [[{ id: '5', k: 'blue' }]]],
    [/signup_source AS k FROM users/, () => [[{ id: '5', k: 'social' }]]],
    noTreatments,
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
  // 會員等級 (now) and 得知管道: only members' orders, groups without orders are kept (a 未填寫 group only when used).
  assert.deepEqual(c.byTier.map((g) => [g.label, g.members, g.orders, g.revenue, g.average]), [['白鑽', 0, 0, 0, 0], ['藍鑽', 1, 2, 2000, 1000], ['紅鑽', 0, 0, 0, 0]]);
  assert.deepEqual(c.bySource.find((g) => g.key === 'social'), { key: 'social', label: '社群媒體', members: 1, orders: 2, revenue: 2000, average: 1000 });
  assert.equal(c.bySource.length, 4);
  assert.equal(r.treatments, null); // before 080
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
    [/tier AS k FROM users/, () => { throw Object.assign(Error('no'), { code: 'ER_BAD_FIELD_ERROR' }); }],
    [/signup_source AS k FROM users/, () => [[{ id: '5', k: null }, { id: '6', k: 'friend' }]]],
    noTreatments,
  ]);
  const c = (await report(p, { from: '2026-12-01', to: '2026-12-03' })).customers;
  assert.deepEqual(c.returning, { members: 1, orders: 1, revenue: 1000 });
  assert.deepEqual(c.newCustomers, { members: 1, orders: 1, revenue: 600 });
  assert.equal(c.repeatRate, 50);
  assert.deepEqual(c.coupons, { orders: 0, revenue: 0, discount: 0 });
  assert.equal(c.byTier, null); // before 084
  assert.deepEqual(c.bySource.filter((g) => g.orders).map((g) => [g.key, g.revenue]), [['friend', 600], ['none', 1000]]);
});

test('no sales: zero totals and no product query; a bad range is refused before any SQL', async () => {
  const p = pool([[/FROM orders o LEFT JOIN users u/, () => [[]]], [/FROM commerce_refunds/, () => [[{ n: 0, amount: 0 }]]], noTreatments]);
  const r = await report(p, { from: '2026-12-01', to: '2026-12-01' });
  assert.equal(r.totals.average, 0);
  assert.equal(p.log.length, 5); // orders, refunds, treatments (the 療程 part still shows sessions and unused sessions), 儲值金 moves and balances
  await assert.rejects(report(p, { from: '2026-12-05', to: '2026-12-01' }), /結束日期/);
  await assert.rejects(report(p, { from: '2025-01-01', to: '2026-12-01' }), /366/);
});

test('療程分析: 單堂 / 包堂 sold, sessions done, unused paid sessions at the 包堂均價, and 體驗券 → 包堂', async () => {
  const p = pool([
    [/FROM orders o LEFT JOIN users u/, () => [[]]],
    [/FROM commerce_refunds/, () => [[{ n: 0, amount: 0 }]]],
    [/FROM orders o JOIN service_entitlements e/, (sql) => { assert.match(sql, /payment_status='已付款'/); return [[
      { id: '3', name: '水光', singles: '2', packages: '1', singleRevenue: '3000.00', packageRevenue: '12500.00' }]]; }],
    [/FROM service_session_logs l JOIN service_entitlements e/, () => [[{ id: '3', n: '4' }, { id: '9', n: '1' }]]],
    [/WHERE e.status IN \('available','booked'\)/, () => [[
      // 5 paid + 1 free, 2 used: 3 paid left at 2500 = 7500, 1 free left.
      { id: '50', productId: '3', name: '水光', total: 6, used: 2, bonus: 1, goodsPaid: '12500.00', refundedGoods: '0.00' }]]],
    [/SELECT name FROM products WHERE id=\?/, () => [[{ name: '淨膚' }]]],
    [/mc.source='first_treatment'/, () => [[{ members: '4', converted: '1' }]]],
  ]);
  const t = (await report(p, { from: '2026-12-01', to: '2026-12-31' })).treatments;
  assert.deepEqual([t.singles, t.packages, t.revenue, t.sessionsDone], [2, 1, 15500, 5]);
  assert.deepEqual(t.outstanding, { orders: 1, paidSessions: 3, bonusSessions: 1, value: 7500 });
  assert.deepEqual(t.trial, { members: 4, converted: 1, rate: 25 });
  assert.deepEqual(t.byTreatment.map((r) => [r.name, r.revenue, r.sessionsDone, r.openSessions, r.openValue]), [['水光', 15500, 4, 4, 7500], ['淨膚', 0, 1, 0, 0]]);
});

test('儲值金: 期間儲值 split 線上 / 門市, use net of returns, 退還, and what members hold now', async () => {
  const p = pool([
    [/FROM orders o LEFT JOIN users u/, () => [[]]],
    [/FROM commerce_refunds/, () => [[{ n: 0, amount: 0 }]]],
    noTreatments,
    [/FROM stored_value_entries e LEFT JOIN stored_value_topups t/, (sql, args) => { assert.equal(args.length, 2); return [[
      { kind: 'topup', via: 'online', n: 2, members: 2, principal: '15000', bonus: '1500' },
      { kind: 'topup', via: 'shop', n: 1, members: 1, principal: '10000', bonus: '1500' },
      { kind: 'spend', via: null, n: 3, members: 2, principal: '-4000', bonus: '-600' },
      { kind: 'spend_return', via: null, n: 1, members: 1, principal: '1000', bonus: '0' },
      { kind: 'withdraw', via: null, n: 1, members: 1, principal: '-2000', bonus: '-500' }]]; }],
    [/FROM stored_value_accounts WHERE principal\+bonus>0/, () => [[{ members: 2, principal: '20000', bonus: '1900' }]]],
  ]);
  const v = (await report(p, { from: '2026-12-01', to: '2026-12-31' })).storedValue;
  assert.deepEqual(v, {
    topups: { count: 3, principal: 25000, bonus: 3000, online: 15000, shop: 10000 },
    used: { count: 3, principal: 3000, bonus: 600 },
    withdrawn: { count: 1, principal: 2000, bonus: 500 },
    held: { members: 2, principal: 20000, bonus: 1900 },
  });
});

test('儲值金 is null before 091', async () => {
  const gone = () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); };
  const p = pool([[/FROM orders o LEFT JOIN users u/, () => [[]]], [/FROM commerce_refunds/, () => [[{ n: 0, amount: 0 }]]], noTreatments, [/stored_value_/, gone]]);
  assert.equal((await report(p, { from: '2026-12-01', to: '2026-12-31' })).storedValue, null);
});
