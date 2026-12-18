'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../services/promotion-engine');
const G = require('../services/order-gifts');
const P = require('../services/promotions');

const gift = (id, min, stock = null, quantity = 1) => ({ id, name: '滿額贈' + id, membersOnly: false, minCents: BigInt(min) * 100n, giftName: '小樣' + id, quantity, stock });

test('滿額贈: the highest threshold reached that still has stock', () => {
  const gifts = [gift('1', 1000), gift('2', 3000), gift('3', 2000, 0)];
  assert.equal(E.bestGift(gifts, 999n * 100n), null);
  assert.equal(E.bestGift(gifts, 2500n * 100n).promotionId, '1'); // 3 has no stock left
  assert.deepEqual(E.bestGift(gifts, 3000n * 100n), { promotionId: '2', name: '滿額贈2', giftName: '小樣2', quantity: 1, minAmount: '3000.00' });
  assert.equal(E.bestGift([gift('4', 100, 1, 2)], 500n * 100n), null); // 1 left, 2 per order
});

test('加價購: a line discount when the other goods reach the threshold, up to the limit', () => {
  const addons = [{ id: '7', name: '加購', membersOnly: false, minCents: 1000n * 100n, skuId: '5', priceCents: 199n * 100n, limit: 2 }];
  const line = (skuId, quantity, unit, extra = {}) => ({ skuId, quantity, unitPrice: unit, subtotal: (Number(unit) * quantity).toFixed(2), status: 'available', ...extra });
  const lines = [line('5', 3, '790.00'), line('6', 1, '1000.00')];
  const goods = 3370n * 100n;
  const r = E.addonsFor(addons, lines, goods, [0n, 0n]);
  assert.deepEqual(r.applied, [{ promotionId: '7', name: '加購', kind: 'addon', sets: 2, discount: '1182.00' }]);
  assert.deepEqual(r.lineCents, [118200n, 0n]);
  // Other goods short of NT$ 1,000: no discount.
  assert.deepEqual(E.addonsFor(addons, [line('5', 1, '790.00'), line('6', 1, '900.00')], 1690n * 100n, [0n, 0n]).applied, []);
  // A line priced by 打折 / 特價, or already used by a combo, keeps that price.
  assert.deepEqual(E.addonsFor(addons, [line('5', 1, '700.00', { promotion: { promotionId: '1' } }), line('6', 1, '1000.00')], 1700n * 100n, [0n, 0n]).applied, []);
  assert.deepEqual(E.addonsFor(addons, lines, goods, [100n, 0n]).applied, []);
});

test('order gifts: an order takes the gift from its stock and a cancelled order gives it back once', async () => {
  const sql = [];
  let stock = 1;
  const c = { query: async (q, a) => {
    sql.push(q);
    if (q.startsWith('UPDATE promotions SET gift_stock=gift_stock-')) { if (stock >= a[2]) { stock -= a[0]; return [{ affectedRows: 1 }]; } return [{ affectedRows: 0 }]; }
    if (q.startsWith('INSERT INTO order_gifts')) return [{ affectedRows: 1 }];
    if (q.startsWith('SELECT CAST(promotion_id')) return [sql.filter((x) => x.startsWith('UPDATE order_gifts')).length ? [] : [{ promotion_id: '2', quantity: 1 }]];
    if (q.startsWith('UPDATE order_gifts')) return [{ affectedRows: 1 }];
    if (q.startsWith('UPDATE promotions SET gift_stock=gift_stock+')) { stock += a[0]; return [{ affectedRows: 1 }]; }
    throw Error('unexpected ' + q);
  } };
  const g = { promotionId: '2', giftName: '小樣', quantity: 1 };
  await G.record(c, '10', g);
  assert.equal(stock, 0);
  await assert.rejects(G.record(c, '11', g), { code: 'SKU_ORDER_TOTAL_MISMATCH', status: 409 });
  assert.deepEqual(await G.release(c, '10'), { released: true });
  assert.equal(stock, 1);
  assert.deepEqual(await G.release(c, '10'), { released: false });
  assert.equal(stock, 1);
  // Before 075: nothing to release.
  assert.deepEqual(await G.release({ query: async () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); } }, '10'), { released: false });
});

test('後台: 滿額贈 and 加價購 are checked before saving', () => {
  const base = { name: '週年慶', audience: 'all', startsAt: '2026-12-20T00:00:00+08:00', endsAt: '2026-12-31T23:59:00+08:00', enabled: true };
  const g = P.input({ ...base, kind: 'gift', minAmount: 2000, giftName: ' 精華 5ml ', giftQuantity: 1, giftStock: 100 });
  assert.equal(g.giftName, '精華 5ml');
  assert.equal(g.giftStock, 100);
  assert.throws(() => P.input({ ...base, kind: 'gift', minAmount: 2000, giftName: '' }), /請填寫贈品名稱/);
  assert.throws(() => P.input({ ...base, kind: 'gift', giftName: 'x' }), /滿額門檻/);
  const a = P.input({ ...base, kind: 'addon', addonSkuId: '5', addonPrice: 199 });
  assert.equal(a.minAmount, 0);
  assert.equal(a.addonLimit, 1);
  assert.throws(() => P.input({ ...base, kind: 'addon', addonPrice: 199 }), /請選擇加購的商品規格/);
  assert.throws(() => P.input({ ...base, kind: 'addon', addonSkuId: '5', addonPrice: 0 }), /加購價/);
});
