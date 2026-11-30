import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CommercePage } from './commerce-page';
import { AuthService } from '../services/auth';

describe('commerce task sections', () => {
  async function page(role = 'admin') {
    TestBed.configureTestingModule({
      imports: [CommercePage],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { getUser: () => ({ id: 1, role }) } },
      ],
    });
    const f = TestBed.createComponent(CommercePage);
    f.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne((r) => r.url.endsWith('/commerce/capabilities'))
      .flush({ enabled: false });
    await f.whenStable();
    f.componentInstance.capabilities.set({ enabled: true });
    f.detectChanges();
    return f;
  }
  afterEach(() => {
    try {
      TestBed.inject(HttpTestingController).verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });
  it('opens on order work, with service setup and refunds in their own sections', async () => {
    const f = await page();
    expect(f.nativeElement.querySelectorAll('.commerce-tabs button').length).toBe(6);
    expect(f.nativeElement.querySelector('#commerce-orders-panel').hidden).toBe(false);
    expect(f.nativeElement.querySelector('#commerce-services-panel').hidden).toBe(true);
    expect(f.nativeElement.querySelector('#commerce-refunds-panel').hidden).toBe(true);
    f.nativeElement.querySelector('[aria-controls="commerce-refunds-panel"]').click();
    f.detectChanges();
    expect(f.nativeElement.querySelector('#commerce-refunds-panel').hidden).toBe(false);
    expect(f.nativeElement.querySelector('#commerce-orders-panel').hidden).toBe(true);
    TestBed.inject(HttpTestingController).expectNone(() => true);
  });
  it('does not mutate or clear unresolved feedback when navigating between sections', async () => {
    const f = await page(),
      c = f.componentInstance,
      mutate = vi.spyOn(c, 'mutate');
    c.unknown.set(true);
    c.error.set('請保留原請求鍵 SYNTHETIC');
    c.refundReference = 'SYNTHETIC';
    c.refunds.set([
      {
        id: 1,
        order_id: 1,
        status: 'requested',
        goods_amount: 100,
        shipping_amount: 0,
        reason: '合成退款',
        items: [
          { order_item_id: '51', product_name_snapshot: '合成商品', quantity: 1, goods_amount: '100.00' },
        ],
      },
    ]);
    f.nativeElement.querySelector('[aria-controls="commerce-refunds-panel"]').click();
    f.detectChanges();
    const actions = f.nativeElement.querySelectorAll('#commerce-refunds-panel button');
    expect(actions.length).toBe(2);
    expect(f.nativeElement.querySelector('#commerce-refunds-panel').textContent).toContain('合成商品 × 1');
    expect(f.nativeElement.querySelector('#commerce-refunds-panel').textContent).toContain('退款 100.00 元');
    expect(Array.from(actions).every((button: any) => button.disabled)).toBe(true);
    expect(c.error()).toContain('SYNTHETIC');
    expect(mutate).not.toHaveBeenCalled();
  });
  it('preserves the member catalog and order experience without administrative tabs', async () => {
    const f = await page('member');
    expect(f.nativeElement.querySelector('.commerce-tabs')).toBeNull();
    // Member order route: orders only; the service catalog lives under /services.
    expect(f.nativeElement.querySelector('#commerce-services-panel').hidden).toBe(true);
    expect(f.nativeElement.querySelector('#commerce-orders-panel').hidden).toBe(false);
    expect(f.nativeElement.querySelector('#commerce-refunds-panel')).toBeNull();
    // Member catalog route: catalog only.
    vi.spyOn(f.componentInstance, 'catalogMode').mockReturnValue(true);
    f.detectChanges();
    expect(f.nativeElement.querySelector('#commerce-services-panel').hidden).toBe(false);
    expect(f.nativeElement.querySelector('#commerce-orders-panel').hidden).toBe(true);
  });
  it('lets members select a refundable physical-item quantity from the saved order snapshot',async()=>{
    const f=await page('member'),c=f.componentInstance;
    c.selected.set({
      order:{order_id:'42',kind:'physical',payment_status:'已付款',order_status:'已成立',refund_state:'partial'},
      items:[{id:'51',product_name_snapshot:'合成商品',quantity:2,refunded_quantity:1,goods_paid_snapshot:'90.00'}],
      payments:[],refunds:[],
    });
    f.detectChanges();
    const quantity=f.nativeElement.querySelector('input[type="number"]') as HTMLInputElement;
    expect(quantity.max).toBe('1');
    expect(f.nativeElement.textContent).toContain('已退款 1 / 2 件');
    expect(f.nativeElement.textContent).toContain('依下單時各商品折扣後的實付金額計算');
  });
});
