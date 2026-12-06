import { parseMoneyToCents } from './money';

/** One promotion price on offer for a product option (from the public catalog). */
export interface PromotionOffer {
  promotionId: string;
  name: string;
  badgeText: string;
  endsAt: string;
  membersOnly: boolean;
  price: string;
  /** % off the regular price, rounded down (e.g. 15 for 85 折). */
  percentOff: number;
}
/** The best offer for everyone (guests too) and the best one for members (會員限定 included). */
export interface SkuPromotion { all: PromotionOffer | null; members: PromotionOffer | null; }
export interface PricedSku { regularPrice: string; memberPrice: string | null; promotion?: SkuPromotion | null; }

export interface ViewerPrice {
  /** What this viewer pays per unit (whole NT$). */
  unit: number;
  regular: number;
  source: 'regular' | 'member' | 'promotion';
  offer: PromotionOffer | null;
}

const dollars = (money: string) => Number(parseMoneyToCents(money) / 100n);

/**
 * The price a buyer pays for one option — the same rule as checkout (backend promotion-rules.lowestUnit):
 * the lowest of the regular price, the member price (members) and the best promotion they may have.
 * Promotions never stack; on a tie the member price wins. Display only: checkout always prices on the server.
 */
export function viewerPrice(sku: PricedSku, isMember: boolean): ViewerPrice {
  const regular = dollars(sku.regularPrice);
  let best: ViewerPrice = { unit: regular, regular, source: 'regular', offer: null };
  if (isMember && sku.memberPrice !== null) {
    const m = dollars(sku.memberPrice);
    if (m < best.unit) best = { ...best, unit: m, source: 'member' };
  }
  const offer = (isMember ? sku.promotion?.members : sku.promotion?.all) ?? null;
  if (offer && dollars(offer.price) < best.unit) best = { ...best, unit: dollars(offer.price), source: 'promotion', offer };
  return best;
}

/** A 會員限定 offer a guest could get by signing in (shown as an invitation, never charged to a guest). */
export function memberOnlyOffer(sku: PricedSku): PromotionOffer | null {
  const m = sku.promotion?.members ?? null;
  if (!m || !m.membersOnly) return null;
  const all = sku.promotion?.all ?? null;
  return !all || dollars(m.price) < dollars(all.price) ? m : null;
}

/** For a product card: the promotion shown on the family (best offer among options on sale), or null. */
export interface CardPromotion { percentOff: number; badgeText: string; price: number; from: boolean; regular: number; membersOnly: boolean; }
export function cardPromotion(skus: (PricedSku & { availability?: string })[] | null | undefined, isMember: boolean): CardPromotion | null {
  if (!Array.isArray(skus) || !skus.length) return null;
  const onSale = skus.filter((s) => s.availability !== 'sold_out');
  const pool = onSale.length ? onSale : skus;
  const priced = pool.map((s) => ({ s, v: viewerPrice(s, isMember) }));
  let offers = priced.filter((x) => x.v.source === 'promotion').map((x) => ({ s: x.s, o: x.v.offer!, price: x.v.unit }));
  // Guests: show a 會員限定 offer as an invitation when there is nothing for everyone.
  if (!offers.length && !isMember)
    offers = pool.flatMap((s) => { const o = memberOnlyOffer(s); return o ? [{ s, o, price: dollars(o.price) }] : []; });
  if (!offers.length) return null;
  const cheapest = offers.reduce((a, b) => (b.price < a.price ? b : a));
  return {
    percentOff: Math.max(...offers.map((x) => x.o.percentOff)),
    badgeText: offers.find((x) => x.o.badgeText)?.o.badgeText ?? '',
    price: cheapest.price,
    from: new Set(pool.map((s) => viewerPrice(s, isMember).unit)).size > 1 || offers.length < pool.length,
    regular: dollars(cheapest.s.regularPrice),
    membersOnly: offers.every((x) => x.o.membersOnly),
  };
}
