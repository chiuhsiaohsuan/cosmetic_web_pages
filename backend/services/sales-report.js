'use strict';
/**
 * 銷售報表: what was sold in a Taipei date range (at most 366 days), read only. A sale is an order that was paid
 * (payment_status 已付款, counted on the day it was paid) and not cancelled; 點數兌換 orders are not sales.
 * Gives the totals, each day's (or, past 62 days, each month's) 營業額 and order count, how orders were paid
 * (信用卡 / ATM / 超商代碼 when paid online), the ten best-selling general products (療程 left out), and the refunds approved in the range.
 * 會員分析: members who bought in the range, split into 新客 (their first sale ever is in the range) and 回購客 (bought
 * before), with 回購率; orders by 客單價 band; and what orders with a coupon brought in.
 */
const { range } = require('./order-export');

const METHOD = { bank_transfer: '銀行轉帳', cash_on_delivery: '超商取貨付款' };
const SALE = "o.payment_status='已付款' AND o.order_status<>'已取消' AND o.payment_method<>'points' AND o.paid_at>=? AND o.paid_at<?";
const money = (v) => Math.round(Number(v || 0) * 100) / 100;
const taipeiDay = (v) => {
  const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z');
  return new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10);
};
/** Every bucket of the range (so days without sales show as 0): YYYY-MM-DD days, or YYYY-MM months past 62 days. */
function buckets(start, end, monthly) {
  const out = [];
  for (let t = start.getTime() + 8 * 3600000; t < end.getTime() + 8 * 3600000; t += 86400000) {
    const key = new Date(t).toISOString().slice(0, monthly ? 7 : 10);
    if (out[out.length - 1] !== key) out.push(key);
  }
  return out;
}

async function report(pool, q = {}) {
  const { start, end } = range(q);
  const monthly = (end - start) / 86400000 > 62;
  const [orders] = await pool.query(`SELECT o.id,o.user_id,u.role,o.total_amount,o.paid_at,o.payment_method FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE ${SALE} ORDER BY o.paid_at,o.id`, [start, end]);
  let online = new Map();
  if (orders.length) {
    try { online = await require('./ecpay-payments').latestForOrders(pool, orders.map((o) => String(o.id))); } catch { /* 綠界 not set up */ }
  }
  const series = new Map(buckets(start, end, monthly).map((k) => [k, { period: k, revenue: 0, orders: 0 }]));
  const methods = new Map();
  let revenue = 0;
  for (const o of orders) {
    const amount = money(o.total_amount);
    revenue += amount;
    const key = taipeiDay(o.paid_at).slice(0, monthly ? 7 : 10);
    const b = series.get(key);
    if (b) { b.revenue = money(b.revenue + amount); b.orders += 1; }
    const paid = online.get(String(o.id));
    const label = paid?.status === 'paid' ? paid.methodName || '線上付款' : METHOD[o.payment_method] || o.payment_method;
    const m = methods.get(label) || { method: label, revenue: 0, orders: 0 };
    m.revenue = money(m.revenue + amount); m.orders += 1;
    methods.set(label, m);
  }
  const [top] = orders.length ? await pool.query(
    `SELECT MIN(CAST(oi.family_id_snapshot AS CHAR)) AS family_id, MIN(COALESCE(oi.product_name_snapshot,p.name)) AS name,
       SUM(oi.quantity) AS quantity, SUM(oi.price*oi.quantity) AS revenue
     FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN products p ON p.id=oi.product_id
       LEFT JOIN product_families f ON f.id=oi.family_id_snapshot
     WHERE ${SALE} AND (oi.family_id_snapshot IS NULL OR f.product_kind='fixed_physical') GROUP BY COALESCE(CAST(oi.family_id_snapshot AS CHAR), CONCAT('p', oi.product_id))
     ORDER BY revenue DESC, quantity DESC LIMIT 10`, [start, end]) : [[]];
  let refunds = { amount: 0, count: 0 };
  try {
    const [[r]] = await pool.query(
      "SELECT COUNT(*) AS n, COALESCE(SUM(goods_amount+shipping_amount),0) AS amount FROM commerce_refunds WHERE status='approved' AND decided_at>=? AND decided_at<?",
      [start, end]);
    refunds = { amount: money(r.amount), count: Number(r.n) };
  } catch (e) { if (e.code !== 'ER_NO_SUCH_TABLE') throw e; }
  revenue = money(revenue);
  const customers = await customerAnalysis(pool, orders, start);
  return {
    from: q.from, to: q.to, unit: monthly ? 'month' : 'day',
    totals: { revenue, orders: orders.length, average: orders.length ? Math.round(revenue / orders.length) : 0, refunds: refunds.amount,
      refundCount: refunds.count, net: money(revenue - refunds.amount) },
    series: [...series.values()],
    methods: [...methods.values()].sort((a, b) => b.revenue - a.revenue),
    top: top.map((t) => ({ familyId: t.family_id, name: t.name || '商品', quantity: Number(t.quantity), revenue: money(t.revenue) })),
    customers,
  };
}

/** 客單價 bands (NT$, lower bound included). */
const BANDS = [[0, 500], [500, 1000], [1000, 2000], [2000, 3000], [3000, 5000], [5000, Infinity]];
const bandLabel = ([lo, hi]) => (hi === Infinity ? `NT$ ${lo.toLocaleString('en-US')} 以上` : lo === 0 ? `NT$ ${hi.toLocaleString('en-US')} 以下` : `NT$ ${lo.toLocaleString('en-US')}～${(hi - 1).toLocaleString('en-US')}`);
async function customerAnalysis(pool, orders, start) {
  const members = new Map(); // user id -> { orders, revenue }
  let guestOrders = 0, guestRevenue = 0;
  for (const o of orders) {
    const amount = money(o.total_amount);
    if (o.user_id && o.role === 'member') {
      const m = members.get(String(o.user_id)) || { orders: 0, revenue: 0 };
      m.orders += 1; m.revenue = money(m.revenue + amount);
      members.set(String(o.user_id), m);
    } else { guestOrders += 1; guestRevenue = money(guestRevenue + amount); }
  }
  // 回購客: bought (a paid, not cancelled, non-points order) before the range.
  const before = new Set();
  if (members.size) {
    const [rows] = await pool.query(`SELECT DISTINCT o.user_id FROM orders o WHERE o.user_id IN (?) AND o.payment_status='已付款' AND o.order_status<>'已取消'
AND o.payment_method<>'points' AND o.paid_at<?`, [[...members.keys()], start]);
    for (const r of rows) before.add(String(r.user_id));
  }
  const fresh = { members: 0, orders: 0, revenue: 0 }, back = { members: 0, orders: 0, revenue: 0 };
  let again = 0;
  for (const [id, m] of members) {
    const into = before.has(id) ? back : fresh;
    into.members += 1; into.orders += m.orders; into.revenue = money(into.revenue + m.revenue);
    if (before.has(id) || m.orders > 1) again += 1;
  }
  const bands = BANDS.map((b) => ({ label: bandLabel(b), orders: 0, revenue: 0 }));
  for (const o of orders) {
    const amount = money(o.total_amount), i = BANDS.findIndex(([lo, hi]) => amount >= lo && amount < hi);
    if (i >= 0) { bands[i].orders += 1; bands[i].revenue = money(bands[i].revenue + amount); }
  }
  let coupons = { orders: 0, revenue: 0, discount: 0 };
  if (orders.length) {
    try {
      const [[c]] = await pool.query(`SELECT COUNT(DISTINCT r.order_id) AS n,COALESCE(SUM(o.total_amount),0) AS revenue,COALESCE(SUM(r.discount+r.shipping_waived),0) AS discount
FROM coupon_redemptions r JOIN orders o ON o.id=r.order_id WHERE r.status='active' AND r.order_id IN (?)`, [orders.map((o) => o.id)]);
      coupons = { orders: Number(c.n), revenue: money(c.revenue), discount: money(c.discount) };
    } catch (e) { if (e.code !== 'ER_NO_SUCH_TABLE') throw e; }
  }
  return {
    members: members.size, guestOrders, guestRevenue, newCustomers: fresh, returning: back,
    // 回購率: members of the range who bought more than once (before or within the range).
    repeatRate: members.size ? Math.round((again / members.size) * 1000) / 10 : 0,
    bands, coupons,
  };
}

module.exports = { report, buckets };
