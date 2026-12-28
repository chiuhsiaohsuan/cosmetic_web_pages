'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/customer-chat');
const D = require('../services/favorite-price-drops');
const M = require('../services/stock-movements');
const N = require('../services/commerce-notifications');

function fakePool(handlers) {
  const log = [];
  const query = async (sql, args = []) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 90));
  };
  return { query, log };
}
const NOW = new Date('2026-12-20T03:00:00.000Z');
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);
const notices = (p) => p.log.filter((l) => /INSERT INTO commerce_notifications/.test(l.sql));

test('客服回覆通知: a member is told once until they read the answers; a guest never', async () => {
  const run = async (conv) => {
    const p = fakePool([
      [/FOR UPDATE/, () => [[conv]]],
      [/INSERT INTO chat_messages/, () => [{ insertId: 91 }]],
      [/UPDATE chat_conversations/, () => [{ affectedRows: 1 }]],
      [/INSERT INTO commerce_notifications/, () => [{}]],
      [/INSERT INTO member_notifications/, () => [{}]],
    ]);
    const r = await S.reply(p, '5', 1, { body: '您好，訂單今天出貨。', now: NOW });
    return { r, p };
  };
  const first = await run({ id: 5, user_id: 6, unread_customer: 0 });
  assert.equal(first.r.notified, true);
  assert.equal(notices(first.p).length, 1);
  assert.equal(notices(first.p)[0].args[2], 'chat_reply');
  assert.equal(notices(first.p)[0].args[1], 'chat:5:91');
  const inApp = first.p.log.find((l) => /INSERT INTO member_notifications/.test(l.sql));
  assert.equal(inApp.args[5], '客服已回覆您的留言');
  const again = await run({ id: 5, user_id: 6, unread_customer: 1 });
  assert.equal(again.r.notified, false);
  assert.equal(notices(again.p).length, 0);
  const guest = await run({ id: 5, user_id: null, unread_customer: 0 });
  assert.equal(guest.r.notified, false);
  assert.equal(notices(guest.p).length, 0);
});

test('對話旁的會員資料: last orders and coming appointments on the first read only', async () => {
  const row = { id: 5, user_id: 6, guest_name: null, guest_email: null, member_name: '王小姐', member_email: 'w@example.test', status: 'open',
    unread_admin: 0, last_sender: 'customer', last_preview: 'x', last_message_at: '2026-12-20T03:00:00.000000Z', created_at: '2026-12-20T03:00:00.000000Z' };
  const p = fakePool([
    [/FROM chat_conversations c LEFT JOIN users/, () => [[row]]],
    [/FROM chat_messages/, () => [[]]],
    [/FROM orders o WHERE o.user_id=\?/, () => [[{ id: '61', order_no: '261218NHPTZM', total_amount: '1280.00', order_status: '已出貨', payment_status: '已付款',
      created_at: '2026-12-18T02:00:00.000000Z', first_item: '玫瑰保濕精華液', item_count: 2 }]]],
    [/COUNT\(\*\) AS n FROM orders/, () => [[{ n: 7 }]]],
    [/FROM service_appointments a/, () => [[{ id: '3', order_id: '58', order_no: '261215ABCDEF', starts_at: '2026-12-24T08:00:00.000000Z', service: '鑽石亮白護理' }]]],
    [/SELECT id,member_no FROM users WHERE id IN/, () => [[{ id: 6, member_no: 'CY260002' }]]],
  ]);
  const r = await S.conversation(p, '5', { after: '0' });
  assert.equal(r.conversation.memberNo, 'CY260002');
  assert.equal(r.member.orderCount, 7);
  assert.deepEqual(r.member.orders[0], { id: '61', orderNo: '261218NHPTZM', total: '1280.00', orderStatus: '已出貨', paymentStatus: '已付款',
    createdAt: '2026-12-18T02:00:00.000Z', item: '玫瑰保濕精華液', itemCount: 2 });
  assert.deepEqual(r.member.appointments, [{ id: '3', orderId: '58', orderNo: '261215ABCDEF', startsAt: '2026-12-24T08:00:00.000Z', service: '鑽石亮白護理' }]);
  assert.match(p.log.find((l) => /service_appointments/.test(l.sql)).sql, /status='scheduled' AND a.starts_at >= UTC_TIMESTAMP/);
  const later = await S.conversation(p, '5', { after: '9' });
  assert.equal(later.member, null);
});

test('快速回覆範本: listed in order, validated, at most 50, and 尚未開放 before 077', async () => {
  let count = 0;
  const p = fakePool([
    [/SELECT id, title, body, sort_order FROM chat_quick_replies/, () => [[{ id: 2, title: '運費', body: '滿 1500 免運', sort_order: 1 }]]],
    [/COUNT\(\*\) AS n FROM chat_quick_replies/, () => [[{ n: count }]]],
    [/INSERT INTO chat_quick_replies/, () => [{ insertId: 3 }]],
    [/UPDATE chat_quick_replies/, () => [{ affectedRows: 1 }]],
    [/DELETE FROM chat_quick_replies/, () => [{ affectedRows: 0 }]],
  ]);
  assert.deepEqual(await S.templates(p), { available: true, max: 50, items: [{ id: '2', title: '運費', body: '滿 1500 免運', sort: 1 }] });
  assert.deepEqual(await S.createTemplate(p, { title: ' 出貨時間 ', body: '付款後 1–3 個工作天出貨', sort: '2' }, NOW),
    { item: { id: '3', title: '出貨時間', body: '付款後 1–3 個工作天出貨', sort: 2 } });
  for (const bad of [{ title: '', body: 'x' }, { title: 'x'.repeat(31), body: 'x' }, { title: 'x', body: '' }, { title: 'x', body: 'y', sort: -1 }, { title: 'x', body: 'y', sort: 1.5 }])
    await rejects(S.createTemplate(p, bad, NOW), 'CHAT_INVALID');
  count = 50;
  await rejects(S.createTemplate(p, { title: 'x', body: 'y' }, NOW), 'CHAT_TEMPLATES_FULL');
  assert.equal((await S.updateTemplate(p, '3', { title: '出貨', body: '1–3 天', sort: 0 }, NOW)).item.title, '出貨');
  await rejects(S.deleteTemplate(p, '9'), 'CHAT_TEMPLATE_NOT_FOUND');
  const none = fakePool([[/chat_quick_replies/, () => { throw Object.assign(new Error("Table 'cosmetic_v2.chat_quick_replies' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); }]]);
  assert.equal((await S.templates(none)).available, false);
  await rejects(S.createTemplate(none, { title: 'x', body: 'y' }, NOW), 'CHAT_TEMPLATES_MISSING');
});

const sku = (over = {}) => ({ availability: 'available', regularPrice: '1000.00', memberPrice: '900.00', promotion: { all: null, members: null }, ...over });
test('memberLowest: the cheapest of 會員價 and running offers, options in stock only', () => {
  assert.equal(D.memberLowest({ skus: [sku(), sku({ regularPrice: '1200.00', memberPrice: null })] }), 90000n);
  assert.equal(D.memberLowest({ skus: [sku({ promotion: { members: { promotionId: '4', membersOnly: false, price: '799.00' } } })] }), 79900n);
  assert.equal(D.memberLowest({ skus: [sku({ availability: 'sold_out' })] }), null);
});

test('收藏降價通知: first look remembers, a drop tells (once in 7 days), a rise is remembered', async () => {
  const run = async (favs, price, { quiet = false } = {}) => {
    const p = fakePool([
      [/FROM member_favorites GROUP BY family_id/, () => [[{ familyId: '1' }]]],
      [/FROM member_favorites f JOIN users u/, () => [favs.map((f) => ({ ...f, quiet: quiet ? 1 : 0 }))]],
      [/INSERT INTO commerce_notifications/, () => [{}]],
      [/INSERT INTO member_notifications/, () => [{}]],
      [/UPDATE member_favorites/, () => [{ affectedRows: 1 }]],
    ]);
    const catalog = { family: async () => ({ name: '玫瑰保濕精華液', skus: [sku({ memberPrice: price })] }) };
    const told = await D.run(p, { now: NOW, catalog });
    return { told, p };
  };
  const first = await run([{ userId: 6, seen: null }], '900.00');
  assert.equal(first.told, 0);
  assert.deepEqual(first.p.log.find((l) => /UPDATE member_favorites/.test(l.sql)).args, ['90000', 6, '1']);
  const drop = await run([{ userId: 6, seen: '90000' }], '800.00');
  assert.equal(drop.told, 1);
  const inApp = drop.p.log.find((l) => /INSERT INTO member_notifications/.test(l.sql));
  assert.equal(inApp.args[2], 'price_drop');
  assert.equal(inApp.args[4], '1'); // opens the product page
  assert.equal(inApp.args[6], '您收藏的「玫瑰保濕精華液」降價了，現在 NT$ 800 起，數量與優惠期間有限，歡迎選購。');
  assert.match(drop.p.log.find((l) => /UPDATE member_favorites/.test(l.sql)).sql, /price_notified_at=\?/);
  const quiet = await run([{ userId: 6, seen: '90000' }], '800.00', { quiet: true });
  assert.equal(quiet.told, 0);
  assert.deepEqual(quiet.p.log.find((l) => /UPDATE member_favorites/.test(l.sql)).args, ['80000', 6, '1']);
  const same = await run([{ userId: 6, seen: '90000' }], '900.00');
  assert.equal(same.p.log.filter((l) => /UPDATE member_favorites/.test(l.sql)).length, 0);
  const rise = await run([{ userId: 6, seen: '80000' }], '900.00');
  assert.equal(rise.told, 0);
  assert.deepEqual(rise.p.log.find((l) => /UPDATE member_favorites/.test(l.sql)).args, ['90000', 6, '1']);
});

test('收藏降價通知: products not public are skipped; before 077 nothing runs', async () => {
  const p = fakePool([[/FROM member_favorites GROUP BY family_id/, () => [[{ familyId: '1' }]]]]);
  const gone = { family: async () => { throw Object.assign(new Error('此商品尚未公開或不存在'), { status: 404, code: 'SKU_FAMILY_NOT_PUBLIC' }); } };
  assert.equal(await D.run(p, { now: NOW, catalog: gone }), 0);
  const old = fakePool([[/member_favorites/, () => { throw Object.assign(new Error("Unknown column 'price_seen_cents'"), { code: 'ER_BAD_FIELD_ERROR' }); }]]);
  const catalog = { family: async () => ({ name: 'x', skus: [sku()] }) };
  old.query = async (sql) => { if (/GROUP BY family_id/.test(sql)) return [[{ familyId: '1' }]]; throw Object.assign(new Error("Unknown column 'f.price_seen_cents' in 'field list'"), { code: 'ER_BAD_FIELD_ERROR' }); };
  await assert.rejects(D.run(old, { now: NOW, catalog })); // the worker records priceDropError and carries on
  assert.equal(N.notificationText('price_drop', {}), '您收藏的商品降價了，數量與優惠期間有限，歡迎選購。');
});

test('庫存異動紀錄: filters, Taipei days, labels', async () => {
  const p = fakePool([
    [/SELECT COUNT\(\*\) AS n FROM sku_inventory_movements/, () => [[{ n: 1 }]]],
    [/ORDER BY m.created_at DESC/, () => [[{ id: '9', movement_type: 'sale', delta: -2, stock_before: 10, stock_after: 8, reason: null,
      created_at: '2026-12-19T16:30:00.000000Z', sku_id: '3', product_code: 'RS-30', variant_label: '30ml', family_id: '1', product_name: '玫瑰保濕精華液',
      order_id: '61', order_no: '261220K7Q4M2', actor_name: null }]]],
  ]);
  const r = await M.list(p, { q: 'RS_', type: 'sale', from: '2026-12-20', to: '2026-12-20', page: '1' });
  assert.deepEqual(r.items[0], { id: '9', type: 'sale', typeLabel: '訂單售出', delta: -2, before: 10, after: 8, reason: '', at: '2026-12-19T16:30:00.000Z',
    skuId: '3', code: 'RS-30', label: '30ml', familyId: '1', product: '玫瑰保濕精華液', orderId: '61', orderNo: '261220K7Q4M2', actor: null });
  const args = p.log[0].args;
  assert.deepEqual(args.slice(0, 3), ['sale', '2026-12-19 16:00:00.000', '2026-12-19 16:00:00.000']); // Taipei midnight in UTC
  assert.equal(args[3], '%RS\\_%');
  const named = fakePool([[/COUNT/, () => [[{ n: 1 }]]], [/ORDER BY m.created_at DESC/, () => [[{ id: '1', movement_type: 'legacy_cancel', delta: 1, stock_before: 1, stock_after: 2, reason: 'Unpaid cash order cancellation', created_at: '2026-12-19T16:30:00.000000Z', sku_id: '3', family_id: '1', product_name: 'x' }]]]]);
  assert.equal((await M.list(named)).items[0].reason, '訂單取消，庫存退回');
  const zh = fakePool([[/COUNT/, () => [[{ n: 0 }]]], [/ORDER BY m.created_at DESC/, () => [[]]]]);
  await M.list(zh, { q: '庫存退回' }); // the Chinese label also finds the English system reason it stands for
  assert.ok(zh.log[0].sql.includes('m.reason IN ('));
  assert.ok(zh.log[0].args.includes('Unpaid cash order cancellation'));
  for (const bad of [{ type: 'nope' }, { from: '2026-13-01' }, { from: '2026-12-21', to: '2026-12-20' }])
    await assert.rejects(M.list(p, bad), (e) => e.code === 'STOCK_MOVEMENTS_INVALID');
});
