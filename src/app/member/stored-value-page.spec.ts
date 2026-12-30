import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { MemberStoredValue } from './stored-value-page';
import { EcpayPaymentApi } from '../services/ecpay-payment';
import { storedValuePayLabel } from '../services/stored-value';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('我的儲值金 (091)', () => {
  function setup(methods = [{ code: 'Credit', name: '信用卡' }, { code: 'ATM', name: 'ATM 轉帳' }]) {
    const startTopup = vi.fn(() => Promise.resolve());
    const ecpay = { methods: signal(methods), inAppHint: null, load: vi.fn(() => Promise.resolve()), startTopup };
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: EcpayPaymentApi, useValue: ecpay }] });
    const f = TestBed.createComponent(MemberStoredValue);
    return { f, http: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement, startTopup };
  }
  const view = {
    available: true, principal: 9100, bonus: 1400, total: 10500,
    plans: [{ id: '1', name: '儲值 3,000 送 300', payAmount: 3000, bonusAmount: 300, active: true, sortOrder: 1, version: '1' },
      { id: '2', name: '儲值 10,000 送 1,500', payAmount: 10000, bonusAmount: 1500, active: true, sortOrder: 2, version: '1' }],
    entries: [
      { id: '3', kind: 'spend', principal: -900, bonus: -100, amount: -1000, balance: 10500, orderId: '93', orderNo: '2612302CN5RB', note: null, createdAt: '2026-12-30T03:00:00.000Z' },
      { id: '2', kind: 'topup', principal: 10000, bonus: 1500, amount: 11500, balance: 11500, orderId: null, orderNo: null, note: null, createdAt: '2026-12-30T02:00:00.000Z' },
    ],
    topups: [],
  };

  it('shows the balance, the plans and the history; a plan is topped up online through 綠界', async () => {
    const { f, http, el, startTopup } = setup();
    await tick();
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value')).flush(view);
    await tick(); f.detectChanges();
    expect(el.querySelector('.sv-total')!.textContent).toContain('NT$ 10,500');
    expect(el.querySelector('.sv-balance')!.textContent).toContain('本金 NT$ 9,100・贈送金 NT$ 1,400');
    const plans = el.querySelectorAll<HTMLButtonElement>('.sv-plan');
    expect(plans.length).toBe(2);
    expect(plans[1].textContent).toContain('加贈 NT$ 1,500');
    expect(plans[1].textContent).toContain('可用 NT$ 11,500');
    const pay = el.querySelectorAll<HTMLButtonElement>('.sv-pay button');
    expect(pay[0].disabled).toBe(true);
    plans[1].click(); f.detectChanges();
    expect(plans[1].getAttribute('aria-checked')).toBe('true');
    expect(pay[0].disabled).toBe(false);
    pay[1].click();
    expect(startTopup).toHaveBeenCalledWith('2', 'ATM', expect.any(Function));
    const rows = el.querySelectorAll('.sv-history li');
    expect(rows[0].textContent).toContain('支付療程');
    expect(rows[0].textContent).toContain('−NT$ 1,000');
    expect(rows[0].textContent).toContain('2026/12/30 11:00');
    expect(rows[1].textContent).toContain('＋NT$ 11,500');
  });

  it('an ATM number waiting to be paid is shown and no second top-up is offered', async () => {
    const { f, http, el } = setup();
    await tick();
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value')).flush({ ...view, topups: [{ id: '5', planName: '儲值 3,000 送 300', payAmount: 3000, bonusAmount: 300, method: 'ATM', status: 'awaiting_payment',
      bankCode: '812', vAccount: '9103522175887', paymentNo: null, cardLast4: null, note: null, expireAt: '2027-01-02T15:59:59.000Z', paidAt: null, createdAt: '2026-12-30T02:00:00.000Z', expired: false }] });
    await tick(); f.detectChanges();
    expect(el.textContent).toContain('待繳費的儲值');
    expect(el.textContent).toContain('9103522175887');
    expect(el.querySelectorAll('.sv-pay button').length).toBe(0);
    expect(el.textContent).toContain('請先完成上方的繳費');
  });

  it('before 091, or with online payment off', async () => {
    let s = setup();
    await tick();
    s.http.expectOne((r) => r.url.endsWith('/commerce/stored-value')).flush({ available: false });
    await tick(); s.f.detectChanges();
    expect(s.el.textContent).toContain('儲值功能尚未開放');
    TestBed.resetTestingModule();
    s = setup([]);
    await tick();
    s.http.expectOne((r) => r.url.endsWith('/commerce/stored-value')).flush(view);
    await tick(); s.f.detectChanges();
    expect(s.el.textContent).toContain('目前暫停線上儲值，歡迎至門市儲值');
  });

  it('付款方式 of an order paid with the balance', () => {
    expect(storedValuePayLabel(null, '信用卡')).toBe('信用卡');
    expect(storedValuePayLabel({ used: 1600, principal: 1455, bonus: 145, due: 0 }, '銀行匯款')).toBe('儲值金');
    expect(storedValuePayLabel({ used: 100, principal: 91, bonus: 9, due: 1500 }, '信用卡')).toBe('儲值金＋信用卡');
  });
});
