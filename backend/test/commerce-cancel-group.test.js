'use strict';
// Member cancel: a 合併付款 group is cancelled as a whole (cash orders here, locked ascending; redemptions returned as
// mallCancels for the points mall), and cancelling waits while an online payment can still arrive.
const test = require('node:test');
const assert = require('node:assert/strict');

const calls = [];
const orders = new Map();
let groups = new Map();
let openPayment = null;
function stub(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const fail = (code, message, status = 400) => { throw Object.assign(Error(message), { code, status }); };
stub('../services/commerce-store', {
  async locked(_c, id, actor) {
    calls.push(['lock', String(id)]);
    const o = orders.get(String(id));
    if (!o || (actor && actor.role !== 'admin' && String(o.order.user_id) !== String(actor.id))) fail('ORDER_NOT_FOUND', '找不到訂單', 404);
    return o;
  },
  async idempotent(_c, _actor, action, key, _input, work) { calls.push([action, key]); return work(); },
  sqlDate: (d) => d.toISOString(),
});
stub('../services/sku-orders', {
  async cancel(_c, _owner, id, _body, { key }) { calls.push(['cancel-physical', id, key]); orders.get(id).order.order_status = '已取消'; return { orderId: id, cancelled: true }; },
});
stub('../services/payment-groups', { async forOrders(_c, ids) { const m = new Map(); for (const id of ids) if (groups.has(id)) m.set(id, groups.get(id)); return m; } });
stub('../services/ecpay-payments', {
  async assertNoOpenPayment(_c, id) { calls.push(['open?', id]); if (openPayment) fail('ORDER_PAYMENT_OPEN', openPayment, 409); },
});
stub('../services/commerce-notifications', { async enqueue() {} });
const O = require('../services/commerce-orders');

const member = { id: 7, role: 'member' };
const NOW = new Date('2026-12-15T05:00:00Z');
function order(id, kind, extra = {}) {
  orders.set(String(id), { order: { id, user_id: 7, payment_method: 'bank_transfer', payment_status: '未付款', order_status: '待付款', ...extra }, terms: { kind } });
}
const db = () => ({ async query(sql) { calls.push(['sql', sql.slice(0, 30)]); return /stored_value_/.test(sql) ? [[]] : [{}]; } });
const KEY = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
test.beforeEach(() => { calls.length = 0; orders.clear(); groups = new Map(); openPayment = null; });

test('a lone order is cancelled as before, after checking no online payment is open', async () => {
  order(30, 'physical');
  const r = await O.cancel(db(), member, '30', { reason: '不要了' }, KEY, NOW);
  assert.deepEqual(r, { orderId: '30', cancelled: true });
  assert.deepEqual(calls.filter((c) => c[0] !== 'lock'), [['open?', '30'], ['cancel-physical', '30', KEY]]);
});

test('合併付款: cancelling one order cancels every cash order of the group (locked ascending) and returns its redemptions', async () => {
  order(60, 'physical'); order(61, 'service');
  const g = { groupId: '60', orderIds: ['60', '61', '62'], total: '2550.00',
    parts: [{ orderId: '60', kind: 'cash' }, { orderId: '61', kind: 'cash' }, { orderId: '62', kind: 'points_shipping' }] };
  for (const id of g.orderIds) groups.set(id, g);
  const r = await O.cancel(db(), member, '61', { reason: '不要了' }, KEY, NOW);
  assert.deepEqual(calls.filter((c) => c[0] === 'lock').slice(0, 2), [['lock', '60'], ['lock', '61']], 'ascending, before any change');
  assert.equal(r.groupId, '60');
  assert.deepEqual(r.cancelledOrderIds, ['60', '61']);
  assert.deepEqual(r.mallCancels, ['62']);
  assert.equal(orders.get('60').order.order_status, '已取消');
  assert.ok(calls.some((c) => c[0] === 'sql' && c[1].startsWith('UPDATE orders SET order_stat')), 'the treatment order is cancelled too');
  // The order the member pressed keeps their key; the others get keys derived from it (a retry replays all of them).
  assert.deepEqual(calls.find((c) => c[0] === 'cancel-physical'), ['cancel-physical', '60', KEY + '-g60']);
  assert.deepEqual(calls.find((c) => c[0] === 'cancel-service'), ['cancel-service', KEY]);
});

test('an ATM account / 超商代碼 still payable (or a payment just started) stops the cancel; nothing changes', async () => {
  order(60, 'physical'); order(61, 'service');
  const g = { groupId: '60', orderIds: ['60', '61'], parts: [{ orderId: '60', kind: 'cash' }, { orderId: '61', kind: 'cash' }] };
  groups.set('60', g); groups.set('61', g);
  openPayment = '已取得 ATM 繳費帳號，繳費期限前不能取消訂單；如不需要，不繳費即可，期限過後訂單會自動取消。';
  await assert.rejects(O.cancel(db(), member, '60', { reason: 'x' }, KEY, NOW), { code: 'ORDER_PAYMENT_OPEN', status: 409 });
  assert.equal(orders.get('60').order.order_status, '待付款');
  assert.equal(orders.get('61').order.order_status, '待付款');
});

test('another member cannot cancel through a group', async () => {
  order(60, 'physical', { user_id: 8 });
  await assert.rejects(O.cancel(db(), member, '60', { reason: 'x' }, KEY, NOW), { code: 'ORDER_NOT_FOUND' });
});
