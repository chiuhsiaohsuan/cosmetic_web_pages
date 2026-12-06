import { TestBed } from '@angular/core/testing';
import { ProductPrice } from './product-price';
import { PromotionOffer, cardPromotion, memberOnlyOffer, viewerPrice } from './promotion-price';

const offer = (over: Partial<PromotionOffer>): PromotionOffer => ({
  promotionId: '1', name: '全館 85 折', badgeText: '開幕慶', endsAt: '2026-12-31T15:59:00.000Z', membersOnly: false, price: '1020.00', percentOff: 15, ...over,
});
// Regular 1,200, member 1,080; 85 折 for everyone = 1,020; 會員限定 特價 900.
const sku = (over: object = {}) => ({
  regularPrice: '1200.00', memberPrice: '1080.00', availability: 'available',
  promotion: { all: offer({}), members: offer({ promotionId: '2', name: '會員特價', membersOnly: true, price: '900.00', percentOff: 25 }) }, ...over,
});

describe('行銷活動 prices on the storefront (same rule as checkout)', () => {
  it('a buyer pays the lowest of regular, member (members only) and the promotion they may have', () => {
    expect(viewerPrice(sku(), false)).toEqual(expect.objectContaining({ unit: 1020, source: 'promotion' }));
    expect(viewerPrice(sku(), true)).toEqual(expect.objectContaining({ unit: 900, source: 'promotion' }));
    expect(viewerPrice(sku({ promotion: undefined }), true)).toEqual(expect.objectContaining({ unit: 1080, source: 'member' }));
    // On a tie the member price wins (no promotion is recorded for that line).
    expect(viewerPrice(sku({ promotion: { all: null, members: offer({ price: '1080.00' }) } }), true).source).toBe('member');
  });

  it('a guest is invited to a 會員限定 offer but never charged it', () => {
    expect(memberOnlyOffer(sku())?.price).toBe('900.00');
    expect(viewerPrice(sku(), false).unit).toBe(1020);
    expect(memberOnlyOffer(sku({ promotion: { all: offer({ price: '800.00' }), members: offer({ membersOnly: true, price: '900.00' }) } }))).toBeNull();
  });

  it('a card shows the cheapest promotion price, the largest %OFF and the custom tag', () => {
    const skus = [sku(), sku({ regularPrice: '2000.00', memberPrice: null, promotion: { all: offer({ price: '1500.00', percentOff: 25, badgeText: '' }), members: null } })];
    expect(cardPromotion(skus, false)).toEqual({ percentOff: 25, badgeText: '開幕慶', price: 1020, from: true, regular: 1200, membersOnly: false });
    expect(cardPromotion([sku({ promotion: { all: null, members: offer({ membersOnly: true, price: '900.00', percentOff: 25 }) } })], false))
      .toEqual(expect.objectContaining({ membersOnly: true, price: 900 }));
    expect(cardPromotion([sku({ promotion: undefined })], false)).toBeNull();
    expect(cardPromotion(undefined, false)).toBeNull();
  });

  it('the price block strikes the regular price and names the promotion price', () => {
    const f = TestBed.createComponent(ProductPrice);
    f.componentRef.setInput('promotion', { percentOff: 15, badgeText: '', price: 1020, from: false, regular: 1200, membersOnly: false });
    f.componentRef.setInput('summary', { regularMin: 1200, regularMax: 1200, memberMin: 1080, memberMax: 1080, regularFrom: false, memberFrom: false, range: false, showMember: true, available: true, basisId: '1' });
    f.detectChanges();
    const text = f.nativeElement.textContent.replace(/\s+/g, ' ');
    expect(f.nativeElement.querySelector('s').textContent).toContain('1,200');
    expect(text).toContain('活動價 NT$ 1,020');
    expect(text).not.toContain('會員價'); // members also get 1,020, so no member line
  });
});
