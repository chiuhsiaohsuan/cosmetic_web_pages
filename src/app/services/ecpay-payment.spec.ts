import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { EcpayPaymentApi, inAppBrowser, inAppHint } from './ecpay-payment';

describe('inAppBrowser', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.19.0', 'LINE'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 Line/14.19.0/IAB', 'LINE'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.0]', 'Facebook'],
    ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]', 'Facebook'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0', 'Instagram'],
  ])('detects %s', (ua, app) => expect(inAppBrowser(ua)).toBe(app));

  it.each([
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64) Inline/2.0 Firefox/133.0',
    '',
  ])('leaves a normal browser alone: %s', (ua) => expect(inAppBrowser(ua)).toBeNull());

  it('names the app and does not mention the payment provider', () => {
    const text = inAppHint('LINE');
    expect(text).toContain('LINE');
    expect(text).toContain('Safari / Chrome');
    expect(text).not.toContain('綠界');
  });
});

// Back from ECPay with 上一頁, or a blocked form post: the page that asked is told, so it unlocks its buttons.
describe('EcpayPaymentApi.start: coming back to a locked page', () => {
  let api: EcpayPaymentApi, http: HttpTestingController, submit: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(EcpayPaymentApi); http = TestBed.inject(HttpTestingController);
    submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.querySelectorAll('form').forEach((f) => f.remove()); });
  async function begin(onReturn: (why: 'back' | 'stalled') => void) {
    const p = api.start('41', 'Credit', onReturn, 20000);
    http.expectOne((r) => r.url.endsWith('/orders/41/start')).flush({ action: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5', fields: { A: '1' } });
    await p;
    expect(submit).toHaveBeenCalledTimes(1);
  }
  it('上一頁 (page restored from the back/forward cache) → back, once', async () => {
    const seen: string[] = [];
    await begin((why) => seen.push(why));
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(seen).toEqual([]);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    vi.advanceTimersByTime(30000);
    expect(seen).toEqual(['back']);
  });
  it('still here after the wait (the form post was blocked) → stalled', async () => {
    const seen: string[] = [];
    await begin((why) => seen.push(why));
    vi.advanceTimersByTime(19999); expect(seen).toEqual([]);
    vi.advanceTimersByTime(1); expect(seen).toEqual(['stalled']);
  });
});
