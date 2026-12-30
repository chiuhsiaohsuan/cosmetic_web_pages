'use strict';
/**
 * 訂單匯出: the orders placed in a Taipei date range (at most 366 days, 5000 orders), one row per order, for the
 * admin to open in Excel (the page builds the CSV). Read only. 付款方式 shows how an order was actually paid
 * (信用卡 / ATM / 超商代碼 when paid online), and 折扣 is what coupons and 優惠組合 took off:
 * 商品金額 + 運費 − 訂單金額.
 */
const MAX_DAYS = 366;
const MAX_ROWS = 5000;
const PAYMENTS = ['all', 'bank_transfer', 'online', 'cash_on_delivery', 'points'];
const STATUSES = ['all', 'paid', 'unpaid', 'cancelled'];
const METHOD = { bank_transfer: '銀行轉帳', cash_on_delivery: '超商取貨付款', points: '點數兌換' };

function fail(message, status = 400) { throw Object.assign(Error(message), { status }); }
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
function day(value, label) {
  const m = DAY.exec(String(value ?? ''));
  const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) fail(`請選擇${label}`);
  return d;
}
/** Taipei calendar days → the UTC range [start, end) that orders.created_at (UTC) is compared with. */
function range(q) {
  const from = day(q.from, '開始日期'), to = day(q.to, '結束日期');
  if (to < from) fail('結束日期不可早於開始日期');
  if ((to - from) / 86400000 + 1 > MAX_DAYS) fail(`一次最多匯出 ${MAX_DAYS} 天`);
  // Instants; mysql2 writes them in the connection's time zone, the same way orders.created_at was written.
  const utc = (d) => new Date(d.getTime() - 8 * 3600000);
  return { start: utc(from), end: utc(new Date(to.getTime() + 86400000)) };
}
const taipei = (v) => {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
};
const money = (v) => Math.round(Number(v || 0) * 100) / 100;
const json = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };

async function exportOrders(pool, q = {}) {
  const { start, end } = range(q);
  const payment = q.payment || 'all', status = q.status || 'all';
  if (!PAYMENTS.includes(payment)) fail('無效付款方式');
  if (!STATUSES.includes(status)) fail('無效訂單狀態');
  let where = 'o.created_at>=? AND o.created_at<?';
  const args = [start, end];
  if (payment === 'online') where += " AND o.payment_method='bank_transfer'";
  else if (payment !== 'all') { where += ' AND o.payment_method=?'; args.push(payment); }
  if (status === 'paid') where += " AND o.payment_status='已付款'";
  if (status === 'unpaid') where += " AND o.payment_status<>'已付款' AND o.order_status<>'已取消'";
  if (status === 'cancelled') where += " AND o.order_status='已取消'";
  const [orders] = await pool.query(
    `SELECT o.id,o.order_no,o.user_id,u.role,u.name AS user_name,o.receiver_name,o.receiver_phone,o.receiver_email,o.receiver_address,
      o.total_amount,o.payment_method,o.order_status,o.payment_status,o.cancel_reason,
      o.created_at,o.paid_at,o.completed_at,
      DATE_FORMAT(o.shipped_at,'%Y-%m-%d %H:%i:%s') AS shipped_at
     FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE ${where} ORDER BY o.created_at,o.id LIMIT ?`, [...args, MAX_ROWS + 1]);
  if (orders.length > MAX_ROWS) fail(`符合的訂單超過 ${MAX_ROWS} 筆，請縮短日期範圍`);
  if (!orders.length) return { items: [] };
  const ids = orders.map((o) => o.id);
  const [items] = await pool.query(
    `SELECT oi.order_id,oi.quantity,oi.price,COALESCE(oi.product_name_snapshot,p.name) AS name,oi.sku_label_snapshot AS label,oi.product_snapshot
     FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id WHERE oi.order_id IN (?) ORDER BY oi.order_id,oi.id`, [ids]);
  let coupons = [];
  try { [coupons] = await pool.query("SELECT order_id,code FROM coupon_redemptions WHERE order_id IN (?) AND status<>'released'", [ids]); }
  catch (e) { if (e.code !== 'ER_NO_SUCH_TABLE' && e.code !== 'ER_BAD_FIELD_ERROR') throw e; }
  let online = new Map();
  try { online = await require('./ecpay-payments').latestForOrders(pool, ids.map(String)); } catch { /* 綠界 not set up: bank transfer label */ }
  // 儲值金 (091): treatments paid with the balance.
  let stored = new Map();
  try { stored = await require('./stored-value').usesFor(pool, ids.map(String)); } catch { /* before 091 */ }
  const byOrder = new Map(ids.map((id) => [id, { lines: [], count: 0, goods: 0, fee: null, delivery: '' }]));
  for (const it of items) {
    const o = byOrder.get(it.order_id); if (!o) continue;
    const snap = json(it.product_snapshot);
    o.lines.push(`${it.name || '商品'}${it.label ? '（' + it.label + '）' : ''} ×${it.quantity}`);
    o.count += Number(it.quantity); o.goods += money(it.price) * Number(it.quantity);
    const ship = snap?.shipping || null;
    if (o.fee === null && ship && ship.fee !== undefined) o.fee = money(ship.fee);
    const d = ship?.delivery || snap?.delivery;
    if (!o.delivery && d?.label) o.delivery = String(d.label);
  }
  const codes = new Map();
  for (const c of coupons) codes.set(c.order_id, [...(codes.get(c.order_id) || []), c.code].filter(Boolean));
  return {
    items: orders.map((r) => {
      const o = byOrder.get(r.id), fee = o.fee ?? 0, total = money(r.total_amount);
      const paidOnline = online.get(String(r.id));
      const base = paidOnline?.status === 'paid' ? paidOnline.methodName || '線上付款' : METHOD[r.payment_method] || r.payment_method;
      const sv = stored.get(String(r.id)), method = !sv ? base : sv.used >= total ? '儲值金' : '儲值金＋' + base;
      if (payment === 'online' && paidOnline?.status !== 'paid') return null;
      if (payment === 'bank_transfer' && paidOnline?.status === 'paid') return null;
      return {
        orderNo: r.order_no || '#' + r.id, createdAt: taipei(r.created_at), orderStatus: r.order_status, paymentMethod: method,
        paymentStatus: r.payment_status, paidAt: taipei(r.paid_at), shippedAt: taipei(r.shipped_at), completedAt: taipei(r.completed_at),
        buyer: r.role === 'guest' ? '訪客' : '會員', memberName: r.role === 'guest' ? '' : r.user_name || '',
        receiverName: r.receiver_name || '', receiverPhone: r.receiver_phone || '', receiverEmail: r.receiver_email || '',
        delivery: o.delivery, address: r.receiver_address || '', items: o.lines.join('；'), quantity: o.count,
        goods: money(o.goods), shippingFee: fee, discount: Math.max(0, money(o.goods + fee - total)), total,
        coupon: (codes.get(r.id) || []).join('、'), cancelReason: r.cancel_reason || '',
      };
    }).filter(Boolean),
  };
}

module.exports = { exportOrders, range, MAX_DAYS, MAX_ROWS };
