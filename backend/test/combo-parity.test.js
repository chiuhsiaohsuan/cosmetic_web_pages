'use strict';
// 搭配優惠 / 分區搭配: checkout (promotion-rules) and the share pages must agree with the storefront on the same cases.
// The cases live in src/testing/combo-parity.json; src/app/shared/combo-parity.spec.ts runs them on the storefront side.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const R = require('../services/promotion-rules');
const Share = require('../routes/share');

const cases = require(path.join(__dirname, '..', '..', 'src', 'testing', 'combo-parity.json'));

test('parity: 分區湊組 (zoneSets) picks the same sets and items as the storefront', () => {
  for (const c of cases.zoneSets) {
    const r = R.zoneSets(c.masks.map((mask, i) => ({ mask, i })), c.quantities);
    assert.deepEqual([r.sets, r.chosen.map((u) => u.i)], [c.sets, c.chosen], c.name);
  }
});

test('parity: checkout gives the discount the storefront estimates', () => {
  for (const c of cases.mix) {
    const k = c.combo, rw = k.reward;
    const toSet = (ids) => new Set((ids || []).map((id) => `family:${id}`));
    const deal = {
      id: '1', name: c.name, kind: 'mix_match', membersOnly: false, minQuantity: k.minQuantity, scope: k.scope, targets: toSet(k.familyIds), items: [],
      percentOffBps: rw.type === 'percent' ? rw.percentOffBps : null,
      discountCents: rw.type === 'amount' ? R.cents(rw.amount) : null,
      setPriceCents: rw.type === 'set_price' ? R.cents(rw.setPrice) : null,
      zones: (k.zones || []).map((z) => ({ quantity: z.quantity, targets: toSet(z.familyIds) })),
    };
    const lines = c.units.map(([price, familyId], i) => ({ skuId: String(i + 1), familyId, categoryId: null, divisionId: null, unitCents: BigInt(price) * 100n, quantity: 1, eligible: true }));
    const r = R.comboDiscounts([deal], lines);
    const applied = r.applied[0];
    // A combo worth nothing is not applied at checkout; the storefront shows a saving of 0.
    assert.deepEqual(applied ? [applied.sets, Number(applied.discountCents / 100n)] : [c.saving ? -1 : c.sets, 0], [c.sets, c.saving], c.name);
    assert.equal(Number(r.lineCents.reduce((n, x) => n + x, 0n) / 100n), c.saving, c.name + ' (spread over the lines)');
  }
});

test('parity: share pages word a combo like the storefront cards', () => {
  for (const c of cases.headlines) {
    assert.equal(Share.comboHeadline(c.combo), c.headline);
    if (c.range !== null) assert.equal(Share.comboRange(c.combo), c.range);
  }
});
