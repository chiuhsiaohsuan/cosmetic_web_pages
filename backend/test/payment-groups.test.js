'use strict';
// 合併匯款 rules: only a member's own fresh unpaid bank-transfer orders can be grouped; one report covers every order
// with the exact group total; one admin confirmation confirms every order. Order state functions are stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');

const calls = [];
const orders = new Map();
const redemptions = new Map();
function stub(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const fail = (code, message, status = 400) => { throw Object.assign(Error(message), { code, status }); };
stub('../services/commerce-store', {
  async locked(_c, id, actor) {
    const o = orders.get(String(id));
    if (!o || (actor.role !== 'admin' && String(o.order.user_id) !== String(actor.id))) fail('ORDER_NOT_FOUND', '找不到訂單', 404);
    return o;
  },
});
stub('../services/commerce-orders', {
  async reportPayment(_c, _a, id, body) { calls.push(['report', id, body.amount]); return { status: 'awaiting_review' }; },
  async confirmPayment(_c, _a, id, body) { calls.push(['confirm', id, body.bankReceivedAt]); return { orderId: id, status: 'paid' }; },
  async rejectReport(_c, _a, id) { calls.push(['reject', id]); return { orderId: id }; },
});
const G = require('../services/payment-groups');

const NOW = new Date('2026-12-03T05:00:00Z');
function order(id, total, extra = {}) {
  orders.set(String(id), {
    order: { id, user_id: 7, total_amount: total, payment_method: 'bank_transfer', payment_status: '未付款', order_status: '待付款', ...extra },
    terms: { created_at: '2026-12-03 04:50:00.000', payment_due_at: '2026-12-06 04:50:00.000' },
  });
}
function db() {
  const rows = [];
  return {
    rows,
    async query(sql, args) {
      if (sql.startsWith('SELECT order_id FROM order_payment_groups WHERE order_id IN')) return [rows.filter((r) => args[0].includes(r.order_id))];
      if (sql.startsWith('SELECT payment_method FROM orders WHERE id=?'))
        return [[{ payment_method: redemptions.has(String(args[0])) ? 'points' : orders.get(String(args[0]))?.order.payment_method }]];
      if (sql.includes('FROM points_redemption_orders r JOIN orders o')) { const r = redemptions.get(String(args[0])); return [r ? [{ order_id: String(args[0]), ...r }] : []]; }
      if (sql.startsWith('SELECT user_id FROM points_redemption_orders')) return [[{ user_id: redemptions.get(String(args[0]))?.user_id }]];
      if (sql.includes('FROM order_payment_groups g JOIN orders o')) {
        const groupIds = new Set(rows.filter((r) => args[0].includes(r.order_id)).map((r) => String(r.group_id)));
        return [rows.filter((r) => groupIds.has(String(r.group_id))).sort((a, b) => a.order_id - b.order_id).map((r) => {
          const red = redemptions.get(String(r.order_id));
          return { group_id: String(r.group_id), order_id: String(r.order_id), payment_method: red ? 'points' : 'bank_transfer',
            total_amount: red ? '0.00' : orders.get(String(r.order_id)).order.total_amount, shipping_fee: red ? red.shipping_fee : null };
        })];
      }
      if (sql.startsWith('INSERT INTO order_payment_groups')) { rows.push({ order_id: args[0], group_id: args[1] }); return [{}]; }
      if (sql.startsWith('SELECT CAST(order_id AS CHAR) AS order_id FROM order_payment_groups WHERE group_id=?'))
        return [rows.filter((r) => String(r.group_id) === String(args[0])).map((r) => ({ order_id: String(r.order_id) })).sort((a, b) => a.order_id - b.order_id)];
      if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
    throw Error('unexpected sql ' + sql);
    },
  };
}
const member = { id: 7, role: 'member' }, admin = { id: 1, role: 'admin' };
test.beforeEach(() => { calls.length = 0; orders.clear(); redemptions.clear(); });

test('groups a member\'s fresh unpaid orders; the group number is the smallest order id', async () => {
  order(31, '1600.00'); order(30, '870.00');
  const c = db();
  const r = await G.create(c, member, { orderIds: ['31', '30'] }, NOW);
  assert.deepEqual(r, { groupId: '30', orderIds: ['30', '31'], total: '2470.00' });
  assert.deepEqual(c.rows.map((x) => [x.order_id, x.group_id]), [['30', '30'], ['31', '30']]);
});

test('refuses other members\' orders, paid or old orders, single orders and orders already grouped', async () => {
  order(30, '870.00'); order(31, '1600.00', { user_id: 8 });
  await assert.rejects(G.create(db(), member, { orderIds: ['30', '31'] }, NOW), /找不到訂單/);
  order(31, '1600.00', { payment_status: '待確認' });
  await assert.rejects(G.create(db(), member, { orderIds: ['30', '31'] }, NOW), /尚未付款/);
  order(31, '1600.00');
  await assert.rejects(G.create(db(), member, { orderIds: ['30', '31'] }, new Date('2026-12-03T07:00:00Z')), /剛建立/);
  await assert.rejects(G.create(db(), member, { orderIds: ['30'] }, NOW), /2 至 10/);
  await assert.rejects(G.create(db(), member, { orderIds: ['30', '30'] }, NOW), /2 至 10/);
  const c = db(); c.rows.push({ order_id: '31', group_id: '29' });
  await assert.rejects(G.create(c, member, { orderIds: ['30', '31'] }, NOW), /其他合併匯款/);
});

test('one report covers every order, only with the exact group total', async () => {
  order(30, '870.00'); order(31, '1600.00');
  const c = db(); await G.create(c, member, { orderIds: ['30', '31'] }, NOW);
  await assert.rejects(G.reportPayment(c, member, '30', { amount: '870', payerName: '王小明', accountLast5: '12345' }, NOW), /總額/);
  assert.equal(calls.length, 0);
  const r = await G.reportPayment(c, member, '30', { amount: '2470', payerName: '王小明', accountLast5: '12345' }, NOW);
  assert.equal(r.status, 'awaiting_review');
  assert.deepEqual(calls, [['report', '30', '870.00'], ['report', '31', '1600.00']]);
});

test('admin confirms once for every order of the group', async () => {
  order(30, '870.00'); order(31, '1600.00');
  const c = db(); await G.create(c, member, { orderIds: ['30', '31'] }, NOW);
  const r = await G.confirmPayment(c, admin, '30', { bankReceivedAt: '2026-12-03T05:10:00.000Z' }, NOW);
  assert.equal(r.orders.length, 2);
  assert.deepEqual(calls.map((x) => x.slice(0, 2)), [['confirm', '30'], ['confirm', '31']]);
});

test('a redemption owing shipping joins the group: its fee counts, and the client is told what to submit and confirm', async () => {
  order(40, '1600.00');
  redemptions.set('41', { user_id: 7, payment_state: 'awaiting_payment', shipping_fee: 80, created_at: '2026-12-03 04:55:00.000', payment_due_at: '2026-12-04 04:55:00.000' });
  const c = db();
  const g = await G.create(c, member, { orderIds: ['41', '40'] }, NOW);
  assert.deepEqual(g, { groupId: '40', orderIds: ['40', '41'], total: '1680.00' });
  await assert.rejects(G.reportPayment(c, member, '40', { amount: '1600', payerName: '王小明', accountLast5: '12345' }, NOW), /總額/);
  const r = await G.reportPayment(c, member, '40', { amount: '1680', payerName: '王小明', accountLast5: '12345' }, NOW);
  assert.deepEqual(r.mallSubmits, [{ orderId: '41', amount: '80.00' }]);
  assert.deepEqual(calls, [['report', '40', '1600.00']]);
  const ok = await G.confirmPayment(c, admin, '40', { bankReceivedAt: '2026-12-03T05:10:00.000Z' }, NOW);
  assert.deepEqual(ok.mallConfirms, [{ orderId: '41', amount: '80.00' }]);
  assert.deepEqual(calls.slice(1).map((x) => x.slice(0, 2)), [['confirm', '40']]);
});

test("a free-shipping or another member's redemption cannot join; a group needs at least one cash order", async () => {
  order(40, '1600.00');
  redemptions.set('41', { user_id: 7, payment_state: 'no_payment_required', shipping_fee: 0, created_at: '2026-12-03 04:55:00.000', payment_due_at: null });
  await assert.rejects(G.create(db(), member, { orderIds: ['40', '41'] }, NOW), /運費/);
  redemptions.set('41', { user_id: 8, payment_state: 'awaiting_payment', shipping_fee: 80, created_at: '2026-12-03 04:55:00.000', payment_due_at: '2026-12-04 04:55:00.000' });
  await assert.rejects(G.create(db(), member, { orderIds: ['40', '41'] }, NOW), /找不到訂單/);
  redemptions.set('41', { user_id: 7, payment_state: 'awaiting_payment', shipping_fee: 80, created_at: '2026-12-03 04:55:00.000', payment_due_at: '2026-12-04 04:55:00.000' });
  redemptions.set('42', { user_id: 7, payment_state: 'awaiting_payment', shipping_fee: 60, created_at: '2026-12-03 04:55:00.000', payment_due_at: '2026-12-04 04:55:00.000' });
  await assert.rejects(G.create(db(), member, { orderIds: ['41', '42'] }, NOW), /至少要有一張/);
});
