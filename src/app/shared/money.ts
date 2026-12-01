// Mirrored contract of backend/services/money.js, checked with shared vectors.
export const MAX_CENTS = 214748364700n;
function invalid(): never { throw Error('Invalid money value'); }
export function parseMoneyToCents(value: unknown): bigint {
  if (!['string', 'number'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) invalid();
  const raw = String(value);
  if (raw.length > 13 || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw)) invalid();
  const [whole, fraction = ''] = raw.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents > MAX_CENTS) invalid();
  return cents;
}
export function formatCents(cents: bigint): string {
  if (typeof cents !== 'bigint' || cents < 0n || cents > MAX_CENTS) invalid();
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
export function multiplyMoney(value: unknown, quantity: number): string {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647) invalid();
  return formatCents(parseMoneyToCents(value) * BigInt(quantity));
}
export function sumMoney(values: readonly unknown[]): string { return formatCents(values.reduce<bigint>((sum, value) => sum + parseMoneyToCents(value), 0n)); }
export function subtractMoney(a: unknown, b: unknown): string { return formatCents(parseMoneyToCents(a) - parseMoneyToCents(b)); }
export function calculateDiscount(regular: unknown, effective: unknown, quantity = 1): string { return multiplyMoney(subtractMoney(regular, effective), quantity); }
export function isCanonicalMoney(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)\.\d{2}$/.test(value)) return false;
  try { return formatCents(parseMoneyToCents(value)) === value; } catch { return false; }
}
