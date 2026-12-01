import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting,HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute,convertToParamMap,provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../services/auth';
import { POINTS_MALL_WRITE_UI,ShippingOrder,validateShippingOrder } from '../services/points-mall-shipping';
import { PointsShippingOrder } from './shipping-order';
const order:ShippingOrder={orderId:'6',version:'1',skuId:'12',quantity:2,pointsEach:100,pointsSpent:200,policyVersion:'points-mall-shipping-bank-v1',deliveryCode:'post',shippingFee:'80.00',shippingPaymentStatus:'unpaid',fulfillmentStatus:'pending',destination:{kind:'address',recipientName:'合成會員',phone:'0900000000',county:'臺北市',district:'中正區',postalCode:'100',detail:'合成路一號',dataVersion:'synthetic'},receipt:null,cancellation:null,refundReviewRequired:false,submissionEnabled:false};
const cap={policyVersion:order.policyVersion,readEnabled:true,lookupEnabled:true,submissionEnabled:true,goodsCash:'0.00',earnPoints:0,delivery:[['pelican','宅配通','125.00','address'],['post','郵局','80.00','address'],['seven_eleven','7-11','60.00','store'],['family_mart','全家','60.00','store']].map(([code,label,fee,destination])=>({code,label,fee,destination,paymentMethod:'bank_transfer',paymentRequired:true}))};
const cancelled={orderId:'6',version:'2',shippingPaymentStatus:'unpaid',fulfillmentStatus:'cancelled',reason:'合成取消',restoredPoints:50,expiredPoints:150,refundReviewRequired:false};
describe('member cancellation offline HTTP',()=>{
 let http:HttpTestingController,login:BehaviorSubject<boolean>;
 beforeEach(()=>{login=new BehaviorSubject(false);TestBed.configureTestingModule({imports:[PointsShippingOrder],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([]),{provide:POINTS_MALL_WRITE_UI,useValue:true},{provide:ActivatedRoute,useValue:{snapshot:{paramMap:convertToParamMap({orderId:'6'})}}},{provide:AuthService,useValue:{loginStatus$:login.asObservable(),getUser:()=>({id:8})}}]});http=TestBed.inject(HttpTestingController);});
 afterEach(()=>http.verify({ignoreCancelled:true}));
 function page(value=order){const f=TestBed.createComponent(PointsShippingOrder);f.detectChanges();http.expectOne(r=>r.url.endsWith('/shipping-capabilities')).flush(cap);http.expectOne(r=>r.url.endsWith('/member/points/mall/orders/6')).flush(value);return f;}
 it('requires explicit confirmation, submits once and displays split refund without extending expiry',()=>{
  const f=page(),c=f.componentInstance;c.reason='合成取消';c.cancel();http.expectNone(r=>r.method==='POST');c.confirmed=true;c.cancel();c.cancel();
  const r=http.expectOne(r=>r.url.endsWith('/orders/6/cancel'));expect(r.request.body).toEqual({expectedVersion:'1',reason:'合成取消'});expect(r.request.headers.get('Idempotency-Key')).toBe(c.pendingKey);r.flush(cancelled);f.detectChanges();
  expect(c.result()?.restoredPoints).toBe(50);expect(c.result()?.expiredPoints).toBe(150);expect(f.nativeElement.textContent).toContain('不延長效期');c.cancel();http.expectNone(r=>r.method==='POST');
 });
 it('UNKNOWN remains locked on not_found and resolves only via the original key',()=>{
  const c=page().componentInstance;c.reason='合成取消';c.confirmed=true;c.cancel();const key=c.pendingKey;http.expectOne(r=>r.url.endsWith('/orders/6/cancel')).flush({}, {status:503,statusText:'Unknown'});expect(c.unknown()).toBe(true);c.cancel();c.load();http.expectNone(r=>r.method==='POST');
  c.lookup();http.expectOne(r=>r.url.endsWith('/cancel/by-request/'+key)).flush({status:'not_found',retryAllowed:false});expect(c.unknown()).toBe(true);
  c.lookup();http.expectOne(r=>r.url.endsWith('/cancel/by-request/'+key)).flush({status:'committed',retryAllowed:false,result:cancelled});expect(c.unknown()).toBe(false);expect(c.result()?.orderId).toBe('6');
 });
 it('a forged refund total remains UNKNOWN and cannot report cancellation success',()=>{
  const c=page().componentInstance;c.reason='合成取消';c.confirmed=true;c.cancel();http.expectOne(r=>r.url.endsWith('/orders/6/cancel')).flush({...cancelled,expiredPoints:0});expect(c.unknown()).toBe(true);expect(c.result()).toBeNull();expect(c.pendingKey).toBeTruthy();
 });
 it('shipped orders cannot be cancelled and identity changes clear private data',()=>{
  const c=page({...order,version:'3',shippingPaymentStatus:'paid',fulfillmentStatus:'shipped',receipt:{amount:'80.00',bankReceivedAt:'2026-11-13T00:00:00.000Z',confirmedAt:'2026-11-13T00:01:00.000Z'}}).componentInstance;
  expect(c.canCancel()).toBe(false);c.confirmed=true;c.reason='取消';c.cancel();http.expectNone(r=>r.method==='POST');login.next(true);expect(c.order()).toBeNull();expect(c.reason).toBe('');c.load();http.expectNone(r=>r.url.endsWith('/orders/6'));
 });
 it('member receipt validates only public fields and rejects private administrator fields',()=>{
  const paid={...order,shippingPaymentStatus:'paid',receipt:{amount:'80.00',bankReceivedAt:'2026-11-13T00:00:00.000Z',confirmedAt:'2026-11-13T00:01:00.000Z'}} as ShippingOrder;
  expect(validateShippingOrder(paid,'6',false)).toBe(paid);expect(()=>validateShippingOrder({...paid,receipt:{...paid.receipt!,reference:'sensitive',confirmedBy:'1'}},'6',false)).toThrow();
 });
});
