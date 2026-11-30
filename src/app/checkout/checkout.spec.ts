import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Checkout } from './checkout';
import { AuthService } from '../services/auth';
import { CartService } from '../services/cart';
import { MEMBER_FEATURES } from '../member/member-api';
import { emptyAddress, fullAddress } from '../member/address-fields';
import { environment } from '../../enviroments/enviroment';
const base = environment.apiUrl;
const saved = {
  ...emptyAddress(),
  id: 1,
  version: 1,
  isDefault: true,
  recipientName: '合成收件人',
  phone: '0912345678',
  county: '臺北市',
  district: '中正區',
  postalCode: '100',
  detail: '合成收件人',
};
describe('Checkout address Mock integration', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [Checkout],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: MEMBER_FEATURES, useValue: { addresses: true } },
        { provide: CartService, useValue: { clearCart: vi.fn(), cartItems:()=>[], regularTotal:()=>0, memberDiscount:()=>0, totalPrice:()=>0, loading:()=>false,busy:()=>false,error:()=>'' } },
      ],
    });
    TestBed.inject(AuthService).setUser({
      id: 1000,
      name: '合成會員',
      phone: '0922333444',
      email: 'member@example.test',
    });
    http = TestBed.inject(HttpTestingController);
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  });
  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });
  function setup() {
    const f = TestBed.createComponent(Checkout);
    f.detectChanges();
    return f;
  }
  function user() {
    http
      .expectOne(base + '/user')
      .flush({ name: '合成會員', phone: '0922333444', email: 'member@example.test' });
  }
  it('prefills the default without sharing mutable address objects', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    expect(c.receiverName).toBe(saved.recipientName);
    expect(c.address.detail).toBe(saved.detail);
    c.addressEdited({ ...c.address, detail: '本次訂單地址' });
    expect(saved.detail).toBe('合成收件人');
    expect(c.selectedAddressId).toBe('');
  });
  it('does not overwrite typing with delayed profile or address responses', () => {
    const c = setup().componentInstance;
    c.addressEdited({ ...saved, recipientName: '合成會員', detail: '本次訂單地址' });
    c.emailEdited('manual@example.test');
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    expect(c.receiverName).toBe('合成會員');
    expect(c.address.detail).toBe('本次訂單地址');
    expect(c.receiverEmail).toBe('manual@example.test');
  });
  it('loads profile first or default first without overriding an applied address', () => {
    const c = setup().componentInstance;
    http.expectOne(base + '/member/addresses').flush([saved]);
    user();
    expect(c.receiverName).toBe(saved.recipientName);
  });
  it('saves as a new address without overwriting the selected one or automatically ordering', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    c.saveToBook = true;
    c.saveCurrentAddress();
    const r = http.expectOne(base + '/member/addresses');
    expect(r.request.body.id).toBeUndefined();
    expect(r.request.body.version).toBeUndefined();
    r.flush({ ...saved, id: 2 });
    expect(c.addressMessage).toContain('另存');
    http.expectNone(base + '/orders');
  });
  it('retains existing order payment and idempotency while sending a recipient snapshot only', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    c.paymentMethod = 'cash_on_delivery';
    c.createOrder();
    c.createOrder();
    const r = http.expectOne(base + '/orders');
    expect(r.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(r.request.body.payment_method).toBe('cash_on_delivery');
    expect(r.request.body.receiver_address).toBe(fullAddress(saved));
    expect(r.request.body.addressId).toBeUndefined();
    expect(r.request.body.senderMode).toBeUndefined();
    r.flush({ order_id: 123 });
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/orders']);
  });
  it('keeps bank-transfer checkout navigation unchanged', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    c.createOrder();
    http.expectOne(base + '/orders').flush({ order_id: 123 });
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/payment', 123]);
  });
  it('rejects incomplete addresses without placing an order', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([]);
    c.createOrder();
    expect(c.addressError).toContain('選擇');
    http.expectNone(base + '/orders');
  });
  it('continues manual entry on address read failure without reporting fake empty data', () => {
    const c = setup().componentInstance;
    user();
    http
      .expectOne(base + '/member/addresses')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    expect(c.addressMessage).toContain('讀取失敗');
    expect(c.submitting).toBe(false);
  });
  it('redirects anonymous users before reading private addresses or profile', () => {
    TestBed.inject(AuthService).clearLoginState();
    setup();
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { returnUrl: '/checkout' },
    });
    http.expectNone(() => true);
  });
  it('sends validated structured snapshots only when the explicitly tested capability is enabled', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    c.memberApi.features.orderSnapshots = true;
    c.createOrder();
    const r = http.expectOne(base + '/orders');
    expect(r.request.body.county).toBe('臺北市');
    expect(r.request.body.postalCode).toBe('100');
    expect(r.request.body.addressDetail).toBe(saved.detail);
    expect(r.request.body.dataVersion).toBe(saved.dataVersion);
    r.flush({ order_id: 123 });
  });
  it('queries an uncertain save before any manual retry and keeps the same request key', () => {
    const c = setup().componentInstance;
    user();
    http.expectOne(base + '/member/addresses').flush([saved]);
    c.saveToBook = true;
    c.saveCurrentAddress();
    const first = http.expectOne(base + '/member/addresses'),
      key = first.request.headers.get('Idempotency-Key');
    first.flush({}, { status: 503, statusText: 'Unknown' });
    c.saveCurrentAddress();
    http.expectNone(base + '/member/addresses');
    c.resolveAddressSave();
    http
      .expectOne(base + '/member/addresses/by-request/' + key)
      .flush({ status: 'committed', address: saved });
    expect(c.saveToBook).toBe(false);
    http.expectNone(base + '/orders');
  });
  for (const length of [100, 101, 200, 201, 254, 255]) {
    it(`validates and canonicalizes checkout Email length ${length}`, () => {
      const c = setup().componentInstance;
      user();
      http.expectOne(base + '/member/addresses').flush([saved]);
      let remaining = length - 65;
      const labels: string[] = [];
      while (remaining > 67) { labels.push('b'.repeat(63)); remaining -= 64; }
      labels.push('c'.repeat(remaining - 5), 'test');
      c.receiverEmail = 'A'.repeat(64) + '@' + labels.join('.');
      c.createOrder();
      if (length === 255) {
        http.expectNone(base + '/orders');
        expect(c.addressError).toContain('254');
      } else {
        const request = http.expectOne(base + '/orders');
        expect(request.request.body.receiver_email.length).toBe(length);
        expect(request.request.body.receiver_email).toBe(c.receiverEmail.toLowerCase());
        request.flush({ order_id: 123 });
      }
    });
  }
});
