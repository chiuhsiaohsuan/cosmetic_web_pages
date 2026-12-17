'use strict';
/**
 * 訂單編號 (orders.order_no, schema 071) next to every order id the API sends, so the pages can show the number
 * instead of the internal id without each of the many order queries selecting it:
 *   order_id → order_no, orderId / linkedOrderId / usedOrderId … → orderNo / linkedOrderNo / usedOrderNo …,
 *   orderIds / cancelledOrderIds … → orderNos / cancelledOrderNos … (same order, null where unknown),
 *   and an order row itself (an object with id and order_status / orderStatus) → order_no / orderNo.
 * One indexed query per response that holds order ids; a value already there is kept. Only ids the response already
 * carries are looked up, so nothing the caller could not see is added. Before 071, or if the lookup fails, the
 * response goes out unchanged (the pages then show #id).
 */
const ID = /^[1-9][0-9]{0,18}$/;
const MAX_DEPTH = 8;

function numberKey(key) {
  if (key === 'order_id' || key.endsWith('_order_id')) return key.slice(0, -2) + 'no';
  if (key === 'orderId' || /[a-z]OrderId$/.test(key)) return key.slice(0, -2) + 'No';
  return null;
}
function numbersKey(key) {
  if (key === 'order_ids' || key.endsWith('_order_ids')) return key.slice(0, -3) + 'nos';
  if (key === 'orderIds' || /[a-z]OrderIds$/.test(key)) return key.slice(0, -3) + 'Nos';
  return null;
}
const isOrderRow = (o) => o.id != null && ('order_status' in o || 'orderStatus' in o);
const rowKey = (o) => ('order_status' in o ? 'order_no' : 'orderNo');
const idOf = (v) => (typeof v === 'number' || typeof v === 'string') && ID.test(String(v)) ? String(v) : null;

// Walks the payload; visit(obj) is called for every plain object.
function walk(value, visit, depth = 0, seen = new Set()) {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) return;
  if (value instanceof Date || Buffer.isBuffer(value)) return;
  seen.add(value);
  if (Array.isArray(value)) { for (const v of value) walk(v, visit, depth + 1, seen); return; }
  visit(value);
  for (const v of Object.values(value)) walk(v, visit, depth + 1, seen);
}

function collect(body) {
  const ids = new Set();
  walk(body, (o) => {
    for (const [k, v] of Object.entries(o)) {
      if (numberKey(k)) { const id = idOf(v); if (id) ids.add(id); }
      else if (numbersKey(k) && Array.isArray(v)) for (const x of v) { const id = idOf(x); if (id) ids.add(id); }
    }
    if (isOrderRow(o) && o[rowKey(o)] == null) { const id = idOf(o.id); if (id) ids.add(id); }
  });
  return ids;
}

function attach(body, numbers) {
  walk(body, (o) => {
    for (const [k, v] of Object.entries(o)) {
      const one = numberKey(k), many = numbersKey(k);
      if (one && o[one] === undefined) { const id = idOf(v); if (id && numbers.has(id)) o[one] = numbers.get(id); }
      else if (many && Array.isArray(v) && o[many] === undefined) o[many] = v.map((x) => numbers.get(idOf(x)) ?? null);
    }
    if (isOrderRow(o) && o[rowKey(o)] == null) { const no = numbers.get(idOf(o.id)); if (no) o[rowKey(o)] = no; }
  });
  return body;
}

async function lookup(pool, ids) {
  const numbers = new Map(), list = [...ids];
  for (let i = 0; i < list.length; i += 500) {
    const [rows] = await pool.query('SELECT id, order_no FROM orders WHERE id IN (?) AND order_no IS NOT NULL', [list.slice(i, i + 500)]);
    for (const r of rows) numbers.set(String(r.id), r.order_no);
  }
  return numbers;
}

function orderNumbers({ pool }) {
  return (req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body) => {
      if (!body || typeof body !== 'object' || res.statusCode >= 400) return send(body);
      let ids;
      try { ids = collect(body); } catch { return send(body); }
      if (!ids.size) return send(body);
      lookup(pool, ids).then((numbers) => send(attach(body, numbers)), () => send(body));
      return res;
    };
    next();
  };
}

/** The 訂單編號 to show for an order row: its number, or #id before 071. */
function orderRef(order) { return order?.order_no ? String(order.order_no) : '#' + (order?.id ?? order?.order_id); }

module.exports = { orderNumbers, orderRef, collect, attach, numberKey, numbersKey };
