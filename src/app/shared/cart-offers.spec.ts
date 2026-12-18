import { addonRows, giftProgress, GiftOffer, AddonOffer } from './cart-offers';

const gift = (id: string, min: string, membersOnly = false): GiftOffer => ({ id, name: '贈品' + id, membersOnly, minAmount: min, giftName: '小樣' + id, quantity: 1 });
const addon: AddonOffer = { id: '9', name: '加購', membersOnly: false, minAmount: '1000.00', addonPrice: '199.00', limit: 2,
  sku: { skuId: '5', familyId: '1', familyName: '精華', label: '30ml', regularPrice: '790.00', imageUrl: null } };

describe('cart offers', () => {
  it('names the gift reached and the next one', () => {
    const g = [gift('1', '1000.00'), gift('2', '3000.00'), gift('3', '500.00', true)];
    expect(giftProgress(g, 1200, false)).toEqual({ reached: g[0], next: { gift: g[1], missing: 1800 } });
    expect(giftProgress(g, 600, true)?.reached?.id).toBe('3');
    expect(giftProgress(g, 400, false)?.reached).toBeNull();
    expect(giftProgress([], 400, false)).toBeNull();
  });
  it('counts only the other goods toward an add-on', () => {
    const [r] = addonRows([addon], [{ skuId: '5', quantity: 1, subtotal: 790 }, { skuId: '6', quantity: 1, subtotal: 800 }], true);
    expect(r.missing).toBe(200);
    expect(r.inCart).toBe(1);
    expect(r.full).toBe(false);
    expect(addonRows([{ ...addon, membersOnly: true }], [], false)).toEqual([]);
  });
});
