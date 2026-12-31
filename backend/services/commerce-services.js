'use strict';
const P=require('./commerce-policy'),V=require('./sku-validation'),S=require('./commerce-store'),Orders=require('./commerce-orders'),N=require('./commerce-notifications'),M=require('./money');
const Catalog=require('./sku-public-catalog');
const json=v=>typeof v==='string'?JSON.parse(v):v;
async function catalog(c,{admin=false}={}){
 const [rows]=await c.query("SELECT p.id,p.name,p.product_code,p.price,p.member_price,p.status,CAST(p.family_id AS CHAR) AS family_id,CAST(p.sku_version AS CHAR) AS sku_version,CAST(f.version AS CHAR) AS family_version,f.description,f.content_layout,CAST(f.main_asset_id AS CHAR) AS main_asset_id FROM products p JOIN product_families f ON f.id=p.family_id JOIN product_categories cat ON cat.id=f.category_id JOIN product_category_groups g ON g.id=cat.group_id AND g.division_id=cat.division_id JOIN business_divisions d ON d.id=cat.division_id WHERE f.product_kind='service'"+(admin?'':" AND f.status='active' AND p.status='active' AND cat.is_active=1 AND g.is_active=1 AND d.is_active=1 AND d.show_in_nav=1")+' ORDER BY p.id LIMIT 100');
 // 包堂方案 (080): the storefront sees the active plans, 後台 every plan.
 const plans=await require('./service-packages').plansFor(c,rows.map(r=>String(r.id)),{admin});
 return rows.map(r=>({...r,id:String(r.id),price:P.integerMoney(r.price),member_price:r.member_price==null?null:P.integerMoney(r.member_price),sku_version:String(r.sku_version),packages:plans.get(String(r.id))||[]}));
}
/** Storefront treatments: catalog rows plus page content (tabs) and public image URLs. */
async function publicCatalog(c){
 const rows=await catalog(c);if(!rows.length)return [];
 const ids=[...new Set(rows.map(r=>V.id(String(r.family_id))))];
 const [media]=await c.query('SELECT CAST(m.family_id AS CHAR) AS family_id,CAST(m.asset_id AS CHAR) AS asset_id FROM product_family_media m JOIN product_media_assets a ON a.id=m.asset_id AND a.status=? WHERE m.family_id IN ('+ids.map(()=>'?').join(',')+') ORDER BY m.family_id,m.sort_order,m.asset_id',['attached',...ids]);
 const url=id=>'/api/v2/catalog/assets/'+V.id(String(id),'asset');
 return rows.map(({content_layout,...r})=>({...r,contentLayout:Catalog.publicLayout(content_layout),imageUrl:r.main_asset_id?url(r.main_asset_id):null,
  mediaUrls:media.filter(m=>String(m.family_id)===String(r.family_id)).map(m=>url(m.asset_id))}));
}
async function createCatalog(c,actor,body,now=new Date()){
 if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);
 const name=V.text(body.name,100),description=typeof body.description==='string'?body.description.trim():'',code=V.text(body.code,64).toUpperCase();if(!/^[A-Z0-9_-]+$/.test(code))P.fail('SERVICE_CODE_INVALID','療程代碼格式不正確');
 if(description.length>5000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(description))P.fail('SERVICE_DESCRIPTION_INVALID','療程說明格式不正確');
 const price=P.integerMoney(body.price),memberPrice=body.memberPrice==null?null:P.integerMoney(body.memberPrice);
 if(M.parseMoneyToCents(price)<=0n||memberPrice!==null&&(M.parseMoneyToCents(memberPrice)<=0n||M.parseMoneyToCents(memberPrice)>M.parseMoneyToCents(price)))P.fail('SERVICE_PRICE_INVALID','療程售價須為正整數，會員價不可高於原價');
 const [[cat]]=await c.query('SELECT CAST(c.id AS CHAR) AS id,CAST(c.division_id AS CHAR) AS division_id FROM product_categories c JOIN product_category_groups g ON g.id=c.group_id AND g.division_id=c.division_id JOIN business_divisions d ON d.id=c.division_id WHERE c.id=? AND c.is_active=1 AND g.is_active=1 AND d.is_active=1 AND d.code=? FOR SHARE',[V.id(body.categoryId),'treatment']);
 // The main image may be one already in use, or one this admin just uploaded (staged), which is attached here.
 const [[asset]]=await c.query('SELECT CAST(id AS CHAR) AS id,status,CAST(created_by AS CHAR) AS created_by FROM product_media_assets WHERE id=? FOR UPDATE',[V.id(body.mainAssetId)]);
 const usable=asset&&(asset.status==='attached'||asset.status==='staged'&&asset.created_by===String(actor.id));
 if(!cat)P.fail('SERVICE_CATALOG_INVALID','請選擇「療程」底下啟用中的分類',409);if(!usable)P.fail('SERVICE_CATALOG_INVALID','療程主圖無法使用，請重新上傳',409);
 if(asset.status==='staged')await c.query("UPDATE product_media_assets SET status='attached',attached_at=COALESCE(attached_at,UTC_TIMESTAMP(3)),version=version+1 WHERE id=?",[asset.id]);
 const [f]=await c.query("INSERT INTO product_families(division_id,category_id,name,description,slug,main_asset_id,product_kind,status,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'service','active',?,?,?,?)",[cat.division_id,cat.id,name,description,'service-'+code.toLowerCase(),asset.id,actor.id,actor.id,P.sqlDate(now),P.sqlDate(now)]);
 const familyId=await require('./sku-repository').lastId(c);
 const spec=V.spec({schemaVersion:1,service:code});
 const [p]=await c.query("INSERT INTO products(name,price,member_price,stock,category,category_id,product_code,variant_group,variant_label,family_id,options_json,spec_key,sku_version,stock_version,sku_updated_at,status,catalog_visibility,fulfillment_type) VALUES(?,?,?,0,?,?,?,?,?,?,?, ?,1,0,?,'active','points_only','manual_review')",[name,price,memberPrice,name,cat.id,code,'service-'+familyId,code,familyId,JSON.stringify(spec.options),spec.key,P.sqlDate(now)]);
 return {productId:String(p.insertId),familyId};
}
/** Change a treatment's price; the SKU version moves so earlier quotes must be renewed. */
async function updatePrice(c,actor,id,body){
 if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);
 const price=P.integerMoney(body.price),memberPrice=body.memberPrice==null||body.memberPrice===''?null:P.integerMoney(body.memberPrice);
 if(M.parseMoneyToCents(price)<=0n||memberPrice!==null&&(M.parseMoneyToCents(memberPrice)<=0n||M.parseMoneyToCents(memberPrice)>M.parseMoneyToCents(price)))P.fail('SERVICE_PRICE_INVALID','療程售價須為正整數，會員價不可高於原價');
 const [[p]]=await c.query("SELECT p.id,CAST(p.sku_version AS CHAR) AS sku_version FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND f.product_kind='service' FOR UPDATE",[V.id(String(id))]);
 if(!p||String(p.sku_version)!==String(body.expectedVersion))P.fail('SERVICE_VERSION_CONFLICT','療程資料已變更，請重新整理',409);
 await c.query('UPDATE products SET price=?,member_price=?,sku_version=sku_version+1,sku_updated_at=UTC_TIMESTAMP(3) WHERE id=?',[price,memberPrice,p.id]);
 return {productId:String(p.id),price,memberPrice,version:String(BigInt(p.sku_version)+1n)};
}
/**
 * packageId: a 包堂方案 of this treatment (null or absent = 單堂). 包堂加贈 (087): the plan's free sessions and gift go
 * into the quote and the order. coupon ({code} or {memberCouponId}): a 療程 / 通用 coupon, or a 療程首次體驗券 (單堂
 * only); couponOptions lists the member's coupons for this treatment. lock: the order path locks the coupon.
 */
async function quote(c,actor,productId,{tokens,discountBps=0,packageId=null,coupon=null,lock=false,withOptions=false}={}){
 await require('./sku-cart').actor(c,actor.id,'share');const rows=await catalog(c),p=rows.find(x=>x.id===String(productId));if(!p)P.fail('SERVICE_NOT_AVAILABLE','療程尚未開放',409);
 let plan=null;if(packageId!=null&&packageId!==''){plan=p.packages.find(x=>x.id===String(packageId))||null;if(!plan)P.fail('SERVICE_PACKAGE_NOT_AVAILABLE','這個包堂方案已停止販售，請重新選擇',409);}
 const regular=plan?plan.price:p.price,member=plan?(plan.member_price||plan.price):(p.member_price||p.price),bonus=plan?plan.bonus_sessions||0:0,gift=plan?plan.gift_note||null:null;
 const name=plan?p.name+'（'+plan.sessions+' 堂'+(bonus?'＋加贈 '+bonus+' 堂':'')+'）':p.name;
 let pricing=P.pricing([member],'0.00',discountBps),couponApplied=null,couponView=null,couponRejected=null,couponOptions=[];
 const Coupons=require('./coupons'),goodsCents=()=>M.parseMoneyToCents(pricing.subtotal);
 // 優惠券適用對象 (087): 療程 and 商品與療程 coupons on 單堂 and 包堂, 療程首次體驗券 on 單堂; checked like a goods coupon, on the treatment price.
 const scope=plan?'treatment_plan':'treatment';
 if(withOptions)couponOptions=await Coupons.options(c,{owner:String(actor.id),goodsCents:goodsCents(),shippingCents:0n,scope});
 if(coupon){
  {const checked=await Coupons.evaluate(c,{owner:String(actor.id),member:true,phone:null,req:coupon,goodsCents:goodsCents(),shippingCents:0n,lock,scope});
   if(!checked.ok)couponRejected={message:checked.message};
   else{couponApplied=checked.applied;pricing=P.pricing([member],'0.00',discountBps,0n,null,couponApplied.discountCents);couponView=Coupons.publicApplied(couponApplied,pricing.couponDiscount?M.parseMoneyToCents(pricing.couponDiscount):0n);}}
 }
 const envelope={serviceQuote:true,releaseVersion:P.VERSION,ownerId:String(actor.id),authVersion:actor.auth_version||0,productId:p.id,skuVersion:p.sku_version,pricing,
  snapshot:{familyId:p.family_id,familyVersion:p.family_version,code:p.product_code,regularPrice:regular,memberPrice:member,...(plan?{packageId:plan.id,sessions:plan.sessions,...(bonus?{bonusSessions:bonus}:{}),...(gift?{giftNote:gift}:{})}:{})},
  ...(couponApplied?{coupon}:{})};
 return {productId:p.id,name,sessions:plan?plan.sessions:1,bonusSessions:bonus,giftNote:gift,packageId:plan?plan.id:null,pricing,coupon:couponView,couponRejected,couponOptions,quoteToken:tokens.issue(envelope,300),expiresInSeconds:300,...(couponApplied?{couponApplied}:{})};
}
async function createOrder(c,actor,body,key,{tokens,discountBps=0,now=new Date()}={}){
 return S.idempotent(c,actor,'service-order',key,body,async()=>{
  const signed=tokens.read(body.quoteToken);if(signed.serviceQuote!==true||signed.releaseVersion!==P.VERSION||signed.ownerId!==String(actor.id)||signed.authVersion!==(actor.auth_version||0))P.fail('SERVICE_QUOTE_INVALID','療程報價已失效',409);
  const [[locked]]=await c.query('SELECT id FROM products WHERE id=? FOR UPDATE',[signed.productId]);if(!locked)P.fail('SERVICE_NOT_AVAILABLE','找不到療程',404);
  const current=await quote(c,actor,signed.productId,{tokens,discountBps,packageId:signed.snapshot?.packageId??null,coupon:signed.coupon||null,lock:true});const fresh=tokens.read(current.quoteToken);
  if(signed.coupon&&!current.couponApplied)P.fail('SERVICE_QUOTE_CHANGED',(current.couponRejected?.message||'優惠券已無法使用')+'，請重新報價',409);
  if(fresh.skuVersion!==signed.skuVersion||V.digest(fresh.pricing)!==V.digest(signed.pricing)||V.digest(fresh.snapshot)!==V.digest(signed.snapshot))P.fail('SERVICE_QUOTE_CHANGED','價格或療程資料已變更，請重新報價',409);
  const email=require('./email-policy').normalizeEmail(body.email),name=V.text(body.name,50),phone=V.text(body.phone,20);if(!email||!/^09\d{8}$/.test(phone))P.fail('SERVICE_CONTACT_INVALID','聯絡資料不正確');
  const [o]=await c.query("INSERT INTO orders(user_id,receiver_name,receiver_phone,receiver_email,receiver_address,total_amount,payment_method,order_status,payment_status) VALUES(?,?,?,?,'',?,'bank_transfer','待付款','未付款')",[actor.id,name,phone,email,current.pricing.total]);
  const snapshot={schemaVersion:1,productKind:'service',fulfillmentKind:'line_booking',name:current.name,skuId:signed.productId,...fresh.snapshot,unitPrice:fresh.snapshot.memberPrice,...(current.coupon?{orderCoupon:current.coupon}:{})};
  // A service order is one treatment (one session, or one 包堂方案), without physical stock or freight.
  const [item]=await c.query("INSERT INTO order_items(order_id,product_id,quantity,price,snapshot_version,family_id_snapshot,product_name_snapshot,sku_code_snapshot,sku_label_snapshot,family_version_snapshot,sku_version_snapshot,regular_price_snapshot,member_price_snapshot,price_basis,product_snapshot) VALUES(?,?,1,?,1,?,?,?,?,?,?,?,?, 'member',?)",[o.insertId,signed.productId,snapshot.unitPrice,snapshot.familyId,current.name,snapshot.code,'療程',snapshot.familyVersion,signed.skuVersion,snapshot.regularPrice,snapshot.memberPrice,JSON.stringify(snapshot)]);
  const terms=await Orders.record(c,{orderId:o.insertId,kind:'service',pricing:current.pricing,now});
  // 療程首次體驗券 (087): kept with the order (a member coupon is used up); given back if the order is cancelled unpaid.
  if(current.couponApplied)await require('./coupons').record(c,{orderId:o.insertId,owner:String(actor.id),applied:current.couponApplied,discountCents:current.pricing.couponDiscount?M.parseMoneyToCents(current.pricing.couponDiscount):0n});
  // 包堂 (080): one order for all its sessions. A 單堂 order keeps the pre-080 insert, so it works either way.
  // 包堂加贈 (087): the free sessions count in sessions_total; the plan's free sessions and gift are copied.
  const bonus=fresh.snapshot.bonusSessions||0,gift=fresh.snapshot.giftNote||null;
  if(fresh.snapshot.sessions>1&&(bonus||gift))await c.query('INSERT INTO service_entitlements(order_id,order_item_id,product_id,user_id,sessions_total,package_id,bonus_sessions,gift_note) VALUES(?,?,?,?,?,?,?,?)',[o.insertId,item.insertId,signed.productId,actor.id,fresh.snapshot.sessions+bonus,fresh.snapshot.packageId,bonus,gift]);
  else if(fresh.snapshot.sessions>1)await c.query('INSERT INTO service_entitlements(order_id,order_item_id,product_id,user_id,sessions_total,package_id) VALUES(?,?,?,?,?,?)',[o.insertId,item.insertId,signed.productId,actor.id,fresh.snapshot.sessions,fresh.snapshot.packageId]);
  else await c.query('INSERT INTO service_entitlements(order_id,order_item_id,product_id,user_id) VALUES(?,?,?,?)',[o.insertId,item.insertId,signed.productId,actor.id]);
  await N.enqueue(c,{userId:actor.id,kind:'order_created',details:{orderId:String(o.insertId)},eventKey:'order:'+o.insertId+':created'});
  // 儲值金 (091): pay with the balance at once (all of it, or as much as there is; the rest is paid the usual way).
  if(body.useStoredValue===true){const sv=await require('./stored-value').useForOrder(c,actor,o.insertId,now);return {orderId:String(o.insertId),total:current.pricing.total,orderStatus:sv.paid?'已成立':'待付款',paymentStatus:sv.paid?'已付款':'未付款',...terms,storedValue:{used:sv.used,due:sv.due,paid:sv.paid}};}
  return {orderId:String(o.insertId),total:current.pricing.total,orderStatus:'待付款',paymentStatus:'未付款',...terms};
 });
}
async function appointment(c,actor,id,body,now=new Date(),{slotsEnabled=process.env.SERVICE_SLOTS_ENABLED==='true',holdsEnabled=process.env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',excludeRequestId=null,clock=()=>now,byMember=false,noShow=false}={}){
 // 會員線上取消 (090) comes through service-booking-member-changes.memberCancel only.
 if(actor.role!=='admin'&&!(byMember&&actor.role==='member'&&body.cancel===true))P.fail('ADMIN_REQUIRED','需要管理員權限',403);
 if(holdsEnabled&&!slotsEnabled)P.fail('SCHEDULE_DISABLED','預約申請已啟用，不能繞過時段管理',503);
 const {order,terms}=await S.locked(c,id,actor);
 if(terms.kind!=='service'||order.payment_status!=='已付款'||order.order_status!=='已成立'||terms.refund_state==='full'||await require('./commerce-points').openRefunds(c,id))P.fail('BOOKING_NOT_ALLOWED','收款前、退款中或非待履約療程不可預約',409);
 const [[entitlement]]=await c.query('SELECT status,product_id FROM service_entitlements WHERE order_id=? FOR UPDATE',[id]);if(!entitlement||!['available','booked'].includes(entitlement.status))P.fail('BOOKING_NOT_ALLOWED','療程權益不可預約',409);
 const [[old]]=await c.query('SELECT a.*,CAST(a.id AS CHAR) AS id,CAST(a.version AS CHAR) AS version'+S.dateColumns('a',['starts_at','ends_at'])+' FROM service_appointments a WHERE order_id=? FOR UPDATE',[id]);
 if(old&&String(body.expectedVersion)!==String(old.version)||!old&&body.expectedVersion!==null)P.fail('APPOINTMENT_VERSION_CONFLICT','預約資料已變更，請重新載入',409);
 const cancel=body.cancel===true;let start,end;
 if(!cancel){start=P.utc(body.startsAt);end=P.utc(body.endsAt);if(start<=now||end<=start||end-start>24*3600000)P.fail('APPOINTMENT_TIME_INVALID','預約時間不正確');}
 else if(!old||old.status!=='scheduled')P.fail('APPOINTMENT_NOT_SCHEDULED','沒有可取消的預約',409);
 if(!slotsEnabled&&old?.slot_id)P.fail('SCHEDULE_DISABLED','此預約須透過已核准的時段管理操作',503);
 if(holdsEnabled&&!excludeRequestId){const [pending]=await c.query("SELECT id FROM service_booking_requests WHERE order_id=? AND status='pending' AND expires_at>? FOR UPDATE",[id,P.sqlDate(now)]);if(pending.length)P.fail('BOOKING_REQUEST_PENDING','此訂單有待確認申請，請先由申請清單核准或拒絕',409);}
 const slotId=slotsEnabled?await require('./service-schedule').reserve(c,{old,body,start,end,cancel,productId:entitlement.product_id,holdsEnabled,excludeRequestId,now,clock}):null;
 // 預約紀錄 (090): the approved request behind a confirmed appointment that is now cancelled or moved says so.
 if(old?.status==='scheduled'&&(cancel||start.getTime()!==Date.parse(P.fromSql(old.starts_at)))){try{const [[last]]=await c.query("SELECT CAST(MAX(id) AS CHAR) AS id FROM service_booking_requests WHERE order_id=? AND status='approved'",[id]);if(last?.id)await c.query('UPDATE service_booking_requests SET ended=? WHERE id=? AND ended IS NULL',[cancel?'cancelled':'moved',last.id]);}catch(e){if(e?.code!=='ER_BAD_FIELD_ERROR'&&e?.code!=='ER_NO_SUCH_TABLE')throw e;}}
 let appointmentId=old&&String(old.id),version=old?V.increment(String(old.version)):'1';
 if(old)await c.query('UPDATE service_appointments SET starts_at=?,ends_at=?,status=?,version=version+1,updated_at=?'+(slotsEnabled?',slot_id=?':'')+' WHERE id=?',[P.sqlDate(cancel?P.fromSql(old.starts_at):start),P.sqlDate(cancel?P.fromSql(old.ends_at):end),cancel?'cancelled':'scheduled',P.sqlDate(now),...(slotsEnabled?[slotId]:[]),old.id]);
 else{await c.query('INSERT INTO service_appointments(order_id,user_id,starts_at,ends_at,created_by,updated_at'+(slotsEnabled?',slot_id':'')+') VALUES(?,?,?,?,?,?'+(slotsEnabled?',?':'')+')',[id,order.user_id,P.sqlDate(start),P.sqlDate(end),actor.id,P.sqlDate(now),...(slotsEnabled?[slotId]:[])]);appointmentId=await require('./sku-repository').lastId(c);}
 await c.query('UPDATE service_entitlements SET status=? WHERE order_id=?',[cancel?'available':'booked',id]);
 // 未到不扣堂 (093): the member is not sent 預約已取消; 我的療程 shows the 未到 record.
 if(!noShow)await N.enqueue(c,{userId:order.user_id,kind:cancel?'appointment_cancelled':'appointment_confirmed',eventKey:'appointment:'+appointmentId+':'+version+':notice',appointmentId,appointmentVersion:version,details:{orderId:String(id),startsAt:cancel?P.fromSql(old.starts_at):start.toISOString(),...(byMember?{byMember:true}:{})}});
 if(!cancel)for(const hours of [24,2]){const at=new Date(start.getTime()-hours*3600000);if(at>=now)await N.enqueue(c,{userId:order.user_id,kind:'appointment_reminder',inApp:false,eventKey:'appointment:'+appointmentId+':'+version+':'+hours,notBefore:at,appointmentId,appointmentVersion:version,details:{orderId:String(id),startsAt:start.toISOString()}});}
 await S.audit(c,actor,id,cancel?(noShow?'no_show_appointment':byMember?'member_cancel_appointment':'cancel_appointment'):'schedule_appointment',{appointmentId,version});return {appointmentId,version:String(version),status:cancel?'cancelled':'scheduled'};
}
module.exports={catalog,publicCatalog,createCatalog,updatePrice,quote,createOrder,appointment};
