import { TestBed } from '@angular/core/testing';
import { HttpBackend, HttpClient, provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { WebsiteDemoBackend, WebsiteDemoStore } from './website-backend';
import { AuthService } from '../app/services/auth';
import { firstValueFrom } from 'rxjs';
import { DEMO_BUSINESS_PRODUCTS } from './business-fixtures';
import { parseProductLayout } from '../app/shared/product-content';

describe('original website with terminal synthetic transport',()=>{
 it('business demo information uses the supported flexible content contract',()=>{expect(DEMO_BUSINESS_PRODUCTS.every(p=>!!parseProductLayout(p.content_layout))).toBe(true);});
 it('news create/edit/delete are terminal mock operations and reset removes synthetic content',async()=>{
  const http=TestBed.inject(HttpClient),w=TestBed.inject(WebsiteDemoStore);w.role.set('admin');
  const news=await firstValueFrom(http.post<any>('/api/admin/news',{date:'2026-11-01',title:'合成新聞'}));
  await firstValueFrom(http.put('/api/admin/news/'+news.id,{date:'2026-11-02',title:'修改合成新聞'}));
  expect((await firstValueFrom(http.get<any[]>('/api/news')))[0].title).toBe('修改合成新聞');
  w.role.set('member');await expect(firstValueFrom(http.delete('/api/admin/news/'+news.id))).rejects.toMatchObject({status:403});
  w.role.set('admin');await firstValueFrom(http.delete('/api/admin/news/'+news.id));expect(w.news).toEqual([]);
  await firstValueFrom(http.post('/api/admin/news',{date:'2026-11-01',title:'重設前新聞'}));w.reset();expect(w.news).toEqual([]);
 });
 it('multipart reward images remain only in the mock store with separate stock',async()=>{
  const http=TestBed.inject(HttpClient),w=TestBed.inject(WebsiteDemoStore);w.role.set('admin');
  const form=new FormData();form.append('data',JSON.stringify({name:'合成圖片商品',stock:0,stockReason:'',description:'',fulfillmentType:'manual_review',pointsCost:20,perOrderLimit:2,status:'draft',shippingMode:'restricted',startsAt:null,endsAt:null}));form.append('image',new File(['mock bytes'],'mock.png',{type:'image/png'}));
  const result=await firstValueFrom(http.post<any>('/api/admin/points/catalog',form));const p=w.products.find(p=>String(p.id)===result.item.productId);
  expect(p.image).toMatch(/^data:image\/png;base64,/);expect(p.stock).toBe(0);expect(w.products[0].stock).toBe(4);
 });
 beforeEach(()=>TestBed.configureTestingModule({providers:[provideRouter([]),provideHttpClient(),{provide:HttpBackend,useClass:WebsiteDemoBackend}]}));
 it('synthetic cash, capacity and mall operator codes are globally unique',()=>{const rows=TestBed.inject(WebsiteDemoStore).products.filter(p=>p.product_code);expect(new Set(rows.map(p=>p.product_code)).size).toBe(rows.length);});
 it('business filtering is explicit and special-product purchase paths remain blocked',async()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);w.role.set('admin');
  const response=await firstValueFrom(http.get<any>('/api/admin/products?division=food'));expect(response.data.length).toBe(3);expect(response.data.every((p:any)=>p.division_slug==='food')).toBe(true);
  const before=structuredClone(w.products.find(p=>p.id===701));await expect(firstValueFrom(http.put('/api/admin/products/701',{division_slug:'food',category_id:21,name:'Should not change'}))).rejects.toMatchObject({status:409});expect(w.products.find(p=>p.id===701)).toEqual(before);
  await expect(firstValueFrom(http.post('/api/cart/add',{product_id:1101,quantity:1}))).rejects.toMatchObject({status:503});expect(w.cart).toEqual([]);
  await expect(firstValueFrom(http.post('/api/admin/orders',{items:[{product_id:1101,quantity:1}],request_key:'blocked-food-order',payment_method:'bank_transfer',receiver_name:'demo',receiver_address:'demo'}))).rejects.toMatchObject({status:503});expect(w.cashOrders).toEqual([]);
 });
 it('keeps points-only rewards out of cash catalog, but permits a physical sample mock redemption',()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);expect(w.publicCatalog().map(p=>p.id)).toEqual([701,702,901,902,1101,1102,1103,1201,1202,930]);
  http.get('/api/products/703').subscribe({error:e=>expect(e.status).toBe(404)});http.post('/api/cart/add',{product_id:703,quantity:1}).subscribe({error:e=>expect(e.status).toBe(409)});
  w.mallSettings.get('703').status='active';const before=w.s.available();expect(w.redeem('703',1,'1','sample-only-key')).toBe(801);expect(w.s.available()).toBe(before-10);expect(w.stock(w.products.find(p=>p.id===703))).toBe(9);expect(w.products[0].stock).toBe(4);
 });
 it('blocks nonphysical fulfillment in mock quote and submit even with free shipping configured',()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);Object.assign(w.mallSettings.get('704'),{status:'active',shippingMode:'free'});
  http.post<any>('/api/member/points/redemptions/quote',{productId:'704',quantity:1,addressId:'1'}).subscribe(q=>expect(q.blockers).toContain('FULFILLMENT_POLICY_UNRESOLVED'));
  const balance=w.s.available();expect(w.redeem('704',1,'1','coupon-blocked-key')).toBeNull();expect(w.s.available()).toBe(balance);expect(w.orders()).toEqual([]);
 });
 it('admin guest orders stay out of member history and never earn member points',()=>{
  const http=TestBed.inject(HttpClient),w=TestBed.inject(WebsiteDemoStore);w.reset('normal');w.role.set('admin');
  http.post('/api/admin/orders',{payment_method:'bank_transfer',receiver_name:'Synthetic guest',receiver_address:'Synthetic address',items:[{product_id:701,quantity:1}]},{headers:{'Idempotency-Key':'admin-guest-only'}}).subscribe();
  expect(w.cashOrders[0].user_id).toBeNull();w.completeOrder(900);expect(w.s.pending()).toBe(0);
  w.role.set('member');http.get<any[]>('/api/orders/my').subscribe(rows=>expect(rows).toEqual([]));
 });
 it('uses real session service and guards without a backend or production permission override',()=>{
  const auth=TestBed.inject(AuthService),w=TestBed.inject(WebsiteDemoStore);
  auth.restoreSession().subscribe();expect(auth.getUser().id).toBe(1000);expect(auth.getUser().role).toBe('member');
  w.role.set('anonymous');auth.restoreSession().subscribe({error:e=>expect(e.status).toBe(401)});expect(auth.getUser()).toBeNull();
  w.role.set('admin');auth.restoreSession().subscribe();expect(auth.getUser().role).toBe('admin');
 });
 it('never delegates API, external transport, LINE or actual redemption submission',()=>{
  const http=TestBed.inject(HttpClient);
  for(const url of ['/api/member/points/redemptions','/api/line/bind','https://example.com/api/orders'])http.post(url,{}).subscribe({next:()=>{throw Error('must be blocked');},error:e=>expect(e.status).toBe(503)});
  http.get('/api/admin/orders').subscribe({error:e=>expect(e.status).toBe(403)});
 });
 it('keeps normal cart/checkout results idempotent and completion adds pending points once',()=>{
  const http=TestBed.inject(HttpClient),w=TestBed.inject(WebsiteDemoStore);w.reset('normal');
  http.post('/api/cart/add',{product_id:701,quantity:1}).subscribe();
  const body={payment_method:'cash_on_delivery',receiver_name:'合成收件人',receiver_address:'合成地址'},opts={headers:{'Idempotency-Key':'cash-demo-key'}};
  http.post<any>('/api/orders',body,opts).subscribe(r=>expect(r.order_id).toBe(900));http.post('/api/orders',body,opts).subscribe();
  expect(w.cashOrders.length).toBe(1);expect(w.products[0].stock).toBe(3);expect(w.cart).toEqual([]);expect(w.s.available()).toBe(0);
  w.completeOrder(900);w.completeOrder(900);expect(w.s.pending()).toBe(90);expect(w.s.available()).toBe(0);w.mature();w.mature();expect(w.s.pending()).toBe(0);expect(w.s.available()).toBe(90);
 });
 it('allows repeated independent mock redemptions while preserving stock, balance and snapshots',()=>{
  const w=TestBed.inject(WebsiteDemoStore),k1='demo-first-request-key',k2='demo-second-request-key';
  w.mallSettings.set('1702',{...w.mallSettings.get('1701'),pointsCost:60});
  const first=w.redeem('1701',1,'2',k1);expect(first).toBe(801);const snapshot=structuredClone(w.orders()[0]);
  w.addresses[1].detail='另一個合成地址';expect(w.redeem('1701',1,'2',k1)).toBe(801);expect(w.redeem('1701',2,'2',k1)).toBeNull();
  expect(w.redeem('1702',1,'1',k2)).toBe(802);expect(w.s.available()).toBe(0);expect(w.stock(w.products.find(p=>p.id===1701))).toBe(3);expect(w.stock(w.products.find(p=>p.id===1702))).toBe(2);expect(w.products[0].stock).toBe(4);expect(w.products[1].stock).toBe(3);
  expect(w.orders()[1]).toEqual(snapshot);expect(w.orders().length).toBe(2);expect(w.redeem('1701',1,'1','no-points-request-key')).toBeNull();expect(w.orders().length).toBe(2);
 });
 it('unknown result requires explicit original-key lookup and never causes another debit',()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);w.reset('unknown');w.redeem('1701',1,'1','demo-unknown-request-key');
  expect(w.s.outcome()).toBe('unknown');expect(w.redeem('1701',1,'1','a-second-request-key')).toBeNull();const amount=w.s.available();
  http.get<any>('/api/member/points/redemptions/by-request/wrong-request-key').subscribe(r=>expect(r.status).toBe('not_found'));expect(w.s.outcome()).toBe('unknown');
  http.get<any>('/api/member/points/redemptions/by-request/demo-unknown-request-key').subscribe(r=>expect(r.result.orderId).toBe(801));expect(w.s.outcome()).toBe('committed');expect(w.s.available()).toBe(amount);expect(w.orders().length).toBe(1);
 });
 it('resets scenario data deterministically and never repairs a reconciliation difference',()=>{
  const w=TestBed.inject(WebsiteDemoStore);w.reset('audit');expect(w.s.audit().ok).toBe(false);const amount=w.s.available();expect(w.s.audit().issues[0].account).toBe(amount+5);expect(w.s.available()).toBe(amount);
  w.reset('stock');expect(w.catalog().every(p=>p.stock===0)).toBe(true);expect(w.redeem('1701',1,'1','stock-request-key')).toBeNull();expect(w.s.order()).toBeNull();
  w.reset();expect(w.s.available()).toBe(100);expect(w.cashOrders).toEqual([]);expect(w.requests.size).toBe(0);
 });
 it('cannot rewrite a points order as paid or cancelled through existing cash actions',()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);w.redeem('1701',1,'1','safe-points-key');w.role.set('admin');
  http.put('/api/admin/orders/801/status',{payment_status:'已付款',order_status:'已取消'}).subscribe({error:e=>expect(e.status).toBe(409)});
  const o=w.orders()[0];expect(o.payment_status).toBe('不適用');expect(o.paid_at).toBeNull();expect(o.order_status).toBe('已成立');expect(o.redemption.shipping_payment_status).toBe('not_required');
 });
 it('returns a complete notification snapshot after marking a synthetic reminder read',()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);w.reset('expiring');
  http.get<any>('/api/member/notifications').subscribe(r=>expect(r.unreadCount).toBe(1));
  http.post<any>('/api/member/notifications/30/read',{}).subscribe(r=>{expect(r.items.length).toBe(1);expect(r.items[0].readAt).toBeTruthy();expect(r.unreadCount).toBe(0);});
  http.get<any>('/api/member/notifications?category=shipment').subscribe(r=>expect(r.items).toEqual([]));
 });
 it('persists existing product form fields only in memory while keeping point-order snapshots',()=>{
  const w=TestBed.inject(WebsiteDemoStore),http=TestBed.inject(HttpClient);w.redeem('1701',1,'1','product-snapshot-request');const old=structuredClone(w.orders()[0]);w.role.set('admin');
  const data=new FormData();data.set('name','修改合成商品');data.set('price','1200');data.set('stock','8');
  http.put('/api/admin/products/701',data).subscribe();expect(w.products[0].name).toBe('修改合成商品');expect(w.products[0].price).toBe(1200);expect(w.stock(w.products[0])).toBe(8);expect(w.orders()[0]).toEqual(old);
 });
});
