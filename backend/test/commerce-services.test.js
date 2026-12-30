'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Services=require('../services/commerce-services'),O=require('../services/commerce-orders'),P=require('../services/commerce-policy'),Q=require('../services/sku-quote'),S=require('../services/commerce-store');
const now=new Date('2026-11-09T07:00:00.000Z'),member={id:1000,role:'member',auth_version:0},admin={id:9,role:'admin'};
function fixture(){
 const s={requests:new Map(),order:null,terms:null,appointment:null,entitlement:null,payments:[],items:[],notices:[],ledger:[],pending:0,lot:null,sql:[],lastId:'9007199254741999'};
 async function query(sql,a=[]){
  assert.equal((sql.match(/\?/g)||[]).length,a.length,sql);s.sql.push(sql);
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[{TRIGGER_NAME:'commerce_audit_no_update',ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:'UPDATE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"},{TRIGGER_NAME:'commerce_audit_no_delete',ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:'DELETE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}]];
  if(sql.includes('SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.startsWith('INSERT INTO order_requests')){const key=a[0]+a[1];if(s.requests.has(key))throw Object.assign(Error('dup'),{code:'ER_DUP_ENTRY'});s.requests.set(key,{payload_hash:a[2],result_json:null});return [{affectedRows:1}];}
  if(sql.startsWith('SELECT payload_hash'))return [[s.requests.get(a[0]+a[1])]];
  if(sql.startsWith('UPDATE order_requests')){s.requests.get(a[1]+a[2]).result_json=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('SELECT id,role,status'))return [[{id:1000,role:'member',status:'active',is_deleted:0}]];
  if(sql.startsWith('SELECT p.id,p.name,p.product_code'))return [[{id:11,name:'Synthetic treatment',product_code:'WEB-SERVICE',price:'199.00',member_price:'199.00',status:'active',family_id:'9007199254741998',family_version:'3',sku_version:'2',description:'Synthetic only'}]];
  if(sql==='SELECT id FROM products WHERE id=? FOR UPDATE')return [[{id:11}]];
  if(sql.startsWith('INSERT INTO orders(')){s.order={id:30,user_id:a[0],receiver_name:a[1],total_amount:a[4],order_status:'待付款',payment_status:'未付款',payment_method:'bank_transfer'};return [{insertId:30}];}
  if(sql.startsWith('INSERT INTO order_items')){s.items.push(a);return [{insertId:40}];}
  if(sql.startsWith('INSERT INTO commerce_order_terms')){s.terms={order_id:a[0],policy_version:a[1],kind:a[2],pricing:a[3],goods_paid:a[4],shipping_paid:a[5],payment_due_at:a[6],created_at:a[7],refund_state:'none',refunded_goods:0,refunded_shipping:0,points_recovered:0};return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE orders SET points_earn_policy')){s.order.points_earn_policy=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO service_entitlements')){s.entitlement={order_id:a[0],product_id:a[2],status:'unpaid',sessions_total:a[4]||1,package_id:a[5]??null};return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO commerce_notifications')){s.notices.push({eventKey:a[1],kind:a[2],notBefore:a[4],appointmentId:a[5],version:a[6]});return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO member_notifications')||sql.startsWith('INSERT INTO commerce_admin_audit'))return [{affectedRows:1}];
  if(sql.startsWith('SELECT * FROM orders'))return [s.order?[{...s.order}]:[]];
  if(sql.includes('FROM commerce_order_terms t'))return [[{...s.terms}]];
  if(sql.startsWith('INSERT INTO payments')){s.payments.push({amount:a[3]});return [{insertId:50}];}
  if(sql.includes("UPDATE orders SET payment_status='待確認'")){s.order.payment_status='待確認';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_order_terms SET reported_at=')){s.terms.reported_at=a[0];return [{affectedRows:1}];}
  if(sql.includes("UPDATE orders SET payment_status='已付款'")){s.order.payment_status='已付款';s.order.order_status='已成立';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE payments SET status='))return [{affectedRows:1}];
  if(sql.startsWith('UPDATE commerce_order_terms SET bank_received_at')){s.terms.bank_received_at=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE service_entitlements SET status=')){s.entitlement.status=sql.includes("'available'")?'available':sql.includes("'completed'")?'completed':a[0];return [{affectedRows:1}];}
  if(sql.startsWith('SELECT COUNT(*) AS n FROM commerce_refunds'))return [[{n:0}]];
  if(sql.startsWith('SELECT status,product_id FROM service_entitlements'))return [[{...s.entitlement}]];
  if(sql.includes('FROM service_appointments a WHERE order_id='))return [s.appointment?[{...s.appointment}]:[]];
  if(sql.startsWith('INSERT INTO service_appointments')){s.appointment={id:s.lastId,order_id:a[0],user_id:a[1],starts_at:a[2],ends_at:a[3],status:'scheduled',version:'1',...(sql.includes('slot_id')?{slot_id:a[6]}:{})};return [{insertId:999}];}
  if(sql.includes('LAST_INSERT_ID()'))return [[{id:s.lastId}]];
  if(sql.startsWith('UPDATE service_appointments SET starts_at=')){Object.assign(s.appointment,{starts_at:a[0],ends_at:a[1],status:a[2],version:String(BigInt(s.appointment.version)+1n),...(sql.includes('slot_id=?')?{slot_id:a[5]}:{})});return [{affectedRows:1}];}
  if(sql.startsWith("UPDATE orders SET order_status='已完成'")){s.order.order_status='已完成';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_order_terms SET completed_at=')){s.terms.completed_at=a[0];return [{affectedRows:1}];}
  if(sql.startsWith("UPDATE service_appointments SET status='completed'")){s.appointment.status='completed';return [{affectedRows:1}];}
  if(sql.startsWith('SELECT role FROM users'))return [[{role:'member'}]];
  if(sql.startsWith('INSERT INTO points_accounts'))return [{affectedRows:1}];
  if(sql.startsWith('SELECT user_id FROM points_accounts'))return [[{user_id:1000}]];
  if(sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash')){const t=s.ledger.find(t=>t.key===a[0]);return [t?[{id:t.id,requestHash:t.hash}]:[]];}
  if(sql.startsWith('INSERT INTO points_lots')){s.lot={points:a[3],matures_at:a[4],effective_at:null,expires_at:null};return [{insertId:91}];}
  if(sql.startsWith('SELECT CAST(id AS CHAR) AS lotId'))return [[{lotId:'91'}]];
  if(sql.startsWith('INSERT INTO points_transactions')){s.ledger.push({id:'92',key:a[6],hash:a[7]});return [{insertId:92}];}
  if(sql.startsWith('UPDATE points_accounts SET pending_points=pending_points+')){s.pending+=a[0];return [{affectedRows:1}];}
  if(sql.includes('FROM payment_method_settings'))return [s.paymentSettings||[]];
  if(sql.includes('FROM service_packages'))return [s.packages||[]];
  if(sql.includes('sessions_total,sessions_used FROM service_entitlements'))return [s.entitlement?[{order_id:String(s.entitlement.order_id),sessions_total:s.entitlement.sessions_total||1,sessions_used:s.entitlement.sessions_used||0}]:[]];
  if(sql.startsWith('INSERT INTO service_session_logs')){(s.sessionLogs||=[]).push(a);return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE service_entitlements SET sessions_used=')){s.entitlement.sessions_used=a[0];return [{affectedRows:1}];}
  // 預約紀錄 (090): no booking request behind these appointments.
  if(sql.startsWith('SELECT CAST(MAX(id) AS CHAR) AS id FROM service_booking_requests'))return [[{id:null}]];
  if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
    throw Error('Unexpected service SQL: '+sql);
 }
 return {s,query};
}
async function place(db){const tokens=Q.codec(Buffer.alloc(32,44),()=>now.getTime()),q=await Services.quote(db,member,'11',{tokens,discountBps:1500}),body={name:'Synthetic',phone:'0900000000',email:'synthetic@example.invalid',quoteToken:q.quoteToken};const result=await Services.createOrder(db,member,body,'service-order-0000001',{tokens,discountBps:1500,now});return {result,tokens,body};}
test('service quote / order use real token codec, integer rounding, complete snapshots and zero freight (SQL double)',async()=>{
 const db=fixture(),{result,tokens,body}=await place(db);assert.equal(result.total,'170.00');assert.equal(result.shippingPaid,0);assert.equal(db.s.items[0][2],'199.00');const snapshot=JSON.parse(db.s.items[0].at(-1));assert.equal(snapshot.familyId,'9007199254741998');assert.equal(snapshot.productKind,'service');assert.equal(snapshot.fulfillmentKind,'line_booking');assert.ok(!db.s.sql.some(sql=>sql.startsWith('UPDATE products')));assert.equal(db.s.entitlement.status,'unpaid');
 const replay=await Services.createOrder(db,member,body,'service-order-0000001',{tokens,discountBps:1500,now});assert.equal(replay.replayed,true);assert.equal(db.s.items.length,1);
});
test('service cannot book before bank verification; next-day review accepts a timely bank receipt',async()=>{
 const db=fixture();await place(db);
 await assert.rejects(Services.appointment(db,admin,'30',{expectedVersion:null,startsAt:'2026-11-12T01:00:00.000Z',endsAt:'2026-11-12T02:00:00.000Z'},now),{code:'BOOKING_NOT_ALLOWED'});
 await O.reportPayment(db,member,'30',{amount:'170',payerName:'Synthetic',accountLast5:'12345'},new Date('2026-11-09T15:59:00.000Z'));assert.equal(db.s.order.payment_status,'待確認');assert.equal(db.s.pending,0);
 await O.confirmPayment(db,admin,'30',{bankReceivedAt:'2026-11-09T15:59:59.999Z'},new Date('2026-11-10T01:00:00.000Z'));assert.equal(db.s.entitlement.status,'available');assert.equal(db.s.pending,0);
});
test('the exact 24-hour cutoff, future bank timestamps and receipt before ordering require manual review',async()=>{
 for(const [stamp,now] of [['2026-11-10T07:00:00.000Z','2026-11-10T08:00:00.000Z'],['2026-11-11T01:00:00.000Z','2026-11-10T01:00:00.000Z'],['2026-11-09T06:59:59.999Z','2026-11-10T08:00:00.000Z']]){const db=fixture();await place(db);await assert.rejects(O.confirmPayment(db,admin,'30',{bankReceivedAt:stamp},new Date(now)),{code:'PAYMENT_MANUAL_REVIEW_REQUIRED'});assert.equal(db.s.order.payment_status,'未付款');}
 const db=fixture();await place(db);await assert.rejects(O.reportPayment(db,member,'30',{amount:'170',payerName:'Synthetic',accountLast5:'12345'},new Date('2026-11-10T07:00:00.000Z')),{code:'PAYMENT_DEADLINE_PASSED'});
});
test('appointment revisions retain safe BIGINT IDs and invalidate old reminder versions',async()=>{
 const db=fixture();await place(db);await O.confirmPayment(db,admin,'30',{bankReceivedAt:'2026-11-09T08:00:00.000Z'},new Date('2026-11-09T09:00:00.000Z'));
 const first=await Services.appointment(db,admin,'30',{expectedVersion:null,startsAt:'2026-11-12T01:00:00.000Z',endsAt:'2026-11-12T02:00:00.000Z'},now);assert.equal(first.appointmentId,'9007199254741999');assert.equal(first.version,'1');assert.equal(db.s.notices.filter(n=>n.kind==='appointment_reminder').length,2);
 await assert.rejects(Services.appointment(db,admin,'30',{expectedVersion:'0',cancel:true},now),{code:'APPOINTMENT_VERSION_CONFLICT'});
 const changed=await Services.appointment(db,admin,'30',{expectedVersion:'1',startsAt:'2026-11-13T01:00:00.000Z',endsAt:'2026-11-13T02:00:00.000Z'},now);assert.equal(changed.version,'2');assert.ok(db.s.notices.filter(n=>n.kind==='appointment_reminder').some(n=>n.version==='1'));assert.ok(db.s.notices.some(n=>n.version==='2'));
});
test('only admin can finish a treatment after its booked end, then earn waits until Taipei midnight on day 8',async()=>{
 const db=fixture();await place(db);await O.confirmPayment(db,admin,'30',{bankReceivedAt:'2026-11-09T08:00:00.000Z'},new Date('2026-11-09T09:00:00.000Z'));
 await Services.appointment(db,admin,'30',{expectedVersion:null,startsAt:'2026-11-12T01:00:00.000Z',endsAt:'2026-11-12T02:00:00.000Z'},now);
 await assert.rejects(O.complete(db,member,'30',new Date('2026-11-12T03:00:00.000Z'),{service:true}),{code:'ADMIN_REQUIRED'});
 await assert.rejects(O.complete(db,admin,'30',now,{service:true}),{code:'SERVICE_NOT_FINISHED'});
 const result=await O.complete(db,admin,'30',new Date('2026-11-12T02:00:00.000Z'),{service:true});assert.equal(result.completed,true);assert.equal(db.s.pending,170);assert.equal(db.s.lot.matures_at,'2026-11-19 16:00:00.000');assert.equal(db.s.lot.effective_at,null);
 assert.equal((await O.complete(db,admin,'30',new Date('2026-11-13T02:00:00.000Z'),{service:true})).replayed,true);assert.equal(db.s.ledger.length,1);
});
test('包堂: a plan is one order of N sessions; each session but the last is logged and the order stays open for the next booking',async()=>{
 const db=fixture();db.s.packages=[{id:'7',product_id:'11',sessions:3,price:'540.00',member_price:'510.00',status:'active'}];
 const tokens=Q.codec(Buffer.alloc(32,44),()=>now.getTime());
 await assert.rejects(Services.quote(db,member,'11',{tokens,packageId:'8'}),{code:'SERVICE_PACKAGE_NOT_AVAILABLE'});
 const q=await Services.quote(db,member,'11',{tokens,packageId:'7'});assert.equal(q.name,'Synthetic treatment（3 堂）');assert.equal(q.sessions,3);assert.equal(q.pricing.total,'510.00');
 const result=await Services.createOrder(db,member,{name:'Synthetic',phone:'0900000000',email:'synthetic@example.invalid',quoteToken:q.quoteToken},'service-order-0000009',{tokens,now});
 assert.equal(result.total,'510.00');const snapshot=JSON.parse(db.s.items[0].at(-1));assert.equal(snapshot.sessions,3);assert.equal(snapshot.packageId,'7');assert.equal(snapshot.regularPrice,'540.00');
 assert.equal(db.s.items[0][4],'Synthetic treatment（3 堂）');assert.equal(db.s.entitlement.sessions_total,3);assert.equal(db.s.entitlement.package_id,'7');
 await O.confirmPayment(db,admin,'30',{bankReceivedAt:'2026-11-09T08:00:00.000Z'},new Date('2026-11-09T09:00:00.000Z'));
 const days=['12','13','14'];
 for(const [i,day] of days.entries()){
  await Services.appointment(db,admin,'30',{expectedVersion:db.s.appointment?db.s.appointment.version:null,startsAt:'2026-11-'+day+'T01:00:00.000Z',endsAt:'2026-11-'+day+'T02:00:00.000Z'},now);
  const done=await O.complete(db,admin,'30',new Date('2026-11-'+day+'T02:00:00.000Z'),{service:true});
  assert.equal(done.sessionCompleted,i+1);assert.equal(done.sessionsTotal,3);assert.equal(db.s.sessionLogs.length,i+1);
  if(i<2){assert.equal(done.completed,false);assert.equal(db.s.entitlement.status,'available');assert.equal(db.s.order.order_status,'已成立');assert.equal(db.s.appointment.status,'completed');}
  else{assert.equal(done.completed,true);assert.equal(db.s.order.order_status,'已完成');assert.equal(db.s.entitlement.status,'completed');}
 }
 assert.deepEqual(db.s.sessionLogs.map(l=>l[1]),[1,2,3]);
});
test('wrong owner and non-admin bank verification cannot mutate an order',async()=>{
 const db=fixture();await place(db);await assert.rejects(O.reportPayment(db,{id:2000,role:'member'},'30',{},now),{code:'ORDER_NOT_FOUND'});await assert.rejects(O.confirmPayment(db,member,'30',{bankReceivedAt:now.toISOString()},now),{code:'ADMIN_REQUIRED'});assert.equal(db.s.order.payment_status,'未付款');
});
test('enabling request holds without slot enforcement cannot fall back to legacy scheduling',async()=>{
 await assert.rejects(Services.appointment({query:async()=>{throw Error('must not query');}},admin,'30',{expectedVersion:null},now,{slotsEnabled:false,holdsEnabled:true}),{code:'SCHEDULE_DISABLED'});
});
test('slot-backed confirmation reuses actual appointment/reminder service and cancellation versions (SQL double)',async()=>{
 const db=fixture();await place(db);await O.confirmPayment(db,admin,'30',{bankReceivedAt:'2026-11-09T08:00:00.000Z'},new Date('2026-11-09T09:00:00.000Z'));
 const originalQuery=db.query;let full=false;
 db.query=async(sql,a=[])=>{
  assert.equal((sql.match(/\?/g)||[]).length,a.length);
  const qualifications=require('./qualification-metadata.cjs')(sql);if(qualifications)return qualifications;
  if(sql.startsWith('SELECT is_active FROM service_resource_qualifications'))return [[{is_active:1}]];
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries({service_schedule_rules:['product_id','duration_minutes','buffer_before_minutes','buffer_after_minutes','version'],service_schedule_resources:['id','name'],service_schedule_slots:['id','resource_id','starts_at','ends_at','capacity','status','version'],service_appointments:['slot_id']}).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [[{CONSTRAINT_NAME:'chk_service_slot_values',ENFORCED:'YES'}]];
  if(sql.includes("TABLE_NAME='service_schedule_rules'"))return [[{COLUMN_NAME:'product_id',REFERENCED_TABLE_NAME:'products',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.includes('FROM information_schema.KEY_COLUMN_USAGE'))return [[{TABLE_NAME:'service_schedule_slots',COLUMN_NAME:'resource_id',REFERENCED_TABLE_NAME:'service_schedule_resources',REFERENCED_COLUMN_NAME:'id'},{TABLE_NAME:'service_appointments',COLUMN_NAME:'slot_id',REFERENCED_TABLE_NAME:'service_schedule_slots',REFERENCED_COLUMN_NAME:'id'}]];
  if(sql.startsWith('SELECT duration_minutes'))return [[{duration_minutes:60,buffer_before_minutes:0,buffer_after_minutes:0}]];
  if(sql.startsWith('SELECT id FROM service_schedule_resources'))return [[{id:'1'}]];
  if(sql.includes('FROM service_schedule_slots s WHERE'))return [[{id:'2',resource_id:'1',starts_at:'2026-11-12T01:00:00.000Z',ends_at:'2026-11-12T02:00:00.000Z',capacity:1,status:'open',version:'1'}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM service_appointments'))return [[{n:full?1:0}]];
  return originalQuery(sql,a);
 };
 const body={slotId:'2',expectedVersion:null,startsAt:'2026-11-12T01:00:00.000Z',endsAt:'2026-11-12T02:00:00.000Z'};
 full=true;await assert.rejects(Services.appointment(db,admin,'30',body,now,{slotsEnabled:true}),{code:'SLOT_FULL'});assert.equal(db.s.appointment,null);
 full=false;await Services.appointment(db,admin,'30',body,now,{slotsEnabled:true});assert.equal(db.s.appointment.slot_id,'2');assert.equal(db.s.entitlement.status,'booked');assert.equal(db.s.notices.filter(n=>n.kind==='appointment_reminder').length,2);
 await Services.appointment(db,admin,'30',{expectedVersion:'1',cancel:true},now,{slotsEnabled:true});assert.equal(db.s.appointment.status,'cancelled');assert.equal(db.s.appointment.version,'2');assert.equal(db.s.entitlement.status,'available');assert.ok(db.s.notices.some(n=>n.kind==='appointment_cancelled'&&n.version==='2'));
 await assert.rejects(Services.appointment(db,admin,'30',{...body,expectedVersion:'2'},now,{slotsEnabled:false}),{code:'SCHEDULE_DISABLED'});
});
test('treatment price change validates prices and the SKU version, then moves the version',async()=>{
 const calls=[];const c={query:async(sql,a)=>{calls.push([sql,a]);if(sql.startsWith('SELECT p.id,CAST(p.sku_version'))return [[{id:11,sku_version:'3'}]];return [{affectedRows:1}];}};
 await assert.rejects(Services.updatePrice(c,member,'11',{price:'1800',expectedVersion:'3'}),{code:'ADMIN_REQUIRED'});
 await assert.rejects(Services.updatePrice(c,admin,'11',{price:'1800',memberPrice:'2000',expectedVersion:'3'}),{code:'SERVICE_PRICE_INVALID'});
 await assert.rejects(Services.updatePrice(c,admin,'11',{price:'0',expectedVersion:'3'}),{code:'SERVICE_PRICE_INVALID'});
 await assert.rejects(Services.updatePrice(c,admin,'11',{price:'1800',expectedVersion:'2'}),{code:'SERVICE_VERSION_CONFLICT'});
 const r=await Services.updatePrice(c,admin,'11',{price:'1800',memberPrice:'1500',expectedVersion:'3'});
 assert.deepEqual(r,{productId:'11',price:'1800.00',memberPrice:'1500.00',version:'4'});
 const update=calls.find(([s])=>s.startsWith('UPDATE products SET price'));
 assert.deepEqual(update[1],['1800.00','1500.00',11]);
});
test('storefront treatments carry page content tabs and public image URLs',async()=>{
 const c={query:async(sql,a)=>{
  if(sql.startsWith('SELECT p.id,p.name'))return [[{id:11,name:'保濕護理',product_code:'SV1',price:'1800.00',member_price:null,status:'active',family_id:'5',sku_version:'2',family_version:'3',description:'簡介',
   content_layout:JSON.stringify({version:2,attributes:[{label:'療程時間',value:'60 分鐘'}],sections:[{title:'療程介紹',kind:'gallery'},{title:'療程流程',kind:'text',body:'清潔、敷膜'}]}),main_asset_id:'70'}]];
  if(sql.includes('FROM product_family_media'))return assert.deepEqual(a,['attached','5']),[[{family_id:'5',asset_id:'71'},{family_id:'5',asset_id:'72'}]];
  if(sql.includes('FROM service_packages'))return [[{id:'7',product_id:'11',sessions:5,price:'8000.00',member_price:'7500.00',status:'active'}]];
  throw Error('Unexpected '+sql);}};
 const [s]=await Services.publicCatalog(c);
 assert.equal(s.content_layout,undefined);
 assert.equal(s.imageUrl,'/api/v2/catalog/assets/70');
 assert.deepEqual(s.mediaUrls,['/api/v2/catalog/assets/71','/api/v2/catalog/assets/72']);
 assert.deepEqual(s.contentLayout.sections.map(x=>x.title),['療程介紹','療程流程']);
});
test('匯款回報 is refused while 銀行轉帳 is switched off in 後台 › 付款方式 (068)',async()=>{
 const db=fixture();await place(db);db.s.paymentSettings=[{method:'bank_transfer',enabled:0,version:'1'}];
 await assert.rejects(O.reportPayment(db,member,'30',{amount:'170',payerName:'Synthetic',accountLast5:'12345'},new Date('2026-11-09T15:59:00.000Z')),{code:'BANK_TRANSFER_DISABLED'});
 assert.equal(db.s.order.payment_status,'未付款');
});
test('包堂加贈 (087): the plan name, snapshot and entitlement carry the free sessions and the gift; a trial coupon is refused on a plan',async()=>{
 const db=fixture();db.s.packages=[{id:'7',product_id:'11',sessions:3,price:'540.00',member_price:'510.00',status:'active',bonus_sessions:1,gift_note:'保養組'}];
 const tokens=Q.codec(Buffer.alloc(32,44),()=>now.getTime());
 const q=await Services.quote(db,member,'11',{tokens,packageId:'7'});assert.equal(q.name,'Synthetic treatment（3 堂＋加贈 1 堂）');assert.equal(q.bonusSessions,1);assert.equal(q.giftNote,'保養組');assert.equal(q.pricing.total,'510.00');
 {const base=db.query,care={id:'5',name:'療程折 50',kind:'code',code:'CARE2026',auto_issue:'none',audience:'members',discount_type:'amount',amount_off:50,percent_off_bps:null,max_discount:null,min_amount:null,valid_days:null,total_limit:null,per_buyer_limit:null,starts_at:'2026-11-01T00:00:00.000000Z',ends_at:'2027-01-01T00:00:00.000000Z',is_enabled:1,version:'1',scope:'goods'};
 db.query=async(sql,a=[])=>sql==='SELECT scope FROM coupons LIMIT 0'?[[]]:sql.includes('FROM coupons c WHERE c.code=?')?[[care]]:base(sql,a);
 const r=await Services.quote(db,member,'11',{tokens,packageId:'7',coupon:{code:'CARE2026'}});assert.equal(r.couponRejected.message,'此優惠券限商品使用，不適用療程');assert.equal(r.pricing.total,'510.00');
 care.scope='treatment';const ok=await Services.quote(db,member,'11',{tokens,packageId:'7',coupon:{code:'CARE2026'}});assert.equal(ok.couponRejected,null,'a 療程券 fits a plan');assert.equal(ok.pricing.total,'460.00');
 db.query=base;}
 const ent=[],base=db.query;db.query=async(sql,a=[])=>{if(sql.startsWith('INSERT INTO service_entitlements')&&sql.includes('bonus_sessions'))ent.push(a);return base(sql,a);};
 await Services.createOrder(db,member,{name:'Synthetic',phone:'0900000000',email:'synthetic@example.invalid',quoteToken:q.quoteToken},'service-order-0000087',{tokens,now});
 const snapshot=JSON.parse(db.s.items[0].at(-1));assert.equal(snapshot.bonusSessions,1);assert.equal(snapshot.giftNote,'保養組');
 assert.equal(ent.length,1);assert.equal(ent[0][4],4,'sessions_total counts the free session');assert.equal(ent[0][6],1);assert.equal(ent[0][7],'保養組');
});
test('療程首次體驗券 (087): a 單堂 quote lists and applies it; the order records it once',async()=>{
 const db=fixture(),writes=[],base=db.query;
 const trial={id:'5',name:'療程體驗折 50',kind:'member',code:null,auto_issue:'first_treatment',audience:'members',discount_type:'amount',amount_off:50,percent_off_bps:null,max_discount:null,min_amount:null,valid_days:30,total_limit:null,per_buyer_limit:null,starts_at:'2026-11-01T00:00:00.000000Z',ends_at:'2027-01-01T00:00:00.000000Z',is_enabled:1,version:'1',scope:'treatment'};
 const given={id:'3',coupon_id:'5',source:'first_treatment',status:'available',valid_from:'2026-11-01T00:00:00.000000Z',valid_until:'2026-12-31T00:00:00.000000Z'};
 let serviceOrders=0;
 db.query=async(sql,a=[])=>{
  if(sql==='SELECT scope FROM coupons LIMIT 0')return [[]];
  if(sql.includes('FROM member_coupons m WHERE m.id=? AND m.user_id=?'))return [[given]];
  if(sql.includes('FROM coupons c WHERE c.id=?'))return [[trial]];
  if(sql.startsWith('UPDATE member_coupons'))return [{affectedRows:1}];
  if(sql.includes("t.kind='service'"))return [[{n:serviceOrders}]];
  if(sql.includes('FROM coupon_redemptions WHERE coupon_id=?'))return [[{total:0,mine:0}]];
  if(sql.includes('FROM member_coupons m JOIN coupons c'))return [[]];
  if(sql.startsWith('INSERT INTO coupon_redemptions')){writes.push(a);return [{affectedRows:1}];}
  return base(sql,a);
 };
 const tokens=Q.codec(Buffer.alloc(32,44),()=>now.getTime());
 const q=await Services.quote(db,member,'11',{tokens,coupon:{memberCouponId:'3'},withOptions:true});
 assert.equal(q.couponRejected,null);assert.equal(q.pricing.total,'149.00');assert.deepEqual(q.couponOptions,[]);
 serviceOrders=1;assert.equal((await Services.quote(db,member,'11',{tokens,coupon:{memberCouponId:'3'}})).couponRejected.message,'療程首次體驗券限第一次購買療程使用');
 serviceOrders=0;const result=await Services.createOrder(db,member,{name:'Synthetic',phone:'0900000000',email:'synthetic@example.invalid',quoteToken:q.quoteToken},'service-order-0000088',{tokens,now});
 assert.equal(result.total,'149.00');assert.equal(writes.length,1);assert.equal(writes[0][0],'5');assert.equal(writes[0][1],'3');assert.equal(writes[0][6],50);
 const snapshot=JSON.parse(db.s.items[0].at(-1));assert.equal(snapshot.orderCoupon.memberCouponId,'3');
});
