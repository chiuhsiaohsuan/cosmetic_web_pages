/** 會員等級 (schema 084) on the storefront: 白鑽 (every member) / 藍鑽 / 紅鑽. */
export type Tier = 'white' | 'blue' | 'red';
const RANK: Record<Tier, number> = { white: 0, blue: 1, red: 2 };
/** The signed-in user's tier ('white' for anyone without one, guests included). */
export const tierOf = (user: { role?: string; tier?: string } | null | undefined): Tier =>
  user?.role === 'member' && (user.tier === 'blue' || user.tier === 'red') ? user.tier : 'white';
/** Label on an offer limited to a tier and up. */
export const TIER_LIMIT_TEXT: Record<'blue' | 'red', string> = { blue: '藍鑽以上限定', red: '紅鑽限定' };
/** Whether this buyer may get an offer: 會員限定 needs a member; a tier limit needs that tier or higher. Display only. */
export function mayGet(offer: { membersOnly: boolean; tier?: string | null }, isMember: boolean, tier: Tier = 'white') {
  if (offer.membersOnly && !isMember) return false;
  if (offer.tier === 'blue' || offer.tier === 'red') return isMember && RANK[tier] >= RANK[offer.tier];
  return true;
}
