'use strict';
// Offline snapshot / HTTP boundary tests. No database, listener or credentials.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const R=require('./resume-payment.cjs'),Pool=require('./interactive-pool.cjs'),P=require('../../backend/services/commerce-policy'),V=require('../../backend/services/sku-validation');
const tag='WEB-e1c4f90f5b494e8a',options={tag,orderId:'4'},bank='2026-11-10T14:00:00.000Z';
function original(){const tables=[...Pool.tables,...Object.keys(require('../../backend/services/commerce-store').CONTRACT)],s=Object.fromEntries(tables.map(t=>[t,[]]));
 s.users=[{id:1,email:'s4@example.invalid',name:'S4'},{id:2,email:tag.toLowerCase()+'-admin@example.invalid',role:'admin',status:'active',is_deleted:0},{id:3,email:tag.toLowerCase()+'-member@example.invalid',role:'member',status:'active',is_deleted:0}];
 s.orders=[{id:1,user_id:1,total_amount:'99.00',order_status:'已完成',payment_status:'已付款'},{id:4,user_id:3,total_amount:'118.00',order_status:'待付款',payment_status:'待確認',payment_method:'bank_transfer',paid_at:null}];
 s.payments=[{id:1,order_id:1,status:'已確認',amount:'99.00'},{id:2,order_id:4,status:'待確認',amount:'118.00',payer_name:'Synthetic',account_last5:'12345',confirmed_at:null}];
 s.commerce_order_terms=[{order_id:4,kind:'physical',policy_version:P.VERSION,goods_paid:38,shipping_paid:80,refund_state:'none',refunded_goods:0,refunded_shipping:0,reported_at:'2026-11-10 13:59:00.000',bank_received_at:null,completed_at:null,version:'2',pricing:{subtotal:'38.00'}}];
 s.order_items=[{id:1,order_id:1,product_id:1,quantity:1,price:'99.00'},{id:2,order_id:4,product_id:8,quantity:2,price:'19.00'}];
 s.products=[{id:1,name:'S4',stock:1},{id:8,name:tag+'-beauty',stock:8}];return s;
}
function paid(before){const s=structuredClone(before),event='order:4:payment_confirmed';
 Object.assign(s.orders[1],{payment_status:'已付款',order_status:'已成立',paid_at:'2026-11-10 14:00:00'});
 Object.assign(s.payments[1],{status:'已確認',confirmed_at:'2026-11-10 14:01:00'});
 Object.assign(s.commerce_order_terms[0],{bank_received_at:'2026-11-10 14:00:00.000',version:'3'});
 s.commerce_admin_audit.push({id:'1',actor_id:2,order_id:4,action:'confirm_payment',details:{bankReceivedAt:bank}});
 s.commerce_notifications.push({id:'1',user_id:3,kind:'payment_confirmed',event_key:event,status:'pending'});
 s.member_notifications.push({id:'1',user_id:3,kind:'payment_confirmed',category:'payment',reference_id:'4',event_key:crypto.createHash('sha256').update(P.VERSION+':'+event).digest('hex')});
 s.order_requests.push({id:'1',scope:'commerce:confirm-payment:2',request_key:'resume-payment-synthetic-01',payload_hash:V.digest({id:'4',bankReceivedAt:bank}),result_json:{orderId:'4',status:'paid',bookingAllowed:false}});return s;
}
test('only the known WEB owner/admin, pending 118 order, quantity two and stock eight can prepare continuation',()=>{
 const s=original(),r=R.prepare(s,options);assert.equal(r.info.orderId,'4');assert.equal(r.info.newFixtures,false);r.verify(s,Pool.verifySnapshot);
 for(const change of [s=>s.orders[1].total_amount='119.00',s=>s.orders[1].payment_status='已付款',s=>s.products[1].stock=7,s=>s.users[1].email='other@example.invalid',s=>s.order_items[1].quantity=3]){const bad=original();change(bad);assert.throws(()=>R.prepare(bad,options));}
 assert.throws(()=>R.prepare(s,{tag,orderId:'1'}));assert.throws(()=>R.prepare(s,{tag:'WEB-0000000000000000',orderId:'4'}));
});
test('one receipt transition and its exact four appended records pass without changing inventory or old evidence',()=>{
 const s=original(),r=R.prepare(s,options),after=paid(s);r.verify(after,Pool.verifySnapshot);r.verify(after,Pool.verifySnapshot);assert.deepEqual(after.products,s.products);assert.deepEqual(after.orders[0],s.orders[0]);
});
test('S4, inventory, order amount, identity and unrelated payment mutations are rejected',()=>{
 for(const change of [s=>s.users[0].name='changed',s=>s.products[1].stock=10,s=>s.orders[0].payment_status='未付款',s=>s.orders[1].total_amount='1.00',s=>s.orders[1].user_id=1,s=>s.payments[1].account_last5='99999',s=>s.payments[0].amount='100.00']){
  const before=original(),after=paid(before);change(after);assert.throws(()=>R.prepare(before,options).verify(after,Pool.verifySnapshot));
 }
});
test('partial receipt transition, missing audit, wrong notification owner or sending an outbox fails',()=>{
 for(const change of [s=>s.payments[1].status='待確認',s=>s.commerce_order_terms[0].version='2',s=>s.commerce_admin_audit.pop(),s=>s.commerce_admin_audit[0].actor_id=1,s=>s.commerce_notifications[0].user_id=1,s=>s.commerce_notifications[0].status='sent',s=>s.order_requests[0].payload_hash='wrong']){
  const before=original(),after=paid(before);change(after);assert.throws(()=>R.prepare(before,options).verify(after,Pool.verifySnapshot));
 }
});
test('new orders, points, shipments, users or second receipt keys exceed the scope',()=>{
 for(const change of [s=>s.orders.push({id:5}),s=>s.users.push({id:5}),s=>s.points_accounts.push({user_id:3}),s=>s.shipments.push({id:1,order_id:4}),s=>s.order_requests.push({...s.order_requests[0],request_key:'different'})]){
  const before=original(),after=paid(before);change(after);assert.throws(()=>R.prepare(before,options).verify(after,Pool.verifySnapshot));
 }
});
test('HTTP writes permit only login/logout and confirmation of order four',()=>{
 function allowed(method,url){let next=false,status;R.gate('4')({method,originalUrl:url},{status(n){status=n;return this;},json(){}},()=>next=true);return {next,status};}
 for(const url of ['/api/login','/api/logout','/api/commerce/admin/orders/4/confirm-payment'])assert.equal(allowed('POST',url).next,true);
 for(const [method,url]of [['POST','/api/register'],['POST','/api/commerce/service-orders'],['POST','/api/commerce/admin/orders/5/confirm-payment'],['POST','/api/commerce/orders/4/cancel'],['PUT','/api/admin/orders/4/shipment'],['POST','/api/commerce/admin/orders/4/complete-service']])assert.deepEqual(allowed(method,url),{next:false,status:403});
 assert.equal(allowed('GET','/api/commerce/orders/4').next,true);
});
test('resume CLI rejects fixtures and requires fresh admin review; valid syntax stops before connecting without TTY',()=>{
 const spawn=extra=>require('node:child_process').spawnSync(process.execPath,[require.resolve('./server.cjs'),'--start','--run-tag',tag,'--interactive','--release',...extra],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env),timeout:5000});
 for(const extra of [['--admin-audit-review','--fixtures','--resume-order','4'],['--resume-order','4']]){const c=spawn(extra);assert.equal(c.status,1);assert.equal(JSON.parse(c.stderr).code,'ARGUMENTS');}
 const c=spawn(['--admin-audit-review','--resume-order','4']);assert.ifError(c.error);assert.equal(c.status,1);assert.equal(c.stdout,'');assert.equal(JSON.parse(c.stderr).code,'LOCAL_TTY_REQUIRED');
});
