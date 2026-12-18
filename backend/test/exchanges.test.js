'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/exchanges');

function fakePool(handlers) {
  const log = [];
  const query = async (sql, args = []) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  };
  const conn = { query, beginTransaction: async () => log.push({ sql: 'BEGIN' }), commit: async () => log.push({ sql: 'COMMIT' }),
    rollback: async () => log.push({ sql: 'ROLLBACK' }), release: () => {} };
  return { query, getConnection: async () => conn, log };
}
const order = (over = {}) => ({ id: 30, order_status: '已出貨', payment_status: '已付款', shipped_at: '2026-12-10T02:00:00.000000Z',
  deadline: '2026-12-24T02:00:00.000000Z', in_window: 1, refund_state: 'none', ...over });
const row = (over = {}) => ({ id: 4, order_id: 30, user_id: 2, items: '[{"orderItemId":"8","name":"PDRN 精華","label":"30ml","quantity":1}]',
  reason: '商品破損或有瑕疵', wish: null, status: 'requested', admin_note: null, version: 1, created_at: '2026-12-12T02:00:00.000000Z',
  decided_at: null, completed_at: null, ...over });
const lines = [[{ id: 8, name: 'PDRN 精華', label: '30ml', quantity: 2 }]];

test('換貨: a paid, shipped general-goods order of one\'s own, within 14 days of shipping, with no open request', async () => {
  const p = (o, open = []) => fakePool([
    [/FROM orders o JOIN commerce_order_terms/, () => [[o]]],
    [/FROM exchange_requests WHERE order_id=\? AND user_id=\?/, () => [open]],
    [/FROM order_items/, () => lines],
  ]);
  const ok = await S.mine(p(order()), 2, '30');
  assert.equal(ok.eligible, true);
  assert.equal(ok.deadline, '2026-12-24T02:00:00.000Z');
  assert.deepEqual(ok.items, [{ id: '8', name: 'PDRN 精華', label: '30ml', quantity: 2 }]);
  for (const bad of [{ in_window: 0 }, { order_status: '已成立' }, { payment_status: '未付款' }, { refund_state: 'full' }])
    assert.equal((await S.mine(p(order(bad)), 2, '30')).eligible, false, JSON.stringify(bad));
  assert.equal((await S.mine(p(order(), [row()]), 2, '30')).eligible, false); // one open request at a time
  const q = p(order());
  await S.mine(q, 2, '30');
  for (const want of [/o\.user_id=\?/, /t\.kind='physical'/, /payment_method<>'points'/, /INTERVAL 14 DAY/]) assert.match(q.log[0].sql, want);
});

test('a request names lines of the order and at most the pieces bought, and one of the reasons; the member is told', async () => {
  const sending = (o = order(), open = []) => fakePool([
    [/FROM orders o JOIN commerce_order_terms/, () => [[o]]],
    [/SELECT id FROM exchange_requests/, () => [open]],
    [/FROM order_items/, () => lines],
    [/INSERT INTO exchange_requests/, () => [{ insertId: 4 }]],
    [/INSERT INTO commerce_notifications|INSERT INTO member_notifications/, () => [{}]],
    [/FROM exchange_requests WHERE id=\?/, () => [[row()]]],
  ]);
  const body = { orderId: '30', reason: '商品破損或有瑕疵', items: [{ orderItemId: '8', quantity: 1 }] };
  const p = sending();
  const { request } = await S.request(p, 2, body);
  assert.equal(request.status, 'requested');
  assert.deepEqual(request.items, [{ orderItemId: '8', name: 'PDRN 精華', label: '30ml', quantity: 1 }]);
  assert.ok(p.log.some((x) => /INSERT INTO commerce_notifications/.test(x.sql) && x.args.includes('exchange_requested')));
  assert.ok(p.log.some((x) => x.sql === 'COMMIT'));
  await assert.rejects(S.request(sending(), 2, { ...body, items: [{ orderItemId: '8', quantity: 3 }] }), /最多換 2 件/);
  await assert.rejects(S.request(sending(), 2, { ...body, items: [{ orderItemId: '9', quantity: 1 }] }), /不屬於這筆訂單/);
  await assert.rejects(S.request(sending(), 2, { ...body, items: [{ orderItemId: '8', quantity: 0 }] }), /請選擇要換貨/);
  await assert.rejects(S.request(sending(), 2, { ...body, reason: '不想要了' }), /換貨原因/);
  await assert.rejects(S.request(sending(), 2, { ...body, reason: '其他' }), /說明換貨原因/);
  await assert.rejects(S.request(sending(order({ in_window: 0 })), 2, body), { code: 'EXCHANGE_NOT_ALLOWED' });
  await assert.rejects(S.request(sending(order(), [{ id: 3 }]), 2, body), { code: 'EXCHANGE_OPEN' });
});

test('後台 approves, turns down (with a note) or marks done, only from the right status; each step tells the member', async () => {
  const deciding = (affected, status = 'approved') => fakePool([
    [/UPDATE exchange_requests SET status=\?/, () => [{ affectedRows: affected }]],
    [/FROM exchange_requests WHERE id=\?/, () => [[row({ status, version: 2, decided_at: '2026-12-13T02:00:00.000000Z' })]]],
    [/INSERT INTO commerce_notifications|INSERT INTO member_notifications/, () => [{}]],
  ]);
  const p = deciding(1);
  const out = await S.decide(p, 1, '4', { action: 'approve', version: '1', note: '請寄回門市' });
  assert.equal(out.request.status, 'approved');
  assert.deepEqual(p.log[1].args.slice(-1), ['requested']);
  assert.ok(p.log.some((x) => x.args?.includes?.('exchange_approved')));
  await assert.rejects(S.decide(deciding(1), 1, '4', { action: 'reject', version: '1' }), /請填寫說明/);
  await assert.rejects(S.decide(deciding(0), 1, '4', { action: 'complete', version: '1' }), { code: 'EXCHANGE_VERSION' });
  await assert.rejects(S.decide(deciding(1), 1, '4', { action: 'refund', version: '1' }), /操作不正確/);
});

test('before 074 the member page shows nothing and 後台 says the database is not updated', async () => {
  const missing = () => { throw Object.assign(Error("Table 'cosmetic_v2.exchange_requests' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); };
  const p = fakePool([[/FROM orders o JOIN commerce_order_terms/, () => [[order()]]], [/exchange_requests/, missing]]);
  assert.deepEqual(await S.mine(p, 2, '30'), { eligible: false, deadline: null, items: [], requests: [] });
  await assert.rejects(S.adminList(p, {}), { code: 'EXCHANGE_SCHEMA_MISSING' });
});
