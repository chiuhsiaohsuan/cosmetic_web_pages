'use strict';
// SQL double: exercises the real refund service and transaction boundary, never MySQL.
const test=require('node:test'),assert=require('node:assert/strict');
const O=require('../services/commerce-orders'),P=require('../services/commerce-policy'),S=require('../services/commerce-store');
const at=new Date('2026-11-09T07:00:00.000Z'),member={id:1,role:'member'},admin={id:2,role:'admin'};
function fixture({kind='service',orderItems=[],shippingPaid=0}={}){
 const state={order:{id:30,user_id:1,payment_status:'已付款',order_status:'已成立'},terms:{order_id:30,policy_version:P.VERSION,kind,goods_paid:199,shipping_paid:shippingPaid,refunded_goods:0,refunded_shipping:0,refund_state:'none',points_recovered:0},orderItems,refundItems:[],refunds:[],requests:{},notices:[],audit:[],entitlement:'booked',appointment:{status:'scheduled',version:1},commits:0,rollbacks:0};let fault=false,snapshot;
 const c={async query(sql,a=[]){
  if(sql.startsWith('SELECT order_id FROM points_mall_point_holds'))throw Object.assign(Error('pre-035 fixture'),{code:'ER_NO_SUCH_TABLE',errno:1146});
  assert.equal((sql.match(/\?/g)||[]).length,a.length,sql);
  if(sql.startsWith('SET '))return [[]];
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[...['UPDATE','DELETE'].map(event=>({TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}))]];
  if(sql.startsWith('INSERT INTO order_requests')){if(state.requests[a[0]+a[1]])throw Object.assign(Error('dup'),{code:'ER_DUP_ENTRY'});state.requests[a[0]+a[1]]={payload_hash:a[2],result_json:null};return [{affectedRows:1}];}
  if(sql.startsWith('SELECT payload_hash'))return [[state.requests[a[0]+a[1]]]];
  if(sql.startsWith('UPDATE order_requests')){state.requests[a[1]+a[2]].result_json=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('SELECT * FROM orders'))return [[{...state.order}]];
  if(sql.includes('FROM commerce_order_terms t'))return [[{...state.terms}]];
  if(sql.startsWith('SELECT CAST(id AS CHAR) AS id,quantity,CAST(goods_paid_snapshot AS CHAR)'))return [state.orderItems.filter(item=>item.order_id===a[0]).map(item=>({...item}))];
  if(sql.startsWith('SELECT order_item_id,quantity,CAST(goods_amount AS CHAR)'))return [state.refundItems.filter(item=>item.refund_id===String(a[0])&&item.order_id===a[1]).map(({order_item_id,quantity,goods_amount})=>({order_item_id,quantity,goods_amount}))];
  if(sql.startsWith('SELECT ri.order_item_id,ri.quantity FROM commerce_refund_items'))return [state.refundItems.filter(item=>item.order_id===a[0]&&(!sql.includes('r.id<>?')||item.refund_id!==String(a[1]))&&state.refunds.find(refund=>refund.id===item.refund_id)?.status==='approved').map(({order_item_id,quantity})=>({order_item_id,quantity}))];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM commerce_refunds'))return [[{n:state.refunds.filter(r=>r.status==='requested').length}]];
  if(sql.startsWith('INSERT INTO commerce_refunds')){state.refunds.push({id:String(90+state.refunds.length),order_id:a[0],user_id:a[1],request_key:a[2],goods_amount:a[3],shipping_amount:a[4],reason:a[5],status:'requested'});return [{insertId:90}];}
  if(sql.startsWith('INSERT INTO commerce_refund_items')){state.refundItems.push({refund_id:String(a[0]),order_id:a[1],order_item_id:String(a[2]),quantity:a[3],goods_amount:a[4]});return [{affectedRows:1}];}
  if(sql.includes('LAST_INSERT_ID()'))return [[{id:state.refunds.at(-1).id}]];
  if(sql.startsWith('SELECT order_id FROM commerce_refunds'))return [state.refunds.filter(r=>r.id===String(a[0])).map(r=>({order_id:r.order_id}))];
  if(sql.startsWith('SELECT r.*,CAST(r.id'))return [state.refunds.filter(r=>r.id===String(a[0])).map(r=>({...r}))];
  if(sql.startsWith("UPDATE commerce_order_terms SET refund_state='requested'")){state.terms.refund_state='requested';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_order_terms SET refund_state=?')){state.terms.refund_state=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_order_terms SET refunded_goods=')){Object.assign(state.terms,{refunded_goods:a[0],refunded_shipping:a[1],refund_state:a[2]});return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO points_accounts')||sql.startsWith('SELECT user_id FROM points_accounts'))return [[{user_id:1}]];
  if(sql.includes("FROM points_lots l WHERE user_id=? AND source_type='order_earn'"))return [[]];
  if(sql.startsWith('UPDATE service_entitlements')){state.entitlement='refunded';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE service_appointments')){state.appointment.status='cancelled';state.appointment.version++;return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_refunds SET status=')){const r=state.refunds.find(r=>r.id===String(a[4]));Object.assign(r,{status:a[0],refund_reference:a[1],decided_by:a[2]});return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO commerce_admin_audit')){if(fault)throw Error('Injected audit failure');state.audit.push(a);return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO commerce_notifications')){state.notices.push(a);return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO member_notifications'))return [{affectedRows:1}];
  if(sql.startsWith('INSERT INTO commerce_refund_accounts')){(state.accounts||=[]).push(a);return [{affectedRows:1}];}
  if(sql.startsWith("UPDATE orders SET order_status='已完成'")){state.order.order_status='已完成';return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_order_terms SET completed_at=')){state.terms.completed_at=a[0];return [{affectedRows:1}];}
  if(sql.startsWith('SELECT role FROM users'))return [[{role:'guest'}]];
  if(sql.includes('sessions_total,sessions_used FROM service_entitlements'))return [state.plan?[{order_id:String(state.order?.id??'1'),sessions_total:state.plan.total,sessions_used:state.plan.used}]:[]];
  if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
    throw Error('Unexpected refund SQL: '+sql);
 },async beginTransaction(){snapshot=structuredClone(state);},async commit(){state.commits++;snapshot=null;},async rollback(){Object.assign(state,snapshot);state.rollbacks++;},release(){}};
 const run=fn=>S.transaction({getConnection:async()=>c},fn);
 return {state,c,run,failAudit(){fault=true;}, request:(amount=199,key='refund-synthetic-00001')=>run(c=>O.requestRefund(c,member,'30',{goodsAmount:amount,shippingAmount:0,reason:'Synthetic refund'},key,at)),
 requestItems:(items,key='refund-items-synthetic-01')=>run(c=>O.requestRefund(c,member,'30',{items,shippingAmount:0,reason:'Synthetic item refund'},key,at)),decide:(id,approved=true,reference='SYNTHETIC-REFUND')=>run(c=>O.decideRefund(c,admin,id,{approved,refundReference:reference},at))};
}
test('physical refunds require item quantities and use saved discounted line amounts',async()=>{
 const f=fixture({kind:'physical',orderItems:[
  {id:'31',order_id:30,quantity:2,goods_paid_snapshot:'49.50'},
  {id:'32',order_id:30,quantity:1,goods_paid_snapshot:'149.50'},
 ]});
 const request=await f.requestItems([{orderItemId:'31',quantity:1}]);
 assert.equal(f.state.refunds[0].goods_amount,'24.75');
 assert.deepEqual(f.state.refundItems,[{refund_id:'90',order_id:30,order_item_id:'31',quantity:1,goods_amount:'24.75'}]);
 assert.equal((await f.decide(request.refundId)).status,'approved');
 assert.equal(f.state.terms.refunded_goods,'24.75');
 assert.equal(f.state.terms.refund_state,'partial');
 const second=await f.requestItems([{orderItemId:'31',quantity:1}],'refund-items-synthetic-02');
 assert.equal(f.state.refunds[1].goods_amount,'24.75');
 assert.equal((await f.decide(second.refundId)).status,'approved');
 assert.equal(f.state.terms.refunded_goods,'49.50');

 const invalid=fixture({kind:'physical',orderItems:[{id:'31',order_id:30,quantity:1,goods_paid_snapshot:'49.50'}]});
 await assert.rejects(invalid.requestItems([]),{code:'REFUND_ITEMS_REQUIRED'});
 await assert.rejects(invalid.requestItems([{orderItemId:'31',quantity:2}]),{code:'REFUND_QUANTITY_INVALID'});
 assert.equal(invalid.state.refunds.length,0);

 const shipping=fixture({kind:'physical',shippingPaid:50});
 await shipping.run(c=>O.requestRefund(c,member,'30',{shippingAmount:50,reason:'Freight refund'},'refund-shipping-synthetic',at));
 assert.equal(shipping.state.refunds[0].goods_amount,'0.00');
 assert.equal(shipping.state.refunds[0].shipping_amount,50);
 assert.equal(shipping.state.refundItems.length,0);
});
test('rejected item quantities become available again, but approval reserves them permanently',async()=>{
 const f=fixture({kind:'physical',orderItems:[{id:'31',order_id:30,quantity:1,goods_paid_snapshot:'49.50'}]});
 const rejected=await f.requestItems([{orderItemId:'31',quantity:1}]);
 await f.decide(rejected.refundId,false);
 const approved=await f.requestItems([{orderItemId:'31',quantity:1}],'refund-items-after-rejection');
 assert.equal((await f.decide(approved.refundId)).status,'approved');
 await assert.rejects(f.requestItems([{orderItemId:'31',quantity:1}],'refund-items-after-approval'),{code:'REFUND_QUANTITY_INVALID'});
});
test('approval rechecks item quantity and snapshot amount against earlier approved refunds',async()=>{
 const f=fixture({kind:'physical',orderItems:[{id:'31',order_id:30,quantity:1,goods_paid_snapshot:'49.50'}]});
 f.state.refunds.push(
  {id:'89',order_id:30,goods_amount:'49.50',shipping_amount:0,status:'approved'},
  {id:'90',order_id:30,goods_amount:'49.50',shipping_amount:0,status:'requested'},
 );
 f.state.refundItems.push(
  {refund_id:'89',order_id:30,order_item_id:'31',quantity:1,goods_amount:'49.50'},
  {refund_id:'90',order_id:30,order_item_id:'31',quantity:1,goods_amount:'49.50'},
 );
 f.state.terms.refunded_goods='49.50';f.state.terms.refund_state='full';
 await assert.rejects(f.decide('90'),{code:'REFUND_QUANTITY_INVALID'});
 assert.equal(f.state.refunds[1].status,'requested');
 assert.equal(f.state.terms.refunded_goods,'49.50');
});

test('refund request is owner-bound, integer-capped and idempotent; a second pending request is rejected',async()=>{
 const f=fixture();const r=await f.request();assert.equal(r.refundId,'90');assert.equal((await f.request()).replayed,true);assert.equal(f.state.refunds.length,1);
 await assert.rejects(f.request(1,'refund-synthetic-00002'),{code:'REFUND_ALREADY_PENDING'});
 await assert.rejects(f.run(c=>O.requestRefund(c,{id:5,role:'member'},'30',{goodsAmount:1,reason:'No'},'refund-wrong-owner01',at)),{code:'ORDER_NOT_FOUND'});
 const g=fixture();await assert.rejects(g.request(200),{code:'REFUND_AMOUNT_INVALID'});await assert.rejects(g.request(1.5),{code:'INTEGER_AMOUNT_REQUIRED'});assert.equal(g.state.refunds.length,0);
});
test('approval requires actual refund reference, revokes service booking and cannot be overwritten',async()=>{
 const f=fixture();const r=await f.request();await assert.rejects(f.decide(r.refundId,true,''));assert.equal(f.state.refunds[0].status,'requested');
 const result=await f.decide(r.refundId);assert.equal(result.status,'approved');assert.equal(f.state.terms.refund_state,'full');assert.equal(f.state.entitlement,'refunded');assert.equal(f.state.appointment.status,'cancelled');assert.equal(f.state.appointment.version,2);
 assert.equal((await f.decide(r.refundId)).replayed,true);assert.equal(f.state.audit.length,1);await assert.rejects(f.decide(r.refundId,false),{code:'REFUND_DECISION_CONFLICT'});
});
test('partial refunds are cumulative and preserve remaining service entitlement',async()=>{
 const f=fixture();const first=await f.request(100);await f.decide(first.refundId);assert.equal(f.state.terms.refund_state,'partial');assert.equal(f.state.entitlement,'booked');
 await assert.rejects(f.request(100,'refund-synthetic-00002'),{code:'REFUND_AMOUNT_INVALID'});
 const second=await f.request(99,'refund-synthetic-00003');await f.decide(second.refundId);assert.equal(f.state.terms.refunded_goods,199);assert.equal(f.state.terms.refund_state,'full');
});
test('包堂 refund: only the unused sessions at the plan average; approval ends the plan and completes the order',async()=>{
 const f=fixture();Object.assign(f.state.terms,{goods_paid:1000});f.state.plan={total:3,used:1};
 // NT$1,000 over 3 sessions is 334 + 333 + 333: one used session keeps 334, the refund is 666.
 await assert.rejects(f.request(1000),{code:'REFUND_AMOUNT_INVALID',message:/未使用的 2 堂，共 NT\$ 666/});
 const r=await f.request(666,'refund-synthetic-00004');const d=await f.decide(r.refundId);
 assert.equal(f.state.terms.refund_state,'partial');assert.equal(f.state.entitlement,'refunded');assert.equal(f.state.order.order_status,'已完成');assert.equal(d.planFinished,true);
 const used=fixture();Object.assign(used.state.terms,{goods_paid:1000});used.state.plan={total:3,used:3};
 await assert.rejects(used.request(1),{code:'REFUND_NOT_ALLOWED'});
 const untouched=fixture();Object.assign(untouched.state.terms,{goods_paid:1000});untouched.state.plan={total:3,used:0};
 await assert.rejects(untouched.request(500),{code:'REFUND_AMOUNT_INVALID'});const all=await untouched.request(1000,'refund-synthetic-00005');await untouched.decide(all.refundId);
 assert.equal(untouched.state.terms.refund_state,'full');assert.equal(untouched.state.order.order_status,'已成立');
});
test('rejecting a refund releases its hold without changing money, points or entitlement',async()=>{
 const f=fixture();const r=await f.request(100);await f.decide(r.refundId,false);assert.equal(f.state.terms.refund_state,'none');assert.equal(f.state.terms.refunded_goods,0);assert.equal(f.state.entitlement,'booked');assert.equal(f.state.refunds[0].status,'rejected');
 await assert.rejects(f.run(c=>O.decideRefund(c,member,r.refundId,{approved:true,refundReference:'No'},at)),{code:'ADMIN_REQUIRED'});
});
test('failure after refund changes rolls back money, entitlement, appointment and decision together',async()=>{
 const f=fixture();const r=await f.request();f.failAudit();await assert.rejects(f.decide(r.refundId),/Injected audit failure/);assert.equal(f.state.terms.refund_state,'requested');assert.equal(f.state.terms.refunded_goods,0);assert.equal(f.state.refunds[0].status,'requested');assert.equal(f.state.entitlement,'booked');assert.equal(f.state.appointment.version,1);assert.equal(f.state.rollbacks,1);
});
test('H2 cannot ship a treatment, full refund or unresolved refund; valid physical shipping is preserved',async()=>{
 let current={kind:'service',refund_state:'none'},pending=0;
 const c={query:async(sql)=>sql.startsWith('SELECT kind,refund_state')?[[current]]:[[{n:pending}]]};
 await assert.rejects(O.assertPhysicalFulfillment(c,'30'),{code:'SERVICE_HAS_NO_SHIPMENT'});
 current={kind:'physical',refund_state:'full'};await assert.rejects(O.assertPhysicalFulfillment(c,'30'),{code:'REFUND_FULFILLMENT_HELD'});
 current.refund_state='none';pending=1;await assert.rejects(O.assertPhysicalFulfillment(c,'30'),{code:'REFUND_FULFILLMENT_HELD'});
 pending=0;await assert.doesNotReject(O.assertPhysicalFulfillment(c,'30'));
 current=undefined;await assert.doesNotReject(O.assertPhysicalFulfillment(c,'30'));
});

test('退款帳戶: kept with the request (spaces and dashes dropped); a wrong one stops the request before anything is written',async()=>{
 const f=fixture();
 const account={bankCode:'812',branch:'台北分行',accountNo:'0123-4567 8901',accountName:'王小明'};
 const r=await f.run(c=>O.requestRefund(c,member,'30',{goodsAmount:100,shippingAmount:0,reason:'Synthetic refund',refundAccount:account},'refund-account-synth-01',at));
 assert.equal(r.status,'requested');
 assert.deepEqual(f.state.accounts,[['90','812','台北分行','012345678901','王小明',P.sqlDate(at)]]);
 const g=fixture();
 for(const [bad,message] of [[{...account,bankCode:'81'},'銀行代碼為 3 位數字'],[{...account,accountNo:'12ab'},'帳號為 6～16 位數字'],[{...account,accountName:' '},'請填寫戶名（50 字以內）'],[{...account,extra:1},'退款帳戶資料不正確']])
  await assert.rejects(g.run(c=>O.requestRefund(c,member,'30',{goodsAmount:100,shippingAmount:0,reason:'Synthetic refund',refundAccount:bad},'refund-account-bad-'+message.length,at)),{code:'REFUND_ACCOUNT_INVALID',message});
 assert.equal(g.state.refunds.length,0);
 assert.equal(g.state.accounts,undefined);
});
