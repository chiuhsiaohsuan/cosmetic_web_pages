'use strict';
/**
 * 訂單編號 (orders.order_no, schema 071) for messages: e-mails, LINE, the ECPay item name. ref() is the text to show:
 * the number, or #id for an order without one (before 071). A failed lookup never stops the message.
 */
function ref(no, id) { return no ? String(no) : '#' + id; }
async function numberOf(c, id) {
  try { const [[r]] = await c.query('SELECT order_no FROM orders WHERE id=?', [id]); return r?.order_no || null; } catch { return null; }
}
async function refOf(c, id) { return ref(await numberOf(c, id), id); }
async function refsOf(c, ids) {
  const out = new Map(ids.map((id) => [String(id), ref(null, id)]));
  if (!ids.length) return out;
  try {
    const [rows] = await c.query('SELECT id,order_no FROM orders WHERE id IN (?)', [ids]);
    for (const r of rows || []) if (r.order_no) out.set(String(r.id), String(r.order_no));
  } catch { /* keep #id */ }
  return out;
}
module.exports = { ref, numberOf, refOf, refsOf };
