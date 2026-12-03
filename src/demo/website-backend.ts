// POINTS_EXECUTIVE_DEMO_ONLY. Terminal in-memory adapter for the existing website.
import { Injectable, inject, signal } from '@angular/core';
import { HttpBackend, HttpRequest, HttpResponse, HttpErrorResponse } from '@angular/common/http';
import { of, throwError, Observable, NEVER } from 'rxjs';
import { PUBLIC_CATALOG_DEMO, PUBLIC_DIVISIONS_DEMO, demoCatalogPage } from './public-catalog-fixtures';
import { DemoState } from './state';
import { parseProductLayout } from '../app/shared/product-content';
import { variantInputError } from '../app/shared/product-variants';
import { DEMO_BUSINESS_GROUPS, DEMO_BUSINESS_CATEGORIES, DEMO_BUSINESS_PRODUCTS, DEMO_LEGACY_DIVISIONS } from './business-fixtures';
import { RECIPIENT_AREAS } from '../app/member/address-fields';
import { ADDRESS_DATA_VERSION } from '../app/member/taiwan-postal-areas';
import { categoryFor } from '../app/orders/order-category';
import { DEMO_FIXTURES } from './fixtures';
import { DEFAULT_HOME_BANNERS } from '../app/services/home-banners';
import { DemoSkuCart } from './sku-cart-demo';
import { DemoSkuPoints } from './sku-points-demo';
import { DemoSkuOrders,demoStockFamily } from './sku-orders-demo';
import { DEMO_CATEGORY_GROUPS, DEMO_CATEGORIES, DEMO_REWARD_PRODUCTS, DEMO_VARIANT_PRODUCTS } from './catalog-fixtures';

@Injectable({providedIn:'root'})
export class WebsiteDemoStore {
 catalogV2=signal(false);catalogV2Scenario=signal('complete');
 cartV2=signal(false);skuCart=new DemoSkuCart();
 orderV2=signal(false);skuOrders:DemoSkuOrders|null=null;
 pointsV2=signal(false);skuPoints=new DemoSkuPoints();
 s=inject(DemoState);
 role=signal<'member'|'admin'|'anonymous'>('member');
 user={id:1000,name:'合成展示會員',email:'demo@example.invalid',phone:'0900000000',status:'active'};
 products:any[]=[]; cart:any[]=[]; cashOrders:any[]=[]; addresses:any[]=[];
 skuScenario=signal('different');
 news:any[]=[]; nextNews=1;
 contentTemplates:any[]=[]; nextContentTemplate=1;
 banners:any[]=[]; nextBanner=6;
 mallSettings=new Map<string,any>();
 groups:any[]=[]; categoryRows:any[]=[]; nextGroup=4;nextCategory=4;
 requests=new Map<string,{body:string;result:any}>(); read=new Set<string>(); pointsSnapshot:any=null; priorRedemptions:any[]=[];
 constructor(){this.reset();try{const role=sessionStorage.getItem('chengyi.demo.role');if(role==='admin'||role==='member'||role==='anonymous')this.role.set(role);}catch{/* No storage is required for the terminal mock. */}}
 reset(scenario:Parameters<DemoState['reset']>[0]='redeem'){
  this.catalogV2.set(false);this.catalogV2Scenario.set('complete');
  this.cartV2.set(false);this.skuCart=new DemoSkuCart();
  this.orderV2.set(false);this.skuOrders=null;
  this.pointsV2.set(false);this.skuPoints=new DemoSkuPoints();
  this.skuScenario.set('different');
  this.s.reset(scenario);this.cart=[];this.cashOrders=[];this.requests.clear();this.read.clear();this.pointsSnapshot=null;this.priorRedemptions=[];
  this.news=[];this.nextNews=1;this.contentTemplates=[];this.nextContentTemplate=1;
  this.banners=structuredClone(DEFAULT_HOME_BANNERS);this.nextBanner=6;
  this.groups=structuredClone(DEMO_CATEGORY_GROUPS);this.categoryRows=structuredClone(DEMO_CATEGORIES);this.nextGroup=4;this.nextCategory=4;
  this.user={id:1000,name:'合成展示會員',email:'demo@example.invalid',phone:'0900000000',status:'active'};
  this.products=DEMO_FIXTURES.products.map((p,i)=>({id:Number(p.id),name:p.name,price:i?6000:10000,stock:p.stock,category:'保養系列',category_id:1,category_slug:'care',status:'active',isHot:1,image:'demo-'+p.id+'.svg',description:'合成商品，僅供展示操作。',specification:'展示規格',storage:'展示保存方式',usage:'展示使用說明',notice:'非真實交易'}));
  this.mallSettings.clear();const initial=DEMO_FIXTURES.products[0];this.mallSettings.set(initial.id,{pointsCost:initial.points,status:'active',perOrderLimit:this.s.policy.perOrderLimit,shippingMode:'free',shippingFee:null,freeShippingMinPoints:null,startsAt:null,endsAt:null});
  this.products.forEach((p,i)=>Object.assign(p,{catalog_visibility:'public',fulfillment_type:'physical',member_price:i?5400:9000}));
  this.products.forEach(p=>p.product_code='CY-DEMO-'+p.id);
  for(const [index,fixture] of DEMO_FIXTURES.products.entries()){const cash=this.products[index],id=Number(fixture.id)+1000;this.products.push({...cash,id,product_code:'CY-MALL-'+id,catalog_visibility:'points_only',stock:index===0?4:3});this.mallSettings.set(String(id),{pointsCost:fixture.points,status:index===0?'active':'draft',perOrderLimit:2,shippingMode:'free',shippingFee:null,freeShippingMinPoints:null,startsAt:null,endsAt:null});}
  for(const reward of DEMO_REWARD_PRODUCTS){const category=this.categoryRows.find(c=>c.id===reward.category_id)!;this.products.push({...reward,category:category.name,category_slug:category.slug,price:0,status:'active',isHot:0,catalog_visibility:'points_only',image:'demo-701.svg',description:'商城專用合成兌換品，非真實交易',specification:'展示規格',storage:'',usage:'',notice:'非實體履約尚未開放'});this.mallSettings.set(String(reward.id),{pointsCost:reward.pointsCost,status:'draft',perOrderLimit:2,shippingMode:reward.fulfillment_type==='physical'?'free':'restricted',shippingFee:null,freeShippingMinPoints:null,startsAt:null,endsAt:null});}
  const area=RECIPIENT_AREAS[0];
  this.groups.forEach(g=>g.division_slug='beauty');this.categoryRows.forEach(c=>c.division_slug='beauty');
  this.groups.push(...structuredClone(DEMO_BUSINESS_GROUPS));this.categoryRows.push(...structuredClone(DEMO_BUSINESS_CATEGORIES));
  this.nextGroup=Math.max(...this.groups.map(g=>g.id))+1;this.nextCategory=Math.max(...this.categoryRows.map(c=>c.id))+1;
  this.products.push(...DEMO_VARIANT_PRODUCTS.map(p=>({...p,category:'保養系列',category_id:1,category_slug:'care',status:'active',isHot:0,catalog_visibility:'public',fulfillment_type:'physical',description:'合成規格商品，非真實交易'})));
  this.products.forEach(p=>p.division_slug=DEMO_LEGACY_DIVISIONS[String(p.id)]||null);
  this.products.push(...structuredClone(DEMO_BUSINESS_PRODUCTS).map(p=>({...p,category:this.categoryRows.find(c=>c.id===p.category_id)!.name})));
  this.addresses=DEMO_FIXTURES.addresses.map((a,i)=>({id:i+1,version:1,isDefault:i===0,recipientName:a.name,phone:'0900000000',county:area.county,district:area.district,postalCode:area.postalCode,detail:'合成展示地址 '+(i+1)+' 號（非真實收件處）',dataVersion:ADDRESS_DATA_VERSION}));
 }
 categories(){return this.categoryRows.map(c=>{const g=this.groups.find(g=>g.id===c.group_id);return {...c,group_name:g?.name||null,group_slug:g?.slug||null,group_is_active:g?.is_active,group_show_in_nav:g?.show_in_nav,group_sort_order:g?.sort_order,product_count:this.products.filter(p=>p.category_id===c.id).length};}).sort((a,b)=>a.sort_order-b.sort_order||a.id-b.id);}
 stock(p:any){return (this.s.scenario()==='stock'?0:p.stock)-this.priorRedemptions.reduce((n,o)=>n+o.items.filter((i:any)=>i.product_id===p.id).reduce((q:number,i:any)=>q+i.quantity,0),0)-(this.s.order()?.productId===String(p.id)?this.s.order()!.quantity:0);}
 catalog(){return this.products.filter(p=>p.status==='active').map(p=>({...p,category:this.categoryRows.find(c=>c.id===p.category_id)?.name||p.category,stock:this.stock(p)}));}
 publicCatalog(){return this.catalog().filter(p=>(p.catalog_visibility??'public')==='public'&&(p.fulfillment_type??'physical')==='physical');}
 mallAvailable(p:any){const c=this.mallSettings.get(String(p.id)),now=Date.parse(this.s.clock());return p.catalog_visibility==='points_only'&&!!c&&c.status==='active'&&(!c.startsAt||Date.parse(c.startsAt)<=now)&&(!c.endsAt||Date.parse(c.endsAt)>now);}
 mall(p:any){const c=this.mallSettings.get(String(p.id))!;return {productId:String(p.id),name:p.name,image:p.image,category:p.category,fulfillmentType:p.fulfillment_type||'physical',pointsCost:c.pointsCost,perOrderLimit:c.perOrderLimit,inStock:this.stock(p)>0,stockIsAdvisory:true,shipping:{mode:p.fulfillment_type==='manual_review'?'restricted':c.shippingMode,fee:c.shippingMode==='free'?0:c.shippingFee,freeShippingMinPoints:c.freeShippingMinPoints,redeemable:c.shippingMode==='free'&&p.fulfillment_type!=='manual_review'},eligibility:{canRedeem:false,reason:this.stock(p)<=0?'OUT_OF_STOCK':this.s.available()<c.pointsCost?'POINTS_INSUFFICIENT':'REDEMPTION_NOT_OPEN'}};}
 standing(){return this.role()==='anonymous'?{loggedIn:false,status:'anonymous'}:{loggedIn:true,status:'ok',available:this.s.available(),debt:0};}
 orders(){
  const o=this.s.order();if(!o)return [...this.priorRedemptions,...this.cashOrders];
  const address=this.addresses.find(a=>DEMO_FIXTURES.addresses.find(x=>x.text===o.address)?.id===String(a.id))||this.addresses[0];
  if(!this.pointsSnapshot)this.pointsSnapshot={id:801,user_id:1000,user_name:this.user.name,receiver_name:address.recipientName,receiver_phone:address.phone,receiver_email:this.user.email,receiver_address:`${address.postalCode} ${address.county}${address.district}${address.detail}`,total_amount:0,order_status:o.status,payment_status:'不適用',payment_method:'points',order_type:'points_redemption',created_at:this.s.clock(),paid_at:null,shipped_at:null,completed_at:null,dispatch_version:'a'.repeat(64),payments:[],items:[{product_id:Number(o.productId),product_name:o.name,quantity:o.quantity,price:0,subtotal:0}],redemption:{product_name_snapshot:o.name,quantity:o.quantity,points_each:o.pointsEach,points_spent:o.points,debit_txn_id:'DEMO-T-003',shipping_mode:'free',shipping_fee:0,shipping_payment_status:'not_required'},shipments:[]};
  const points={...this.pointsSnapshot,order_status:o.status,shipped_at:o.tracking?this.pointsSnapshot.created_at:null,shipments:o.tracking?[{id:1,order_id:801,carrier_name:'展示物流',carrier_code:'demo',tracking_number:o.tracking,tracking_url:'',logistics_status:'運送中',shipped_at:this.pointsSnapshot.created_at}]:[]};
  return [points,...this.priorRedemptions,...this.cashOrders];
 }
 redeem(productId:string,quantity:number,addressId:string,key:string){
  const input=JSON.stringify({productId,quantity,addressId}),prior=this.requests.get(key);
  if(prior){if(prior.body!==input){this.s.error.set('同一模擬請求鍵內容不同，拒絕重複兌換。');return null;}return prior.result.orderId as number;}
  if(this.s.outcome()==='unknown'){this.s.error.set('請先查詢原請求鍵，不可重複提交。');return null;}
  const p=this.products.find(p=>String(p.id)===productId&&p.status==='active'),a=this.addresses.find(a=>String(a.id)===addressId),config=this.mallSettings.get(productId),f=config?{points:config.pointsCost}:null;
  if(!p||p.catalog_visibility!=='points_only'||!f||!a||!this.mallAvailable(p)||(p.fulfillment_type??'physical')!=='physical'||config.shippingMode!=='free'||!Number.isSafeInteger(quantity)||quantity<1||quantity>config.perOrderLimit){this.s.error.set('合成商品、數量、配送設定、履約方式或地址無效。');return null;}
  if(this.stock(p)<quantity||this.s.available()<quantity*f.points){this.s.error.set('合成庫存或點數不足，未建立訂單。');return null;}
  if(this.s.order())this.priorRedemptions.unshift(structuredClone(this.orders()[0]));
  const id=801+this.priorRedemptions.length,points=quantity*f.points;
  this.s.transactions.update(t=>[...t,{id:'DEMO-DEBIT-'+id,label:'模擬兌換扣點 #'+id,pending:0,available:-points,at:this.s.clock()}]);
  this.s.order.set({id:'DEMO-R-'+id,key,productId,name:p.name,quantity,pointsEach:f.points,points,address:`${a.postalCode} ${a.county}${a.district}${a.detail}`,shippingFee:0,shippingPaymentStatus:'not_required',status:'已成立',tracking:null});
  this.pointsSnapshot=null;const order=this.orders()[0];order.id=id;order.redemption.debit_txn_id='DEMO-DEBIT-'+id;order.receiver_name=a.recipientName;order.receiver_phone=a.phone;order.receiver_address=this.s.order()!.address;this.pointsSnapshot=structuredClone(order);
  this.requests.set(key,{body:input,result:{orderId:id}});this.s.outcome.set(this.s.scenario()==='unknown'?'unknown':'committed');this.s.error.set('');return id;
 }
 mature(){const n=this.s.pending();if(n>0){const latest=Math.max(...this.s.transactions().filter(t=>t.pending>0).map(t=>new Date(t.at).getTime()+this.s.policy.maturityDays*86400000));this.s.clock.set(new Date(Math.max(new Date(this.s.clock()).getTime(),latest)).toISOString());this.s.transactions.update(t=>[...t,{id:'DEMO-M-'+t.length,label:'展示時鐘前進：點數生效',pending:-n,available:n,at:this.s.clock()}]);}}
 completeOrder(id:number){const o=this.cashOrders.find(x=>x.id===id);if(!o||o.completed_at)return;o.order_status='已完成';o.completed_at=this.s.clock();if(o.user_id!==this.user.id)return;const reward=Math.floor(o.total_amount/this.s.policy.perAmount)*this.s.policy.earnPoints;this.s.transactions.update(t=>[...t,{id:'DEMO-E-'+id,label:'完成合成現金訂單 #'+id,pending:reward,available:0,at:this.s.clock()}]);}
}

@Injectable()
export class WebsiteDemoBackend implements HttpBackend {
 store=inject(WebsiteDemoStore);
 handle(req:HttpRequest<any>):Observable<any>{
  // No delegate, XHR, fetch, cookies, database, sender or persistent storage.
  const u=new URL(req.urlWithParams,'http://demo.invalid'),path=u.pathname,m=req.method,b=req.body||{},w=this.store,s=w.s;
  const ok=(body:any)=>of(new HttpResponse({status:200,body:structuredClone(body)}));
  const fail=(status=503,message='此操作未提供展示模擬；不會連線正式服務。')=>throwError(()=>new HttpErrorResponse({status,error:{code:'DEMO_ONLY_BLOCKED',message}}));
  if(u.origin!=='http://demo.invalid')return fail();
  if(path==='/api/v2/points-mall/capabilities'&&m==='GET')return ok({readEnabled:w.pointsV2(),offerWriteEnabled:w.pointsV2()&&w.role()==='admin',lookupEnabled:w.pointsV2(),submissionEnabled:false});
  if(path.startsWith('/api/v2/points-mall/')||path.startsWith('/api/v2/admin/points/sku-offers')||path.startsWith('/api/v2/member/points/sku-')||path==='/api/v2/demo/sku-redemptions'){
   if(!w.pointsV2())return fail();
   const owner=String(w.user.id),model=w.skuPoints;
   try{
    if(path==='/api/v2/points-mall/families'&&m==='GET')return ok(model.list());
    if(path==='/api/v2/admin/points/sku-offers'&&m==='GET')return w.role()==='admin'?ok(model.list()):fail(403);
    if(path==='/api/v2/member/points/sku-redemptions'&&m==='POST')return fail(503,'正式兌換尚未開放');
    if(path.startsWith('/api/v2/admin/points/sku-offers/')&&m==='PUT')return ok(model.save(path.split('/').pop()!,b,w.role(),req.headers.get('Idempotency-Key')||''));
    if(w.role()!=='member')return fail(403,'請切換為合成會員');
    if(path==='/api/v2/member/points/sku-quote'&&m==='POST')return ok(model.preview(owner,b,w.addresses));
    if(path==='/api/v2/demo/sku-redemptions'&&m==='POST')return ok(model.redeem(owner,b,req.headers.get('Idempotency-Key')||'',w.addresses));
    if(path.startsWith('/api/v2/member/points/sku-redemptions/by-request/')&&m==='GET')return ok(model.lookup(owner,path.split('/').pop()!));
   }catch(e){return fail(409,(e as Error).message);}
   return fail();
  }
  if(path==='/api/v2/catalog/capabilities'&&m==='GET')return ok({source:w.catalogV2()?'v2':'legacy',readEnabled:w.catalogV2(),checkoutAllowed:false});
  if(path==='/api/v2/cart/capabilities'&&m==='GET')return ok({cartEnabled:w.cartV2(),checkoutAllowed:false});
  if(path==='/api/v2/orders/capabilities'&&m==='GET')return ok({checkoutEnabled:w.orderV2(),serviceCheckoutEnabled:false});
  if(path==='/api/v2/orders'||path.startsWith('/api/v2/orders/')){
   if(!w.orderV2())return fail(503,'SKU 訂單尚未開放');if(w.role()==='anonymous')return fail(401);if(w.role()!=='member')return fail(403,'管理員買方尚未核准');
   w.skuOrders??=new DemoSkuOrders(w.skuCart,w.cashOrders);const owner=String(w.user.id),key=req.headers.get('Idempotency-Key')||'';
   try{if(path==='/api/v2/orders'&&m==='POST')return ok(w.skuOrders.create(owner,b,key));const lookup=path.match(/^\/api\/v2\/orders\/(cancellations\/)?by-request\/([^/]+)$/);if(lookup&&m==='GET')return ok(w.skuOrders.lookup(owner,lookup[2],!!lookup[1]));const order=path.match(/^\/api\/v2\/orders\/(\d+)(\/cancel)?$/);if(order&&m==='GET'&&!order[2])return ok(w.skuOrders.detail(owner,order[1]));if(order&&m==='POST'&&order[2])return ok(w.skuOrders.cancel(owner,order[1],b,key));return fail(404);
   }catch(e:any){return throwError(()=>new HttpErrorResponse({status:e.status||503,error:{message:e.message,outcome:e.outcome}}));}
  }
  if(path==='/api/v2/cart'||path.startsWith('/api/v2/cart/')||path==='/api/v2/checkout/quote'){
   if(!w.cartV2())return fail(503,'SKU 購物車尚未開放');if(w.role()==='anonymous')return fail(401);if(w.role()==='admin')return fail(403,'管理員買方資格尚未核准');
   const owner=String(w.user.id);
   if(m==='GET'&&path.startsWith('/api/v2/cart/requests/')){const prior=w.skuCart.requests.get(owner+':'+path.split('/').pop());return ok(prior?{status:'committed',result:prior.result,retryAllowed:false}:{status:'not_found',retryAllowed:false});}
   try{if(m==='GET'&&path==='/api/v2/cart')return ok(w.skuCart.view(owner));
    const match=path.match(/^\/api\/v2\/cart\/items\/(\d+)$/);
    if(m==='PUT'&&(match||path==='/api/v2/cart/merge'))return ok(w.skuCart.mutate(owner,{items:match?[{skuId:match[1],quantity:b.quantity}]:b.items,expectedRevision:b.expectedRevision},req.headers.get('Idempotency-Key')||''));
    if(m==='POST'&&path==='/api/v2/checkout/quote'){const q=w.skuCart.quote(owner,b);return q.status===409?throwError(()=>new HttpErrorResponse({status:409,error:q.result})):ok(q.result);}
   }catch(e:any){return throwError(()=>new HttpErrorResponse({status:e.status||503,error:{message:e.message,outcome:e.outcome}}));}return fail(404);
  }
  if(path.startsWith('/api/v2/')){
   if(m!=='GET'||!w.catalogV2())return fail(503,'新目錄展示尚未開啟；沒有正式寫入。');
   if(path==='/api/v2/business-divisions')return ok({items:PUBLIC_DIVISIONS_DEMO});
   if(path==='/api/v2/catalog/families'){if(w.catalogV2Scenario()==='error')return fail(503,'合成目錄載入錯誤');if(w.catalogV2Scenario()==='loading')return NEVER;const page=demoCatalogPage(u.searchParams,w.catalogV2Scenario()==='empty');return ok(w.orderV2()?{...page,items:page.items.map(f=>demoStockFamily(f,w.skuCart.stockOverrides))}:page);}
   const familyMatch=path.match(/^\/api\/v2\/catalog\/families\/([1-9]\d*)(?:\/skus\/([1-9]\d*))?$/);
   if(familyMatch){const source=PUBLIC_CATALOG_DEMO.find(f=>f.familyId===familyMatch[1]);if(!source)return fail(404);const f=w.orderV2()?demoStockFamily(source,w.skuCart.stockOverrides):source;if(familyMatch[2]){const sku=f.skus.find(s=>s.skuId===familyMatch[2]);return sku?ok({familyId:f.familyId,sku}):fail(404);}return ok(f);}
   const legacyMatch=path.match(/^\/api\/v2\/catalog\/skus\/([1-9]\d*)\/family$/);
   if(legacyMatch){const f=PUBLIC_CATALOG_DEMO.find(f=>f.skus.some(s=>s.skuId===legacyMatch[1]));return f?ok({source:'v2',family:w.orderV2()?demoStockFamily(f,w.skuCart.stockOverrides):f,selectedSkuId:legacyMatch[1]}):ok({source:'legacy',skuId:legacyMatch[1]});}
   return fail(404);
  }
  if(path==='/api/logout'&&m==='POST'){w.role.set('anonymous');return ok({});}
  if(path==='/api/login'&&m==='POST'){w.role.set('member');return ok({message:'僅登入合成展示會員'});}
  if(path==='/api/me')return w.role()==='anonymous'?fail(401,'請使用展示工具列登入合成會員。'):ok({user:{...w.user,role:w.role()}});
  if(path==='/api/csrf-token')return ok({token:'DEMO-NO-NETWORK'});
  if(path.startsWith('/api/admin/')&&w.role()!=='admin')return fail(403,'僅限展示管理員。');
  if(path==='/api/home-banners'&&m==='GET')return ok({items:w.banners.filter(x=>x.active).sort((a,b)=>a.sortOrder-b.sortOrder||Number(a.id)-Number(b.id))});
  if(path==='/api/admin/home-banners/reorder'&&m==='PUT'){
   const items=b.items;
   if(!Array.isArray(items)||!items.length||items.length>1000||items.some(x=>!x||!/^[1-9]\d{0,19}$/.test(String(x.id))||!/^[1-9]\d{0,9}$/.test(String(x.version)))||new Set(items.map(x=>String(x.id))).size!==items.length)return fail(400,'排序資料無效');
   if(items.length!==w.banners.length||items.some(x=>!w.banners.some(row=>row.id===String(x.id)&&row.version===Number(x.version))))return fail(409,'輪播資料已變更，請重新讀取後排序');
   w.banners=items.map((x,index)=>({...w.banners.find(row=>row.id===String(x.id)),sortOrder:(index+1)*10,version:Number(x.version)+1}));
   return ok({items:w.banners.map(({id,sortOrder,version})=>({id,sortOrder,version})),message:'輪播順序已儲存'});
  }
  if(/^\/api\/admin\/home-banners(?:\/\d+)?$/.test(path)){
   if(req.body instanceof FormData){
    const data:any={};req.body.forEach((v,k)=>{if(k!=='image')data[k]=v;});
    const file=req.body.get('image');
    if(!file)return this.handle(req.clone({body:data}));
    if(!(file instanceof File)||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)return fail(400,'圖片格式或大小錯誤');
    return new Observable<any>(subscriber=>{const reader=new FileReader();let inner:any;reader.onload=()=>{inner=this.handle(req.clone({body:{...data,demoImage:String(reader.result)}})).subscribe(subscriber);};reader.onerror=()=>subscriber.error(new HttpErrorResponse({status:400,error:{message:'圖片讀取失敗'}}));reader.readAsDataURL(file);return()=>{if(reader.readyState===FileReader.LOADING)reader.abort();inner?.unsubscribe();};});
   }
   if(m==='GET')return ok({items:[...w.banners].sort((a,b)=>a.sortOrder-b.sortOrder||Number(a.id)-Number(b.id))});
   const key=path.split('/')[4],row=w.banners.find(x=>x.id===key);
   if(m!=='POST'&&(!row||Number(b.version)!==row.version))return fail(row?409:404,'輪播已更新或不存在，請重新讀取');
   if(m==='DELETE'){w.banners=w.banners.filter(x=>x.id!==key);return ok({});}
   if(!['POST','PUT'].includes(m))return fail(405);
   if(typeof b.alt!=='string'||!b.alt.trim()||b.alt.trim().length>150||!/^\d{1,10}$/.test(String(b.sortOrder))||Number(b.sortOrder)>2147483647||![true,false,'true','false'].includes(b.active))return fail(400,'輪播欄位無效');
   if(m==='POST'&&!b.demoImage)return fail(400,'請上傳輪播圖片');
   const item={id:row?.id||String(w.nextBanner++),image:b.demoImage||row?.image,alt:b.alt.trim(),sortOrder:Number(b.sortOrder),active:b.active===true||b.active==='true',version:(row?.version||0)+1};
   if(row)w.banners=w.banners.filter(x=>x.id!==key);w.banners.push(item);return ok({id:item.id});
  }
  if(/^\/api\/admin\/points\/catalog(\/\d+)?$/.test(path) && req.body instanceof FormData){
   const file=req.body.get('image');let data:any;
   try{data=JSON.parse(String(req.body.get('data')));}catch{return fail(400,'商品格式錯誤');}
   if(!(file instanceof File)||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)return fail(400,'圖片格式或大小錯誤');
   return new Observable<any>(subscriber=>{
    const reader=new FileReader();let inner:any;
    reader.onload=()=>{inner=this.handle(req.clone({body:{...data,demoImage:String(reader.result)}})).subscribe(subscriber);};
    reader.onerror=()=>subscriber.error(new HttpErrorResponse({status:400,error:{message:'示範圖片讀取失敗'}}));
    reader.readAsDataURL(file);
    return ()=>{if(reader.readyState===FileReader.LOADING)reader.abort();inner?.unsubscribe();};
   });
  }
  if(/^\/api\/(member|user|orders|cart|payments|line)(\/|$)/.test(path)&&w.role()==='anonymous')return fail(401);
  // Production submission URL stays blocked even inside the terminal adapter.
  if(path==='/api/member/points/redemptions'&&m!=='GET')return fail();
  if(path==='/api/user'&&m==='GET')return ok(w.user);
  if(path==='/api/member/profile'&&m==='PATCH'){w.user={...w.user,name:b.name,phone:b.phone};return ok(w.user);}
  if(path==='/api/line/status'&&m==='GET')return ok({linked:false,notifications_enabled:false,friendship_confirmed_at:null});
  if(path.startsWith('/api/line/')&&m!=='GET')return fail(503,'展示不進行 LINE 綁定、傳送或解除。');
  if(path==='/api/products'&&m==='GET')return ok(w.publicCatalog());
  if(path==='/api/products/recommend')return ok(w.publicCatalog());
  if(/^\/api\/products\/\d+\/detail-images$/.test(path)){const product=w.publicCatalog().find(p=>p.id===Number(path.split('/')[3]));return ok((product?.demo_detail_images||[]).map((image:string,i:number)=>({id:i+1,image,sort_order:i})));}
  if(/^\/api\/products\/\d+$/.test(path)&&m==='GET'){const p=w.publicCatalog().find(p=>p.id===Number(path.split('/').pop()));return p?.demo_detail_error?fail(503,'合成規格讀取錯誤'):p?ok(p):fail(404);}
  const groupPath=path.match(/^\/api\/(admin\/)?product-category-groups(?:\/([^/]+))?$/);
  if(groupPath){
   const admin=!!groupPath[1],key=groupPath[2];
   if(m==='GET'){
    if(!key)return ok(w.groups.filter(g=>admin||g.is_active).map(g=>({...g,category_count:w.categoryRows.filter(c=>c.group_id===g.id).length})).sort((a,b)=>a.sort_order-b.sort_order||a.id-b.id));
    const g=w.groups.find(g=>admin?g.id===Number(key):g.slug===decodeURIComponent(key));return g?ok(g):fail(404,'找不到母分類');
   }
   if(!admin)return fail();
   const row=w.groups.find(g=>g.id===Number(key));
   if(m==='DELETE'){if(!row)return fail(404);if(w.categoryRows.some(c=>c.group_id===row.id))return fail(409,'母分類仍有子分類，請先移轉');w.groups=w.groups.filter(g=>g!==row);return ok({});}
   if(m!=='POST'&&m!=='PUT')return fail();
   if(m==='PUT'&&!row)return fail(404);
   if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>50||/[\u0000-\u001f\u007f]/.test(b.name)||!Number.isSafeInteger(b.sort_order)||b.sort_order<0||b.sort_order>2147483647||typeof b.is_active!=='boolean'||typeof b.show_in_nav!=='boolean')return fail(400,'請檢查母分類名稱、排序及顯示設定');
   if(!row&&(typeof b.slug!=='string'||b.slug.length>80||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b.slug)))return fail(400,'請使用小寫英文網址');
   if(row&&b.slug!==undefined&&b.slug!==row.slug)return fail(400,'既有 slug 不可修改');
   if(w.groups.some(g=>g!==row&&(g.name.toLocaleLowerCase()===b.name.trim().toLocaleLowerCase()||g.slug===b.slug)))return fail(409,'母分類名稱或 slug 已存在');
   const values={name:b.name.trim(),sort_order:b.sort_order,is_active:b.is_active,show_in_nav:b.show_in_nav};
   if(row)Object.assign(row,values);else w.groups.push({...values,id:w.nextGroup++,slug:b.slug});return ok({message:'僅更新合成母分類'});
  }
  if(path==='/api/admin/product-categories/unmapped')return ok(w.products.filter(p=>!p.category_id));
  if(path==='/api/product-categories'&&m==='GET')return ok(w.categories().filter(c=>c.is_active&&(c.group_id==null||c.group_is_active)));
  if(path==='/api/admin/product-categories'&&m==='GET')return ok(w.categories());
  if(path==='/api/admin/product-categories'&&m==='POST'||/^\/api\/admin\/product-categories\/\d+$/.test(path)){
   const row=w.categoryRows.find(c=>c.id===Number(path.split('/').pop()));
   if(m==='DELETE'){if(!row)return fail(404);if(w.products.some(p=>p.category_id===row.id))return fail(409,'此分類仍有商品引用');w.categoryRows=w.categoryRows.filter(c=>c!==row);return ok({});}
   if(m!=='POST'&&m!=='PUT')return fail();if(m==='PUT'&&!row)return fail(404);
   const groupId=b.group_id==null||b.group_id===''?null:Number(b.group_id),g=w.groups.find(g=>g.id===groupId);
   if(groupId!==null&&(!g||(!g.is_active&&row?.group_id!==groupId)))return fail(400,'請選擇啟用的母分類');
   if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>50||/[\u0000-\u001f\u007f]/.test(b.name)||!Number.isSafeInteger(b.sort_order)||b.sort_order<0||b.sort_order>2147483647||typeof b.is_active!=='boolean'||typeof b.show_in_nav!=='boolean')return fail(400,'請檢查分類設定');
   if(!row&&(typeof b.slug!=='string'||b.slug.length>80||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b.slug)))return fail(400,'請使用小寫英文網址');
   if(row&&b.slug!==undefined&&b.slug!==row.slug)return fail(400,'既有 slug 不可修改');
   if(w.categoryRows.some(c=>c!==row&&(c.name.toLocaleLowerCase()===b.name.trim().toLocaleLowerCase()||c.slug===b.slug)))return fail(409,'分類名稱或 slug 已存在');
   const values={name:b.name.trim(),sort_order:b.sort_order,is_active:b.is_active,show_in_nav:b.show_in_nav,group_id:groupId};
   if(row){Object.assign(row,values);w.products.filter(p=>p.category_id===row.id).forEach(p=>p.category=row.name);}else w.categoryRows.push({...values,id:w.nextCategory++,slug:b.slug});return ok({message:'僅更新合成分類'});
  }
  if(/^\/api\/product-categories\/[^/]+$/.test(path)&&m==='GET'){const c=w.categories().find(c=>c.slug===decodeURIComponent(path.split('/').pop()!));return c?ok({...c,is_active:c.is_active&&(c.group_id==null||!!c.group_is_active)}):fail(404);}
  if(path==='/api/admin/products/categories')return ok(w.categories().map(c=>c.name));
  if(path==='/api/admin/products/content-templates'){
   if(m==='GET')return ok({items:w.contentTemplates});
   if(m==='POST'){
    const layout=parseProductLayout(b.layout);if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>80||!layout)return fail(400,'請確認範本名稱與內容');
    if(w.contentTemplates.some(t=>t.name.toLocaleLowerCase()===b.name.trim().toLocaleLowerCase()))return fail(409,'範本名稱已存在');
    const t={id:String(w.nextContentTemplate++),name:b.name.trim(),layout};w.contentTemplates.unshift(t);return ok(t);
   }
  }
  if(/^\/api\/admin\/products\/content-templates\/\d+$/.test(path)&&m==='DELETE'){
   const id=path.split('/').pop();if(!w.contentTemplates.some(t=>t.id===id))return fail(404,'找不到範本');w.contentTemplates=w.contentTemplates.filter(t=>t.id!==id);return ok({});
  }
  if(path==='/api/admin/products'&&m==='POST'){
   const d=b instanceof FormData?Object.fromEntries(b.entries()):b,c=w.categoryRows.find(c=>c.id===Number(d.category_id)),g=w.groups.find(g=>g.id===c?.group_id);
   if(d.product_code!==undefined){const error=variantInputError(d);if(error)return fail(400,error);if(w.products.some(p=>p.product_code?.toUpperCase()===String(d.product_code).toUpperCase()||(d.variant_group&&p.variant_group===String(d.variant_group).toUpperCase()&&p.category_id===Number(d.category_id)&&p.variant_label?.toLowerCase()===String(d.variant_label).toLowerCase())))return fail(409,'商品編號或同款規格已存在');}
   if(!c||!c.is_active||(g&&!g.is_active)||typeof d.name!=='string'||!d.name.trim()||!Number.isSafeInteger(Number(d.price))||Number(d.price)<0||!Number.isSafeInteger(Number(d.stock))||Number(d.stock)<0)return fail(400,'請確認商品名稱、分類、價格及庫存');
   if(d.division_slug!==undefined&&d.division_slug!==c.division_slug)return fail(409,'業務與商品分類不一致');
   const visibility=d.catalog_visibility??'public',fulfillment=d.fulfillment_type??'physical';if(!['public','points_only'].includes(visibility)||!['physical','manual_review'].includes(fulfillment)||(fulfillment==='manual_review'&&visibility!=='points_only'))return fail(400,'非實體商品須為商城專用');
   if(d.content_layout!==undefined&&!parseProductLayout(d.content_layout))return fail(400,'商品內容格式錯誤');
   if(d.member_price!==undefined&&(d.member_price===''||!Number.isSafeInteger(Number(d.member_price))||Number(d.member_price)<0||Number(d.member_price)>Number(d.price)))return fail(400,'會員價不可高於一般售價');
   if(visibility!=='public')return fail(409,'商城商品請至點數商城管理建立');const id=Math.max(700,...w.products.map(p=>p.id))+1;w.products.push({id,division_slug:c.division_slug,demo_sale_blocked:c.division_slug!=='beauty'||c.id===3,demo_sale_reason:'特殊配送或預約政策待確認',product_code:d.product_code?String(d.product_code).toUpperCase():null,variant_group:d.variant_group?String(d.variant_group).toUpperCase():null,variant_label:d.variant_label||null,name:d.name.trim(),category:c.name,category_id:c.id,category_slug:c.slug,status:'active',price:Number(d.price),member_price:d.member_price===undefined?null:Number(d.member_price),stock:Number(d.stock),catalog_visibility:visibility,fulfillment_type:fulfillment,image:'demo-701.svg',isHot:Number(d.isHot)||0,...Object.fromEntries(['specification','storage','usage','notice'].map(k=>[k,String(d[k]||'')])),...(d.content_layout!==undefined?{content_layout:parseProductLayout(d.content_layout)}:{})});return ok({id,image:'demo-701.svg',message:'僅建立合成商品，不上傳或保存真實圖片'});
  }
  if(path==='/api/admin/products'&&m==='GET'){const rows=w.products.filter(p=>p.catalog_visibility==='public'&&(!u.searchParams.get('division')||p.division_slug===u.searchParams.get('division'))&&(!u.searchParams.get('product_code')||p.product_code===u.searchParams.get('product_code')!.toUpperCase())&&p.name.includes(u.searchParams.get('search')||'')&&(!u.searchParams.get('product_id')||String(p.id)===u.searchParams.get('product_id')!.replace(/^#/,''))&&(!u.searchParams.get('status')||p.status===u.searchParams.get('status'))&&(!u.searchParams.get('category')||p.category===u.searchParams.get('category'))&&(!u.searchParams.get('group_id')||String(w.categoryRows.find(c=>c.id===p.category_id)?.group_id)===u.searchParams.get('group_id')));const page=Math.max(1,Number(u.searchParams.get('page'))||1),limit=Math.min(100,Math.max(1,Number(u.searchParams.get('limit'))||10));return ok({data:rows.sort((a,b)=>b.id-a.id).slice((page-1)*limit,page*limit).map(p=>({...p,stock:w.stock(p)})),total:rows.length,page,totalPages:Math.ceil(rows.length/limit)});}
  if(/^\/api\/admin\/products\/\d+\/(skin-types|detail-images)$/.test(path))return m==='GET'?ok([]):fail(503,'展示可預覽圖片，不上傳或保存檔案。');
  if(/^\/api\/admin\/products\/\d+\/detail-images\/order$/.test(path)&&m==='PUT')return ok({});
  if(/^\/api\/admin\/products\/\d+\/status$/.test(path)&&m==='PUT'){const p=w.products.find(p=>p.id===Number(path.split('/')[4])&&p.catalog_visibility==='public');if(!p)return fail(404);p.status=p.status==='active'?'inactive':'active';return ok({});}
  if(/^\/api\/admin\/products\/\d+$/.test(path)){const p=w.products.find(p=>p.id===Number(path.split('/').pop())&&p.catalog_visibility==='public');if(!p)return fail(404);if(m==='GET')return ok({...p,stock:w.stock(p)});if(m==='PUT'){
   const data=b instanceof FormData?Object.fromEntries(b.entries()):b;if(data.content_layout!==undefined){const layout=parseProductLayout(data.content_layout);if(!layout)return fail(400,'商品內容格式錯誤');data.content_layout=layout;}if(Object.values(data).some(v=>v instanceof Blob))return fail(503,'展示可預覽圖片，不上傳或保存檔案。');
   const selectedCategory=data['category_id']!==undefined?w.categories().find(c=>c.id===Number(data['category_id'])):null;
   if((data.division_slug!==undefined&&data.division_slug!==p.division_slug)||(selectedCategory&&selectedCategory.division_slug!==p.division_slug))return fail(409,'此階段不允許跨業務移轉商品');
   if(data['category_id']!==undefined&&(!selectedCategory||((!selectedCategory.is_active||(selectedCategory.group_id!=null&&!selectedCategory.group_is_active))&&p.category_id!==selectedCategory.id)))return fail(400,'請選擇啟用的商品分類');
   if(data.product_code!==undefined){const error=variantInputError(data);if(error)return fail(400,error);if(w.products.some(other=>other.id!==p.id&&(other.product_code?.toUpperCase()===String(data.product_code).toUpperCase()||(data.variant_group&&other.variant_group===String(data.variant_group).toUpperCase()&&other.category_id===Number(data.category_id??p.category_id)&&other.variant_label?.toLowerCase()===String(data.variant_label).toLowerCase()))))return fail(409,'商品編號或同款規格已存在');Object.assign(p,{product_code:String(data.product_code).toUpperCase(),variant_group:String(data.variant_group||'').toUpperCase()||null,variant_label:data.variant_label||null});}
   for(const key of ['price','stock'])if(data[key]!==undefined&&(!Number.isFinite(Number(data[key]))||Number(data[key])<0))return fail(409,'請檢查合成商品金額及庫存。');
   if(data['member_price']!==undefined&&(data['member_price']===''||!Number.isSafeInteger(Number(data['member_price']))||Number(data['member_price'])<0||Number(data['member_price'])>Number(data['price']??p.price)))return fail(400,'會員價不可高於一般售價');
   if(data['member_price']!==undefined)p.member_price=Number(data['member_price']);
   const visibility=data['catalog_visibility']??p.catalog_visibility??'public',fulfillment=data['fulfillment_type']??p.fulfillment_type??'physical';if(visibility!=='public'||fulfillment!=='physical')return fail(409,'請至點數商城管理獨立庫存');Object.assign(p,{catalog_visibility:visibility,fulfillment_type:fulfillment});const reserved=p.stock-w.stock(p);for(const key of ['name','specification','storage','usage','notice'])if(typeof data[key]==='string')p[key]=data[key];for(const key of ['price','isHot','category_id'])if(data[key]!==undefined)p[key]=Number(data[key]);if(selectedCategory)p.category=selectedCategory.name;if(data['stock']!==undefined)p.stock=Number(data['stock'])+reserved;
   if(data.content_layout!==undefined)p.content_layout=data.content_layout;
   return ok({message:'模擬商品已更新（僅記憶體）'});
  }if(m==='DELETE'){w.products=w.products.filter(x=>x.id!==p.id);w.cart=w.cart.filter(c=>c.id!==p.id);return ok({});}return fail();}
  if(path==='/api/member/addresses'){if(m==='GET')return ok(w.addresses);if(m==='POST'){const a={...b,id:Math.max(0,...w.addresses.map(a=>a.id))+1,version:1,isDefault:false};w.addresses.push(a);return ok(a);}}
  if(/^\/api\/member\/addresses\/\d+(\/default)?$/.test(path)){const id=Number(path.split('/')[4]),a=w.addresses.find(a=>a.id===id);if(!a)return fail(404);if(m==='DELETE'){w.addresses=w.addresses.filter(a=>a.id!==id);return ok({});}if(m==='PUT'){if(path.endsWith('/default')){w.addresses.forEach(a=>a.isDefault=a.id===id);return ok(a);}Object.assign(a,b,{id,version:a.version+1});return ok(a);}}
  if(path==='/api/member/points/summary'){const exp=s.reminders().length>0?s.available():0;return ok({pending:s.pending(),available:s.available(),debt:0,expiring:{within30:exp,within7:s.reminders().includes(7)?exp:0,nextExpiryDate:exp?s.expiresAt.slice(0,10):null},lifetime:{redeemed:s.transactions().reduce((n,t)=>n+Math.max(0,-t.available),0),expired:0,revoked:0},expiredAwaitingWriteOff:0,timeZone:'Asia/Taipei',asOf:s.clock()});}
  if(path==='/api/member/points/transactions')return ok({items:s.transactions().map(t=>({id:t.id,type:t.pending>0?'earn':t.pending<0?'activate':'redeem',pendingDelta:t.pending,availableDelta:t.available,debtDelta:0,orderId:null,createdAt:t.at})).reverse(),nextCursor:null});
  if(path==='/api/member/points/expiring')return ok({items:s.reminders().length?[{lotId:'DEMO-LOT-001',remaining:s.available(),effectiveAt:s.maturedAt,expiresAt:s.expiresAt,lastValidDate:s.expiresAt.slice(0,10),noticeWindow:s.reminders().includes(7)?7:30}]:[],days:30});
  if(path==='/api/points-mall/items')return ok({items:w.catalog().filter(p=>w.mallAvailable(p)).map(p=>w.mall(p)),member:w.standing(),nextCursor:null,redemptionOpen:false});
  if(/^\/api\/points-mall\/items\/\d+$/.test(path)){const p=w.catalog().find(p=>p.id===Number(path.split('/').pop())&&w.mallAvailable(p));return p?ok({item:w.mall(p),member:w.standing()}):fail(404);}
  if(path==='/api/member/points/redemptions/quote'&&m==='POST'){
   const p=w.catalog().find(p=>p.id===Number(b.productId)&&w.mallAvailable(p)),a=w.addresses.find(a=>String(a.id)===String(b.addressId));if(!p||!a)return fail(409,'合成商品或地址不存在。');const item=w.mall(p),n=Number(b.quantity),cost=n*item.pointsCost,blockers=[];
   if(!Number.isSafeInteger(n)||n<1||n>item.perOrderLimit)blockers.push('REDEMPTION_LIMIT');if(p.fulfillment_type==='manual_review')blockers.push('FULFILLMENT_POLICY_UNRESOLVED');if(item.shipping.mode!=='free')blockers.push('SHIPPING_POLICY_UNRESOLVED');if(cost>s.available())blockers.push('POINTS_INSUFFICIENT');if(n>w.stock(p))blockers.push('OUT_OF_STOCK');
   return ok({productId:String(p.id),productName:p.name,quantity:n,pointsEach:item.pointsCost,pointsRequired:cost,available:s.available(),estimatedRemaining:s.available()-cost,address:a,shipping:{mode:'free',fee:0,paymentStatus:'not_required',blocker:null},blockers,submissionEnabled:false});
  }
  if(path==='/api/member/points/redemptions')return ok({items:w.orders().filter(o=>o.payment_method==='points').map(o=>({orderId:o.id,productName:o.redemption.product_name_snapshot,quantity:o.redemption.quantity,pointsSpent:o.redemption.points_spent,orderStatus:o.order_status,shippingFee:0,shippingPaymentStatus:'not_required',createdAt:o.created_at})),nextCursor:null});
  if(path.startsWith('/api/member/points/redemptions/by-request/')){const key=decodeURIComponent(path.split('/').pop()!).toLowerCase(),found=w.requests.get(key);s.lookup(key);return ok(found?{status:'committed',result:{...found.result,type:'points_redemption',shippingFee:0,shippingPaymentStatus:'not_required'}}:s.order()&&key===s.order()!.key?{status:'committed',result:{orderId:w.orders()[0].id,type:'points_redemption',pointsSpent:s.order()!.points,debitTxnId:w.orders()[0].redemption.debit_txn_id,shippingFee:0,shippingPaymentStatus:'not_required'}}:{status:'not_found',retryAllowed:false});}
  if(path.startsWith('/api/member/notifications')){const items=s.reminders().map(days=>({id:String(days),kind:'points_expiring',category:'points',title:'點數將於 '+days+' 天後到期（展示）',summary:s.available()+' 點即將到期，僅為模擬通知。',createdAt:s.clock(),readAt:w.read.has(String(days))?s.clock():null,orderId:null}));if(m!=='GET'){const id=path.split('/')[4];items.filter(n=>path.endsWith('/read-all')||n.id===id).forEach(n=>{w.read.add(n.id);n.readAt=s.clock();});}const category=u.searchParams.get('category');return ok({items:items.filter(n=>!category||category==='all'||category===n.category),unreadCount:items.filter(n=>!n.readAt).length,throughId:items[0]?.id||null,nextCursor:null});}
  if(path==='/api/cart/add'&&m==='POST'){const p=w.publicCatalog().find(p=>p.id===Number(b.product_id)),n=Number(b.quantity),prior=w.cart.find(c=>c.id===p?.id);if(p?.demo_sale_blocked)return fail(503,'展示商品暫不開放下單');if(!p||!Number.isSafeInteger(n)||n<1||n+(prior?.quantity||0)>w.stock(p))return fail(409,'商品不提供一般結帳或合成庫存不足。');if(prior)prior.quantity+=n;else w.cart.push({...p,quantity:n});return ok({});}
  if(path==='/api/cart/set-items'&&m==='PUT'){
   if(!Array.isArray(b.items)||!b.items.length||b.items.length>100||new Set(b.items.map((x:any)=>Number(x.product_id))).size!==b.items.length)return fail(400);
   const products=b.items.map((x:any)=>({item:x,product:w.publicCatalog().find(p=>p.id===Number(x.product_id))}));if(products.some((x:any)=>x.product?.demo_sale_blocked))return fail(503,'展示商品暫不開放下單');
   if(products.some((x:any)=>!x.product||!Number.isSafeInteger(x.item.quantity)||x.item.quantity<1||x.item.quantity>w.stock(x.product)))return fail(409,'商品未上架或庫存不足');
   for(const {item,product} of products){w.cart=w.cart.filter(c=>c.id!==product.id);w.cart.push({...product,quantity:item.quantity});}return ok({});
  }
  if(/^\/api\/cart\/update\/\d+$/.test(path)&&m==='PUT'){const c=w.cart.find(c=>c.id===Number(path.split('/').pop()));if(!c||!Number.isSafeInteger(b.quantity)||b.quantity<1||b.quantity>w.stock(w.products.find(p=>p.id===c.id)))return fail(409);c.quantity=b.quantity;return ok({});}
  if(/^\/api\/cart\/\d+$/.test(path)){if(m==='GET')return ok(w.cart.map(c=>{const p=w.products.find(p=>p.id===c.id);return {...p,id:c.id,product_id:c.id,quantity:c.quantity,regular_price:p.price,price:p.member_price??p.price,member_discount:p.price-(p.member_price??p.price)};}));if(m==='DELETE'){w.cart=w.cart.filter(c=>c.id!==Number(path.split('/').pop()));return ok({});}}
  if((path==='/api/orders'||path==='/api/admin/orders')&&m==='POST'){
   const key=req.headers.get('Idempotency-Key')||'',prior=w.requests.get(key);if(prior)return prior.body===JSON.stringify(b)?ok(prior.result):fail(409,'模擬請求內容衝突。');
   const admin=path==='/api/admin/orders';
   const requested=admin?b.items: w.cart.map(c=>({product_id:c.id,quantity:c.quantity}));
   if(!Array.isArray(requested)||!requested.length)return fail(400,'請加入商品');
   const counts=new Map<number,number>();for(const i of requested){if(!Number.isSafeInteger(i.quantity)||i.quantity<1)return fail(400,'數量無效');counts.set(Number(i.product_id),(counts.get(Number(i.product_id))||0)+i.quantity);}
   const selected=[...counts].map(([id,quantity])=>{const p=w.publicCatalog().find(p=>p.id===id);return p?{id,quantity,name:p.name,price:(!admin||b.user_id)?(p.member_price??p.price):p.price}:null;});
   if(selected.some(c=>!c))return fail(409,'商品不存在或已下架');
   if([...counts.keys()].some(id=>w.products.find(p=>p.id===id)?.demo_sale_blocked))return fail(503,'特殊配送、食品資訊或預約政策未完成，展示商品暫不開放下單');
   const chosen=selected as Array<{id:number;quantity:number;name:string;price:number}>;
   if(chosen.some(c=>c.quantity>w.stock(w.products.find(p=>p.id===c.id))))return fail(409,'合成庫存不足。');
   if(!['bank_transfer','cash_on_delivery'].includes(b.payment_method)||!b.receiver_name||!b.receiver_address)return fail(400,'請檢查付款方式及收件資料');
   const id=900+w.cashOrders.length,items=chosen.map(c=>({product_id:c.id,product_name:c.name,quantity:c.quantity,price:c.price,subtotal:c.quantity*c.price}));
   const o={...b,id,user_id:1000,user_name:w.user.name,order_type:'cash',total_amount:items.reduce((v,c)=>v+c.subtotal,0),order_status:b.payment_method==='cash_on_delivery'?'已成立':'待付款',payment_status:'未付款',created_at:s.clock(),paid_at:null,completed_at:null,shipped_at:null,items,shipments:[],payments:[],dispatch_version:'a'.repeat(64)};
   if(admin){o.user_id=b.user_id?1000:null;o.user_name=b.user_id?w.user.name:'';}
   chosen.forEach(c=>w.products.find(p=>p.id===c.id).stock-=c.quantity);w.cashOrders.unshift(o);if(!admin)w.cart=[];const result={order_id:id};w.requests.set(key,{body:JSON.stringify(b),result});return ok(result);
  }
  if(path==='/api/payments'&&m==='POST'){const o=w.cashOrders.find(o=>o.id===b.order_id);if(!o||o.payment_method!=='bank_transfer')return fail(409);o.payment_status='待確認';o.payments=[{...b,id:1,status:'待確認',submitted_at:s.clock(),confirmed_at:null}];return ok({message:'合成付款申報，不會收款'});}
  if(path==='/api/orders/my'){const category=u.searchParams.get('category');return ok(w.orders().filter(o=>o.user_id===w.user.id&&(!category||category==='all'||categoryFor(o)===category)));}
  if(path==='/api/admin/orders'){const scope=u.searchParams.get('scope'),type=u.searchParams.get('type');const rows=w.orders().filter(o=>(!u.searchParams.get('order_id')||String(o.id)===u.searchParams.get('order_id')!.replace(/^#/,''))&&(!type||type==='all'||(type==='points_redemption'?o.payment_method==='points':o.payment_method!=='points'))&&(!scope||scope==='all'||(scope==='cancelled'?o.order_status==='已取消':scope==='history'?o.order_status==='已完成':!['已完成','已取消'].includes(o.order_status))));return ok({data:rows,total:rows.length,page:1,limit:10,totalPages:1});}
  if(/^\/api\/(admin\/)?orders\/\d+$/.test(path)&&m==='GET'){const o=w.orders().find(o=>o.id===Number(path.split('/').pop()));return o?ok(o):fail(404);}
  if(/^\/api\/admin\/orders\/\d+\/status$/.test(path)&&m==='PUT'){const id=Number(path.split('/')[4]),o=w.cashOrders.find(o=>o.id===id);if(!o||b.order_status==='已取消')return fail(409,'取消 / 退款請客服處理，不模擬返點成功。');if(b.order_status==='已完成')w.completeOrder(id);else if(b.order_status)o.order_status=b.order_status;if(b.payment_status)o.payment_status=b.payment_status;return ok({});}
  if(/^\/api\/admin\/orders\/801\/shipment$/.test(path)&&m==='PUT')return fail(503,'可使用展示工具列切換配送情境；不呼叫物流或通知。');
  if(path==='/api/admin/points/legacy-items'&&m==='GET')return ok({items:w.products.filter(p=>p.catalog_visibility==='public'&&w.mallSettings.has(String(p.id))).map(p=>({productId:String(p.id),name:p.name,status:w.mallSettings.get(String(p.id)).status}))});
  if(path==='/api/admin/points/catalog'&&m==='POST'||/^\/api\/admin\/points\/catalog\/\d+$/.test(path)&&m==='PUT'){
   const id=m==='POST'?Math.max(...w.products.map(p=>p.id))+1:Number(path.split('/').pop()),p=m==='PUT'?w.products.find(p=>p.id===id&&p.catalog_visibility==='points_only'):null;
   if(m==='PUT'&&!p)return fail(409,'此商品不屬於獨立商城');
   if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>100||!Number.isSafeInteger(b.stock)||b.stock<0||b.stock>2147483647||!Number.isSafeInteger(b.pointsCost)||b.pointsCost<1||!Number.isSafeInteger(b.perOrderLimit)||b.perOrderLimit<1||b.perOrderLimit>99||!['physical','manual_review'].includes(b.fulfillmentType)||!['draft','active','paused'].includes(b.status))return fail(400,'請檢查商品名稱、庫存、點數及上限');
   if(p&&w.stock(p)!==b.expectedStock)return fail(409,'商城庫存已變更，請重新載入');
   if((p?w.stock(p)!==b.stock:b.stock>0)&&(!b.stockReason?.trim()||b.stockReason.length>200))return fail(400,'請填寫庫存配置或調整原因');
   if(!['free','fixed','free_over_points','restricted'].includes(b.shippingMode))return fail(400,'無效運費模式');
   if(['fixed','free_over_points'].includes(b.shippingMode)&&(!Number.isSafeInteger(b.shippingFee)||b.shippingFee<0))return fail(400,'請檢查運費');
   if(b.shippingMode==='free_over_points'&&(!Number.isSafeInteger(b.freeShippingMinPoints)||b.freeShippingMinPoints<1))return fail(400,'請檢查門檻');
   if([b.startsAt,b.endsAt].some(v=>v!=null&&Number.isNaN(Date.parse(v)))||(b.startsAt&&b.endsAt&&Date.parse(b.endsAt)<=Date.parse(b.startsAt)))return fail(400,'兌換日期無效');
   const reserved=p?p.stock-w.stock(p):0,values={name:b.name.trim(),specification:b.description||'',stock:b.stock+reserved,fulfillment_type:b.fulfillmentType,...(b.demoImage?{image:b.demoImage}:{})};
   if(p)Object.assign(p,values);else w.products.push({id,...values,price:0,category:'',category_id:null,status:'active',catalog_visibility:'points_only',image:b.demoImage||'demo-701.svg',isHot:0});
   w.mallSettings.set(String(id),{pointsCost:b.pointsCost,status:b.status,perOrderLimit:b.perOrderLimit,shippingMode:b.shippingMode,shippingFee:['fixed','free_over_points'].includes(b.shippingMode)?b.shippingFee:null,freeShippingMinPoints:b.shippingMode==='free_over_points'?b.freeShippingMinPoints:null,startsAt:b.startsAt||null,endsAt:b.endsAt||null});return ok({item:{productId:String(id),stock:b.stock}});
  }
  if(path==='/api/admin/points/rules')return ok({items:[{id:'DEMO-RULE',name:'展示制度（非核准政策）',status:'draft',earnPoints:s.policy.earnPoints,perAmount:s.policy.perAmount,minOrderAmount:s.policy.minAmount,grantEvent:s.policy.event,maturityDays:s.policy.maturityDays},...s.drafts()]});
  if(path==='/api/admin/points/items'&&m==='GET')return ok({items:w.products.filter(p=>p.catalog_visibility==='points_only'&&w.mallSettings.has(String(p.id))&&(!u.searchParams.get('product_id')||String(p.id)===u.searchParams.get('product_id'))).map(p=>({productId:String(p.id),name:p.name,image:p.image,stock:w.stock(p),productStatus:p.status,catalogVisibility:p.catalog_visibility,fulfillmentType:p.fulfillment_type,...w.mallSettings.get(String(p.id))}))});
  if(/^\/api\/admin\/points\/items\/\d+$/.test(path)&&m==='PUT'){
   const id=path.split('/').pop()!;if(!w.products.some(p=>String(p.id)===id&&p.catalog_visibility==='points_only'))return fail(409,'請建立獨立商城商品，不可共用一般商品庫存');
   if(!Number.isSafeInteger(b.pointsCost)||b.pointsCost<1||!Number.isSafeInteger(b.perOrderLimit)||b.perOrderLimit<1||b.perOrderLimit>99||!['draft','active','paused'].includes(b.status)||!['free','fixed','free_over_points','restricted'].includes(b.shippingMode))return fail(400,'請檢查點數、上限與狀態');
   if(['fixed','free_over_points'].includes(b.shippingMode)&&(!Number.isSafeInteger(b.shippingFee)||b.shippingFee<0||b.shippingFee>1000000))return fail(400,'請檢查運費');
   if(b.shippingMode==='free_over_points'&&(!Number.isSafeInteger(b.freeShippingMinPoints)||b.freeShippingMinPoints<1))return fail(400,'請檢查免運門檻');
   if([b.startsAt,b.endsAt].some(v=>v!=null&&Number.isNaN(Date.parse(v)))||(b.startsAt&&b.endsAt&&Date.parse(b.endsAt)<=Date.parse(b.startsAt)))return fail(400,'請檢查兌換期間');
   w.mallSettings.set(id,{pointsCost:b.pointsCost,status:b.status,perOrderLimit:b.perOrderLimit,shippingMode:b.shippingMode,shippingFee:['fixed','free_over_points'].includes(b.shippingMode)?b.shippingFee:null,freeShippingMinPoints:b.shippingMode==='free_over_points'?b.freeShippingMinPoints:null,startsAt:b.startsAt||null,endsAt:b.endsAt||null});return ok({item:{productId:id,...w.mallSettings.get(id)}});
  }
  if(path==='/api/admin/points/members/1000/reconciliation')return ok(s.audit());
  if(path==='/api/admin/users')return ok([{...w.user,role:'member',created_at:s.clock()}]);
  if(['/api/news','/api/admin/news'].includes(path)&&m==='GET')return ok(w.news);
  if(path==='/api/admin/news'&&m==='POST'){
   if(typeof b.title!=='string'||!b.title.trim()||!/^\d{4}-\d{2}-\d{2}$/.test(b.date))return fail(400,'請填寫日期與標題');
   const row={id:w.nextNews++,date:b.date,title:b.title.trim()};w.news.push(row);return ok(row);
  }
  if(/^\/api\/admin\/news\/\d+$/.test(path)&&['PUT','DELETE'].includes(m)){
   const id=Number(path.split('/').pop()),row=w.news.find(n=>n.id===id);if(!row)return fail(404,'找不到示範新聞');
   if(m==='DELETE'){w.news=w.news.filter(n=>n.id!==id);return ok({});}
   if(typeof b.title!=='string'||!b.title.trim()||!/^\d{4}-\d{2}-\d{2}$/.test(b.date))return fail(400,'請填寫日期與標題');
   Object.assign(row,{date:b.date,title:b.title.trim()});return ok(row);
  }
  if(['/api/articles','/api/admin/articles','/api/skin-analysis'].includes(path)&&m==='GET')return ok([]);
  return fail();
 }
}
