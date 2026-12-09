import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ShippingMethods, ShippingMethod } from './shipping-methods';

const method = (over: Partial<ShippingMethod> = {}): ShippingMethod => ({
  code: 'post', label: '郵局', destination: 'address', fee: '80.00', forGeneral: true, forPointsMall: true,
  active: true, sortOrder: 3, version: '1', ...over,
});

describe('admin shipping methods', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());
  const page = (items: ShippingMethod[]) => {
    const f = TestBed.createComponent(ShippingMethods);
    f.detectChanges();
    h.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/shipping-methods')).flush({ items });
    f.detectChanges();
    return f;
  };

  it('lists methods with fee, destination, channels and status', () => {
    const f = page([method(), method({ code: 'seven_eleven', label: '7-11', destination: 'store', fee: '60.00', forPointsMall: false, active: false })]);
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('郵局'); expect(text).toContain('NT$ 80'); expect(text).toContain('寄送到地址');
    expect(text).toContain('超商取貨'); expect(text).toContain('已關閉');
    expect(f.componentInstance.channels(method({ forPointsMall: false }))).toBe('一般商品');
  });

  it('edit sends only editable fields with the current version; create sends code and destination', () => {
    const f = page([method()]), c = f.componentInstance;
    c.startEdit(c.rows()[0]);
    c.draft.fee = 95;
    c.save();
    const put = h.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/admin/shipping-methods/post'));
    expect(put.request.body).toEqual({ label: '郵局', fee: 95, forGeneral: true, forPointsMall: true, active: true, sortOrder: 3, ecpaySubtype: null, expectedVersion: '1' });
    put.flush({ item: method({ fee: '95.00', version: '2' }) });
    h.expectOne((r) => r.method === 'GET').flush({ items: [method({ fee: '95.00', version: '2' })] });
    expect(c.message()).toContain('既有訂單不變');

    c.startCreate();
    c.draft = { ...c.draft, code: 'Bad Code', label: '宅配', fee: 130 };
    c.save();
    expect(c.formError()).toContain('代碼');
    c.draft.code = 'home_delivery';
    c.save();
    const post = h.expectOne((r) => r.method === 'POST');
    expect(post.request.body).toEqual(jasmineLike({ code: 'home_delivery', destination: 'address', label: '宅配', fee: 130 }));
    post.flush({ code: 'SHIPPING_METHOD_CODE_TAKEN', message: '此代碼已存在' }, { status: 409, statusText: 'Conflict' });
    expect(c.formError()).toBe('此代碼已存在');
  });

  it('綠界物流: only services that fit the destination; saved with the method and shown in the list', () => {
    const f = page([method({ code: 'seven', label: '7-11', destination: 'store', fee: '60.00', ecpaySubtype: 'UNIMARTC2C' })]), c = f.componentInstance;
    expect(f.nativeElement.textContent).toContain('綠界 7-ELEVEN 交貨便');
    c.startEdit(c.rows()[0]);
    expect(c.ecpayChoices().map((s) => s.value)).toEqual(['UNIMARTC2C', 'FAMIC2C', 'HILIFEC2C']);
    c.draft.ecpaySubtype = 'FAMIC2C';
    c.save();
    const put = h.expectOne((r) => r.method === 'PUT');
    expect(put.request.body.ecpaySubtype).toBe('FAMIC2C');
    put.flush({ item: method() });
    h.expectOne((r) => r.method === 'GET').flush({ items: [], ecpay: { enabled: false, reason: 'x' } });
    c.startCreate();
    c.draft.destination = 'store'; c.draft.ecpaySubtype = 'HILIFEC2C';
    c.draft.destination = 'address'; c.onDestination();
    expect(c.draft.ecpaySubtype).toBe('');
    expect(c.ecpayChoices().map((s) => s.value)).toEqual(['TCAT', 'POST']);
  });

  it('warns when methods are linked to 綠界物流 but it is not switched on', () => {
    const f = TestBed.createComponent(ShippingMethods);
    f.detectChanges();
    h.expectOne((r) => r.method === 'GET').flush({ items: [method({ ecpaySubtype: 'POST' })], ecpay: { enabled: false, reason: '綠界物流尚未啟用' } });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('綠界物流尚未啟用，目前仍以人工出貨');
    f.componentInstance.ecpay.set({ enabled: true, mode: 'stage' });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('綠界物流已啟用（測試環境：不會真的寄送）');
  });

  it('an empty list offers the launch channels and creates them in order', () => {
    const f = page([]), c = f.componentInstance;
    expect(f.nativeElement.textContent).toContain('建立預設通路');
    c.createSuggested();
    const created: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = h.expectOne((x) => x.method === 'POST');
      created.push(`${r.request.body.code}:${r.request.body.fee}:${r.request.body.destination}`);
      r.flush({ item: {} });
    }
    expect(created.every(Boolean)).toBe(true);
    expect(created).toEqual(['seven_eleven:60:store', 'family_mart:60:store', 'post:80:address', 'home_delivery:130:address', 'e_can:130:address']);
    h.expectOne((r) => r.method === 'GET').flush({ items: [] });
  });
});

// Partial match helper: every listed key must equal; other keys are allowed.
function jasmineLike(expected: Record<string, unknown>) {
  return { asymmetricMatch: (actual: Record<string, unknown>) => Object.entries(expected).every(([k, v]) => actual[k] === v),
    toString: () => JSON.stringify(expected) } as unknown;
}
