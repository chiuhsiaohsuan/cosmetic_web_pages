import { ComboOffer, comboBadge, comboHeadline, comboHints, comboRange, comboSetText, familyCombos, mixEstimate, validCombo, zoneSets } from './promotion-combos';
import { SkuQuote, validateReleasePricing } from '../catalog/sku-cart';

const bundle: ComboOffer = {
  id: '7', name: '精華組合', kind: 'bundle', membersOnly: false, badgeText: '', endsAt: '2026-12-31T15:59:00.000Z',
  setPrice: '5000.00', regularTotal: '6000.00',
  items: [
    { skuId: '1', familyId: '10', familyName: '精華', slug: '', label: '30mL', quantity: 1, regularPrice: '1200.00', memberPrice: '1080.00' },
    { skuId: '2', familyId: '11', familyName: '乳霜', slug: '', label: '', quantity: 1, regularPrice: '4800.00', memberPrice: null },
  ],
};
const mix: ComboOffer = {
  id: '8', name: '任選三件', kind: 'mix_match', membersOnly: false, badgeText: '', endsAt: '2026-12-31T15:59:00.000Z',
  minQuantity: 3, scope: 'targets', familyIds: ['10', '12'], reward: { type: 'set_price', setPrice: '1000.00' },
  targets: [{ type: 'category', id: '3', name: '保養' }],
};
const line = (skuId: string, familyId: string, quantity: number, onPromotion = false) => ({ skuId, familyId, quantity, name: 'x', onPromotion });

describe('優惠組合 on the storefront', () => {
  it('reads only well-formed combos', () => {
    expect(validCombo(bundle)).toBe(true);
    expect(validCombo(mix)).toBe(true);
    expect(validCombo({ ...bundle, items: [] })).toBe(false);
    expect(validCombo({ ...bundle, setPrice: '5000' })).toBe(false);
    expect(validCombo({ ...mix, minQuantity: 1 })).toBe(false);
  });
  it('headlines', () => {
    expect(comboHeadline(bundle)).toBe('組合價 NT$ 5,000');
    expect(comboHeadline(mix)).toBe('任選 3 件 NT$ 1,000');
    expect(comboHeadline({ ...mix, reward: { type: 'percent', percentOffBps: 1500 } })).toBe('任選 3 件 85 折');
  });
  it('cart hints: a complete set is reached; the closest missing one is named; 特價 items do not count', () => {
    let h = comboHints([bundle, mix], [line('1', '10', 1), line('2', '11', 1)], false);
    expect(h.reached).toEqual(['「精華組合」組合價']);
    expect(h.next).toBe('再選 2 件（保養），即享「任選三件」任選 3 件 NT$ 1,000');
    expect(h.action).toEqual({ kind: 'mix', comboId: mix.id });
    h = comboHints([bundle], [line('1', '10', 1)], false);
    expect(h.next).toContain('再加入「乳霜」');
    // 一鍵補齊: exactly what the set still lacks.
    expect(h.action).toEqual({ kind: 'bundle', comboId: bundle.id, items: [{ familyId: bundle.items![1].familyId, skuId: bundle.items![1].skuId, quantity: bundle.items![1].quantity }] });
    h = comboHints([bundle], [line('1', '10', 1), line('2', '11', 1, true)], false);
    expect(h.reached).toEqual([]);
    expect(comboHints([{ ...bundle, membersOnly: true }], [line('1', '10', 1), line('2', '11', 1)], false).reached).toEqual([]);
  });
  it('the quote check accepts a combo discount only when combos, line shares and pricing agree', () => {
    const q = {
      lines: [
        { skuId: '1', quantity: 1, subtotal: '1080.00', regularPrice: '1200.00', memberPrice: '1080.00', unitPrice: '1080.00' },
        { skuId: '2', quantity: 1, subtotal: '4320.00', regularPrice: '4800.00', memberPrice: '4320.00', unitPrice: '4320.00' },
      ],
      combos: [{ promotionId: '7', name: '精華組合', kind: 'bundle', sets: 1, discount: '400.00' }],
      comboLines: ['80.00', '320.00'],
      subtotal: '5000.00', shippingFee: '80.00', total: '5080.00',
      pricing: { version: 'integer-ceiling-v2', discountBps: 0, itemsSubtotal: '5400.00', subtotal: '5000.00', shippingFee: '80.00', total: '5080.00',
        discountAmount: '0.00', roundingAdjustment: '0.00', exactDiscountedCentsNumerator: '5400000000', exactDiscountedCentsDenominator: '10000', comboDiscount: '400.00' },
    } as unknown as SkuQuote;
    expect(() => validateReleasePricing(q)).not.toThrow();
    expect(() => validateReleasePricing({ ...q, comboLines: ['80.00', '300.00'] })).toThrow('組合優惠');
    expect(() => validateReleasePricing({ ...q, combos: [] })).toThrow('組合優惠');
  });
  it('cards name the combos a product is in; a site-wide 搭配優惠 is not repeated on every card', () => {
    expect(familyCombos([bundle, mix], '10').map((c) => c.id)).toEqual(['7', '8']);
    expect(familyCombos([bundle, mix], '11').map((c) => c.id)).toEqual(['7']);
    expect(familyCombos([{ ...mix, scope: 'all', familyIds: null }], '10')).toEqual([]);
    expect(comboBadge(bundle)).toBe('組合價優惠');
    expect(comboBadge({ ...mix, membersOnly: true })).toBe('會員・任選 3 件 NT$ 1,000');
  });
  it('選購頁 estimate: the most expensive items make the sets, as at checkout', () => {
    expect(mixEstimate(mix, [400, 500])).toEqual({ count: 2, sets: 0, missing: 1, saving: 0 });
    expect(mixEstimate(mix, [400, 500, 600, 300])).toEqual({ count: 4, sets: 1, missing: 2, saving: 500 }); // 600+500+400 → 1,000
    const pct = { ...mix, minQuantity: 2, reward: { type: 'percent' as const, percentOffBps: 1500 } };
    expect(mixEstimate(pct, [999, 999]).saving).toBe(299); // 1,998 × 15% = 299.7 → 299
    const amt = { ...mix, minQuantity: 2, reward: { type: 'amount' as const, amount: '200.00' } };
    expect(mixEstimate(amt, [100, 120, 300, 300]).saving).toBe(400);
    expect(mixEstimate({ ...mix, reward: { type: 'set_price', setPrice: '2000.00' } }, [500, 500, 500]).saving).toBe(0); // set price above the items
  });

  // 分區搭配 (065): A 區 = 精華 (products 10, 12), B 區 = 乳霜 (product 11); product 12 is in both.
  const zoned: ComboOffer = { ...mix, id: '9', name: '精華配乳霜', minQuantity: 2, familyIds: ['10', '11', '12'], reward: { type: 'set_price', setPrice: '1500.00' },
    zones: [
      { quantity: 1, targets: [{ type: 'category', id: '3', name: '精華' }], familyIds: ['10', '12'] },
      { quantity: 1, targets: [{ type: 'category', id: '4', name: '乳霜' }], familyIds: ['11', '12'] },
    ] };
  it('分區搭配: headline, range and set text name each 區', () => {
    expect(validCombo(zoned)).toBe(true);
    expect(validCombo({ ...zoned, zones: [{ quantity: 0, targets: [], familyIds: [] }] })).toBe(false);
    expect(comboHeadline(zoned)).toBe('「精華」1 件 + 「乳霜」1 件 NT$ 1,500');
    expect(comboRange(zoned)).toBe('精華 + 乳霜');
    expect(comboSetText(zoned)).toBe('每組「精華」1 件 + 「乳霜」1 件');
    expect(comboSetText(mix)).toBe('每 3 件');
  });
  it('分區搭配: sets need every 區; a product in both 區 fills the one that makes a set', () => {
    expect(zoneSets([1, 1], [1, 1]).sets).toBe(0);
    expect(zoneSets([3, 1], [1, 1])).toEqual({ sets: 1, chosen: [0, 1] });
    // Two 精華 alone: no set; the hint asks for one 乳霜.
    let h = comboHints([zoned], [line('1', '10', 2)], false);
    expect(h.reached).toEqual([]);
    expect(h.next).toBe('再選「乳霜」1 件，即享「精華配乳霜」「精華」1 件 + 「乳霜」1 件 NT$ 1,500');
    // 精華 + the both-區 product: a set.
    h = comboHints([zoned], [line('1', '10', 1), line('2', '12', 1)], false);
    expect(h.reached.length).toBe(1);
    // Estimate: 1200 精華 + 800 乳霜 = 2000 → saves 500; the extra 900 精華 waits for another 乳霜.
    const e = mixEstimate(zoned, [1200, 900, 800], ['10', '10', '11']);
    expect([e.sets, e.saving, e.missing]).toEqual([1, 500, 1]);
  });
});
