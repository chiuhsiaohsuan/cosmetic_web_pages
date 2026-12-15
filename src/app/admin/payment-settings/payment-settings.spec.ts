import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PaymentSettings, PaymentSetting } from './payment-settings';
import { dialogs } from '../../shared/dialog';

describe('後台 › 付款方式', () => {
  let http: HttpTestingController;
  const row = (method: PaymentSetting['method'], name: string, extra: Partial<PaymentSetting> = {}): PaymentSetting =>
    ({ method, name, enabled: true, available: true, reason: null, active: true, version: null, updatedAt: null, ...extra });
  const items = [
    row('bank_transfer', '銀行轉帳'), row('Credit', '信用卡'), row('ATM', 'ATM 轉帳'),
    row('CVS', '超商代碼', { available: false, active: false, reason: '環境檔的 ECPAY_PAYMENT_METHODS 未包含超商代碼' }),
    row('cash_on_delivery', '超商取貨付款', { enabled: false, active: false }),
  ];
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [PaymentSettings], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); vi.restoreAllMocks(); });
  function open(body: object = { ready: true, items }) {
    const f = TestBed.createComponent(PaymentSettings);
    http.expectOne((r) => r.url.endsWith('/commerce/admin/payment-settings') && r.method === 'GET').flush(body);
    f.detectChanges();
    return f;
  }

  it('lists each method with its switch, what members see now and why one cannot be used', () => {
    const f = open(), text = f.nativeElement.textContent as string;
    const rows = [...f.nativeElement.querySelectorAll('tbody tr')] as HTMLElement[];
    expect(rows.length).toBe(5);
    expect(rows[3].textContent).toContain('無法使用');
    expect(rows[3].textContent).toContain('ECPAY_PAYMENT_METHODS');
    expect(rows[4].textContent).toContain('已關閉');
    expect(text).not.toContain('尚未套用 068');
  });

  it('switching sends the method, the new state and the version read; a conflict reloads', async () => {
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const f = open(), c = f.componentInstance;
    await c.toggle(c.rows()[4]);
    const put = http.expectOne((r) => r.method === 'PUT');
    expect(put.request.body).toEqual({ method: 'cash_on_delivery', enabled: true, version: null });
    put.flush({ ready: true, items: items.map((x) => x.method === 'cash_on_delivery' ? { ...x, enabled: true, active: true, version: '1' } : x) });
    expect(c.rows()[4].active).toBe(true);
    await c.toggle(c.rows()[4]);
    http.expectOne((r) => r.method === 'PUT').flush({ code: 'PAYMENT_SETTING_CONFLICT', message: '付款方式剛被變更，請重新整理後再試' }, { status: 409, statusText: 'Conflict' });
    expect(c.error()).toContain('剛被變更');
    http.expectOne((r) => r.method === 'GET').flush({ ready: true, items });
  });

  it('before 068 the switches are read-only', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const f = open({ ready: false, items });
    expect(f.nativeElement.textContent).toContain('尚未套用 068');
    await f.componentInstance.toggle(f.componentInstance.rows()[0]);
    expect(confirm).not.toHaveBeenCalled();
  });
});
