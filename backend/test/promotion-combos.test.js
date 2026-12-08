'use strict';
// 行銷活動 phase 5 — 優惠組合: 組合價 (bundle) and 搭配優惠 (mix_match).
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/promotion-rules');
const P = require('../services/commerce-policy');
const S = require('../services/promotions');
const Q = require('../services/sku-quote'), Cart = require('../services/sku-cart'), Orders = require('../services/sku-orders'), CS = require('../services/commerce-store');
const E = require('../services/promotion-engine');
const { fixture, policy, recipient } = require('./sku-orders-memory.cjs');

const line = (skuId, unit, quantity, extra = {}) => ({ skuId, familyId: 'f' + skuId, categoryId: 'c1', divisionId: 'd1', unitCents: BigInt(unit) * 100n, quantity, eligible: true, ...extra });
const bundle = (id, items, setPrice, extra = {}) => ({ id, name: '組合' + id, kind: 'bundle', membersOnly: false, items, setPriceCents: BigInt(setPrice) * 100n, targets: new Set(), scope: 'all', ...extra });
const mix = (id, minQuantity, reward, extra = {}) => ({ id, name: '搭配' + id, kind: 'mix_match', membersOnly: false, minQuantity, percentOffBps: null, discountCents: null, setPriceCents: null, scope: 'all', targets: new Set(), items: [], ...reward, ...extra });

test('組合價: full sets only, worth it only below the buyer\'s prices, spread by value in whole NT$', () => {
  const lines = [line('1', 1000, 1), line('2', 600, 1)];
  let r = R.comboDiscounts([bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }], 1300)], lines);
  assert.deepEqual(r.applied.map((a) => [a.promotionId, a.sets, a.discountCents]), [['1', 1, 30000n]]);
  assert.deepEqual(r.lineCents, [18800n, 11200n]); // 187.5 / 112.5: the tie goes to the first line
  // Two of each make two sets; three of one and one of the other make one set.
  r = R.comboDiscounts([bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }], 1300)], [line('1', 1000, 3), line('2', 600, 2)]);
  assert.equal(r.applied[0].sets, 2);
  assert.equal(r.applied[0].discountCents, 60000n);
  // Missing a part, or a set price above what the buyer pays: no combo.
  assert.equal(R.comboDiscounts([bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '3', quantity: 1 }], 1300)], lines).applied.length, 0);
  assert.equal(R.comboDiscounts([bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }], 1600)], lines).applied.length, 0);
});

test('搭配優惠: the most expensive items first, in sets; % off, NT$ off or a set price', () => {
  const lines = [line('1', 500, 2), line('2', 1000, 1), line('3', 800, 1)];
  // 任選 2 件 9 折: one set of 2 = 1000 + 800 → 180 off; the two 500s make the second set → 100 off.
  let r = R.comboDiscounts([mix('1', 2, { percentOffBps: 1000 })], lines);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [2, 28000n]);
  assert.deepEqual(r.lineCents, [10000n, 10000n, 8000n]);
  // 任選 3 件 NT$ 2,000: 1000 + 800 + 500 = 2300 → 300 off; the last 500 is left alone.
  r = R.comboDiscounts([mix('1', 3, { setPriceCents: 200000n })], lines);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [1, 30000n]);
  // 任選 2 件折 NT$ 150 per set.
  r = R.comboDiscounts([mix('1', 2, { discountCents: 15000n })], lines);
  assert.equal(r.applied[0].discountCents, 30000n);
  // Range: only products of the targets count.
  r = R.comboDiscounts([mix('1', 2, { percentOffBps: 1000 }, { scope: 'targets', targets: new Set(['family:f1']) })], lines);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [1, 10000n]);
});

test('優惠組合 never stack: 特價 items, units already in a 組合價, and 會員限定 combos for guests', () => {
  const lines = [line('1', 1000, 1), line('2', 600, 1), line('3', 700, 1, { eligible: false })];
  const deals = [mix('9', 2, { percentOffBps: 5000 }), bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }], 1300)];
  const r = R.comboDiscounts(deals, lines);
  assert.deepEqual(r.applied.map((a) => a.kind), ['bundle']); // the bundle went first and used both; item 3 is on 特價
  assert.equal(R.comboDiscounts([bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }], 1300, { membersOnly: true })], lines).applied.length, 0);
  assert.equal(R.comboDiscounts([bundle('1', [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }], 1300, { membersOnly: true })], lines, { isMember: true }).applied.length, 1);
});

test('pricing: combo discounts come off their lines, 滿額 is then spread over what is left', () => {
  const r = P.pricing(['1000.00', '600.00', '400.00'], '80.00', 0, 10000n, [18800n, 11200n, 0n]);
  assert.deepEqual([r.itemsSubtotal, r.comboDiscount, r.promotionDiscount, r.subtotal, r.total], ['2000.00', '300.00', '100.00', '1600.00', '1680.00']);
  assert.equal(r.itemPaidAmounts.reduce((n, x) => n + Number(x), 0), 1600);
  assert.deepEqual(r.itemPaidAmounts, ['764.00', '459.00', '377.00']);
  assert.equal(P.pricing(['100.00'], '0.00', 0, 0n, [0n]).comboDiscount, undefined); // unchanged shape without one
  assert.throws(() => P.pricing(['100.00'], '0.00', 0, 0n, [15000n]), { code: 'DISCOUNT_INVALID' }); // more than the line
  assert.throws(() => P.pricing(['100.00'], '0.00', 0, 0n, [150n]), { code: 'DISCOUNT_INVALID' }); // not whole NT$
});

test('admin input: 搭配優惠 needs 2-20 items and exactly one reward; 組合價 needs items and a price', () => {
  const base = { name: '組合', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-20T00:00:00+08:00', enabled: true };
  assert.throws(() => S.input({ ...base, kind: 'mix_match', scope: 'all', minQuantity: 1, percentOffBps: 1000 }), /件數/);
  assert.throws(() => S.input({ ...base, kind: 'mix_match', scope: 'all', minQuantity: 2 }), /擇一/);
  assert.throws(() => S.input({ ...base, kind: 'mix_match', scope: 'all', minQuantity: 2, percentOffBps: 1000, setPrice: 900 }), /擇一/);
  assert.throws(() => S.input({ ...base, kind: 'mix_match', scope: 'targets', targets: [], minQuantity: 2, setPrice: 900 }), /適用/);
  const m = S.input({ ...base, kind: 'mix_match', scope: 'targets', targets: [{ type: 'category', id: '3' }], minQuantity: 3, setPrice: 999 });
  assert.deepEqual([m.minQuantity, m.setPrice, m.percentOffBps, m.targets.length], [3, 999, null, 1]);
  assert.throws(() => S.input({ ...base, kind: 'bundle', setPrice: 900, items: [] }), /組合內容/);
  assert.throws(() => S.input({ ...base, kind: 'bundle', setPrice: 900, items: [{ skuId: '1', quantity: 1 }] }), /至少要有 2 件/);
  assert.throws(() => S.input({ ...base, kind: 'bundle', setPrice: 900, items: [{ skuId: '1', quantity: 1 }, { skuId: '1', quantity: 1 }] }), /只能出現一次/);
  const b = S.input({ ...base, kind: 'bundle', setPrice: 900, items: [{ skuId: '1', quantity: 2 }] });
  assert.deepEqual([b.scope, b.items], ['all', [{ skuId: '1', quantity: 2 }]]);
});

test('admin: a 組合價 must cost less than its options at their regular prices', async () => {
  const base = { name: '組合', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-20T00:00:00+08:00', enabled: true, kind: 'bundle' };
  const db = { query: async (q) => (q.includes('FROM products p') ? [[{ id: '1', price: '1000.00' }, { id: '2', price: '600.00' }]] : [[]]) };
  await assert.rejects(S.create(db, { ...base, setPrice: 1600, items: [{ skuId: '1', quantity: 1 }, { skuId: '2', quantity: 1 }] }), /原價合計（NT\$ 1600）/);
});

test('before 058 there are no combos (never an error), and the storefront list is empty', async () => {
  for (const code of ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']) {
    const old = { query: async () => { throw Object.assign(Error('old'), { code }); } };
    assert.deepEqual(await E.activeCombos(old), []);
    assert.deepEqual(await E.publicCombos(old), []);
  }
});

// ---------- quote and order (SQL double, release pricing) ----------
function metadata(sql) {
  if (sql.includes('FROM commerce_audit_trigger_metadata')) return [[{ TRIGGER_NAME: 'commerce_audit_no_update', ACTION_TIMING: 'BEFORE', EVENT_MANIPULATION: 'UPDATE', EVENT_OBJECT_TABLE: 'commerce_admin_audit', ACTION_ORIENTATION: 'ROW', ACTION_STATEMENT: "BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END" }, { TRIGGER_NAME: 'commerce_audit_no_delete', ACTION_TIMING: 'BEFORE', EVENT_MANIPULATION: 'DELETE', EVENT_OBJECT_TABLE: 'commerce_admin_audit', ACTION_ORIENTATION: 'ROW', ACTION_STATEMENT: "BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END" }]];
  if (sql.includes('SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS')) return [Object.entries(CS.CONTRACT).flatMap(([TABLE_NAME, names]) => names.map((COLUMN_NAME) => ({ TABLE_NAME, COLUMN_NAME })))];
  if (sql.includes('k.CHECK_CLAUSE')) return [[...CS.CHECKS.map((CONSTRAINT_NAME) => ({ CONSTRAINT_NAME, ENFORCED: 'YES', CHECK_CLAUSE: '1' })), { CONSTRAINT_NAME: 'chk_points_lot_values', ENFORCED: 'YES', CHECK_CLAUSE: 'expires_at IS NOT NULL' }]];
  return null;
}
async function releaseEnv(work) { const old = process.env.COMMERCE_RELEASE_ENABLED; process.env.COMMERCE_RELEASE_ENABLED = 'true'; try { return await work(); } finally { if (old === undefined) delete process.env.COMMERCE_RELEASE_ENABLED; else process.env.COMMERCE_RELEASE_ENABLED = old; } }

test('組合價 in the quote and the order: lines keep their options and stock, paid amounts carry the discount', async () => releaseEnv(async () => {
  const f = fixture(), [a, b] = f.state.products; f.state.commerceTerms = [];
  a.price = '1200.00'; a.member_price = '1080.00'; b.price = '4800.00'; b.member_price = '4320.00';
  const at = (d) => new Date(Date.now() + d * 86400e3).toISOString().replace('T', ' ').replace('Z', '');
  // Member prices 1080 + 4320 = 5400; the set is 5000.
  f.state.promotions.push({ id: '7', name: '精華組合', kind: 'bundle', is_enabled: 1, starts_at: at(-1), ends_at: at(5), audience: 'all', set_price: 5000, items: [{ sku_id: a.id, quantity: 1 }, { sku_id: b.id, quantity: 1 }] });
  const wrapped = { query: async (sql, args) => metadata(sql) || f.query(sql, args) }, p = { ...P.configureShipping({ ...policy, shippingFee: '80.00' }), discountBps: 0 };
  const cart = await Cart.get(f, '1000', policy);
  await Cart.mutate(f, '1000', [{ skuId: String(a.id), quantity: 1 }, { skuId: String(b.id), quantity: 1 }], cart.revision, 'combo-cart-000000001', policy);
  const codec = Q.codec(Buffer.alloc(32, 9)), quote = (await Q.quote(wrapped, '1000', { recipient }, { codec, policy: p })).result;
  assert.deepEqual(quote.combos, [{ promotionId: '7', name: '精華組合', kind: 'bundle', sets: 1, discount: '400.00' }]);
  assert.deepEqual([quote.pricing.comboDiscount, quote.subtotal, quote.total], ['400.00', '5000.00', '5080.00']);
  assert.deepEqual(quote.comboLines, ['80.00', '320.00']);
  const body = { items: [{ skuId: String(a.id), quantity: 1 }, { skuId: String(b.id), quantity: 1 }], quoteToken: quote.quoteToken, recipient, paymentMethod: 'bank_transfer', receiverEmail: 'synthetic@example.invalid' };
  const c = await f.pool.getConnection(), original = c.query.bind(c);
  c.query = async (sql, args) => { const m = metadata(sql); if (m) return m; if (sql.startsWith('INSERT INTO commerce_order_terms')) { f.state.commerceTerms.push(args); return [{ affectedRows: 1 }]; } return original(sql, args); };
  try {
    await c.beginTransaction();
    const result = await Orders.create(c, '1000', body, { key: 'combo-order-00000001', codec, policy: p, isolationLevel: 'READ COMMITTED' });
    await c.commit();
    assert.equal(result.total, '5080.00');
    assert.deepEqual(f.state.items.map((i) => i.goods_paid_snapshot), ['1000.00', '4000.00']);
    assert.deepEqual(f.state.items.map((i) => i.price), ['1080.00', '4320.00']); // unit prices are unchanged
    const snap = (i) => (typeof i.product_snapshot === 'string' ? JSON.parse(i.product_snapshot) : i.product_snapshot);
    assert.equal(snap(f.state.items[0]).orderCombos[0].name, '精華組合');
    assert.equal(snap(f.state.items[1]).comboDiscount, '320.00');
    assert.deepEqual([a.stock, b.stock], [7, 2]); // each option's own stock went down
  } finally { c.release(); }
}));

test('a combo that ends between quote and order makes the buyer confirm again', async () => releaseEnv(async () => {
  const f = fixture(), [a, b] = f.state.products; f.state.commerceTerms = [];
  a.price = '1200.00'; a.member_price = '1080.00'; b.price = '4800.00'; b.member_price = '4320.00';
  const at = (d) => new Date(Date.now() + d * 86400e3).toISOString().replace('T', ' ').replace('Z', '');
  const promo = { id: '7', name: '精華組合', kind: 'bundle', is_enabled: 1, starts_at: at(-1), ends_at: at(5), audience: 'all', set_price: 5000, items: [{ sku_id: a.id, quantity: 1 }, { sku_id: b.id, quantity: 1 }] };
  f.state.promotions.push(promo);
  const wrapped = { query: async (sql, args) => metadata(sql) || f.query(sql, args) }, p = { ...P.configureShipping({ ...policy, shippingFee: '80.00' }), discountBps: 0 };
  const cart = await Cart.get(f, '1000', policy);
  await Cart.mutate(f, '1000', [{ skuId: String(a.id), quantity: 1 }, { skuId: String(b.id), quantity: 1 }], cart.revision, 'combo-cart-000000002', policy);
  const codec = Q.codec(Buffer.alloc(32, 9)), quote = (await Q.quote(wrapped, '1000', { recipient }, { codec, policy: p })).result;
  promo.is_enabled = 0;
  const body = { items: [{ skuId: String(a.id), quantity: 1 }, { skuId: String(b.id), quantity: 1 }], quoteToken: quote.quoteToken, recipient, paymentMethod: 'bank_transfer', receiverEmail: 'synthetic@example.invalid' };
  const c = await f.pool.getConnection(), original = c.query.bind(c);
  c.query = async (sql, args) => metadata(sql) || original(sql, args);
  try {
    await c.beginTransaction();
    await assert.rejects(Orders.create(c, '1000', body, { key: 'combo-order-00000002', codec, policy: p, isolationLevel: 'READ COMMITTED' }), { code: 'SKU_PRICE_OR_POLICY_CHANGED' });
    assert.equal(f.state.orders.length, 0);
  } finally { c.release(); }
}));

test('059: 搭配優惠 by 商品標籤 covers the tagged products only; 打折 takes tags too, 特價 does not', async () => {
  const deal = mix('1', 2, { setPriceCents: 150000n }, { scope: 'targets', targets: new Set(['tag:5']) });
  const lines = [line('1', 1000, 1, { tagIds: ['5'] }), line('2', 900, 1, { tagIds: ['3', '5'] }), line('3', 2000, 1, { tagIds: ['3'] })];
  const r = R.comboDiscounts([deal], lines);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [1, 40000n]); // 1000 + 900 → 1500; the untagged 2000 stays
  assert.equal(r.lineCents[2], 0n);
  assert.equal(R.comboDiscounts([deal], [line('1', 1000, 2)]).applied.length, 0); // lines without tags
  const base = { name: '標籤任選', kind: 'percent_off', audience: 'all', percentOffBps: 1000, startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-31T00:00:00.000Z', enabled: true,
    scope: 'targets', targets: [{ type: 'tag', id: '5' }] };
  assert.doesNotThrow(() => S.input(base));
  assert.throws(() => S.input({ ...base, kind: 'threshold' }), /./);
  assert.doesNotThrow(() => S.input({ ...base, kind: 'mix_match', percentOffBps: null, minQuantity: 2, setPrice: 1500 }));
  // 打折 by tag: the catalog price follows every tag the product carries
  const off = { id: '9', name: '標籤 9 折', kind: 'percent_off', scope: 'targets', membersOnly: false, percentOffBps: 1000, badgeText: '', endsAt: base.endsAt, targets: new Set(['tag:5']), prices: new Map() };
  const sku = { skuId: '1', familyId: '1', categoryId: '1', divisionId: '1', regularCents: 100000n };
  assert.equal(E.bestOffers([off], { ...sku, tagIds: ['3', '5'] }).all.price, '900.00');
  assert.equal(E.bestOffers([off], { ...sku, tagIds: ['3'] }).all, null);
  assert.equal(E.bestOffers([off], sku).all, null);
});
