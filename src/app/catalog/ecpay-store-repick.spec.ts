import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { StoreRepick } from './ecpay-store-repick';
import { OrderLogistics } from '../services/order';

const closed = (over: Partial<OrderLogistics> = {}): OrderLogistics => ({
  service: 'UNIMARTC2C', carrier: '7-ELEVEN 交貨便', storePickup: true, store: { id: '131386', name: '舊門市', address: '臺北市' },
  booked: true, trackingNumber: 'D1', status: '取件門市關轉，請重選門市', statusKind: 'problem', statusAt: null, needsNewStore: true, requestedStore: null, ...over,
});
const b64 = (o: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

describe('member: re-pick a closed pickup store (綠界)', () => {
  let h: HttpTestingController;
  const navigate = vi.fn().mockResolvedValue(true);
  const setup = (query: Record<string, string> = {}) => {
    TestBed.configureTestingModule({ imports: [StoreRepick], providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
      { provide: Router, useValue: { navigate } }] });
    h = TestBed.inject(HttpTestingController);
  };
  const mount = async (ref: string, logistics?: OrderLogistics | null) => {
    const f = TestBed.createComponent(StoreRepick);
    f.componentRef.setInput('ref', ref);
    if (logistics !== undefined) f.componentRef.setInput('logistics', logistics);
    f.detectChanges();
    await f.componentInstance.ngOnInit();
    f.detectChanges();
    return f;
  };
  afterEach(() => { h.verify(); navigate.mockClear(); });

  it('shows the notice and sends the member to the store map for this order', async () => {
    setup();
    const f = await mount('o41', closed());
    expect(f.nativeElement.textContent).toContain('目前無法收件');
    const leave = vi.spyOn(f.componentInstance, 'leave').mockImplementation(() => {});
    (f.nativeElement.querySelector('button') as HTMLButtonElement).click();
    expect(leave.mock.calls[0][0]).toMatch(/\/logistics\/ecpay\/map\?service=UNIMARTC2C.*&order=o41$/);
  });

  it('nothing when the store is fine, or once a new store is waiting', async () => {
    setup();
    expect((await mount('o41', closed({ needsNewStore: false }))).nativeElement.textContent.trim()).toBe('');
    expect((await mount('o41', closed({ requestedStore: { id: '2', name: '新門市', address: null } }))).nativeElement.textContent).toContain('已收到您選擇的新取件門市');
  });

  it('back from the map (redemption page): fetches the order, sends the store, clears ?cvs', async () => {
    setup({ cvs: b64({ service: 'UNIMARTC2C', id: '222222', name: '新門市', address: '新北市' }) });
    const f = TestBed.createComponent(StoreRepick);
    f.componentRef.setInput('ref', 'p27');
    const done = f.componentInstance.ngOnInit();
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { cvs: null, cvsError: null }, replaceUrl: true }));
    h.expectOne((r) => r.url.endsWith('/orders/27') && r.method === 'GET').flush({ logistics: closed() });
    await Promise.resolve(); await Promise.resolve();
    const post = h.expectOne((r) => r.url.endsWith('/orders/27/logistics/store'));
    expect(post.request.body).toEqual({ service: 'UNIMARTC2C', storeId: '222222', storeName: '新門市', storeAddress: '新北市' });
    post.flush({ changed: false, pending: 'shop', logistics: closed({ requestedStore: { id: '222222', name: '新門市', address: '新北市' } }) });
    await done;
    expect(f.componentInstance.message()).toBe('');
    expect(f.componentInstance.logistics()?.requestedStore?.name).toBe('新門市'); // the notice now says it is waiting
  });

  it('back from the map without a store: asks to try again', async () => {
    setup({ cvsError: '1' });
    const f = await mount('o41', closed());
    expect(f.componentInstance.message()).toContain('門市選擇沒有完成');
  });
});
