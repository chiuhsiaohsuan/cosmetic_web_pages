'use strict';
// 訂單編號 (schema 071): the API adds the number next to every order id; messages and the admin search use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../middleware/order-numbers');
const N = require('../services/order-numbers');
const { orderNoPrefix } = require('../services/admin-id-filter');

const NOS = new Map([['4', '261217K7Q4M2'], ['5', '261217ABCDEF'], ['9', '261216QRSTUV']]);
function pool(calls = []) {
  return { query: async (sql, args) => { calls.push([sql, args]); return [args[0].filter((id) => NOS.has(id)).map((id) => ({ id: Number(id), order_no: NOS.get(id) }))]; } };
}
function run(body, p = pool(), status = 200) {
  return new Promise((resolve) => {
    const res = { statusCode: status, json: (b) => { resolve(b); return res; } };
    M.orderNumbers({ pool: p })({}, res, () => {});
    res.json(body);
  });
}

test('keys: order_id → order_no, orderId → orderNo, linkedOrderId → linkedOrderNo, orderIds → orderNos', () => {
  assert.equal(M.numberKey('order_id'), 'order_no');
  assert.equal(M.numberKey('linked_order_id'), 'linked_order_no');
  assert.equal(M.numberKey('orderId'), 'orderNo');
  assert.equal(M.numberKey('usedOrderId'), 'usedOrderNo');
  assert.equal(M.numberKey('reorderid'), null);
  assert.equal(M.numbersKey('orderIds'), 'orderNos');
  assert.equal(M.numbersKey('cancelledOrderIds'), 'cancelledOrderNos');
  assert.equal(M.numbersKey('order_ids'), 'order_nos');
});

test('the response gets the numbers in one lookup; existing values kept; unknown ids left as they are', async () => {
  const calls = [];
  const body = await run({ items: [{ order_id: '4', payment_group: { orderIds: ['4', '5', '6'] } }, { orderId: 5, order_no: 'KEEP' },
    { id: 9, order_status: '已成立' }, { linkedOrderId: '6' }] }, pool(calls));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1][0].sort(), ['4', '5', '6', '9']);
  assert.equal(body.items[0].order_no, '261217K7Q4M2');
  assert.deepEqual(body.items[0].payment_group.orderNos, ['261217K7Q4M2', '261217ABCDEF', null]);
  assert.equal(body.items[1].orderNo, '261217ABCDEF');
  assert.equal(body.items[1].order_no, 'KEEP');
  assert.equal(body.items[2].order_no, '261216QRSTUV');
  assert.equal(body.items[3].linkedOrderNo, undefined);
});

test('no order ids, errors, failed lookups (before 071): sent unchanged, no query', async () => {
  const calls = [];
  assert.deepEqual(await run({ ok: true, products: [{ id: 1 }] }, pool(calls)), { ok: true, products: [{ id: 1 }] });
  assert.deepEqual(await run({ message: 'x', order_id: '4' }, pool(calls), 404), { message: 'x', order_id: '4' });
  assert.equal(calls.length, 0);
  const broken = { query: async () => { throw Object.assign(Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }); } };
  assert.deepEqual(await run({ order_id: '4' }, broken), { order_id: '4' });
});

test('messages: the number, or #id; a failed lookup never stops the message', async () => {
  const c = { query: async (sql, a) => sql.includes('IN') ? [a[0].filter((id) => NOS.has(String(id))).map((id) => ({ id, order_no: NOS.get(String(id)) }))] : [[NOS.has(String(a[0])) ? { order_no: NOS.get(String(a[0])) } : undefined]] };
  assert.equal(await N.refOf(c, 4), '261217K7Q4M2');
  assert.equal(await N.refOf(c, 7), '#7');
  assert.deepEqual([...(await N.refsOf(c, ['4', '7', '5'])).values()], ['261217K7Q4M2', '#7', '261217ABCDEF']);
  const down = { query: async () => { throw Error('down'); } };
  assert.equal(await N.refOf(down, 4), '#4');
  assert.deepEqual([...(await N.refsOf(down, ['4'])).values()], ['#4']);
});

test('admin search: a number or its start searches order_no; a short id searches the id', () => {
  assert.equal(orderNoPrefix('261217K7Q4M2'), '261217K7Q4M2');
  assert.equal(orderNoPrefix(' 261217k7 '), '261217K7');
  assert.equal(orderNoPrefix('2612170'), '2612170');
  assert.equal(orderNoPrefix('#801'), null);
  assert.equal(orderNoPrefix('261217'), null);
  assert.equal(orderNoPrefix('abc'), null);
});
