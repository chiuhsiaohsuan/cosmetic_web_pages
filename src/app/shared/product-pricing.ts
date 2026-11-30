import { parseMoneyToCents, formatCents } from './money';
export function productPriceStrings(product: any) {
  const regular = formatCents(parseMoneyToCents(product?.regular_price ?? product?.price ?? 0));
  const raw = product?.member_price;
  let member = regular;
  if (raw != null && raw !== '') {
    try { const candidate = parseMoneyToCents(raw); if (candidate <= parseMoneyToCents(regular)) member = formatCents(candidate); } catch { /* Preserve legacy display fallback, never used as order authority. */ }
  }
  return { regular, member };
}
export function productPrices(product: any) {
  const prices = productPriceStrings(product);
  return { regular: Number(prices.regular), member: Number(prices.member) };
}
