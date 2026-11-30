import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { LiffMember } from './liff-member';
import { LIFF_BOOKING_CLIENT } from '../commerce/liff-booking-client';

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const summary = { pending: 0, available: 1700, debt: 0, expiring: { within30: 200, within7: 0, nextExpiryDate: null }, lifetime: { redeemed: 0, expired: 0, revoked: 0 },
  expiredAwaitingWriteOff: 0, timeZone: 'Asia/Taipei', asOf: '2026-11-27T00:00:00.000Z' };

describe('LINE member entrance', () => {
  let h: HttpTestingController;
  const line = { connect: vi.fn(async () => undefined), headers: vi.fn(() => ({ 'X-Booking-Client': 'liff', 'X-Line-Id-Token': 'id-token' })), reauthenticate: vi.fn() };
  beforeEach(() => {
    line.connect.mockClear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: LIFF_BOOKING_CLIENT, useValue: line }] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());

  async function dashboard(f: ReturnType<typeof TestBed.createComponent<LiffMember>>, linked: boolean) {
    await flush();
    h.expectOne((r) => r.url.endsWith('/orders/my')).flush([
      { id: 1, order_status: '待付款', payment_method: 'bank_transfer', payment_status: '未付款' },
      { id: 2, order_status: '已成立', payment_method: 'bank_transfer', payment_status: '已付款' },
      { id: 3, order_status: '已出貨', payment_method: 'bank_transfer', payment_status: '已付款' },
      { id: 4, order_status: '已出貨', payment_method: 'bank_transfer', payment_status: '已付款' },
    ]);
    h.expectOne((r) => r.url.endsWith('/points/summary')).flush(summary);
    h.expectOne((r) => r.url.endsWith('/commerce/orders')).flush({ items: [{ kind: 'service', payment_status: '已付款', order_status: '已成立' }, { kind: 'physical', payment_status: '已付款', order_status: '已成立' }] });
    h.expectOne((r) => r.url.endsWith('/line/status')).flush({ linked });
    await flush(); f.detectChanges();
  }

  it('signs a bound member in with LINE and shows orders, points and treatments', async () => {
    const f = TestBed.createComponent(LiffMember), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/line-login/capabilities')).flush({ enabled: true, liffId: '1234567890-member', bindingEnabled: true });
    await flush();
    h.expectOne((r) => r.url.endsWith('/me')).flush({ message: 'no' }, { status: 401, statusText: 'Unauthorized' });
    await flush();
    const login = h.expectOne((r) => r.url.endsWith('/line-login') && r.method === 'POST');
    expect(login.request.body).toEqual({ idToken: 'id-token' });
    expect(line.connect).toHaveBeenCalledWith('1234567890-member');
    login.flush({ user: { id: 6, name: '王小美', email: 'm@example.test' } });
    await dashboard(f, true);
    expect(c.state()).toBe('ready');
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('王小美');
    expect(c.counts()).toEqual({ awaiting_payment: 1, awaiting_shipment: 1, shipped: 2 });
    expect(text).toContain('1,700 點');
    expect(text).toContain('30 天內到期 200 點');
    expect(c.treatments()).toBe(1);
    expect(text).not.toContain('綁定 LINE，下次免輸入密碼');
  });

  it('an unbound LINE account is asked to sign in with Email first', async () => {
    const f = TestBed.createComponent(LiffMember), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/line-login/capabilities')).flush({ enabled: true, liffId: '1234567890-member', bindingEnabled: true });
    await flush();
    h.expectOne((r) => r.url.endsWith('/me')).flush({}, { status: 401, statusText: 'Unauthorized' });
    await flush();
    h.expectOne((r) => r.url.endsWith('/line-login')).flush({ code: 'LINE_NOT_BOUND', message: 'x' }, { status: 404, statusText: 'Not Found' });
    await flush(); f.detectChanges();
    expect(c.state()).toBe('login');
    expect(f.nativeElement.textContent).toContain('尚未綁定會員');
    expect(f.nativeElement.querySelector('a.primary').getAttribute('href')).toBe('/login?returnUrl=%2Fliff%2Fmember');
  });

  it('a member signed in with Email can bind LINE and comes back here', async () => {
    const f = TestBed.createComponent(LiffMember), c = f.componentInstance;
    f.detectChanges();
    h.expectOne((r) => r.url.endsWith('/line-login/capabilities')).flush({ enabled: true, liffId: '1234567890-member', bindingEnabled: true });
    await flush();
    h.expectOne((r) => r.url.endsWith('/me')).flush({ user: { id: 6, name: '王小美', email: 'm@example.test' } });
    await dashboard(f, false);
    expect(line.connect).not.toHaveBeenCalled();
    expect(f.nativeElement.textContent).toContain('綁定 LINE，下次免輸入密碼');
    c.consent.set(true);
    const going = c.bindLine();
    const bind = h.expectOne((r) => r.url.endsWith('/line/bind'));
    expect(bind.request.body).toEqual({ consent: true, returnTo: 'liff' });
    bind.flush({ authorization_url: 'https://evil.example/authorize' });
    await going;
    expect(c.message()).toContain('無法開始');
  });
});
