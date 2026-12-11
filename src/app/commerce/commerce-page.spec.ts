import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { CommercePage, taipeiInputToUtc, paymentDeadlineForDisplay } from './commerce-page';
import { DatePipe } from '@angular/common';
import { AuthService } from '../services/auth';
import { environment } from '../../enviroments/enviroment';
import { vi } from 'vitest';

describe('release commerce UI', () => {
  let page: CommercePage;
  let http: HttpTestingController;
  const base = environment.apiUrl + '/commerce';
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [CommercePage], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: AuthService, useValue: { getUser: () => ({ id: 1000, role: 'member' }), restoreSession: () => of({ user: { id: 1000, role: 'member' } }) } }] }).compileComponents();
    page = TestBed.runInInjectionContext(() => new CommercePage());
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  it('uses the active catalogue for service details and fails closed for removed or invalid IDs',()=>{
    const router=TestBed.inject(Router);vi.spyOn(router,'url','get').mockReturnValue('/services/7');
    page.services.set([{id:'7',status:'active',name:'舒緩保濕護理',description:'第一段介紹\n第二段注意事項',price:2500,member_price:2000}]);
    expect(page.serviceDetailMode()).toBe(true);expect(page.catalogMode()).toBe(true);expect(page.selectedService()?.name).toBe('舒緩保濕護理');
    page.services.set([{id:'7',status:'inactive',name:'已下架'}]);expect(page.selectedService()).toBeNull();
    page.services.set([]);expect(page.selectedService()).toBeNull();
    vi.spyOn(router,'url','get').mockReturnValue('/services/0');expect(page.selectedService()).toBeNull();
    vi.spyOn(router,'url','get').mockReturnValue('/services/not-a-number');expect(page.serviceReturnUrl()).toBe('/services');expect(page.selectedService()).toBeNull();
    http.expectNone(r=>r.method!=='GET');
  });
  it('moves paid active services out of shipping and blocks cancelled or refunded booking entry',()=>{
    const paid={order_id:'7',kind:'service',order_status:'已成立',payment_status:'已付款',refund_state:'none'};
    const unpaid={...paid,order_id:'8',order_status:'待付款',payment_status:'待確認'};
    const goods={...paid,order_id:'9',kind:'physical'};
    page.orders.set([paid,unpaid,goods]);
    page.orderCategory.set('services');expect(page.filteredMemberOrders()).toEqual([paid]);
    page.orderCategory.set('awaiting_shipment');expect(page.filteredMemberOrders()).toEqual([goods]);
    page.orderCategory.set('awaiting_payment');expect(page.filteredMemberOrders()).toEqual([unpaid]);
    expect(page.canBookService(paid)).toBe(true);
    for(const row of [unpaid,{...paid,order_status:'已取消'},{...paid,order_status:'已完成'},{...paid,refund_state:'full'},{...paid,refund_state:'requested'}])expect(page.canBookService(row)).toBe(false);
    expect(page.memberOrderCategory({...paid,order_status:'已完成'})).toBe('completed');
    expect(page.memberOrderCategory({...paid,order_status:'已取消'})).toBe('cancelled');
  });
  it('restores the member header, status filters and order cards without dropping detail actions',async()=>{
    const fixture=TestBed.createComponent(CommercePage);fixture.detectChanges();
    http.expectOne(base+'/capabilities').flush({enabled:false});await fixture.whenStable();
    const p=fixture.componentInstance;p.capabilities.set({enabled:true});
    p.orders.set([{order_id:'7',kind:'service',order_status:'已成立',payment_status:'已付款',total_amount:2000},{order_id:'2',kind:'physical',order_status:'待付款',payment_status:'待確認',total_amount:1000}]);fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-member-page-header')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.category-nav button').length).toBe(8);
    expect(fixture.nativeElement.querySelectorAll('.order-card').length).toBe(2);
    p.orderCategory.set('awaiting_payment');fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.order-card').length).toBe(1);
    expect(fixture.nativeElement.querySelector('.order-card').textContent).toContain('#2');
    p.orderCategory.set('all');p.orderSearch.set('#7');fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.order-card').length).toBe(1);
    const detail=vi.spyOn(p,'detail').mockResolvedValue();fixture.nativeElement.querySelector('.order-footer button').click();expect(detail).toHaveBeenCalledWith('7');
    http.expectNone(r=>r.method!=='GET');
  });
  it('separates member orders from the public service catalogue and preserves the old order URL',()=>{
    const router=TestBed.inject(Router);
    for(const path of ['/orders','/member/commerce']){vi.spyOn(router,'url','get').mockReturnValue(path);expect(page.catalogMode()).toBe(false);}
    vi.spyOn(router,'url','get').mockReturnValue('/services');expect(page.catalogMode()).toBe(true);
  });
  it('does not misreport a failed catalogue request as empty services or empty orders',async()=>{
    const fixture=TestBed.createComponent(CommercePage);
    fixture.detectChanges();http.expectOne(base+'/capabilities').flush({enabled:true});
    await Promise.resolve();
    http.expectOne(base+'/services').flush({}, {status:404,statusText:'Not Found'});
    await fixture.whenStable();fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBeTruthy();
    expect(fixture.nativeElement.textContent).not.toContain('目前沒有開放的療程');
    expect(fixture.nativeElement.textContent).not.toContain('目前沒有此版本訂單');
    http.expectNone(base+'/orders');
  });
  it('converts Taipei input explicitly independent of browser timezone and rejects impossible dates', () => {
    expect(taipeiInputToUtc('2026-11-09T23:59')).toBe('2026-11-09T15:59:00.000Z');
    expect(taipeiInputToUtc('2026-11-09T23:59:40')).toBe('2026-11-09T15:59:40.000Z');
    expect(()=>taipeiInputToUtc('2026-11-09T23:59:60')).toThrow();
    expect(() => taipeiInputToUtc('2026-02-30T15:00')).toThrow();
    expect(() => taipeiInputToUtc('2026-11-09 15:00')).toThrow();
  });
  it('shows the exact inclusive-exclusive payment cutoff in Taipei time',()=>{
    const stored='2026-11-11T15:01:03.000Z',shown=paymentDeadlineForDisplay(stored);
    expect(shown).toBe(stored);
    expect(new DatePipe('en-US').transform(shown,'yyyy/MM/dd HH:mm:ss','+0800')).toBe('2026/11/11 23:01:03');
    expect(stored).toBe('2026-11-11T15:01:03.000Z');
    expect(new DatePipe('en-US').transform(paymentDeadlineForDisplay('2024-02-29T15:59:59.999Z'),'yyyy/MM/dd HH:mm:ss','+0800')).toBe('2024/02/29 23:59:59');
    for(const bad of [null,undefined,'invalid','2026-11-11 00:00:00','2026-02-30T16:00:00.000Z'])expect(paymentDeadlineForDisplay(bad)).toBeNull();
  });
  it('keeps refund availability consistent when only shipping remains, and pending approvals block new requests',()=>{
    const can=(refund_state:string,shipping_paid:number,refunded_shipping:number,refunds:any[]=[])=>page.canRequestRefund({
      order:{payment_status:'已付款',order_status:'已成立',refund_state,shipping_paid,refunded_shipping},refunds,
    });
    expect(can('full',50,0)).toBe(true);
    expect(can('full',50,50)).toBe(false);
    expect(can('partial',50,50)).toBe(true);
    expect(can('partial',50,0,[{status:'requested'}])).toBe(false);
    expect(can('partial',50,0,[{status:'rejected'}])).toBe(true);
  });
  it('disabled release capabilities do not request catalog, orders or issue writes', async () => {
    const pending = page.load();
    http.expectOne(base + '/capabilities').flush({ enabled: false });
    await pending;
    expect(page.capabilities().enabled).toBe(false);
    http.expectNone(base + '/services');
    http.expectNone(base + '/orders');
  });
  it('retains rejected-operation feedback without refreshing it away, repeating a write or clearing the detail',async()=>{
    page.selected.set({order:{order_id:'4'}});
    const pending=page.mutate('/admin/orders/4/confirm-payment',{bankReceivedAt:'2026-11-10T16:14:16.000Z'});
    http.expectOne(base+'/admin/orders/4/confirm-payment').flush({code:'PAYMENT_MANUAL_REVIEW_REQUIRED',message:'匯款逾期或時間不符，請人工處理'},{status:409,statusText:'Conflict'});
    await pending;
    expect(page.error()).toContain('匯款逾期');expect(page.selected()?.order.order_id).toBe('4');expect(page.busy()).toBe(false);expect(page.unknown()).toBe(false);
    http.expectNone(base+'/capabilities');http.expectNone(base+'/orders');
  });
  it('rejects the screenshot midnight-after-deadline input locally and keeps feedback visible beside confirmation',async()=>{
    const fixture=TestBed.createComponent(CommercePage),view=fixture.componentInstance;
    fixture.detectChanges();http.expectOne(base+'/capabilities').flush({enabled:false});await fixture.whenStable();
    view.capabilities.set({enabled:true});view.user=()=>({id:1000,role:'admin'}) as any;
    view.selected.set({order:{order_id:'4',payment_status:'待確認',order_status:'待付款',created_at:'2026-11-10T15:01:03.000Z',payment_due_at:'2026-11-11T15:01:03.000Z'},items:[],payments:[],refunds:[]});
    view.bankReceivedAt='2026-11-11T23:14:16';await view.confirm('4');expect(view.error()).toContain('已超過本單付款期限');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#payment-confirm-feedback').textContent).toContain('已超過本單付款期限');
    http.expectNone(base+'/admin/orders/4/confirm-payment');
  });
  it('accepts a timely synthetic bank timestamp the next day and preserves its Taipei-to-UTC value',async()=>{
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.parse('2026-11-11T00:00:00.000Z'));
    try {
    page.selected.set({order:{order_id:'4',created_at:'2026-11-10T15:01:03.000Z',payment_due_at:'2026-11-11T15:01:03.000Z'}});
    page.bankReceivedAt='2026-11-10T23:02:57';const pending=page.confirm('4');
    const request=http.expectOne(base+'/admin/orders/4/confirm-payment');expect(request.request.body.bankReceivedAt).toBe('2026-11-10T15:02:57.000Z');
    request.flush({message:'Synthetic known rejection'},{status:409,statusText:'Conflict'});await pending;
    expect(page.error()).toBe('Synthetic known rejection');http.expectNone(base+'/capabilities');
    }finally{clock.mockRestore();}
  });
  it('uses a stable request key and stops on UNKNOWN without automatically resubmitting', async () => {
    const pending = page.mutate('/orders/30/payment', { amount: '170', payerName: 'Synthetic', accountLast5: '12345' });
    const request = http.expectOne(base + '/orders/30/payment');
    const key = request.request.headers.get('Idempotency-Key');
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    request.flush({ outcome: 'unknown' }, { status: 503, statusText: 'Unknown' });
    await pending;
    expect(page.unknown()).toBe(true);
    expect(page.error()).toContain(key!);
    await page.mutate('/orders/30/payment', {});
    http.expectNone(base + '/orders/30/payment');
  });
  it('submits physical refunds by saved order-item ID and quantity, while service refunds retain their amount field', async () => {
    const mutate=vi.spyOn(page,'mutate').mockResolvedValue(undefined);
    page.refundQuantities={'71':2};page.refundReason='商品瑕疵';
    const physical={order:{order_id:'42',kind:'physical'},items:[{id:'71',quantity:3,refunded_quantity:2}]};
    await page.requestRefund(physical);
    expect(page.error()).toContain('尚可退款數量');
    expect(mutate).not.toHaveBeenCalled();

    page.refundQuantities={'71':1};page.refundShipping=20;
    await page.requestRefund(physical);
    expect(mutate).toHaveBeenCalledWith('/orders/42/refunds',{
      items:[{orderItemId:'71',quantity:1}],shippingAmount:20,reason:'商品瑕疵',
    });

    page.refundGoods=50;page.refundShipping=0;
    await page.requestRefund({order:{order_id:'43',kind:'service'},items:[]});
    expect(mutate).toHaveBeenCalledWith('/orders/43/refunds',{
      goodsAmount:50,shippingAmount:0,reason:'商品瑕疵',
    });

    // 其他 needs the customer's own words, sent after 其他：
    mutate.mockClear();page.refundReason='其他';page.refundReasonOther='';
    await page.requestRefund({order:{order_id:'43',kind:'service'},items:[]});
    expect(page.error()).toBe('請說明退款原因。');
    expect(mutate).not.toHaveBeenCalled();
    page.refundReasonOther='搬家了無法前往';
    await page.requestRefund({order:{order_id:'43',kind:'service'},items:[]});
    expect(mutate).toHaveBeenCalledWith('/orders/43/refunds',{goodsAmount:50,shippingAmount:0,reason:'其他：搬家了無法前往'});
  });
  it('not_found lookup never clears UNKNOWN or authorizes another write', async () => {
    const pending = page.mutate('/service-orders', { quoteToken: 'synthetic' });
    const request = http.expectOne(base + '/service-orders');
    const key = request.request.headers.get('Idempotency-Key');
    request.error(new ProgressEvent('network'));
    await pending;
    const lookup = page.lookup();
    http.expectOne(base + '/requests/' + key).flush({ status: 'not_found', retryAllowed: false });
    await lookup;
    expect(page.unknown()).toBe(true);
  });
  it('綠界 parcel steps follow the parcel and hide for other orders, closed stores and problems', () => {
    const set = (ecpay: any, shipments: any[] = []) => page.shipping.set({ orderId: '9', receiverName: '', receiverPhone: '', receiverAddress: '', delivery: '', shipments, ecpay } as any);
    const at = () => page.parcelSteps()?.map((x) => (x.done ? '✓' : x.current ? '>' : '·') + x.label).join(' ');
    set(null); expect(page.parcelSteps()).toBeNull();
    set({ storePickup: true, statusKind: 'created' }); expect(at()).toBe('>準備出貨 ·已出貨 ·已到店 ·已取件');
    set({ storePickup: true, statusKind: 'shipped' }, [{ shipped_at: '2026-12-10' }]); expect(at()).toBe('✓準備出貨 >已出貨 ·已到店 ·已取件');
    set({ storePickup: true, statusKind: 'arriving' }, [{ shipped_at: '2026-12-10' }]); expect(at()).toBe('✓準備出貨 ✓已出貨 >已到店 ·已取件');
    set({ storePickup: false, statusKind: 'delivered' }, [{ shipped_at: '2026-12-10' }]); expect(at()).toBe('✓準備出貨 ✓已出貨 ✓配送中 ✓已送達');
    set({ storePickup: true, needsNewStore: true }); expect(page.parcelSteps()).toBeNull();
    set({ storePickup: true, statusKind: 'problem' }, [{ shipped_at: '2026-12-10' }]); expect(page.parcelSteps()).toBeNull();
  });
  it('renders the disabled-state message without starting business requests', async () => {
    const fixture = TestBed.createComponent(CommercePage);
    fixture.detectChanges();
    http.expectOne(base + '/capabilities').flush({ enabled: false });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('此版功能尚未啟用');
    expect(fixture.nativeElement.querySelector('table')).toBeNull();
  });
});
