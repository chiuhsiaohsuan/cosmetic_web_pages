import { EMAIL_MAX_LENGTH, normalizeEmail } from './email-policy';
function boundary(n: number): string {
  let remaining = n - 65;
  const labels: string[] = [];
  while (remaining > 67) {
    labels.push('b'.repeat(63));
    remaining -= 64;
  }
  labels.push('c'.repeat(remaining - 5), 'test');
  return 'A'.repeat(64) + '@' + labels.join('.');
}
describe('Shared member and checkout Email policy', () => {
  for (const n of [100, 101, 200, 201, 254, 255]) {
    it(`validates the ${n}-character boundary`, () => {
      const email = boundary(n);
      expect(email.length).toBe(n);
      expect(normalizeEmail(email)).toBe(n <= EMAIL_MAX_LENGTH ? email.toLowerCase() : null);
    });
  }
  it('normalizes spaces/case and rejects controls, Unicode aliases and invalid syntax', () => {
    expect(normalizeEmail(' Member@Example.Test ')).toBe('member@example.test');
    for (const email of [
      'a\r\n@example.test',
      'bad',
      'é@example.test',
      'a..b@example.test',
      '',
      null,
    ]) {
      expect(normalizeEmail(email)).toBeNull();
    }
  });
});
