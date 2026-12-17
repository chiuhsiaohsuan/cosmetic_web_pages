const test = require('node:test'), assert = require('node:assert/strict');
const { lineMessage } = require('../services/commerce-line-message');
const { createLineSender } = require('../services/commerce-worker');

function db({ items = [{ name: 'PDRN 肌光外泌體精華', label: '30mL', quantity: 1 }], logistics = { subtype: 'UNIMARTC2C', store_name: '經貿', store_address: '台北市南港區三重路19號1樓' },
  ship = { carrier_name: '7-ELEVEN 交貨便', tracking_number: 'D88699855319' }, kind = 'physical', fail = false, method = 'bank_transfer', orderNo = null, group = null } = {}) {
  return { async query(sql) {
    if (fail) throw Error('db down');
    if (sql.startsWith('SELECT id,total_amount')) return [[{ id: 4, total_amount: '3880.00', payment_method: method }]];
    if (sql.startsWith('SELECT order_no FROM orders')) return [[orderNo ? { order_no: orderNo } : undefined]];
    if (sql.includes('FROM order_payment_groups')) return [[group ? { group_id: group } : undefined]];
    if (sql.includes('FROM order_items')) return [items];
    if (sql.includes('FROM commerce_order_terms')) return [[{ kind, payment_due_at: '2026-12-09T15:59:59.000000Z' }]];
    if (sql.includes('FROM shipments')) return [[ship]];
    if (sql.includes('FROM order_logistics')) return [[logistics]];
    throw Error('unexpected ' + sql);
  } };
}
const ev = (kind) => ({ kind, provider_key: '11111111-1111-4111-8111-111111111111' });

test('訂單成立: order number, goods, amount and the Taipei payment deadline', async () => {
  const m = await lineMessage(db({ items: [{ name: 'PDRN 肌光外泌體精華', label: '30mL', quantity: 1 }, { name: '化妝水', label: null, quantity: 2 }] }), ev('order_created'), { orderId: '4' });
  assert.deepEqual(m.lines.slice(0, 6), ['【訂單成立】', '感謝您的訂購！', '訂單編號：#4', '商品：PDRN 肌光外泌體精華 30mL × 1 等 2 項', '應付金額：NT$ 3,880', '付款期限：12/09（三）23:59 前']);
  assert.equal(m.path, '/orders?orderId=4');
});

test('已出貨: carrier, pickup store and parcel number; a home delivery has no store line', async () => {
  const m = await lineMessage(db(), ev('shipment_dispatched'), { orderId: '4' });
  assert.ok(m.lines.includes('取件門市：經貿（台北市南港區三重路19號1樓）'));
  assert.ok(m.lines.includes('託運單號：D88699855319'));
  const home = await lineMessage(db({ logistics: null, ship: { carrier_name: '黑貓宅急便', tracking_number: '9001' } }), ev('shipment_dispatched'), { orderId: '4' });
  assert.ok(!home.lines.some((l) => l.startsWith('取件門市')));
  const r = await lineMessage(db(), ev('redemption_dispatched'), { orderId: '9' });
  assert.equal(r.lines[0], '【兌換商品已出貨】'); assert.equal(r.path, '/member/points/mall/orders/9');
});

test('收款 for a treatment does not promise shipping; store closed names the old store; reminder shows the time', async () => {
  const s = await lineMessage(db({ kind: 'service' }), ev('payment_confirmed'), { orderId: '4' });
  assert.ok(!s.lines.join('').includes('出貨'));
  const closed = await lineMessage(db(), ev('pickup_store_closed'), { orderId: '4' });
  assert.match(closed.lines[1], /原取件門市「經貿」/); assert.equal(closed.linkLabel, '重新選擇門市');
  const rem = await lineMessage(db(), ev('appointment_reminder'), { orderId: '4', startsAt: '2026-12-10T06:00:00.000Z' });
  assert.ok(rem.lines.includes('預約時間：2026/12/10（四）14:00'));
});

test('missing order, unknown kind or a database error fall back to the short sentence (null)', async () => {
  assert.equal(await lineMessage(db(), ev('order_created'), {}), null);
  assert.equal(await lineMessage(db(), ev('points_available'), { orderId: '4' }), null);
  assert.equal(await lineMessage(db({ fail: true }), ev('order_created'), { orderId: '4' }), null);
});

test('the sender sends the full message with its link, or the short sentence with the page link', async () => {
  const bodies = [];
  const sender = createLineSender({ token: 't', approved: true, siteUrl: 'https://example.invalid/', fetchImpl: async (_u, o) => { bodies.push(JSON.parse(o.body).messages[0].text); return { ok: true }; } });
  await sender.send({ to: 'U' + 'a'.repeat(32), event: ev('order_created'), payload: { text: 'short' }, message: { lines: ['【訂單成立】', '訂單編號：#4'], path: '/orders?orderId=4', linkLabel: '查看訂單' } });
  await sender.send({ to: 'U' + 'a'.repeat(32), event: ev('order_created'), payload: { text: 'short' } });
  assert.equal(bodies[0], '【訂單成立】\n訂單編號：#4\n\n查看訂單：https://example.invalid/orders?orderId=4');
  assert.equal(bodies[1], 'short\nhttps://example.invalid/orders');
});

test('超商取貨付款: 訂單成立 says pay at pickup (no transfer, no deadline); 已確認收款 says paid at the store', async () => {
  const m = await lineMessage(db({ method: 'cash_on_delivery' }), ev('order_created'), { orderId: '4' });
  assert.ok(m.lines.includes('取件時付款：NT$ 3,880'));
  assert.ok(!m.lines.some((l) => /匯款|付款期限/.test(l.replace('不需匯款', ''))));
  const paid = await lineMessage(db({ method: 'cash_on_delivery' }), ev('payment_confirmed'), { orderId: '4' });
  assert.deepEqual(paid.lines, ['【已確認收款】', '訂單 #4 已於門市取件並付款 NT$ 3,880，謝謝您！']);
});

test('匯款期限提醒: order number, deadline and amount; a 合併付款 order points to the page total', async () => {
  const m = await lineMessage(db({ orderNo: '261209K7Q4M2' }), ev('payment_due_soon'), { orderId: '4' });
  assert.deepEqual(m.lines, ['【匯款期限提醒】', '訂單 261209K7Q4M2 尚未完成付款，匯款期限為 12/09（三）23:59。', '應付金額：NT$ 3,880', '',
    '請於期限前完成匯款並至訂單頁回報匯款資訊，逾期訂單將自動取消。']);
  assert.deepEqual([m.path, m.linkLabel], ['/orders?orderId=4', '查看訂單與匯款資訊']);
  const g = await lineMessage(db({ group: 7 }), ev('payment_due_soon'), { orderId: '4' });
  assert.equal(g.lines[1], '訂單 #4 尚未完成付款，匯款期限為 12/09（三）23:59。');
  assert.equal(g.lines[2], '此訂單與其他訂單合併匯款，請依訂單頁顯示的合計金額匯款。');
});

test('訂單編號 in messages once 071 is applied', async () => {
  const m = await lineMessage(db({ orderNo: '261209K7Q4M2' }), ev('order_created'), { orderId: '4' });
  assert.equal(m.lines[2], '訂單編號：261209K7Q4M2');
});
