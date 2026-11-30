'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const U=require('./utc-smoke.cjs'),Pool=require('./interactive-pool.cjs'),S=require('./server.cjs');
test('UTC smoke limits one order/payment/shipment and excludes points/refunds/service writes',()=>{
 const base={...Pool.LIMITS,points_accounts:2,points_lots:10,points_transactions:100,points_allocations:100,commerce_refunds:10,service_entitlements:3,service_appointments:3,commerce_notifications:100,commerce_admin_audit:100};
 const limits=U.limits(base);assert.equal(limits.users,2);assert.equal(limits.products,2);
 for(const name of ['orders','payments','shipments'])assert.equal(limits[name],1);
 for(const name of ['points_accounts','points_lots','points_transactions','points_allocations','commerce_refunds','service_entitlements','service_appointments'])assert.equal(Object.hasOwn(limits,name),false);
 const before={orders:[{id:4,status:'evidence'}]},one={orders:[...before.orders,{id:5,status:'new'}]};
 Pool.verifySnapshot(before,one,limits);
 assert.throws(()=>Pool.verifySnapshot(before,{orders:[...one.orders,{id:6}]},limits),{code:'LOCAL_ROW_LIMIT'});
 assert.throws(()=>Pool.verifySnapshot(before,{orders:[{id:4,status:'changed'}]},limits),{code:'EXISTING_DATA_PROTECTED'});
 assert.equal(base.orders,3);
});
test('HTTP scope permits the existing checkout/payment/shipment flow, denies other transactions',()=>{
 for(const [method,url,expected]of [['POST','/api/register',true],['POST','/api/send-verification-code',true],['POST','/api/verify-email',true],['PUT','/api/v2/cart/items/12',true],['POST','/api/v2/checkout/quote',true],['POST','/api/v2/orders',true],['POST','/api/commerce/orders/5/payment',true],['POST','/api/commerce/admin/orders/5/confirm-payment',true],['PUT','/api/admin/orders/5/shipment',true],['POST','/api/admin/orders/5/dispatch',true],['GET','/api/admin/orders/4',true],['POST','/api/commerce/orders/5/complete',false],['PUT','/api/admin/orders/5/status',false],['POST','/api/commerce/orders/5/refunds',false],['POST','/api/commerce/service-orders',false],['POST','/api/local-test/worker',false],['DELETE','/api/admin/products/12',false]]){
  let next=false,status;U.gate({method,originalUrl:url},{status(n){status=n;return this;},json(){}},()=>next=true);assert.equal(next,expected,url);if(!expected)assert.equal(status,403);
 }
});
test('UTC smoke requires fresh fixture/review/release, cannot resume old order or start without hidden TTY',()=>{
 const spawn=extra=>require('node:child_process').spawnSync(process.execPath,[require.resolve('./server.cjs'),'--start','--run-tag','WEB-1123456789abcdef','--interactive',...extra],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:S.cleanEnvironment(process.env),timeout:5000});
 for(const extra of [['--release','--utc-smoke'],['--release','--admin-audit-review','--utc-smoke'],['--release','--admin-audit-review','--fixtures','--utc-smoke','--resume-shipment','4']]){const c=spawn(extra);assert.ifError(c.error);assert.equal(JSON.parse(c.stderr).code,'ARGUMENTS');}
 const c=spawn(['--release','--admin-audit-review','--fixtures','--utc-smoke']);assert.ifError(c.error);assert.equal(c.status,1);assert.equal(c.stdout,'');assert.equal(JSON.parse(c.stderr).code,'LOCAL_TTY_REQUIRED');
});
