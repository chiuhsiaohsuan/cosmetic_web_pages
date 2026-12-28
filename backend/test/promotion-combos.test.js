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

// ---------- 分區搭配 (065) ----------
const zone = (quantity, ...targets) => ({ quantity, targets: new Set(targets) });

test('065 分區搭配: a set needs each 區\'s quantity; the most expensive items first', () => {
  // A 區 = 分類 c1 (精華), B 區 = 分類 c2 (乳霜): A 1 件 + B 1 件 NT$ 1,500.
  const deal = mix('1', 2, { setPriceCents: 150000n }, { scope: 'targets', targets: new Set(['category:c1', 'category:c2']), zones: [zone(1, 'category:c1'), zone(1, 'category:c2')] });
  const lines = [line('1', 1200, 2, { categoryId: 'c1' }), line('2', 800, 1, { categoryId: 'c2' }), line('3', 900, 1, { categoryId: 'c1' })];
  let r = R.comboDiscounts([deal], lines);
  // Only one B item: one set = the 1200 精華 + the 800 乳霜 = 2000 → 500 off. Two 精華 alone never make a set.
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [1, 50000n]);
  assert.deepEqual(r.lineCents, [30000n, 20000n, 0n]);
  assert.equal(R.comboDiscounts([deal], [line('1', 1200, 3, { categoryId: 'c1' })]).applied.length, 0);
  // A plain 搭配優惠 over the same range would take any 2 items: here 1200 + 1200.
  r = R.comboDiscounts([{ ...deal, zones: [] }], lines);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [2, 110000n]); // (1200 + 1200) + (900 + 800) = 4100 − 2 × 1500
  // Quantities per 區: A 2 件 + B 1 件 9 折 → 1200 + 1200 + 800 (900 stays).
  r = R.comboDiscounts([{ ...deal, setPriceCents: null, percentOffBps: 1000, minQuantity: 3, zones: [zone(2, 'category:c1'), zone(1, 'category:c2')] }], lines);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [1, 32000n]);
  assert.equal(r.lineCents[2], 0n);
});

test('065 分區搭配: a product in two 區 fills whichever makes the most sets, and the most valuable sets', () => {
  // A 區 = tag 5, B 區 = tag 6. Item 1 has both tags, item 2 only tag 5, item 3 only tag 6.
  const deal = mix('1', 2, { discountCents: 10000n }, { scope: 'targets', targets: new Set(['tag:5', 'tag:6']), zones: [zone(1, 'tag:5'), zone(1, 'tag:6')] });
  const both = line('1', 2000, 1, { tagIds: ['5', '6'] }), onlyA = line('2', 1500, 1, { tagIds: ['5'] }), onlyB = line('3', 500, 1, { tagIds: ['6'] });
  // Taken first (most expensive), item 1 must go to B so item 2 can fill A: one set without item 3 being needed.
  let r = R.comboDiscounts([deal], [both, onlyA]);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents], [1, 10000n]);
  assert.deepEqual(r.lineCents, [5700n, 4300n]); // NT$ 100 spread 2000 : 1500
  // Two A-only items and the both-tag item: one set (B can only be filled by item 1).
  r = R.comboDiscounts([deal], [both, { ...onlyA, quantity: 2 }]);
  assert.equal(r.applied[0].sets, 1);
  // All three: two sets would need 2 A + 2 B, only 3 items → one set, of the two most expensive that fit (2000 + 1500).
  r = R.comboDiscounts([{ ...deal, discountCents: null, percentOffBps: 1000 }], [both, onlyA, onlyB]);
  assert.deepEqual([r.applied[0].sets, r.applied[0].discountCents, r.lineCents[2]], [1, 35000n, 0n]);
  // Three 區 (A 1 + B 1 + C 1) with an item in every 區: Hall's bound.
  const three = mix('2', 3, { discountCents: 30000n }, { scope: 'targets', targets: new Set(['tag:5', 'tag:6', 'tag:7']), zones: [zone(1, 'tag:5'), zone(1, 'tag:6'), zone(1, 'tag:7')] });
  const all = line('9', 1000, 3, { tagIds: ['5', '6', '7'] });
  assert.equal(R.comboDiscounts([three], [all]).applied[0].sets, 1);
  assert.equal(R.comboDiscounts([three], [{ ...all, quantity: 7 }]).applied[0].sets, 2);
});

test('065 zoneSets: sets by Hall\'s condition, units chosen keep every set completable', () => {
  const u = (mask, cents) => ({ mask, cents: BigInt(cents) });
  // A needs 2, B needs 1. Units: three A-or-B (mask 3) and one B-only. → 1 set (4 units would allow ⌊4/3⌋ = 1).
  let r = R.zoneSets([u(3, 900), u(3, 800), u(3, 700), u(2, 600)], [2, 1]);
  assert.equal(r.sets, 1);
  assert.deepEqual(r.chosen.map((x) => Number(x.cents)), [900, 800, 700]); // the three most expensive can fill A, A, B
  // Two B-only units first: only one of them can be used (B needs 1), then A is filled by the A-or-B units.
  r = R.zoneSets([u(2, 990), u(2, 980), u(3, 500), u(3, 400)], [2, 1]);
  assert.deepEqual([r.sets, r.chosen.map((x) => Number(x.cents))], [1, [990, 500, 400]]);
  assert.deepEqual(R.zoneSets([u(1, 100), u(1, 100)], [1, 1]), { sets: 0, chosen: [] });
});

test('065 admin input: 2-3 區, each with a quantity and a range; the 區 together make the range and the count', () => {
  const base = { name: '分區', kind: 'mix_match', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-20T00:00:00+08:00', enabled: true, scope: 'all', setPrice: 1500 };
  const a = { quantity: 1, targets: [{ type: 'category', id: '3' }] }, b = { quantity: 2, targets: [{ type: 'tag', id: '5' }, { type: 'category', id: '3' }] };
  const p = S.input({ ...base, zones: [a, b] });
  assert.deepEqual([p.scope, p.minQuantity, p.targets, p.zones.map((z) => z.quantity)], ['targets', 3, [{ type: 'category', id: '3' }, { type: 'tag', id: '5' }], [1, 2]]);
  assert.throws(() => S.input({ ...base, zones: [a] }), /2～3 區/);
  assert.throws(() => S.input({ ...base, zones: [a, a, a, a] }), /2～3 區/);
  assert.throws(() => S.input({ ...base, zones: [a, { quantity: 1, targets: [] }] }), /B 區的適用範圍/);
  assert.throws(() => S.input({ ...base, zones: [a, { quantity: 0, targets: a.targets }] }), /B 區件數/);
  assert.throws(() => S.input({ ...base, zones: [{ ...a, quantity: 15 }, { ...a, quantity: 6 }] }), /合計不能超過 20 件/);
  assert.throws(() => S.input({ ...base, kind: 'percent_off', percentOffBps: 1000, setPrice: undefined, zones: [a, b] }), /只有搭配優惠/);
  assert.throws(() => S.input({ ...base, zones: [a, b], setPrice: undefined }), /擇一/);
  assert.deepEqual(S.input({ ...base, minQuantity: 2, zones: [] }).zones, []); // empty = not zoned
});

test('065 before the tables exist: 搭配優惠 run on their whole range, a zoned save says the database is old', async () => {
  S._reset();
  const rows = [{ id: '4', name: '分區', kind: 'mix_match', scope: 'targets', audience: 'all', min_quantity: 2, percent_off_bps: null, discount_amount: null, set_price: 1500, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' }];
  const old = { query: async (q) => {
    if (q.includes('promotion_zone')) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
    if (q.includes('FROM promotions')) return [rows];
    if (q.includes('FROM promotion_targets')) return [[{ promotion_id: '4', target_type: 'category', target_id: '3' }]];
    return [[]];
  } };
  const deals = await E.activeCombos(old);
  assert.deepEqual([deals.length, deals[0].zones], [1, []]);
  const body = { name: '分區', kind: 'mix_match', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-20T00:00:00+08:00', enabled: true, setPrice: 1500,
    zones: [{ quantity: 1, targets: [{ type: 'category', id: '3' }] }, { quantity: 1, targets: [{ type: 'category', id: '4' }] }] };
  const db = { query: async (q) => {
    if (q.includes('promotion_zones')) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
    if (q.includes('FROM product_categories')) return [[{ id: '3' }, { id: '4' }]];
    if (q.includes('INSERT INTO promotions(')) return [{ insertId: 4 }];
    return [[]];
  } };
  await assert.rejects(S.create(db, body), { code: 'PROMOTION_SCHEMA_MISSING', status: 503 });
  S._reset();
});

test('065 storefront: a zoned 搭配優惠 lists each 區 with its quantity, range names and products', async () => {
  S._reset();
  const db = { query: async (q) => {
    if (q.includes('FROM promotions')) return [[{ id: '4', name: '精華配乳霜', kind: 'mix_match', scope: 'targets', audience: 'all', min_quantity: 2, percent_off_bps: null, discount_amount: null, set_price: 1500, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' }]];
    if (q.includes('FROM promotion_targets')) return [[{ promotion_id: '4', target_type: 'category', target_id: '3' }, { promotion_id: '4', target_type: 'category', target_id: '4' }]];
    if (q.includes('FROM promotion_zones')) return [[{ promotion_id: '4', zone: 1, quantity: 1 }, { promotion_id: '4', zone: 2, quantity: 1 }]];
    if (q.includes('FROM promotion_zone_targets')) return [[{ promotion_id: '4', zone: 1, target_type: 'category', target_id: '3' }, { promotion_id: '4', zone: 2, target_type: 'category', target_id: '4' }]];
    if (q.includes('FROM product_categories')) return [[{ id: '3', name: '精華' }, { id: '4', name: '乳霜' }]];
    return [[]];
  } };
  const calls = [];
  const spy = { query: async (q, args) => { calls.push(args); if (q.includes('FROM product_families WHERE status')) { const cats = args[1].slice(1); return [cats.map((c) => ({ id: 'f' + c }))]; } return db.query(q, args); } };
  const [c] = await E.publicCombos(spy);
  assert.deepEqual(c.zones.map((z) => [z.quantity, z.targets.map((t) => t.name), z.familyIds]), [[1, ['精華'], ['f3']], [1, ['乳霜'], ['f4']]]);
  assert.deepEqual(c.familyIds, ['f3', 'f4']);
});

test('065 後台 range check: products on sale per 區, those on 打折 / 特價, and products in two 區', async () => {
  const skus = [
    { family_id: '1', name: '玫瑰精華', category_id: '3', division_id: '2', sku_id: '1', price: '1000.00' },
    { family_id: '2', name: '保濕乳霜', category_id: '4', division_id: '2', sku_id: '2', price: '1500.00' },
    { family_id: '3', name: '雙效精華霜', category_id: '4', division_id: '2', sku_id: '3', price: '2000.00' },
  ];
  const db = { query: async (q) => {
    if (q.includes('FROM products p JOIN product_families f')) return [skus];
    if (q.includes('FROM product_tag_items')) return [[{ family_id: '3', tag_id: '9' }]];
    if (q.includes('FROM promotions') && q.includes("kind IN ('percent_off','sale_price')")) return [[
      { id: '6', name: '乳霜 85 折', kind: 'percent_off', scope: 'targets', audience: 'all', percent_off_bps: 1500, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' },
      { id: '5', name: '會員 9 折', kind: 'percent_off', scope: 'all', audience: 'members', percent_off_bps: 1000, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' }]];
    if (q.includes('FROM promotion_targets')) return [[{ promotion_id: '6', target_type: 'family', target_id: '2' }]];
    if (q.includes('FROM promotion_sku_prices')) return [[]];
    if (q.includes('FROM product_categories')) return [[{ id: '3' }, { id: '4' }]];
    if (q.includes('FROM product_tags')) return [[{ id: '9' }]];
    return [[]];
  } };
  const body = { kind: 'mix_match', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-20T00:00:00+08:00', setPrice: 2500,
    zones: [{ quantity: 1, targets: [{ type: 'category', id: '3' }, { type: 'tag', id: '9' }] }, { quantity: 1, targets: [{ type: 'category', id: '4' }] }] };
  const r = await S.preview(db, body);
  assert.deepEqual(r.coverage, {
    zones: [
      { count: 2, names: ['玫瑰精華', '雙效精華霜'], discounted: 0, membersDiscounted: 2 },
      { count: 2, names: ['保濕乳霜', '雙效精華霜'], discounted: 1, membersDiscounted: 2 },
    ],
    overlap: ['雙效精華霜'],
  });
  // One range (not zoned): the whole site.
  const all = await S.preview(db, { ...body, zones: undefined, scope: 'all', minQuantity: 2 });
  assert.deepEqual([all.coverage.zones.length, all.coverage.zones[0].count, all.coverage.overlap], [1, 3, []]);
});

test('storefront 優惠組合 cache: read once per 30 秒 and per product, cleared when 後台 saves; checkout reads afresh', async () => {
  E.clearComboCache();
  let reads = 0;
  const db = { query: async (q) => {
    if (q.includes('FROM promotions')) { reads += 1; return [[{ id: '9', name: '任選', kind: 'mix_match', scope: 'all', audience: 'all', min_quantity: 2, percent_off_bps: 1000, discount_amount: null, set_price: null, badge_text: '', ends_at: '2099-12-31T00:00:00.000000Z' }]]; }
    if (q.includes('WHERE id=?')) return [[{ id: '5', category_id: '1', division_id: '1' }]];
    return [[]];
  } };
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    const [a, b] = await Promise.all([E.cachedPublicCombos(db), E.cachedPublicCombos(db)]);
    assert.equal(reads, 1, 'two requests at once share one read');
    assert.deepEqual(a, b);
    await E.cachedPublicCombos(db, { familyId: '5' });
    assert.equal(reads, 2, 'each product page has its own entry');
    clock += E.COMBO_TTL_MS - 1;
    await E.cachedPublicCombos(db);
    assert.equal(reads, 2);
    clock += 2;
    await E.cachedPublicCombos(db);
    assert.equal(reads, 3, 'read again after the TTL');
    E.clearComboCache();
    await E.cachedPublicCombos(db);
    assert.equal(reads, 4, 'read again after a save');
    await E.combosFor(db, [], { isMember: false });
    assert.equal(reads, 5, 'checkout is never cached');
  } finally { Date.now = realNow; E.clearComboCache(); }
});

test('storefront 優惠組合 cache: an entry ends with the earliest combo it lists, and a failed read is not kept', async () => {
  E.clearComboCache();
  const realNow = Date.now;
  let clock = Date.parse('2026-12-31T00:00:00Z') - 5_000, reads = 0, broken = true;
  Date.now = () => clock;
  const db = { query: async (q) => {
    if (q.includes('FROM promotions')) {
      reads += 1;
      if (broken) throw Object.assign(Error('down'), { code: 'ECONNREFUSED' });
      return [[{ id: '9', name: '任選', kind: 'mix_match', scope: 'all', audience: 'all', min_quantity: 2, percent_off_bps: 1000, discount_amount: null, set_price: null, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' }]];
    }
    return [[]];
  } };
  try {
    await assert.rejects(E.cachedPublicCombos(db, { now: new Date(clock) }));
    broken = false;
    await E.cachedPublicCombos(db);
    assert.equal(reads, 2, 'the failure was not cached');
    clock += 5_001; // the combo has ended: well inside the 30 秒 TTL, the list is read again
    await E.cachedPublicCombos(db);
    assert.equal(reads, 3);
  } finally { Date.now = realNow; E.clearComboCache(); }
});

test('後台 saves clear the storefront 優惠組合 cache', async () => {
  S._reset();
  E.clearComboCache();
  let reads = 0;
  const db = { query: async (q) => {
    if (q.includes("kind IN ('mix_match','bundle')")) { reads += 1; return [[]]; }
    if (q.startsWith('UPDATE promotions SET is_enabled')) return [{ affectedRows: 1 }];
    if (q.includes('information_schema')) return [[]];
    return [[]];
  } };
  await E.cachedPublicCombos(db);
  await E.cachedPublicCombos(db);
  assert.equal(reads, 1);
  await S.setEnabled(db, '9', { enabled: false, expectedVersion: '3' }).catch(() => {}); // get() finds no row afterwards: only the clearing matters here
  await E.cachedPublicCombos(db);
  assert.equal(reads, 2);
  E.clearComboCache();
});

test('活動專區: running 滿額優惠 and 點數贈點 for the storefront; 點數贈點 are members only; none before 054', async () => {
  let sql = '';
  const db = { query: async (q, args) => { if (q.includes("'percent_off','sale_price'")) return [[]]; sql = q; assert.equal(args.length, 2); return [[
    { id: '3', name: '滿千免運', kind: 'threshold', audience: 'all', min_amount: '1000.00', discount_amount: null, free_shipping: 1, bonus_points: null, points_multiplier: null, side_title: '', side_text: '滿千免運費', ends_at: '2026-12-20T00:00:00.000000Z' },
    { id: '4', name: '雙倍點數', kind: 'bonus_points', audience: 'all', min_amount: '0.00', discount_amount: null, free_shipping: 0, bonus_points: null, points_multiplier: 2, side_title: null, side_text: null, ends_at: '2026-12-31T00:00:00.000000Z' },
  ]]; } };
  const items = await E.publicEvents(db, new Date('2026-12-11T00:00:00Z'));
  assert.match(sql, /kind IN \('threshold','bonus_points'\)/);
  assert.match(sql, /is_enabled=1/);
  assert.deepEqual(items, [
    { id: '3', name: '滿千免運', kind: 'threshold', membersOnly: false, tier: null, sideTitle: '', sideText: '滿千免運費', endsAt: '2026-12-20T00:00:00.000Z', threshold: { minAmount: 1000, discountAmount: 0, freeShipping: true } },
    { id: '4', name: '雙倍點數', kind: 'bonus_points', membersOnly: true, tier: null, sideTitle: '', sideText: '', endsAt: '2026-12-31T00:00:00.000Z', bonus: { minAmount: 0, bonusPoints: null, pointsMultiplier: 2 } },
  ]);
  const old = { query: async () => { throw Object.assign(Error('old'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await E.publicEvents(old), []);
});

test('GET /promotions/events lists them, and a database error shows nothing instead of failing the page', async () => {
  const express = require('express');
  const { createPromotionPublicRouter } = require('../routes/promotions');
  const run = async (pool) => {
    E.clearComboCache(); // each run its own database
    const app = express(); app.use('/promotions', createPromotionPublicRouter({ pool }));
    const server = app.listen(0); await new Promise((r) => server.once('listening', r));
    try {
      const r = await fetch(`http://127.0.0.1:${server.address().port}/promotions/events`);
      return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() };
    } finally { server.close(); }
  };
  const ok = await run({ query: async (q) => q.includes("'percent_off','sale_price'") ? [[]] : [[{ id: '3', name: '滿千', kind: 'threshold', audience: 'members', min_amount: 1000, discount_amount: 100, free_shipping: 0, ends_at: '2026-12-20T00:00:00.000000Z' }]] });
  assert.equal(ok.status, 200);
  assert.equal(ok.cache, 'public, max-age=60');
  assert.deepEqual(ok.body.items.map((x) => [x.id, x.membersOnly, x.threshold.discountAmount]), [['3', true, 100]]);
  const realError = console.error; console.error = () => {};
  try {
    const down = await run({ query: async () => { throw Object.assign(Error('down'), { code: 'ECONNREFUSED' }); } });
    assert.deepEqual([down.status, down.cache, down.body], [200, 'no-store', { items: [] }]);
  } finally { console.error = realError; }
});

test('活動專區: 打折 with its range by name; 特價 with the products on sale below their price, left out when none is', async () => {
  const db = { query: async (q, args) => {
    if (q.includes("'percent_off','sale_price'")) return [[
      { id: '1', name: '會員 9 折', kind: 'percent_off', scope: 'all', audience: 'members', percent_off_bps: 1000, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' },
      { id: '2', name: '精華 85 折', kind: 'percent_off', scope: 'targets', audience: 'all', percent_off_bps: 1500, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' },
      { id: '5', name: '年終特價', kind: 'sale_price', scope: 'all', audience: 'all', percent_off_bps: null, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' },
      { id: '6', name: '沒上架的特價', kind: 'sale_price', scope: 'all', audience: 'all', percent_off_bps: null, badge_text: '', ends_at: '2026-12-31T00:00:00.000000Z' },
    ]];
    if (q.includes('FROM promotion_targets')) return [[{ promotion_id: '2', target_type: 'category', target_id: '3' }, { promotion_id: '2', target_type: 'tag', target_id: '9' }]];
    if (q.includes('FROM promotion_sku_prices')) return [[
      { promotion_id: '5', sku_id: '70', price: 800 }, { promotion_id: '5', sku_id: '71', price: 900 }, { promotion_id: '5', sku_id: '80', price: 1200 }, { promotion_id: '5', sku_id: '90', price: 500 },
      { promotion_id: '6', sku_id: '99', price: 100 }]];
    if (q.includes('FROM product_categories')) return [[{ id: '3', name: '精華液' }]];
    if (q.includes('FROM product_tags')) return [[]]; // tag switched off: not named
    if (q.includes('FROM products p')) {
      assert.match(q, /f.product_kind='fixed_physical'/);
      // 70/71 one product (two options), 80 priced below the sale price already, 90 another product; 99 not on sale
      return [[{ sku_id: '70', family_id: '7', name: '玫瑰精華', price: '1000.00' }, { sku_id: '71', family_id: '7', name: '玫瑰精華', price: '1100.00' },
        { sku_id: '80', family_id: '8', name: '乳霜', price: '1000.00' }, { sku_id: '90', family_id: '9', name: '化妝水', price: '600.00' }]];
    }
    if (q.includes("'threshold','bonus_points'")) return [[]];
    throw Error('unexpected ' + q + args);
  } };
  const items = await E.publicEvents(db, new Date('2026-12-11T00:00:00Z'));
  assert.deepEqual(items.map((x) => [x.id, x.kind, x.membersOnly, x.percent || x.sale]), [
    ['1', 'percent_off', true, { percentOffBps: 1000, scope: 'all', targets: [] }],
    ['2', 'percent_off', false, { percentOffBps: 1500, scope: 'targets', targets: [{ type: 'category', id: '3', name: '精華液' }] }],
    ['5', 'sale_price', false, { count: 2, families: [{ id: '7', name: '玫瑰精華' }, { id: '9', name: '化妝水' }] }],
  ]);
});

test('活動專區 list is cached like 優惠組合: one read per 30 秒, cleared by a 後台 save', async () => {
  E.clearComboCache();
  let reads = 0;
  const db = { query: async (q) => {
    if (q.includes("'threshold','bonus_points'")) { reads += 1; return [[{ id: '3', name: '滿千', kind: 'threshold', audience: 'all', min_amount: 1000, discount_amount: 0, free_shipping: 1, ends_at: '2099-12-31T00:00:00.000000Z' }]]; }
    return [[]];
  } };
  await Promise.all([E.cachedPublicEvents(db), E.cachedPublicEvents(db)]);
  await E.cachedPublicEvents(db);
  assert.equal(reads, 1);
  await E.cachedPublicCombos(db); // a separate entry
  E.clearComboCache();
  const items = await E.cachedPublicEvents(db);
  assert.equal(reads, 2);
  assert.equal(items[0].name, '滿千');
  E.clearComboCache();
});

test('後台 list hints: live promotions the storefront cannot show today, because their products are not on sale', async () => {
  S._reset();
  const future = '2099-01-01 00:00:00.000', past = '2026-01-01 00:00:00.000';
  const row = (id, kind, extra = {}) => ({ id, name: 'p' + id, kind, scope: 'targets', audience: 'all', percent_off_bps: kind === 'percent_off' ? 1000 : null, min_amount: null, discount_amount: null,
    free_shipping: 0, bonus_points: null, points_multiplier: null, min_quantity: kind === 'mix_match' ? 2 : null, set_price: kind === 'bundle' || kind === 'mix_match' ? 1000 : null,
    badge_text: null, banner_text: null, side_title: null, side_text: null, starts_at: past, ends_at: future, is_enabled: 1, version: '1', updated_at: past, ...extra });
  const db = { query: async (q) => {
    if (q.includes('information_schema') || q.includes('LIMIT 0')) return [[]];
    if (q.includes('FROM promotions')) return [[
      row('1', 'sale_price'), row('2', 'sale_price'), row('3', 'bundle'), row('4', 'bundle'), row('5', 'percent_off'), row('6', 'percent_off'),
      row('7', 'mix_match'), row('8', 'sale_price', { is_enabled: 0 }), row('9', 'percent_off', { scope: 'all' }), row('10', 'mix_match'),
    ]];
    if (q.includes('FROM promotion_targets')) return [[
      { promotion_id: '5', target_type: 'category', target_id: '3' }, { promotion_id: '6', target_type: 'tag', target_id: '8' },
      { promotion_id: '7', target_type: 'category', target_id: '4' }, { promotion_id: '10', target_type: 'category', target_id: '3' }]];
    if (q.includes('FROM promotion_sku_prices')) return [[
      { promotion_id: '1', sku_id: 70, price: '900.00' }, { promotion_id: '2', sku_id: 70, price: '1200.00' }, { promotion_id: '2', sku_id: 99, price: '100.00' }, { promotion_id: '8', sku_id: 99, price: '1.00' }]];
    if (q.includes('FROM promotion_bundle_items')) return [[
      { promotion_id: '3', sku_id: 70, quantity: 1, family_name: '精華', price: '1000.00' }, { promotion_id: '3', sku_id: 71, quantity: 1, family_name: '乳霜', price: '800.00' },
      { promotion_id: '4', sku_id: 70, quantity: 1, family_name: '精華', price: '1000.00' }, { promotion_id: '4', sku_id: 99, quantity: 1, family_name: '草稿', price: '800.00' }]];
    if (q.includes('FROM promotion_zones')) return [[]];
    if (q.includes('FROM products p')) return [[{ sku_id: '70', family_id: '7', category_id: '3', division_id: '1', price: '1000.00' }, { sku_id: '71', family_id: '8', category_id: '3', division_id: '1', price: '800.00' }]];
    if (q.includes('FROM product_tag_items')) return [[]];
    return [[]];
  } };
  const list = await S.list(db);
  assert.deepEqual(Object.fromEntries(list.map((p) => [p.id, p.notShown])), {
    1: null, // 900 < 1000 on sale
    2: '特價的規格目前都沒有上架，前台不會顯示。', // 1200 is not below 1000; 99 is not on sale
    3: null, 4: '組合中有商品未上架，前台不會顯示這個組合。',
    5: null, 6: '適用範圍內目前沒有上架商品。',
    7: '適用範圍內目前沒有上架商品，顧客無法湊成一組。',
    8: null, // switched off: no hint
    9: null, // 全館
    10: null,
  });
});
