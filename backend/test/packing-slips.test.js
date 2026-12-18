'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../services/packing-slips');

function pool(seen = []) {
  return { async query(sql, a) {
    seen.push({ sql, a });
    if (sql.includes('FROM orders o')) return [[
      { id: 11, order_no: '261218A', receiver_name: '王小美', receiver_phone: '0912', receiver_address: '台北市', total_amount: '1280.00', payment_method: 'cash_on_delivery', payment_status: '未付款', created_at: '2026-12-18 02:00:00' },
      { id: 12, order_no: '261218B', receiver_name: '林', receiver_phone: '', receiver_address: '', total_amount: '500', payment_method: 'ecpay_credit', payment_status: '已付款', created_at: '2026-12-18 03:00:00' },
    ]];
    if (sql.includes('FROM order_items')) return [[
      { order_id: 11, product_name_snapshot: '精華液', sku_label_snapshot: '30ml', sku_code_snapshot: 'S-30', quantity: 2, product_snapshot: JSON.stringify({ shipping: { delivery: { label: '7-ELEVEN 取貨' } } }) },
      { order_id: 12, product_name_snapshot: '精華液', sku_label_snapshot: '30ml', sku_code_snapshot: 'S-30', quantity: 1, product_snapshot: null },
    ]];
    if (sql.includes('FROM order_gifts')) return [[
      { order_id: '11', gift_name: '化妝包', quantity: 1, returned_at: null },
      { order_id: '12', gift_name: '化妝包', quantity: 1, returned_at: '2026-12-18 05:00:00' },
    ]];
    throw Error('unexpected ' + sql);
  } };
}

test('出貨單 / 揀貨單: slips per order, the pick list sums options with gifts last, returned gifts are left out', async () => {
  const seen = [];
  const r = await P.slips(pool(seen), {});
  assert.match(seen[0].sql, /order_status='已成立'/, 'without ids: the orders ready to ship');
  assert.equal(r.items.length, 2);
  assert.deepEqual({ no: r.items[0].orderNo, at: r.items[0].createdAt, delivery: r.items[0].delivery, payment: r.items[0].payment, collect: r.items[0].collect },
    { no: '261218A', at: '2026-12-18 10:00', delivery: '7-ELEVEN 取貨', payment: '超商取貨付款', collect: 1280 });
  assert.equal(r.items[1].collect, 0);
  assert.deepEqual(r.items[1].gifts, []);
  assert.deepEqual(r.picking.map((p) => [p.name, p.quantity, p.gift]), [['精華液', 3, false], ['化妝包', 1, true]]);
});

test('出貨單: chosen ids are checked (digits, at most 100)', async () => {
  const seen = [];
  await P.slips(pool(seen), { ids: '11,12,11' });
  assert.deepEqual(seen[0].a[0], ['11', '12']);
  await assert.rejects(P.slips(pool(), { ids: '1;DROP' }), { status: 400 });
  await assert.rejects(P.slips(pool(), { ids: Array.from({ length: 101 }, (_, i) => i + 1).join(',') }), { status: 400 });
});
