import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { SkuCartPage } from './sku-cart-page';
import { AuthService } from '../services/auth';
import { MEMBER_FEATURES } from '../member/member-api';
import { decodePickedStore, logisticsNameOk, logisticsPhoneOk, mapUrl, saveDraft, takeDraft } from './ecpay-store';

// What the API's map-reply puts in ?cvs= (base64url JSON).
const cvs = (store: object) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(store)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const seven = { code: 'seven', label: '7-11 取貨', fee: '60.00', destination: 'store' as const, ecpay: 'UNIMARTC2C' as const };
const home = { code: 'tcat', label: '黑貓宅配', fee: '130.00', destination: 'address' as const, ecpay: 'TCAT' as const };

describe('綠界物流 store pickup at checkout', () => {
  beforeEach(() => sessionStorage.clear());

  async function open(url = '/') {
    TestBed.configureTestingModule({
      imports: [SkuCartPage],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: '**', children: [] }]), { provide: MEMBER_FEATURES, useValue: { addresses: false } }],
    });
    TestBed.inject(AuthService).setUser({ id: 7, name: '王小明', phone: '0987654321', role: 'member' } as never);
    await TestBed.inject(Router).navigateByUrl(url);
    const f = TestBed.createComponent(SkuCartPage);
    const c = f.componentInstance;
    c.store.deliveryMode.set('methods');
    c.store.deliveryOptions.set([seven, home]);
    await f.whenStable();
    return { f, c };
  }

  it('選擇門市 keeps what was typed and opens ECPay\'s map for the method\'s service', async () => {
    const { c } = await open();
    const left: string[] = [];
    c.leave = (u: string) => { left.push(u); };
    c.selectDelivery('seven');
    expect(c.ecpayStore()).toBe(true);
    c.updateStore('recipientName', '陳美美');
    c.pickStore();
    expect(left[0]).toMatch(/\/logistics\/ecpay\/map\?service=UNIMARTC2C/);
    expect(takeDraft()).toEqual(expect.objectContaining({ deliveryCode: 'seven', recipientName: '陳美美', phone: '0987654321' }));
  });

  it('back from the map: the form is restored with the picked store, and the quote carries it', async () => {
    saveDraft({ deliveryCode: 'seven', recipientName: '陳美美', phone: '0912345678' });
    const { c } = await open('/checkout?cvs=' + cvs({ service: 'UNIMARTC2C', id: '131386', name: '測試門市', address: '臺北市測試路一號' }));
    expect(c.deliveryCode).toBe('seven');
    expect(c.storePickup).toEqual({ recipientName: '陳美美', phone: '0912345678', storeId: '131386', storeName: '測試門市', storeAddress: '臺北市測試路一號' });
    expect(c.storeNotice()).toBe(''); // the store card shows the pick
    expect(c.recipient()).toEqual({ name: '陳美美', phone: '0912345678', storeId: '131386', storeName: '測試門市', storeAddress: '臺北市測試路一號' });
    expect(TestBed.inject(Router).url).not.toContain('cvs=');
  });

  it('checks ECPay\'s rules before quoting; a store picked for another service must be picked again', async () => {
    saveDraft({ deliveryCode: 'seven', recipientName: '王', phone: '0223456789' });
    const { c } = await open('/checkout?cvs=' + cvs({ service: 'FAMIC2C', id: '006598', name: '全家測試店', address: '臺北市' }));
    c.quote();
    expect(c.addressError).toContain('2～5 個中文字');
    expect(c.addressError).toContain('09 開頭');
    expect(c.addressError).toContain('門市與配送方式不符');
  });

  it('a failed pick says so and keeps the form', async () => {
    const { c } = await open('/checkout?cvsError=1');
    expect(c.storeNotice()).toContain('沒有選取成功');
  });

  it('home delivery through 黑貓 / 郵局 needs the name and mobile rules too', async () => {
    const { c } = await open();
    c.selectDelivery('tcat');
    c.updateAddress({ ...c.address, recipientName: '王', phone: '0223456789', county: '臺北市', district: '中正區', postalCode: '100', detail: '測試路一號' });
    c.quote();
    expect(c.addressError).toContain('收件人姓名須為');
  });
});

describe('ecpay-store helpers', () => {
  it('name and mobile rules match ECPay', () => {
    expect(['王小明', 'Amy Lin'].map(logisticsNameOk)).toEqual([true, true]);
    expect(['王', 'Amy1', '王小明明明明'].map(logisticsNameOk)).toEqual([false, false, false]);
    expect(logisticsPhoneOk('0912-345-678')).toBe(true);
    expect(logisticsPhoneOk('02-2345-6789')).toBe(false);
  });
  it('decodes only a well-formed store', () => {
    expect(decodePickedStore(cvs({ service: 'HILIFEC2C', id: '2001', name: '萊爾富', address: '' }))).toEqual({ service: 'HILIFEC2C', id: '2001', name: '萊爾富', address: '' });
    expect(decodePickedStore(cvs({ service: 'TCAT', id: '1', name: 'x' }))).toBeNull();
    expect(decodePickedStore(cvs({ service: 'FAMIC2C', id: '<x>', name: 'x' }))).toBeNull();
    expect(decodePickedStore('not-base64!')).toBeNull();
    expect(mapUrl('FAMIC2C', true)).toMatch(/service=FAMIC2C&mobile=1$/);
  });
  it('a draft is read once', () => {
    saveDraft({ deliveryCode: 'a', recipientName: 'b', phone: 'c' });
    expect(takeDraft()?.deliveryCode).toBe('a');
    expect(takeDraft()).toBeNull();
  });
});
