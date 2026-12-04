import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SkuCartPage } from './sku-cart-page';
import { AuthService } from '../services/auth';
import { MEMBER_FEATURES } from '../member/member-api';
import { emptyAddress } from '../member/address-fields';

const saved = (over: object) => ({ ...emptyAddress(), recipientName: '合成收件人', phone: '0912345678', county: '臺北市', district: '中正區',
  postalCode: '100', detail: '測試路一號', id: 1, version: 1, isDefault: false, ...over });

describe('結帳收件資料自動帶入', () => {
  async function open(user: object | null, addresses: object[] = []) {
    TestBed.configureTestingModule({
      imports: [SkuCartPage],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: MEMBER_FEATURES, useValue: { addresses: true } }],
    });
    if (user) TestBed.inject(AuthService).setUser(user as never);
    const f = TestBed.createComponent(SkuCartPage), h = TestBed.inject(HttpTestingController);
    await f.whenStable();
    h.match((r) => r.url.endsWith('/member/addresses')).forEach((r) => r.flush(addresses));
    await f.whenStable();
    return f.componentInstance;
  }

  it('fills in the default saved address, and the member name / phone for store pickup', async () => {
    const c = await open({ id: 7, name: '王小明', phone: '0987654321', role: 'member' },
      [saved({ id: 1 }), saved({ id: 2, recipientName: '預設收件人', detail: '預設路二號', isDefault: true })]);
    expect(c.savedAddresses().length).toBe(2);
    expect(c.savedAddressId).toBe('2');
    expect(c.address).toEqual(expect.objectContaining({ recipientName: '預設收件人', detail: '預設路二號', postalCode: '100' }));
    expect(c.storePickup).toEqual(expect.objectContaining({ recipientName: '王小明', phone: '0987654321' }));
    c.useSavedAddress('1');
    expect(c.address.detail).toBe('測試路一號');
    c.useMemberContact();
    expect(c.address).toEqual(expect.objectContaining({ recipientName: '王小明', phone: '0987654321', detail: '測試路一號' }));
  });

  it('leaves the form empty for guest buyers', async () => {
    const c = await open({ id: 8, name: '訪客', phone: '0911111111', role: 'guest' });
    expect(c.memberContact()).toBeNull();
    expect(c.address.recipientName).toBe('');
    expect(c.storePickup.recipientName).toBe('');
  });
});
