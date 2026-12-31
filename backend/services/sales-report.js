'use strict';
/**
 * 銷售報表: what was sold in a Taipei date range (at most 366 days), read only. A sale is an order that was paid
 * (payment_status 已付款, counted on the day it was paid) and not cancelled; 點數兌換 orders are not sales.
 * Gives the totals, each day's (or, past 62 days, each month's) 營業額 and order count, how orders were paid
 * (信用卡 / ATM / 超商代碼 when paid online), the ten best-selling general products (療程 left out), and the refunds approved in the range.
 * 會員分析: members who bought in the range, split into 新客 (their first sale ever is in the range) and 回購客 (bought
 * before), with 回購率; orders by 客單價 band; what orders with a coupon brought in; and the members' sales by 會員等級
 * (their tier now) and by 得知管道 (086).
 * 療程分析: treatment orders sold in the range (單堂 / 包堂, per treatment), sessions completed in the range, the
 * 療程首次體驗券 used in the range and how many of those members bought a 包堂 afterwards, and (as of now) the paid
 * sessions not used yet and what they are worth at the 包堂均價 (預收款; the amount a refund would return).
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
  // 儲值金 (091): treatments paid with the balance (in whole: 儲值金; in part: 儲值金＋ the rest's method).
  const stored = orders.length ? await require('./stored-value').usesFor(pool, orders.map((o) => String(o.id))) : new Map();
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
    const base = paid?.status === 'paid' ? paid.methodName || '線上付款' : METHOD[o.payment_method] || o.payment_method;
    const sv = stored.get(String(o.id)), label = !sv ? base : sv.used >= amount ? '儲值金' : '儲值金＋' + base;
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
  const treatments = await treatmentAnalysis(pool, start, end);
  const storedValue = await storedValueAnalysis(pool, start, end);
  return {
    from: q.from, to: q.to, unit: monthly ? 'month' : 'day',
    totals: { revenue, orders: orders.length, average: orders.length ? Math.round(revenue / orders.length) : 0, refunds: refunds.amount,
      refundCount: refunds.count, net: money(revenue - refunds.amount) },
    series: [...series.values()],
    methods: [...methods.values()].sort((a, b) => b.revenue - a.revenue),
    top: top.map((t) => ({ familyId: t.family_id, name: t.name || '商品', quantity: Number(t.quantity), revenue: money(t.revenue) })),
    customers,
    treatments,
    storedValue,
  };
}

const TIER_LABELS = { white: '白鑽', blue: '藍鑽', red: '紅鑽' };
const SOURCE_LABELS = { friend: '親友介紹', social: '社群媒體', onsite: '現場體驗', other: '其他' };
/** The members' orders of the range grouped by a users column (tier / signup_source); null before its schema. */
async function byMemberField(pool, orders, column, labels, empty) {
  const ids = [...new Set(orders.filter((o) => o.user_id && o.role === 'member').map((o) => String(o.user_id)))];
  let rows = [];
  if (ids.length) {
    try { [rows] = await pool.query(`SELECT CAST(id AS CHAR) AS id,${column} AS k FROM users WHERE id IN (?)`, [ids]); }
    catch (e) { if (e.code === 'ER_BAD_FIELD_ERROR') return null; throw e; }
  }
  const of = new Map(rows.map((r) => [r.id, r.k || null]));
  const groups = new Map([...Object.keys(labels), null].map((k) => [k, { key: k || 'none', label: k ? labels[k] : empty, members: new Set(), orders: 0, revenue: 0 }]));
  for (const o of orders) {
    if (!o.user_id || o.role !== 'member') continue;
    const g = groups.get(of.get(String(o.user_id)) ?? null) || groups.get(null);
    g.members.add(String(o.user_id)); g.orders += 1; g.revenue = money(g.revenue + money(o.total_amount));
  }
  return [...groups.values()].map((g) => ({ key: g.key, label: g.label, members: g.members.size, orders: g.orders, revenue: g.revenue,
    average: g.orders ? Math.round(g.revenue / g.orders) : 0 })).filter((g) => g.key !== 'none' || g.orders);
}

const missingSchema = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
async function treatmentAnalysis(pool, start, end) {
  let sold, sessions, open;
  try {
    [sold] = await pool.query(`SELECT CAST(e.product_id AS CHAR) AS id,MIN(p.name) AS name,SUM(e.sessions_total<=1) AS singles,SUM(e.sessions_total>1) AS packages,
  SUM(IF(e.sessions_total<=1,o.total_amount,0)) AS singleRevenue,SUM(IF(e.sessions_total>1,o.total_amount,0)) AS packageRevenue
FROM orders o JOIN service_entitlements e ON e.order_id=o.id JOIN products p ON p.id=e.product_id WHERE ${SALE} GROUP BY e.product_id ORDER BY SUM(o.total_amount) DESC LIMIT 50`, [start, end]);
    [sessions] = await pool.query(`SELECT CAST(e.product_id AS CHAR) AS id,COUNT(*) AS n FROM service_session_logs l JOIN service_entitlements e ON e.order_id=l.order_id
WHERE l.completed_at>=? AND l.completed_at<? GROUP BY e.product_id`, [start, end]);
    [open] = await pool.query(`SELECT CAST(e.order_id AS CHAR) AS id,CAST(e.product_id AS CHAR) AS productId,p.name,e.sessions_total AS total,e.sessions_used AS used,e.bonus_sessions AS bonus,
  CAST(t.goods_paid AS CHAR) AS goodsPaid,CAST(t.refunded_goods AS CHAR) AS refundedGoods
FROM service_entitlements e JOIN orders o ON o.id=e.order_id JOIN commerce_order_terms t ON t.order_id=e.order_id JOIN products p ON p.id=e.product_id
WHERE e.status IN ('available','booked') AND e.sessions_used<e.sessions_total AND o.payment_status='已付款' AND o.order_status='已成立' AND t.refund_state<>'full'`);
  } catch (e) { if (missingSchema(e)) return null; throw e; }
  const SP = require('./service-packages'), M = require('./money');
  const done = new Map(sessions.map((r) => [r.id, Number(r.n)]));
  const rows = new Map(sold.map((r) => [r.id, { id: r.id, name: r.name, singles: Number(r.singles), packages: Number(r.packages),
    revenue: money(Number(r.singleRevenue) + Number(r.packageRevenue)), sessionsDone: done.get(r.id) || 0, openSessions: 0, openValue: 0 }]));
  let paidLeft = 0, bonusLeft = 0, valueCents = 0n;
  for (const o of open) {
    const s = { total: Number(o.total), used: Number(o.used), bonus: Number(o.bonus || 0) };
    const v = SP.refundValue(o.goodsPaid, o.refundedGoods, s);
    const bonusUnused = s.total - s.used - v.paidLeft;
    paidLeft += v.paidLeft; bonusLeft += Math.max(0, bonusUnused); valueCents += v.cents;
    const r = rows.get(o.productId) || { id: o.productId, name: o.name, singles: 0, packages: 0, revenue: 0, sessionsDone: done.get(o.productId) || 0, openSessions: 0, openValue: 0 };
    r.openSessions += s.total - s.used; r.openValue = money(r.openValue + Number(M.formatCents(v.cents)));
    rows.set(o.productId, r);
  }
  for (const [id, n] of done) if (!rows.has(id)) {
    const [[p]] = await pool.query('SELECT name FROM products WHERE id=?', [id]);
    rows.set(id, { id, name: p?.name || '療程', singles: 0, packages: 0, revenue: 0, sessionsDone: n, openSessions: 0, openValue: 0 });
  }
  // 療程首次體驗券 (087) used in the range, and how many of those members bought a 包堂 after it.
  let trial = null;
  try {
    const [[t]] = await pool.query(`SELECT COUNT(DISTINCT o.user_id) AS members,
  COUNT(DISTINCT IF(EXISTS(SELECT 1 FROM orders o2 JOIN service_entitlements e2 ON e2.order_id=o2.id WHERE o2.user_id=o.user_id AND o2.id>o.id AND e2.sessions_total>1
    AND o2.payment_status='已付款' AND o2.order_status<>'已取消'),o.user_id,NULL)) AS converted
FROM coupon_redemptions r JOIN member_coupons mc ON mc.id=r.member_coupon_id JOIN orders o ON o.id=r.order_id
WHERE r.status='active' AND mc.source='first_treatment' AND ${SALE}`, [start, end]);
    trial = { members: Number(t.members), converted: Number(t.converted), rate: Number(t.members) ? Math.round((Number(t.converted) / Number(t.members)) * 1000) / 10 : 0 };
  } catch (e) { if (!missingSchema(e) && e.code !== 'WARN_DATA_TRUNCATED') throw e; }
  const list = [...rows.values()];
  return {
    singles: list.reduce((s, r) => s + r.singles, 0), packages: list.reduce((s, r) => s + r.packages, 0), revenue: money(list.reduce((s, r) => s + r.revenue, 0)),
    sessionsDone: list.reduce((s, r) => s + r.sessionsDone, 0),
    outstanding: { orders: open.length, paidSessions: paidLeft, bonusSessions: bonusLeft, value: money(Number(M.formatCents(valueCents))) },
    trial,
    byTreatment: list.sort((a, b) => b.revenue - a.revenue || b.sessionsDone - a.sessionsDone),
  };
}

/** 客單價 bands (NT$, lower bound included). */
/** 儲值金 (091): money in (儲值), money used on treatments (net of what came back), 退還, and what members hold now. */
async function storedValueAnalysis(pool, start, end) {
  let moves, held;
  try {
    [moves] = await pool.query(`SELECT e.kind,IF(e.kind='topup',IF(t.method='shop','shop','online'),NULL) AS via,COUNT(*) AS n,COUNT(DISTINCT e.user_id) AS members,
  COALESCE(SUM(e.principal_delta),0) AS principal,COALESCE(SUM(e.bonus_delta),0) AS bonus
FROM stored_value_entries e LEFT JOIN stored_value_topups t ON t.id=e.topup_id WHERE e.created_at>=? AND e.created_at<? GROUP BY e.kind,via`, [start, end]);
    [[held]] = await pool.query('SELECT COUNT(*) AS members,COALESCE(SUM(principal),0) AS principal,COALESCE(SUM(bonus),0) AS bonus FROM stored_value_accounts WHERE principal+bonus>0');
  } catch (e) { if (missingSchema(e)) return null; throw e; }
  const sum = (pred) => moves.filter(pred).reduce((s, r) => ({ count: s.count + Number(r.n), principal: s.principal + Number(r.principal), bonus: s.bonus + Number(r.bonus) }), { count: 0, principal: 0, bonus: 0 });
  const topups = sum((r) => r.kind === 'topup'), online = sum((r) => r.kind === 'topup' && r.via === 'online'), shop = sum((r) => r.kind === 'topup' && r.via === 'shop');
  // Used = spent on treatments less what came back to the balance (cancelled before payment, refunded).
  const used = sum((r) => ['spend', 'spend_return', 'refund_return'].includes(r.kind)), spends = sum((r) => r.kind === 'spend'), out = sum((r) => r.kind === 'withdraw');
  return {
    topups: { count: topups.count, principal: topups.principal, bonus: topups.bonus, online: online.principal, shop: shop.principal },
    used: { count: spends.count, principal: -used.principal, bonus: -used.bonus },
    withdrawn: { count: out.count, principal: -out.principal, bonus: -out.bonus },
    held: { members: Number(held?.members || 0), principal: Number(held?.principal || 0), bonus: Number(held?.bonus || 0) },
  };
}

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
    byTier: await byMemberField(pool, orders, 'tier', TIER_LABELS, '未分級'),
    bySource: await byMemberField(pool, orders, 'signup_source', SOURCE_LABELS, '未填寫'),
  };
}

module.exports = { report, buckets };
