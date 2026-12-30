'use strict';
// 合併匯款 (schema 052, table order_payment_groups): orders created in one cart checkout are paid with ONE bank transfer.
// Members: general goods orders and treatment orders (cash, commerce terms) and points-mall redemptions that still owe
// a shipping fee. Each order stays its own order (shipping, booking, refunds unchanged); the group only ties the
// payment together:
//   - the member reports one transfer for the group total. Cash orders are reported here; a redemption's shipping fee
//     is reported through the points-mall checkout's own `submit` (its review calendar and debit rules stay intact) —
//     this service returns what to submit and the client sends it with the same transfer details;
//   - the admin confirms (or rejects) the transfer once: cash orders here, redemption shipping through the mall's own
//     `confirm`/`reject`, again returned to the client.
// The group number is the smallest order id in the group. Orders can be grouped only right after checkout.
const P = require('./commerce-policy'), S = require('./commerce-store'), O = require('./commerce-orders'),
  M = require('./money'), V = require('./sku-validation');
const MAX_ORDERS = 10;
const GROUP_WINDOW_MS = 60 * 60 * 1000;

const missingTable = (e) => e && e.code === 'ER_NO_SUCH_TABLE';
const money = (v) => M.parseMoneyToCents(String(v));

/** Order ids of a group, ascending. Group rows never change once written; each member order is locked when used. */
async function members(c, groupId) {
  const [rows] = await c.query('SELECT CAST(order_id AS CHAR) AS order_id FROM order_payment_groups WHERE group_id=? ORDER BY order_id',
    [V.id(String(groupId), 'sku')]);
  return rows.map((r) => r.order_id);
}

/**
 * For listings: orderId -> { groupId, orderIds, total, parts:[{orderId, kind:'cash'|'points_shipping', amount}] }.
 * A redemption counts with its shipping fee (its goods are paid in points). Empty map before schema 052 is applied.
 */
async function forOrders(c, orderIds) {
  const ids = [...new Set(orderIds.map(String))].filter((x) => /^[1-9][0-9]*$/.test(x));
  const result = new Map();
  if (!ids.length) return result;
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(g.group_id AS CHAR) AS group_id,CAST(g.order_id AS CHAR) AS order_id,o.payment_method,o.total_amount,r.shipping_fee
      FROM order_payment_groups g JOIN orders o ON o.id=g.order_id LEFT JOIN points_redemption_orders r ON r.order_id=g.order_id
      WHERE g.group_id IN (SELECT group_id FROM order_payment_groups WHERE order_id IN (?)) ORDER BY g.group_id,g.order_id`, [ids]);
  } catch (e) { if (missingTable(e)) return result; throw e; }
  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r.group_id) || { groupId: r.group_id, orderIds: [], parts: [], cents: 0n };
    const points = r.payment_method === 'points';
    const cents = points ? BigInt(Number(r.shipping_fee || 0)) * 100n : money(r.total_amount);
    g.orderIds.push(r.order_id); g.cents += cents;
    g.parts.push({ orderId: r.order_id, kind: points ? 'points_shipping' : 'cash', amount: M.formatCents(cents) });
    groups.set(r.group_id, g);
  }
  for (const g of groups.values()) {
    const info = { groupId: g.groupId, orderIds: g.orderIds, total: M.formatCents(g.cents), parts: g.parts };
    for (const id of g.orderIds) result.set(id, info);
  }
  return result;
}

/** A redemption that may join a group: the member's own, just created, still owing its shipping fee. */
async function redemptionPart(c, actor, id, now) {
  const [[r]] = await c.query(`SELECT CAST(r.order_id AS CHAR) AS order_id,r.user_id,r.payment_state,r.shipping_fee,
      DATE_FORMAT(r.created_at,'%Y-%m-%d %H:%i:%s.%f') AS created_at,DATE_FORMAT(r.payment_due_at,'%Y-%m-%d %H:%i:%s.%f') AS payment_due_at
    FROM points_redemption_orders r JOIN orders o ON o.id=r.order_id WHERE r.order_id=? AND o.payment_method='points'`, [id]);
  if (!r || String(r.user_id) !== String(actor.id)) P.fail('ORDER_NOT_FOUND', '找不到訂單', 404);
  if (r.payment_state !== 'awaiting_payment' || !(Number(r.shipping_fee) > 0) || !r.payment_due_at)
    P.fail('PAYMENT_GROUP_NOT_ALLOWED', '只有尚待匯款運費的兌換單可以合併匯款', 409);
  if (now - new Date(P.fromSql(r.created_at)) > GROUP_WINDOW_MS || now >= new Date(P.fromSql(r.payment_due_at)))
    P.fail('PAYMENT_GROUP_NOT_ALLOWED', '只能合併剛建立的訂單', 409);
  return BigInt(Number(r.shipping_fee)) * 100n;
}

/** Member, right after checkout: tie 2-10 of their own unpaid orders to one transfer. */
async function create(c, actor, body, now = new Date()) {
  V.fields(body, ['orderIds']);
  if (!Array.isArray(body.orderIds)) P.fail('PAYMENT_GROUP_INVALID', '訂單清單格式不正確');
  const ids = [...new Set(body.orderIds.map((x) => V.id(String(x), 'sku')))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  if (ids.length < 2 || ids.length > MAX_ORDERS || ids.length !== body.orderIds.length) P.fail('PAYMENT_GROUP_INVALID', '合併匯款需要 2 至 10 張不重複的訂單');
  let total = 0n, cash = 0;
  for (const id of ids) {
    const [[kind]] = await c.query('SELECT payment_method FROM orders WHERE id=?', [id]);
    if (kind?.payment_method === 'points') { total += await redemptionPart(c, actor, id, now); continue; }
    const { order, terms } = await S.locked(c, id, actor);
    if (String(order.user_id) !== String(actor.id)) P.fail('ORDER_NOT_FOUND', '找不到訂單', 404);
    if (order.payment_method !== 'bank_transfer' || order.payment_status !== '未付款' || order.order_status !== '待付款')
      P.fail('PAYMENT_GROUP_NOT_ALLOWED', '只有尚未付款的銀行匯款訂單可以合併匯款', 409);
    if (now - new Date(P.fromSql(terms.created_at)) > GROUP_WINDOW_MS || now >= new Date(P.fromSql(terms.payment_due_at)))
      P.fail('PAYMENT_GROUP_NOT_ALLOWED', '只能合併剛建立的訂單', 409);
    // 儲值金 (091): an order the balance paid part of is paid on its own.
    if (await require('./stored-value').usedOn(c, id)) P.fail('PAYMENT_GROUP_NOT_ALLOWED', '已使用儲值金的訂單請個別付款', 409);
    total += money(order.total_amount); cash++;
  }
  if (!cash) P.fail('PAYMENT_GROUP_INVALID', '合併匯款至少要有一張一般或療程訂單');
  // The site account has SELECT/INSERT only on this table (no locking reads). Cash orders are locked FOR UPDATE above,
  // which serialises grouping of the same orders; the primary key is the final guard.
  const [taken] = await c.query('SELECT order_id FROM order_payment_groups WHERE order_id IN (?)', [ids]);
  if (taken.length) P.fail('PAYMENT_GROUP_EXISTS', '訂單已在其他合併匯款中', 409);
  const groupId = ids[0], at = P.sqlDate(now);
  try {
    for (const id of ids) await c.query('INSERT INTO order_payment_groups(order_id,group_id,user_id,created_at) VALUES(?,?,?,?)', [id, groupId, actor.id, at]);
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') P.fail('PAYMENT_GROUP_EXISTS', '訂單已在其他合併匯款中', 409); throw e; }
  return { groupId, orderIds: ids, total: M.formatCents(total) };
}

/** The group, split into locked cash orders and the redemptions (with their shipping fee). */
async function load(c, actor, groupId) {
  const ids = await members(c, groupId);
  if (!ids.length) P.fail('PAYMENT_GROUP_NOT_FOUND', '找不到合併匯款', 404);
  const info = (await forOrders(c, [ids[0]])).get(ids[0]);
  const cash = [], mall = [];
  for (const part of info.parts) {
    if (part.kind === 'points_shipping') {
      const [[r]] = await c.query('SELECT user_id FROM points_redemption_orders WHERE order_id=?', [part.orderId]);
      if (!r || (actor.role !== 'admin' && String(r.user_id) !== String(actor.id))) P.fail('PAYMENT_GROUP_NOT_FOUND', '找不到合併匯款', 404);
      mall.push({ orderId: part.orderId, amount: part.amount });
    } else cash.push({ id: part.orderId, ...(await S.locked(c, part.orderId, actor)) });
  }
  return { info, cash, mall };
}

/**
 * Member reports one transfer for the whole group (amount = group total). Cash orders are reported here; the returned
 * `mallSubmits` are the redemption shipping reports the client sends through the points-mall checkout with the same
 * transfer details (its own review calendar applies).
 */
async function reportPayment(c, actor, groupId, body, now = new Date()) {
  V.fields(body, ['amount', 'payerName', 'accountLast5']);
  const { info, cash, mall } = await load(c, actor, groupId);
  let amount;
  try { amount = money(body.amount); } catch { P.fail('PAYMENT_DETAILS_INVALID', '匯款金額格式不正確'); }
  if (amount !== money(info.total)) P.fail('PAYMENT_DETAILS_INVALID', '匯款金額須等於合併匯款總額');
  const orders = [];
  for (const r of cash) {
    orders.push({ orderId: r.id, ...(await O.reportPayment(c, actor, r.id,
      { amount: String(r.order.total_amount), payerName: body.payerName, accountLast5: body.accountLast5 }, now)) });
  }
  return { groupId: String(groupId), status: 'awaiting_review', orders, mallSubmits: mall };
}

/** Admin confirms the single transfer: every cash order becomes paid; `mallConfirms` are confirmed through the mall. */
async function confirmPayment(c, actor, groupId, body, now = new Date()) {
  V.fields(body, ['bankReceivedAt']);
  const { cash, mall } = await load(c, actor, groupId);
  const orders = [];
  for (const r of cash) orders.push(await O.confirmPayment(c, actor, r.id, body, now));
  return { groupId: String(groupId), status: 'paid', orders, mallConfirms: mall };
}

/** Admin rejects the reported transfer: cash orders go back to unpaid; `mallRejects` are rejected through the mall. */
async function rejectReport(c, actor, groupId, reason, now = new Date()) {
  const { cash, mall } = await load(c, actor, groupId);
  const orders = [];
  for (const r of cash) if (r.order.payment_status === '待確認') orders.push(await O.rejectReport(c, actor, r.id, reason, now));
  if (!orders.length && !mall.length) P.fail('PAYMENT_STATE_INVALID', '沒有待核對的付款回報', 409);
  return { groupId: String(groupId), status: 'rejected', orders, mallRejects: mall };
}

/** The group an order belongs to (member: own orders only), or null. */
async function ofOrder(c, actor, orderId) {
  const id = V.id(String(orderId), 'sku');
  const [[o]] = await c.query('SELECT user_id FROM orders WHERE id=?', [id]);
  if (!o || (actor.role !== 'admin' && String(o.user_id) !== String(actor.id))) P.fail('ORDER_NOT_FOUND', '找不到訂單', 404);
  return { group: (await forOrders(c, [id])).get(id) || null };
}

module.exports = { MAX_ORDERS, members, forOrders, create, reportPayment, confirmPayment, rejectReport, ofOrder };
