'use strict';
const Groups=require('../services/payment-groups');
const CardRefunds=require('../services/ecpay-card-refunds');
const express=require('express'),P=require('../services/commerce-policy'),S=require('../services/commerce-store'),O=require('../services/commerce-orders'),Services=require('../services/commerce-services'),Q=require('../services/sku-quote'),V=require('../services/sku-validation'),Completion=require('../services/points-completion-policy');
function createCommerceRouter({pool,verifyToken,verifyAdmin,env=process.env,quoteKey,shippingPolicy,now=()=>new Date(),health=require('../services/commerce-health').createHealth({env,now})}){
 const router=express.Router(),tokens=Buffer.isBuffer(quoteKey)&&quoteKey.length===32?Q.codec(quoteKey,()=>now().getTime()):null;
 const discountBps=env.COMMERCE_DISCOUNT_BPS===undefined?0:Number(env.COMMERCE_DISCOUNT_BPS);
 P.pricing([],'0.00',discountBps);
 const work=fn=>async(req,res)=>{try{res.json(await S.transaction(pool,c=>fn(c,req)));}catch(e){res.status(e.status||503).json({code:e.code||'COMMERCE_UNAVAILABLE',message:e.status?e.message:'操作未確認完成，請保留原請求鍵並停止操作',outcome:e.outcome,retryAllowed:false});}};
 const actor=req=>({id:req.user.id,role:req.user.role,auth_version:req.user.auth_version||0});
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 router.get('/capabilities',async(_req,res)=>{
  if(!P.enabled(env))return res.json({enabled:false,policyVersion:P.VERSION});
  try{P.assertConfiguration(env,quoteKey);const pay=await S.transaction(pool,c=>require('../services/payment-settings').effective(c,env));res.json({enabled:true,policyVersion:P.VERSION,integerPrices:true,maturityDays:Completion.POLICY.maturityDays,expiryMonths:Completion.POLICY.expiryMonths,paymentMethods:['bank_transfer'],onlinePayment:require('../services/ecpay-payments').config(env).enabled&&pay.online.length>0,bankTransfer:pay.bankTransfer,cashOnDelivery:pay.cashOnDelivery,emailChange:env.MEMBER_EMAIL_CHANGE_ENABLED==='true',profile:env.MEMBER_PROFILE_ENABLED==='true',addresses:env.MEMBER_ADDRESSES_ENABLED==='true',lineBookingUrl:lineBookingUrl(env.LINE_BOOKING_URL),bankTransferInstructions:P.transferInstructions(env)});}catch{res.status(503).json({enabled:false,code:'COMMERCE_NOT_READY'});}
 });
 router.use((_req,res,next)=>P.enabled(env)?next():res.status(503).json({code:'COMMERCE_DISABLED'}));
 router.use((_req,res,next)=>{try{P.assertConfiguration(env,quoteKey);next();}catch(e){res.status(503).json({code:e.code||'COMMERCE_NOT_READY',message:'上線功能設定尚未完成'});}});
 router.get('/services',work(async c=>({items:await Services.publicCatalog(c)})));
 // Which online payment methods are open: public, the cart asks it for visitors too (a 401 would send them to the login page).
 router.get('/ecpay/methods',require('./ecpay-payments').methodsHandler(env,pool));
 router.use(verifyToken);
 // 綠界金流 (schema 066): start an online payment, read it, ask ECPay (admin: 向綠界查詢).
 router.use('/ecpay',require('./ecpay-payments').createEcpayPaymentRouter({pool,verifyAdmin,env,now}));
 router.use('/booking-requests',require('./service-booking-requests').createRouter({pool,env,now}));
 router.use('/booking',require('./service-schedule').createRouter({pool,verifyAdmin,env,now}));
 router.get('/requests/:key',work(async(c,req)=>{const [rows]=await c.query('SELECT scope,result_json FROM order_requests WHERE request_key=? AND scope LIKE ? LIMIT 2',[P.key(req.params.key),'commerce:%:'+V.id(String(req.user.id),'actor')]);if(rows.length>1)P.fail('REQUEST_SCOPE_AMBIGUOUS','請求識別不唯一，請人工查核',409);const row=rows[0];return !row?{status:'not_found',retryAllowed:false}:!row.result_json?{status:'unresolved',retryAllowed:false}:{status:'committed',result:typeof row.result_json==='string'?JSON.parse(row.result_json):row.result_json,retryAllowed:false};}));
 router.get('/orders',work(async(c,req)=>{
  // Admin 付款核對 search (?orderId=): that order and the rest of its 合併付款 group, however old.
  const admin=req.user.role==='admin';let search=null;
  if(admin&&req.query.orderId!==undefined){const no=String(req.query.orderId).trim().toUpperCase();let id;if(/^[0-9]{6}[2-9A-HJKMNP-Z]{6}$/.test(no)){const [[r]]=await c.query('SELECT CAST(id AS CHAR) AS id FROM orders WHERE order_no=?',[no]);if(!r)return {items:[]};id=r.id;}else id=V.id(String(req.query.orderId),'sku');search=[id,...((await Groups.forOrders(c,[id])).get(id)?.orderIds||[])];}
  const [rows]=await c.query('SELECT o.id,o.order_status,o.payment_status,o.payment_method,o.total_amount,o.receiver_name,t.*,CAST(a.id AS CHAR) AS appointment_id,CAST(a.version AS CHAR) AS appointment_version,a.status AS appointment_status'+S.dateColumns('t',['created_at','payment_due_at','reported_at','bank_received_at','completed_at'])+S.dateColumns('a',['starts_at','ends_at'])+' FROM commerce_order_terms t JOIN orders o ON o.id=t.order_id LEFT JOIN service_appointments a ON a.order_id=o.id'+(admin?(search?' WHERE o.id IN (?)':''):' WHERE o.user_id=?')+' ORDER BY o.id DESC LIMIT 100',admin?(search?[search]:[]):[req.user.id]);
  const groups=await Groups.forOrders(c,rows.map(r=>String(r.order_id??r.id)));
  // 綠界金流 (066): how the order is being paid online (paid, or a number waiting to be paid), for the 付款方式 column.
  const online=await require('../services/ecpay-payments').latestForOrders(c,rows.map(r=>String(r.order_id??r.id)));
  // 包堂 (080): sessions bought and done, for treatment orders.
  const sessions=await require('../services/service-packages').sessionsFor(c,rows.filter(r=>r.kind==='service').map(r=>String(r.order_id??r.id)));
  return {items:rows.map(r=>({...serialize(r),payment_group:groups.get(String(r.order_id??r.id))||null,online_payment:online.get(String(r.order_id??r.id))||null,sessions:sessions.get(String(r.order_id??r.id))||null}))};
 }));
 router.get('/orders/:id',work(async(c,req)=>{
  const {order,terms}=await S.locked(c,req.params.id,actor(req));
  const [refunds]=await c.query('SELECT CAST(r.id AS CHAR) AS id,r.goods_amount,r.shipping_amount,r.reason,r.status,r.refund_reference'+S.dateColumns('r',['created_at'])+' FROM commerce_refunds r WHERE order_id=? ORDER BY id',[order.id]);
  const refundItems=await loadRefundItems(c,refunds);
  const [items]=await c.query("SELECT CAST(i.id AS CHAR) AS id,i.product_name_snapshot,i.quantity,i.price,i.goods_paid_snapshot,i.product_snapshot,COALESCE((SELECT SUM(ri.quantity) FROM commerce_refund_items ri JOIN commerce_refunds rf ON rf.id=ri.refund_id AND rf.status='approved' WHERE ri.order_id=i.order_id AND ri.order_item_id=i.id),0) AS refunded_quantity FROM order_items i WHERE i.order_id=? ORDER BY i.id",[order.id]);
  const [payments]=await c.query('SELECT id,payer_name,account_last5,amount,status FROM payments WHERE order_id=? ORDER BY id',[order.id]);
  const group=(await Groups.forOrders(c,[String(order.id)])).get(String(order.id))||null;
  let sessions=null;
  if(terms.kind==='service'){const SP=require('../services/service-packages'),s=(await SP.sessionsFor(c,[String(order.id)])).get(String(order.id));
   // 包堂加贈 (087): free sessions and the gift; the refund counts the paid sessions only.
   if(s)sessions={total:s.total,used:s.used,bonus:s.bonus||0,giftNote:s.giftNote||null,giftGivenAt:s.giftGivenAt||null,log:await SP.sessionLog(c,order.id),...(()=>{if(s.total<=1)return {unusedValue:null};const v=SP.refundValue(terms.goods_paid,terms.refunded_goods,s);return {unusedValue:require('../services/money').formatCents(v.cents),paidLeft:v.paidLeft};})()};}
  return {sessions,payment_group:group,order:serialize({id:order.id,order_status:order.order_status,payment_status:order.payment_status,payment_method:order.payment_method,total_amount:order.total_amount,receiver_name:order.receiver_name,...terms}),refunds:refunds.map(row=>({...serialize(row),items:refundItems.get(String(row.id))||[]})),items,payments};
 }));
 router.post('/services/:id/quote',work(async(c,req)=>{if(!tokens)P.fail('QUOTE_KEY_REQUIRED','報價金鑰尚未設定',503);const packageId=req.body?.packageId;if(packageId!=null&&!/^[1-9][0-9]{0,18}$/.test(String(packageId)))P.fail('SERVICE_PACKAGE_NOT_AVAILABLE','包堂方案不正確',400);
  // 療程首次體驗券 (087): { code } or { memberCouponId }; couponApplied stays on the server.
  const {couponApplied,...q}=await Services.quote(c,actor(req),req.params.id,{tokens,discountBps,packageId:packageId==null?null:String(packageId),coupon:require('../services/coupons').request(req.body?.coupon),withOptions:true});return q;}));
 router.post('/service-orders',work((c,req)=>{V.fields(req.body,['name','phone','email','quoteToken']);if(!tokens)P.fail('QUOTE_KEY_REQUIRED','報價金鑰尚未設定',503);return Services.createOrder(c,actor(req),req.body,req.get('Idempotency-Key'),{tokens,discountBps,now:now()});}));
 router.post('/orders/:id/payment',work((c,req)=>{V.fields(req.body,['amount','payerName','accountLast5']);return S.idempotent(c,actor(req),'report-payment',req.get('Idempotency-Key'),{orderId:req.params.id,...req.body},()=>O.reportPayment(c,actor(req),req.params.id,req.body,now()));}));
 // 合併匯款: orders from one cart checkout are paid with one transfer (schema 052).
 router.post('/payment-groups',work((c,req)=>S.idempotent(c,actor(req),'payment-group',req.get('Idempotency-Key'),req.body,()=>Groups.create(c,actor(req),req.body,now()))));
 router.get('/payment-groups/of/:orderId',work((c,req)=>Groups.ofOrder(c,actor(req),req.params.orderId)));
 router.post('/payment-groups/:id/payment',work((c,req)=>{V.fields(req.body,['amount','payerName','accountLast5']);return S.idempotent(c,actor(req),'report-group-payment',req.get('Idempotency-Key'),{groupId:req.params.id,...req.body},()=>Groups.reportPayment(c,actor(req),req.params.id,req.body,now()));}));
 router.post('/orders/:id/refunds',work((c,req)=>{V.fields(req.body,['items','goodsAmount','shippingAmount','reason','refundAccount']);return O.requestRefund(c,actor(req),req.params.id,req.body,req.get('Idempotency-Key'),now());}));
 router.post('/orders/:id/complete',work((c,req)=>O.complete(c,actor(req),req.params.id,now())));
 router.post('/orders/:id/cancel',work((c,req)=>{V.fields(req.body,['reason']);return O.cancel(c,actor(req),req.params.id,req.body,req.get('Idempotency-Key'),now());}));
 router.use('/admin',verifyAdmin);
 router.get('/admin/services',work(async c=>({items:await Services.catalog(c,{admin:true})})));
 // 後台 › 付款方式 (068): switch each way to pay on or off; the environment still decides what can work at all.
 router.get('/admin/payment-settings',work(c=>require('../services/payment-settings').adminView(c,env)));
 router.put('/admin/payment-settings',work(async(c,req)=>{await require('../services/payment-settings').update(c,actor(req),req.body);await S.audit(c,actor(req),null,'payment_setting',{method:req.body.method,enabled:req.body.enabled});return require('../services/payment-settings').adminView(c,env);}));
 router.get('/admin/refunds',work(async c=>{
  const [rows]=await c.query('SELECT r.*,CAST(r.id AS CHAR) AS id,o.receiver_name'+S.dateColumns('r',['created_at','decided_at'])+' FROM commerce_refunds r JOIN orders o ON o.id=r.order_id ORDER BY r.id DESC LIMIT 100');
  const refundItems=await loadRefundItems(c,rows);
  // 信用卡刷退 (069): whether it is switched on, and each refund's attempt.
  const card=await CardRefunds.forRefunds(c,env,rows.map(r=>String(r.id)));
  // A part of today's card payment: 線上刷退 from the next day (shown in the list).
  const from=card.enabled?await CardRefunds.retryDays(c,rows,now()):new Map();
  // 退款帳戶 the member gave (070), for a refund not going back to a card.
  const accounts=await require('../services/refund-accounts').forRefunds(c,rows.map(r=>String(r.id)));
  return {cardRefund:card.enabled,items:rows.map(row=>({...serialize(row),items:refundItems.get(String(row.id))||[],card_refund:card.attempts.get(String(row.id))||null,card_refund_from:from.get(String(row.id))||null,refund_account:accounts.get(String(row.id))||null}))};
 }));
 router.get('/admin/health',async(_req,res)=>{try{res.json(await health.status());}catch{res.status(503).json({code:'HEALTH_UNAVAILABLE'});}});
 router.get('/admin/notifications',work(async(c,req)=>{const r=await require('../services/commerce-notification-log').page(c,env,req.query);return {items:r.items.map(serialize),nextBefore:r.nextBefore};}));
 router.post('/admin/orders/:id/confirm-payment',work((c,req)=>{V.fields(req.body,['bankReceivedAt']);return S.idempotent(c,actor(req),'confirm-payment',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>O.confirmPayment(c,actor(req),req.params.id,req.body,now()));}));
 router.post('/admin/orders/:id/reject-payment',work((c,req)=>{V.fields(req.body,['reason']);return S.idempotent(c,actor(req),'reject-payment',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>O.rejectReport(c,actor(req),req.params.id,req.body.reason,now()));}));
 router.post('/admin/payment-groups/:id/confirm-payment',work((c,req)=>{V.fields(req.body,['bankReceivedAt']);return S.idempotent(c,actor(req),'confirm-group-payment',req.get('Idempotency-Key'),{groupId:req.params.id,...req.body},()=>Groups.confirmPayment(c,actor(req),req.params.id,req.body,now()));}));
 router.post('/admin/payment-groups/:id/reject-payment',work((c,req)=>{V.fields(req.body,['reason']);return S.idempotent(c,actor(req),'reject-group-payment',req.get('Idempotency-Key'),{groupId:req.params.id,...req.body},()=>Groups.rejectReport(c,actor(req),req.params.id,req.body.reason,now()));}));
 // 包堂加贈 (087): the plan's gift was handed over.
 router.post('/admin/orders/:id/gift-given',work((c,req)=>require('../services/service-packages').markGift(c,actor(req),req.params.id,now())));
 router.post('/admin/orders/:id/complete-service',work((c,req)=>O.complete(c,actor(req),req.params.id,now(),{service:true})));
 router.post('/admin/orders/:id/appointment',work((c,req)=>{V.fields(req.body,['expectedVersion','startsAt','endsAt','cancel','slotId']);return S.idempotent(c,actor(req),'appointment',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>Services.appointment(c,actor(req),req.params.id,req.body,now(),{slotsEnabled:env.SERVICE_SLOTS_ENABLED==='true',holdsEnabled:env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',clock:now}));}));
 // 刷退並核准: the refund goes back to the card through 綠界 DoAction, then the 退款 is approved. Its own transactions.
 router.post('/admin/refunds/:id/card-refund',async(req,res)=>{try{res.json(await CardRefunds.refund(pool,actor(req),req.params.id,{env,now}));}catch(e){res.status(e.status||503).json({code:e.code||'COMMERCE_UNAVAILABLE',message:e.status?e.message:'操作未確認完成，請重新整理頁面確認結果，不要重複送出',outcome:e.status?undefined:'unknown',retryAllowed:false});}});
 router.post('/admin/refunds/:id/decision',work((c,req)=>{V.fields(req.body,['approved','refundReference']);return O.decideRefund(c,actor(req),req.params.id,req.body,now());}));
 router.post('/admin/services',work((c,req)=>{V.fields(req.body,['name','description','code','categoryId','mainAssetId','price','memberPrice']);return S.idempotent(c,actor(req),'create-service',req.get('Idempotency-Key'),req.body,async()=>{const result=await Services.createCatalog(c,actor(req),req.body,now());await S.audit(c,actor(req),null,'create_service',result);return result;});}));
 router.put('/admin/services/:id/packages',work(async(c,req)=>{V.fields(req.body,['packages','expectedVersion']);const result=await require('../services/service-packages').updatePlans(c,actor(req),req.params.id,req.body,now());if(result.changed)await S.audit(c,actor(req),null,'service_packages',{productId:result.productId,packages:result.packages.filter(p=>p.status==='active').map(p=>({sessions:p.sessions,price:p.price,memberPrice:p.member_price}))});return result;}));
 router.patch('/admin/services/:id/price',work(async(c,req)=>{V.fields(req.body,['price','memberPrice','expectedVersion']);const result=await Services.updatePrice(c,actor(req),req.params.id,req.body);await S.audit(c,actor(req),null,'service_price',result);return result;}));
 router.patch('/admin/services/:id/status',work(async(c,req)=>{
  V.fields(req.body,['status','expectedVersion']);if(!['active','inactive'].includes(req.body.status))P.fail('STATUS_INVALID','狀態不正確');
  const [[p]]=await c.query("SELECT p.id,CAST(p.sku_version AS CHAR) AS sku_version FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND f.product_kind='service' FOR UPDATE",[req.params.id]);if(!p||String(p.sku_version)!==String(req.body.expectedVersion))P.fail('SERVICE_VERSION_CONFLICT','療程資料已變更',409);
  await c.query('UPDATE products SET status=?,sku_version=sku_version+1,sku_updated_at=UTC_TIMESTAMP(3) WHERE id=?',[req.body.status,p.id]);await S.audit(c,actor(req),null,'service_status',{productId:String(p.id),status:req.body.status});return {productId:String(p.id),version:String(BigInt(p.sku_version)+1n)};
 }));
 router.post('/admin/families/:id/delivery',work(async(c,req)=>{
  V.fields(req.body,['expectedVersion']);if(!shippingPolicy)P.fail('DELIVERY_POLICY_REQUIRED','配送政策尚未核准',503);Q.policy(shippingPolicy);
  const [[f]]=await c.query('SELECT product_kind,CAST(version AS CHAR) AS version FROM product_families WHERE id=? FOR UPDATE',[req.params.id]);if(!f||f.product_kind!=='fixed_physical'||String(f.version)!==String(req.body.expectedVersion))P.fail('FAMILY_VERSION_CONFLICT','主檔版本或類型不符',409);
  await c.query('UPDATE product_families SET fulfillment_profile=?,version=version+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?',[JSON.stringify({kind:'shipping',temperature:'ambient',policyVersion:shippingPolicy.version}),req.user.id,req.params.id]);await S.audit(c,actor(req),null,'approve_delivery',{familyId:req.params.id,policyVersion:shippingPolicy.version});return {familyId:req.params.id,version:String(BigInt(f.version)+1n)};
 }));
 return router;
}
async function loadRefundItems(c,refunds){
 const ids=refunds.map(row=>String(row.id));
 if(!ids.length)return new Map();
 const [rows]=await c.query('SELECT CAST(ri.refund_id AS CHAR) AS refund_id,CAST(ri.order_item_id AS CHAR) AS order_item_id,ri.quantity,ri.goods_amount,oi.product_name_snapshot FROM commerce_refund_items ri JOIN order_items oi ON oi.id=ri.order_item_id AND oi.order_id=ri.order_id WHERE ri.refund_id IN ('+ids.map(()=>'?').join(',')+') ORDER BY ri.refund_id,ri.order_item_id',ids);
 const items=new Map();
 for(const row of rows){const refundId=String(row.refund_id);if(!items.has(refundId))items.set(refundId,[]);items.get(refundId).push(row);}
 return items;
}
const lineBookingUrl=P.bookingUrl;
function serialize(row){const result={...row};for(const [key,value]of Object.entries(result)){if((key.endsWith('_at')||key==='starts_at'||key==='ends_at')&&value)result[key]=P.fromSql(value);else if(['order_id','appointment_id','appointment_version'].includes(key)&&value!=null)result[key]=String(value);}return result;}
module.exports={createCommerceRouter,lineBookingUrl,serialize};
