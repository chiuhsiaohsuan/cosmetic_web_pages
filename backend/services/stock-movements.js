'use strict';
// 庫存異動紀錄 (後台 › 商品與庫存 › 庫存異動紀錄). Every change to a product option's stock is already written to
// sku_inventory_movements by the code that makes it (訂單扣庫存, 取消退回, 手動調整 / 盤點, 點數兌換 ...). This lists them,
// newest first, with what the option is, the order it came from and who made a manual change. Read only.
const PAGE = 50;
const TYPES = Object.freeze({
  opening: '期初庫存',
  sale: '訂單售出',
  adjustment: '手動調整',
  legacy_cancel: '取消退回',
  approved_return: '退款退回',
  mall_hold: '點數兌換',
  mall_hold_release: '兌換取消退回',
});
// The reasons the system itself writes (in English, in the code that moves stock), as 後台 reads them. A reason typed
// by an admin (手動調整 / 盤點) is shown as typed.
const SYSTEM_REASONS = Object.freeze({
  'SKU cash order': '訂單扣庫存',
  'Unpaid cash order cancellation': '訂單取消，庫存退回',
  'Points mall stock reservation': '點數兌換保留庫存',
  'Points mall stock reservation released': '點數兌換取消，釋出保留庫存',
  'Points mall shipping redemption': '點數兌換出貨',
  'Unshipped points mall refund': '點數兌換未出貨退款，庫存退回',
  'Unshipped points mall cancellation': '點數兌換未出貨取消，庫存退回',
});
const fail = (message) => { throw Object.assign(new Error(message), { status: 400, code: 'STOCK_MOVEMENTS_INVALID' }); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const utc = (col, as) => `DATE_FORMAT(${col},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${as}`;
const iso = (v) => (v == null ? null : String(v).replace(/(\.\d{3})\d{3}Z$/, '$1Z'));

/** A Taipei calendar day (YYYY-MM-DD) → its UTC start, as a MySQL datetime string. */
function taipeiDayStart(day, label) {
  if (!DATE.test(day)) fail(`${label}格式不正確`);
  const t = Date.parse(day + 'T00:00:00+08:00');
  if (!Number.isFinite(t) || new Date(t + 8 * 3600000).toISOString().slice(0, 10) !== day) fail(`${label}不正確`);
  return new Date(t).toISOString().slice(0, 23).replace('T', ' ');
}

async function list(pool, { q = '', type = '', from = '', to = '', page = 1 } = {}) {
  const where = ['1=1'], args = [];
  if (type) {
    if (!Object.hasOwn(TYPES, type)) fail('異動類型不正確');
    where.push('m.movement_type=?'); args.push(type);
  }
  if (from) { where.push('m.created_at >= ?'); args.push(taipeiDayStart(from, '開始日期')); }
  if (to) { where.push('m.created_at < ? + INTERVAL 1 DAY'); args.push(taipeiDayStart(to, '結束日期')); }
  if (from && to && from > to) fail('開始日期不能晚於結束日期');
  const search = typeof q === 'string' ? q.trim().slice(0, 60) : '';
  if (search) {
    const like = '%' + search.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    // System reasons are stored in English and shown in Chinese: a search for the Chinese wording matches those too.
    const reasons = Object.keys(SYSTEM_REASONS).filter((k) => SYSTEM_REASONS[k].includes(search));
    where.push(`(f.name LIKE ? OR p.variant_label LIKE ? OR p.product_code LIKE ? OR o.order_no LIKE ? OR m.reason LIKE ?${reasons.length ? ' OR m.reason IN (' + reasons.map(() => '?').join(',') + ')' : ''})`);
    args.push(like, like, like, like, like, ...reasons);
  }
  const p = Math.max(1, Math.min(10000, Number.parseInt(page, 10) || 1));
  const from_ = `FROM sku_inventory_movements m JOIN products p ON p.id=m.product_id LEFT JOIN product_families f ON f.id=p.family_id
    LEFT JOIN order_items oi ON oi.id=m.order_item_id LEFT JOIN orders o ON o.id=oi.order_id LEFT JOIN users u ON u.id=m.actor_user_id
    WHERE ${where.join(' AND ')}`;
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n ${from_}`, args);
  const [rows] = await pool.query(
    `SELECT CAST(m.id AS CHAR) AS id, m.movement_type, m.delta, m.stock_before, m.stock_after, m.reason, ${utc('m.created_at', 'created_at')},
       CAST(p.id AS CHAR) AS sku_id, p.product_code, p.variant_label, CAST(p.family_id AS CHAR) AS family_id, COALESCE(f.name, p.name) AS product_name,
       CAST(o.id AS CHAR) AS order_id, o.order_no, u.name AS actor_name
     ${from_} ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`, [...args, PAGE, (p - 1) * PAGE]);
  const total = Number(n) || 0;
  return {
    types: TYPES, total, page: p, pages: Math.max(1, Math.ceil(total / PAGE)),
    items: rows.map((r) => ({
      id: r.id, type: r.movement_type, typeLabel: TYPES[r.movement_type] || r.movement_type, delta: Number(r.delta),
      before: Number(r.stock_before), after: Number(r.stock_after), reason: SYSTEM_REASONS[r.reason] || r.reason || '', at: iso(r.created_at),
      skuId: r.sku_id, code: r.product_code || '', label: r.variant_label || '', familyId: r.family_id, product: r.product_name || '',
      orderId: r.order_id || null, orderNo: r.order_no || null, actor: r.actor_name || null,
    })),
  };
}

module.exports = { list, TYPES, SYSTEM_REASONS, taipeiDayStart, PAGE };
