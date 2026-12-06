import { MoneyPipe } from './money.pipe';

describe('金額顯示 (money pipe)', () => {
  const money = new MoneyPipe();
  it('shows whole dollars with thousands separators', () => {
    expect(money.transform('7760.00')).toBe('7,760');
    expect(money.transform(130)).toBe('130');
    expect(money.transform('1234567.40')).toBe('1,234,567');
    expect(money.transform('0.00')).toBe('0');
  });
  it('leaves empty and non-numeric values alone', () => {
    expect(money.transform(null)).toBe('');
    expect(money.transform('')).toBe('');
    expect(money.transform('洽詢')).toBe('洽詢');
  });
});
