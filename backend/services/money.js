'use strict';
const MAX_CENTS = 214748364700n;
function invalid() { throw Object.assign(Error('Invalid money value'), { code: 'MONEY_INVALID', status: 400 }); }
function parseMoneyToCents(value) {
  if (!['string', 'number'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) invalid();
  const raw = String(value);
  if (raw.length > 13 || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw)) invalid();
  const [whole, fraction = ''] = raw.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents > MAX_CENTS) invalid();
  return cents;
}
function formatCents(cents) {
  if (typeof cents !== 'bigint' || cents < 0n || cents > MAX_CENTS) invalid();
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
function multiplyMoney(value, quantity) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647) invalid();
  return formatCents(parseMoneyToCents(value) * BigInt(quantity));
}
function sumMoney(values) { return formatCents(values.reduce((sum, value) => sum + parseMoneyToCents(value), 0n)); }
function subtractMoney(a, b) { return formatCents(parseMoneyToCents(a) - parseMoneyToCents(b)); }
function calculateDiscount(regular, effective, quantity = 1) { return multiplyMoney(subtractMoney(regular, effective), quantity); }
function isCanonicalMoney(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)\.\d{2}$/.test(value)) return false;
  try { return formatCents(parseMoneyToCents(value)) === value; } catch { return false; }
}
module.exports = { MAX_CENTS, parseMoneyToCents, formatCents, multiplyMoney, sumMoney, subtractMoney, calculateDiscount, isCanonicalMoney };
