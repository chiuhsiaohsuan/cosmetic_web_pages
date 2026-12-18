import { errorReport, pagePath } from './client-errors';
import { storedConsent } from './analytics';

describe('前台錯誤回報', () => {
  it('sends the page path only and strips query strings from the message and stack', () => {
    expect(pagePath('https://chengyi-group.com.tw/reset-password?token=abc#x')).toBe('/reset-password');
    const e = new TypeError('failed https://api.example/x?token=abc');
    e.stack = 'TypeError: failed\n    at f (https://chengyi-group.com.tw/main.js?v=1:1:2)';
    const r = errorReport(e, 'https://chengyi-group.com.tw/orders?id=9');
    expect(r).toEqual({ message: 'failed https://api.example/x', name: 'TypeError', stack: 'TypeError: failed\n    at f (https://chengyi-group.com.tw/main.js)', page: '/orders' });
    expect(errorReport({ rejection: new Error('in a promise') }, 'https://x.test/').message).toBe('in a promise');
  });
});

describe('Cookie 同意', () => {
  it('keeps a decision for a year; anything else asks again', () => {
    expect(storedConsent(JSON.stringify({ v: 'granted', at: Date.now() }))).toBe('granted');
    expect(storedConsent(JSON.stringify({ v: 'denied', at: Date.now() - 10 * 86400000 }))).toBe('denied');
    expect(storedConsent(JSON.stringify({ v: 'granted', at: Date.now() - 400 * 86400000 }))).toBeNull();
    expect(storedConsent('granted')).toBeNull();
    expect(storedConsent(null)).toBeNull();
  });
});
