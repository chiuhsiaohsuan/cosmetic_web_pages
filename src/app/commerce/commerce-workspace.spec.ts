import { of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CommercePage } from './commerce-page';
import { AuthService } from '../services/auth';
import { RefundRequestDialog } from './refund-request';

describe('commerce task sections', () => {
  async function page(role = 'admin') {
    TestBed.configureTestingModule({
      imports: [CommercePage],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { getUser: () => ({ id: 1, role }), loginStatus$: of(true) } },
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
    expect(f.nativeElement.querySelector('#commerce-refunds-panel').textContent).toContain('退款 100 元');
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
    // 儲值優惠 on the treatment list: the public plans, and the balance for a member.
    const http = TestBed.inject(HttpTestingController);
    http.expectOne((r) => r.url.endsWith('/commerce/stored-value/plans')).flush({ items: [] });
    http.match((r) => r.url.endsWith('/commerce/stored-value')).forEach((r) => r.flush({ available: true, total: 0 }));
  });
  it('lets members select a refundable physical-item quantity from the saved order snapshot',async()=>{
    const f=await page('member'),c=f.componentInstance;
    c.selected.set({
      order:{order_id:'42',kind:'physical',payment_status:'已付款',order_status:'已成立',refund_state:'partial'},
      items:[{id:'51',product_name_snapshot:'合成商品',quantity:2,refunded_quantity:1,goods_paid_snapshot:'90.00'}],
      payments:[],refunds:[],
    });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.refund-dialog')).toBeNull(); // the form opens in its own window
    c.openRefund();
    f.detectChanges();
    const quantity=f.nativeElement.querySelector('.refund-dialog select') as HTMLSelectElement;
    expect([...quantity.options].map(o=>o.textContent!.trim())).toEqual(['不退','1 件']); // only what is left
    expect(f.nativeElement.textContent).toContain('購買 2 件・實付 NT$ 90・已退 1 件');
    expect(f.nativeElement.textContent).toContain('退回數量');
    expect(f.nativeElement.querySelector('.refund-shipping')).toBeNull(); // no shipping paid, so nothing to tick
    const reason=f.nativeElement.querySelector('.refund-dialog select[name=refundReason]') as HTMLSelectElement;
    expect([...reason.options].map(o=>o.textContent!.trim())).toContain('其他');
    expect(f.nativeElement.querySelector('textarea[name=refundReasonOther]')).toBeNull(); // only for 其他
    const form=f.debugElement.query((d)=>d.componentInstance instanceof RefundRequestDialog).componentInstance as RefundRequestDialog;
    form.refundReason='其他';f.detectChanges();await f.whenStable();f.detectChanges();
    expect(f.nativeElement.querySelector('textarea[name=refundReasonOther]')).not.toBeNull();
    TestBed.inject(HttpTestingController).expectOne((r)=>r.url.endsWith('/api/orders/42')).flush({}); // 配送資訊 reads the order itself
  });
  it('opens a readable order detail with shipping, and the same button collapses it',async()=>{
    const f=await page('member'),c=f.componentInstance,h=TestBed.inject(HttpTestingController);
    void c.toggleDetail('42');
    h.expectOne((r)=>r.url.endsWith('/commerce/orders/42')).flush({payment_group:null,
      order:{order_id:'42',kind:'physical',payment_status:'已付款',order_status:'已出貨',refund_state:'none',goods_paid:'7760.00',shipping_paid:'130.00',created_at:'2026-12-04T15:08:22.000Z'},
      items:[{id:'51',product_name_snapshot:'合成精華',quantity:2,price:'3880.00',refunded_quantity:0,goods_paid_snapshot:'7760.00'}],payments:[],refunds:[]});
    await f.whenStable();
    h.expectOne((r)=>r.url.endsWith('/api/orders/42')).flush({receiver_name:'合成收件人',receiver_phone:'0912345678',receiver_address:'100 臺北市中正區測試路一號',
      delivery:{label:'宅配'},shipments:[{id:1,carrier_name:'合成物流',tracking_number:'AB123',tracking_url:'https://example.test/t',logistics_status:'運送中',shipped_at:'2026-12-05T01:00:00.000Z'}]});
    await f.whenStable();f.detectChanges();
    // A shipped order asks which of its products the member may review (商品評論, 062).
    h.expectOne((r)=>r.url.endsWith('/member/reviews/order/42')).flush({items:[]});
    h.expectOne((r)=>r.url.endsWith('/member/exchanges/order/42')).flush({eligible:false,deadline:null,items:[],requests:[]});
    const dialog=f.nativeElement.querySelector('dialog.order-dialog') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(true);expect(dialog.classList.contains('inline')).toBe(false);expect(dialog.querySelector('#order-detail')).not.toBeNull();
    const text=f.nativeElement.querySelector('#order-detail').textContent;
    for(const want of ['NT$ 7,760','NT$ 130','單價 NT$ 3,880','退款無','宅配','合成收件人','合成物流','AB123','運送中'])expect(text.replace(/\s+/g,'')).toContain(want.replace(/\s+/g,''));
    expect(text).not.toContain('7760.00');expect(text).not.toContain('none');
    c.toggleDetail('42');f.detectChanges();
    expect(f.nativeElement.querySelector('#order-detail')).toBeNull();
  });
});
