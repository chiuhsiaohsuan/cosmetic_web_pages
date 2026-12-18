'use strict';
/**
 * 出貨單 / 揀貨單: what to pack for general (shipped) orders, for the admin to print. Either the orders asked for
 * (ids, at most MAX) or every order ready to ship (same rule as the 待出貨 filter: 已成立 and paid, or 超商取貨付款).
 * Each slip carries the receiver, how it is sent, the lines (name, option, code, quantity) and the 滿額贈 gift.
 * Read only.
 */
const MAX = 100;
const READY = "o.order_status='已成立' AND (o.payment_status='已付款' OR o.payment_method='cash_on_delivery') AND NOT EXISTS (SELECT 1 FROM commerce_order_terms ct WHERE ct.order_id=o.id AND ct.kind='service')";
const METHOD = { bank_transfer: '銀行轉帳', cash_on_delivery: '超商取貨付款', points: '點數兌換' };

function fail(message, status = 400) { throw Object.assign(Error(message), { status }); }
const json = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };
const taipei = (v) => {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
};

function parseIds(value) {
  if (value === undefined || value === null || value === '') return null;
  const ids = String(value).split(',').map((x) => x.trim()).filter(Boolean);
  if (!ids.length || ids.some((x) => !/^[1-9]\d{0,9}$/.test(x))) fail('訂單編號格式不正確');
  if (ids.length > MAX) fail(`一次最多列印 ${MAX} 筆`);
  return [...new Set(ids)];
}

async function slips(pool, q = {}) {
  const ids = parseIds(q.ids);
  const [orders] = await pool.query(
    `SELECT o.id,o.order_no,o.receiver_name,o.receiver_phone,o.receiver_address,o.total_amount,o.payment_method,o.payment_status,o.created_at
     FROM orders o WHERE ${ids ? 'o.id IN (?)' : READY} AND o.payment_method<>'points' ORDER BY o.created_at,o.id LIMIT ?`,
    ids ? [ids, MAX] : [MAX + 1]);
  if (!ids && orders.length > MAX) orders.pop();
  if (!orders.length) return { items: [], picking: [] };
  const orderIds = orders.map((o) => o.id);
  const [lines] = await pool.query(
    `SELECT order_id,product_id,product_name_snapshot,sku_label_snapshot,sku_code_snapshot,quantity,product_snapshot
     FROM order_items WHERE order_id IN (?) ORDER BY order_id,id`, [orderIds]);
  const gifts = await require('./order-gifts').forOrders(pool, orderIds);
  const items = orders.map((o) => {
    const own = lines.filter((l) => String(l.order_id) === String(o.id));
    const snap = own.map((l) => json(l.product_snapshot)).find(Boolean) || {};
    return {
      id: String(o.id), orderNo: o.order_no || '#' + o.id, createdAt: taipei(o.created_at),
      receiverName: o.receiver_name || '', receiverPhone: o.receiver_phone || '', address: o.receiver_address || '',
      delivery: snap.shipping?.delivery?.label || '', payment: METHOD[o.payment_method] || '線上付款',
      collect: o.payment_method === 'cash_on_delivery' ? Math.round(Number(o.total_amount)) : 0,
      lines: own.map((l) => ({ name: l.product_name_snapshot || '', label: l.sku_label_snapshot || '', code: l.sku_code_snapshot || '', quantity: Number(l.quantity) })),
      gifts: (gifts.get(String(o.id)) || []).filter((g) => !g.returned).map((g) => ({ name: g.name, quantity: g.quantity })),
    };
  });
  // 揀貨單: every option (and gift) to take off the shelf, summed over the slips.
  const pick = new Map();
  for (const s of items) {
    for (const l of s.lines) {
      const key = 'sku:' + l.code + '|' + l.name + '|' + l.label;
      const row = pick.get(key) || { name: l.name, label: l.label, code: l.code, quantity: 0, gift: false };
      row.quantity += l.quantity;
      pick.set(key, row);
    }
    for (const g of s.gifts) {
      const key = 'gift:' + g.name;
      const row = pick.get(key) || { name: g.name, label: '', code: '', quantity: 0, gift: true };
      row.quantity += g.quantity;
      pick.set(key, row);
    }
  }
  const picking = [...pick.values()].sort((a, b) => Number(a.gift) - Number(b.gift) || a.name.localeCompare(b.name, 'zh-Hant') || a.label.localeCompare(b.label, 'zh-Hant'));
  return { items, picking };
}

module.exports = { slips, MAX };
