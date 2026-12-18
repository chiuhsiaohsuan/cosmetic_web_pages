'use strict';
/**
 * 銷售報表: what was sold in a Taipei date range (at most 366 days), read only. A sale is an order that was paid
 * (payment_status 已付款, counted on the day it was paid) and not cancelled; 點數兌換 orders are not sales.
 * Gives the totals, each day's (or, past 62 days, each month's) 營業額 and order count, how orders were paid
 * (信用卡 / ATM / 超商代碼 when paid online), the ten best-selling general products (療程 left out), and the refunds approved in the range.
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
  const [orders] = await pool.query(`SELECT o.id,o.total_amount,o.paid_at,o.payment_method FROM orders o WHERE ${SALE} ORDER BY o.paid_at,o.id`, [start, end]);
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
  return {
    from: q.from, to: q.to, unit: monthly ? 'month' : 'day',
    totals: { revenue, orders: orders.length, average: orders.length ? Math.round(revenue / orders.length) : 0, refunds: refunds.amount,
      refundCount: refunds.count, net: money(revenue - refunds.amount) },
    series: [...series.values()],
    methods: [...methods.values()].sort((a, b) => b.revenue - a.revenue),
    top: top.map((t) => ({ familyId: t.family_id, name: t.name || '商品', quantity: Number(t.quantity), revenue: money(t.revenue) })),
  };
}

module.exports = { report, buckets };
