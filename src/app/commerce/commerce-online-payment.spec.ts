import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CommercePage, ONLINE_NOTICE } from './commerce-page';
import { AuthService } from '../services/auth';
import { EcpayPaymentApi, EcpayPayment } from '../services/ecpay-payment';
import { PointsMallCheckoutApi } from '../services/points-mall-checkout';
import { of } from 'rxjs';

// 綠界金流 on the member's order page: the online choices, the number to pay, and what ECPay's return says.
const METHODS = [{ code: 'Credit', name: '信用卡' }, { code: 'ATM', name: 'ATM 轉帳' }, { code: 'CVS', name: '超商代碼' }];
const unpaid = (extra: Record<string, unknown> = {}) => ({
  payment_group: null, refunds: [], items: [], payments: [],
  order: { order_id: '41', kind: 'physical', order_status: '待付款', payment_status: '未付款', total_amount: '1280.00', goods_paid: '1280.00',
    shipping_paid: 0, refunded_shipping: 0, refund_state: 'none', created_at: '2026-12-15T02:00:00.000Z', payment_due_at: '2026-12-16T02:00:00.000Z', ...extra },
});
const atm = (extra: Partial<EcpayPayment> = {}): EcpayPayment => ({ id: '3', method: 'ATM', methodName: 'ATM 轉帳', amount: 1280, status: 'awaiting_payment',
  bankCode: '812', vAccount: '9103522175887271', paymentNo: null, expireAt: new Date(Date.now() + 86400e3).toISOString(), paidAt: null, cardLast4: null, createdAt: null, ...extra });

describe('online payment on the order page (綠界金流)', () => {
  let http: HttpTestingController;
  async function page() {
    TestBed.configureTestingModule({
      imports: [CommercePage],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: AuthService, useValue: { getUser: () => ({ id: 7, role: 'member' }), loginStatus$: of(true) } }],
    });
    http = TestBed.inject(HttpTestingController);
    // The page's own loading is covered elsewhere; here the order detail is set directly.
    vi.spyOn(CommercePage.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = TestBed.createComponent(CommercePage);
    f.componentInstance.capabilities.set({ enabled: true, onlinePayment: true, bankTransferInstructions: '匯款資訊' });
    TestBed.inject(EcpayPaymentApi).methods.set(METHODS as never);
    return f;
  }
  // 配送資訊 (OrderShipping) reads the order on its own; not what these tests are about.
  afterEach(() => { try { http.match((r) => /\/api\/orders\/\d+$/.test(r.url)).forEach((r) => r.flush({})); http.verify(); } finally { vi.restoreAllMocks(); TestBed.resetTestingModule(); } });

  it('offers 信用卡 / ATM / 超商代碼 on an unpaid order, with the bank transfer as the other way', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set(unpaid());
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('.pay-online-actions button')].map((b) => b.textContent!.trim());
    expect(buttons).toEqual(['信用卡付款', 'ATM 轉帳（取得專屬帳號）', '超商代碼繳費']);
    expect(el.querySelector('.pay-transfer summary')?.textContent).toContain('改用銀行轉帳並回報匯款');
    expect(el.querySelector('.pay-transfer')?.hasAttribute('open')).toBe(false);
    expect(el.querySelector('.cancel-box summary')?.textContent).toContain('取消訂單');
    const start = vi.spyOn(TestBed.inject(EcpayPaymentApi), 'start').mockResolvedValue();
    el.querySelector<HTMLButtonElement>('.pay-online-actions button')!.click();
    await f.whenStable();
    expect(start).toHaveBeenCalledWith('41', 'Credit', expect.any(Function));
  });

  it('a grouped (合併付款) order is paid online for the whole group; an order waiting for review is not', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set({ ...unpaid(), payment_group: { groupId: '41', orderIds: ['41', '42'], total: '2000' } });
    f.detectChanges();
    const box = f.nativeElement.querySelector('.pay-online')!.textContent!;
    expect(box).toContain('合計 NT$ 2,000'); expect(box).toContain('#42');
    expect(f.nativeElement.querySelector('.group-box')!.textContent).toContain('線上付款或匯款回報');
    c.selected.set(unpaid({ payment_status: '待確認' }));
    f.detectChanges();
    expect(f.nativeElement.querySelector('.pay-online')).toBeNull();
  });

  it('合併付款: cancelling says the whole group goes, then cancels its redemptions through the points mall', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set({ ...unpaid(), payment_group: { groupId: '41', orderIds: ['41', '42', '43'], total: '2960',
      parts: [{ orderId: '41', kind: 'cash', amount: '1280' }, { orderId: '42', kind: 'cash', amount: '1600' }, { orderId: '43', kind: 'points_shipping', amount: '80' }] } });
    f.detectChanges();
    const form = f.nativeElement.querySelector('.inline-action-form') as HTMLElement;
    expect(form.textContent).toContain('此訂單與 #42、#43 合併付款，取消會一起取消這 3 張訂單。');
    expect(form.querySelector('button')!.textContent).toBe('取消整筆合併付款（3 張訂單）');
    const mutate = vi.spyOn(c, 'mutate').mockResolvedValue({ orderId: '41', cancelled: true, groupId: '41', cancelledOrderIds: ['41', '42'], mallCancels: ['43'] });
    const mall = TestBed.inject(PointsMallCheckoutApi);
    vi.spyOn(mall, 'order').mockReturnValue(of({ orderId: '43', paymentState: 'awaiting_payment', actions: ['cancel'] }) as never);
    const write = vi.spyOn(mall, 'write').mockReturnValue(of({}) as never);
    c.cancelReason = '買錯了';
    await c.cancel('41');
    expect(mutate).toHaveBeenCalledWith('/orders/41/cancel', { reason: '買錯了' });
    expect(write).toHaveBeenCalledWith(false, 'cancel', { expectedState: 'awaiting_payment', reason: '買錯了' }, expect.any(String), '43');
    expect(c.notice()).toBe('合併付款 #41 的訂單 #41、#42、#43 已取消。');
  });

  it('an ATM account / 超商代碼 still payable replaces the cancel form', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set(unpaid()); c.online.set([atm()]);
    f.detectChanges();
    expect(f.nativeElement.querySelector('.inline-action-form')).toBeNull();
    expect(f.nativeElement.textContent).toContain('已取得繳費資訊，繳費期限前不能取消訂單；如不需要，不繳費即可，期限過後訂單會自動取消。');
  });

  it('shows the ATM account to pay and hides the other choices while it is open', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set(unpaid());
    c.online.set([atm()]);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('.pay-online')).toBeNull();
    expect(el.querySelector('.transfer-report-form')).toBeNull();
    const info = el.querySelector('.pay-info')!.textContent!;
    expect(info).toContain('812'); expect(info).toContain('9103522175887271'); expect(info).toContain('NT$ 1,280');
    expect(info).toContain('不需要回報');
    // Past its deadline the number no longer counts: the choices come back.
    c.online.set([atm({ expireAt: new Date(Date.now() - 1000).toISOString() })]);
    f.detectChanges();
    expect(el.querySelector('.pay-info')).toBeNull();
    expect(el.querySelector('.pay-online')).not.toBeNull();
  });

  it('shows the 超商代碼 and where it can be paid', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set(unpaid());
    c.online.set([atm({ method: 'CVS', methodName: '超商代碼', bankCode: null, vAccount: null, paymentNo: 'LLL26349175246' })]);
    f.detectChanges();
    const info = f.nativeElement.querySelector('.pay-info').textContent;
    expect(info).toContain('LLL26349175246'); expect(info).toContain('7-ELEVEN ibon');
  });

  it('lists a paid card payment with its last four digits', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set(unpaid({ payment_status: '已付款', order_status: '已成立' }));
    c.online.set([atm({ method: 'Credit', methodName: '信用卡', status: 'paid', cardLast4: '2222', paidAt: '2026-12-15T05:32:26.000Z', bankCode: null, vAccount: null })]);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('信用卡（卡號末四碼 2222）');
    expect(f.nativeElement.textContent).toContain('已付款 2026/12/15 13:32');
    expect(f.nativeElement.querySelector('.pay-online')).toBeNull();
  });

  it('the order card says how the order is paid', async () => {
    const f = await page(), c = f.componentInstance;
    expect(c.payLabel({ online_payment: { method: 'Credit', methodName: '信用卡', status: 'paid' } })).toBe('信用卡');
    expect(c.payLabel({ online_payment: null })).toBe('銀行匯款');
  });

  it('a start that fails keeps the buyer on the page with the reason', async () => {
    const f = await page(), c = f.componentInstance;
    c.selected.set(unpaid());
    vi.spyOn(TestBed.inject(EcpayPaymentApi), 'start').mockRejectedValue(new Error('付款期限將至，請改用信用卡付款'));
    await c.payOnline('41', 'ATM');
    expect(c.error()).toBe('付款期限將至，請改用信用卡付款');
    expect(c.busy()).toBe(false);
    expect(c.notice()).toBe('');
  });

  it('a notice shows once: in the open order, not again on the page behind it', async () => {
    const f = await page(), c = f.componentInstance;
    c.notice.set('尚未前往付款頁面，請再按一次付款');
    f.detectChanges();
    const shown = () => [...f.nativeElement.querySelectorAll('[role=status]')].filter((p: Element) => p.textContent!.includes('尚未前往付款頁面'));
    expect(shown().length).toBe(1);
    c.selected.set(unpaid());
    f.detectChanges();
    expect(shown().length).toBe(1);
    expect(shown()[0].classList.contains('dialog-notice')).toBe(true);
  });

  it('has a message for every way back from ECPay', () => {
    for (const k of ['paid', 'issued', 'failed', 'pending', 'error'] as const) expect(ONLINE_NOTICE[k]).toBeTruthy();
  });
});

describe('EcpayPaymentApi', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('posts ECPay\'s form only to ECPay', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const api = TestBed.inject(EcpayPaymentApi), http = TestBed.inject(HttpTestingController);
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    let done = api.start('41', 'Credit');
    const req = http.expectOne((r) => r.url.endsWith('/commerce/ecpay/orders/41/start'));
    expect(req.request.body).toEqual({ method: 'Credit' });
    req.flush({ action: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5', fields: { MerchantID: '3002607', CheckMacValue: 'ABC' } });
    await done;
    expect(submit).toHaveBeenCalledTimes(1);
    const form = document.body.querySelector<HTMLFormElement>('form[action="https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5"]')!;
    expect(form.method.toLowerCase()).toBe('post');
    expect(form.querySelector<HTMLInputElement>('input[name="CheckMacValue"]')!.value).toBe('ABC');
    form.remove();
    done = api.start('41', 'Credit');
    http.expectOne(() => true).flush({ action: 'https://evil.example/pay', fields: {} });
    await expect(done).rejects.toThrow('付款頁面位址不正確');
    expect(submit).toHaveBeenCalledTimes(1);
    submit.mockRestore();
    http.verify();
  });
  it('methods stay empty when online payment is closed or unreachable', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const api = TestBed.inject(EcpayPaymentApi), http = TestBed.inject(HttpTestingController);
    const p = api.load();
    http.expectOne((r) => r.url.endsWith('/commerce/ecpay/methods')).flush({ enabled: false, methods: [] });
    await p;
    expect(api.methods()).toEqual([]);
  });
});

describe('transfer report for a guest buyer (訪客結帳)', () => {
  afterEach(() => { vi.restoreAllMocks(); TestBed.resetTestingModule(); });
  it('starts 匯款人 from the order recipient, not the account name 訪客', async () => {
    TestBed.configureTestingModule({
      imports: [CommercePage],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: AuthService, useValue: { getUser: () => ({ id: 9, role: 'guest', name: '訪客' }), loginStatus$: of(true), restoreSession: () => of(null) } }],
    });
    const http = TestBed.inject(HttpTestingController);
    vi.spyOn(CommercePage.prototype, 'load').mockResolvedValue(undefined);
    const c = TestBed.createComponent(CommercePage).componentInstance;
    await c.ngOnInit();
    expect(c.payerName).toBe('');
    const pending = c.detail('41');
    http.expectOne((r) => r.url.endsWith('/commerce/orders/41')).flush(unpaid({ receiver_name: '王小明' }));
    await pending;
    expect(c.payerName).toBe('王小明');
    http.match(() => true).forEach((r) => r.flush({}));
  });
});
