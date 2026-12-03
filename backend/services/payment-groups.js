'use strict';
// 合併匯款 (schema 052, table order_payment_groups): orders created in one cart checkout (general goods order and/or
// treatment orders) are paid with ONE bank transfer. Each order stays its own order (shipping, booking, refunds are
// unchanged); the group only ties their payment together:
//   - the member reports one transfer for the group total; a report row is written for every order;
//   - the admin confirms (or rejects) the transfer once; every order in the group is confirmed (or rejected) with it.
// The group number is the smallest order id in the group. Orders can be grouped only right after checkout.
const P = require('./commerce-policy'), S = require('./commerce-store'), O = require('./commerce-orders'),
  M = require('./money'), V = require('./sku-validation');
const MAX_ORDERS = 10;
const GROUP_WINDOW_MS = 60 * 60 * 1000;

const missingTable = (e) => e && e.code === 'ER_NO_SUCH_TABLE';

/** Order ids of a group, ascending. Group rows never change once written; each member order is locked when used. */
async function members(c, groupId) {
  const [rows] = await c.query('SELECT CAST(order_id AS CHAR) AS order_id FROM order_payment_groups WHERE group_id=? ORDER BY order_id',
    [V.id(String(groupId), 'sku')]);
  return rows.map((r) => r.order_id);
}

/** For listings: orderId -> { groupId, orderIds, total }. Empty map before schema 052 is applied. */
async function forOrders(c, orderIds) {
  const ids = [...new Set(orderIds.map(String))].filter((x) => /^[1-9][0-9]*$/.test(x));
  const result = new Map();
  if (!ids.length) return result;
  let rows;
  try {
    [rows] = await c.query(`SELECT CAST(g.group_id AS CHAR) AS group_id,CAST(g.order_id AS CHAR) AS order_id,o.total_amount
      FROM order_payment_groups g JOIN orders o ON o.id=g.order_id
      WHERE g.group_id IN (SELECT group_id FROM order_payment_groups WHERE order_id IN (?)) ORDER BY g.group_id,g.order_id`, [ids]);
  } catch (e) { if (missingTable(e)) return result; throw e; }
  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r.group_id) || { groupId: r.group_id, orderIds: [], cents: 0n };
    g.orderIds.push(r.order_id); g.cents += M.parseMoneyToCents(String(r.total_amount));
    groups.set(r.group_id, g);
  }
  for (const g of groups.values()) {
    const info = { groupId: g.groupId, orderIds: g.orderIds, total: M.formatCents(g.cents) };
    for (const id of g.orderIds) result.set(id, info);
  }
  return result;
}

/** Member, right after checkout: tie 2-10 of their own unpaid bank-transfer orders to one payment. */
async function create(c, actor, body, now = new Date()) {
  V.fields(body, ['orderIds']);
  if (!Array.isArray(body.orderIds)) P.fail('PAYMENT_GROUP_INVALID', '訂單清單格式不正確');
  const ids = [...new Set(body.orderIds.map((x) => V.id(String(x), 'sku')))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  if (ids.length < 2 || ids.length > MAX_ORDERS || ids.length !== body.orderIds.length) P.fail('PAYMENT_GROUP_INVALID', '合併匯款需要 2 至 10 張不重複的訂單');
  let total = 0n;
  for (const id of ids) {
    const { order, terms } = await S.locked(c, id, actor);
    if (String(order.user_id) !== String(actor.id)) P.fail('ORDER_NOT_FOUND', '找不到訂單', 404);
    if (order.payment_method !== 'bank_transfer' || order.payment_status !== '未付款' || order.order_status !== '待付款')
      P.fail('PAYMENT_GROUP_NOT_ALLOWED', '只有尚未付款的銀行匯款訂單可以合併匯款', 409);
    if (now - new Date(P.fromSql(terms.created_at)) > GROUP_WINDOW_MS || now >= new Date(P.fromSql(terms.payment_due_at)))
      P.fail('PAYMENT_GROUP_NOT_ALLOWED', '只能合併剛建立的訂單', 409);
    total += M.parseMoneyToCents(String(order.total_amount));
  }
  // The site account has SELECT/INSERT only on this table (no locking reads). The member's orders are already locked
  // FOR UPDATE above, which serialises grouping of the same orders; the primary key is the final guard.
  const [taken] = await c.query('SELECT order_id FROM order_payment_groups WHERE order_id IN (?)', [ids]);
  if (taken.length) P.fail('PAYMENT_GROUP_EXISTS', '訂單已在其他合併匯款中', 409);
  const groupId = ids[0], at = P.sqlDate(now);
  try {
    for (const id of ids) await c.query('INSERT INTO order_payment_groups(order_id,group_id,user_id,created_at) VALUES(?,?,?,?)', [id, groupId, actor.id, at]);
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') P.fail('PAYMENT_GROUP_EXISTS', '訂單已在其他合併匯款中', 409); throw e; }
  return { groupId, orderIds: ids, total: M.formatCents(total) };
}

async function load(c, actor, groupId) {
  const ids = await members(c, groupId);
  if (!ids.length) P.fail('PAYMENT_GROUP_NOT_FOUND', '找不到合併匯款', 404);
  const rows = [];
  for (const id of ids) rows.push({ id, ...(await S.locked(c, id, actor)) });
  return rows;
}

/** Member reports one transfer for the whole group (amount = group total). */
async function reportPayment(c, actor, groupId, body, now = new Date()) {
  V.fields(body, ['amount', 'payerName', 'accountLast5']);
  const rows = await load(c, actor, groupId);
  const sum = rows.reduce((s, r) => s + M.parseMoneyToCents(String(r.order.total_amount)), 0n);
  let amount;
  try { amount = M.parseMoneyToCents(String(body.amount)); } catch { P.fail('PAYMENT_DETAILS_INVALID', '匯款金額格式不正確'); }
  if (amount !== sum) P.fail('PAYMENT_DETAILS_INVALID', '匯款金額須等於合併匯款總額');
  const results = [];
  for (const r of rows) {
    results.push({ orderId: r.id, ...(await O.reportPayment(c, actor, r.id,
      { amount: String(r.order.total_amount), payerName: body.payerName, accountLast5: body.accountLast5 }, now)) });
  }
  return { groupId: String(groupId), status: 'awaiting_review', orders: results };
}

/** Admin confirms the single transfer: every order of the group becomes paid with the same bank time. */
async function confirmPayment(c, actor, groupId, body, now = new Date()) {
  V.fields(body, ['bankReceivedAt']);
  const rows = await load(c, actor, groupId);
  const results = [];
  for (const r of rows) results.push(await O.confirmPayment(c, actor, r.id, body, now));
  return { groupId: String(groupId), status: 'paid', orders: results };
}

/** Admin rejects the reported transfer: every order with a pending report goes back to unpaid. */
async function rejectReport(c, actor, groupId, reason, now = new Date()) {
  const rows = await load(c, actor, groupId);
  const results = [];
  for (const r of rows) if (r.order.payment_status === '待確認') results.push(await O.rejectReport(c, actor, r.id, reason, now));
  if (!results.length) P.fail('PAYMENT_STATE_INVALID', '沒有待核對的付款申報', 409);
  return { groupId: String(groupId), status: 'rejected', orders: results };
}

module.exports = { MAX_ORDERS, members, forOrders, create, reportPayment, confirmPayment, rejectReport };
