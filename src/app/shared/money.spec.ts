import { parseMoneyToCents, formatCents, multiplyMoney, sumMoney, subtractMoney, calculateDiscount, isCanonicalMoney } from './money';
import vectors from '../../../shared/money-vectors.json';
describe('currency cents contract', () => {
  it('matches the shared backend vectors without floating point arithmetic', () => {
    for (const [raw, expected] of vectors.valid) expect(formatCents(parseMoneyToCents(raw))).toBe(expected);
    for (const raw of vectors.invalid) expect(() => parseMoneyToCents(raw)).toThrow();
    for (const [raw, qty, expected] of vectors.multiply) expect(multiplyMoney(raw, Number(qty))).toBe(expected);
    expect(sumMoney(['0.10','0.20'])).toBe('0.30');
    expect(calculateDiscount('29.99','19.99',2)).toBe('20.00');
    expect(sumMoney(['39.98','80.00'])).toBe('119.98');
    expect(() => subtractMoney('1.00','2.00')).toThrow();
    expect(isCanonicalMoney('19.99')).toBe(true);
    expect(isCanonicalMoney('19.9')).toBe(false);
  });
});
