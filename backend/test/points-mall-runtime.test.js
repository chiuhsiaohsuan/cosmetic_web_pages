'use strict';
// Production composition with SQL double only; no MySQL/listener/environment file.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const Runtime=require('../services/points-mall-runtime'),Read=require('../services/points-mall-mysql-read-store'),Write=require('../services/points-mall-mysql-write-store');
const {fixture}=require('./points-mall-mysql-memory.cjs');
const at=Date.parse('2026-11-13T00:00:00.000Z'),member={ownerId:'9',authVersion:1};
function setup(patch={}){const f=fixture(),noop=(_req,_res,next)=>next();const options={pool:f.pool,secret:crypto.randomBytes(32),clock:()=>at,verifyConnection:async()=>({verified:true,targetKey:'synthetic-only'}),verifyReadSchema:async()=>({verified:true,contract:Read.CONTRACT}),verifyWriteSchema:async()=>({verified:true,contract:Write.CONTRACT,storeAddressNullable:true}),reviewWrite:async()=>({verified:true,targetKey:'synthetic-only',expiresAt:at+3600000}),deliveryCodes:['seven_eleven'],verifyToken:noop,verifyAdmin:noop,csrf:noop,...patch};return {f,options,runtime:Runtime.create(options)};}
test('composition creates no connections and leaves writes closed by default',async()=>{const {f,runtime}=setup();assert.equal(f.stats.connections,0);await assert.rejects(runtime.application.command(member,'redeem',{request:{skuId:'12',quantity:1,deliveryCode:'seven_eleven',destination:{recipientName:'合成會員',phone:'0900000000',storeId:'001234',storeName:'合成門市',storeAddress:'合成路一號'}},confirmationToken:'synthetic'},'runtime-closed-key-0001'));assert.equal(f.stats.connections,0);assert.equal(Object.keys(f.state.orders).length,0);});
test('approved read composition still quotes without enabling legacy writes',async()=>{
 const {f,runtime:{application}}=setup({readApproved:true,lookupApproved:true});
 const request={skuId:'12',quantity:2,deliveryCode:'seven_eleven',destination:{recipientName:'合成會員',phone:'0912345678',storeId:'001234',storeName:'合成門市',storeAddress:'合成路一號'}};
 const quote=await application.quote(member,request);
 assert.equal(quote.shipping.fee,'60.00');assert.equal(quote.submissionEnabled,false);
 await assert.rejects(application.command(member,'redeem',{request,confirmationToken:quote.confirmationToken},'runtime-redeem-key-0001'),
  {code:'POINTS_MALL_MYSQL_WRITES_NOT_APPROVED'});
 assert.equal(f.state.txns.length,0);assert.equal(Object.keys(f.state.orders).length,0);
});
test('legacy write composition is blocked even with all former approvals',()=>{
 const f=fixture();
 assert.throws(()=>setup({pool:f.pool,readApproved:true,lookupApproved:true,writeApproved:true}),{code:'POINTS_MALL_RESERVATION_NOT_READY'});
 assert.equal(f.stats.connections,0);
 assert.throws(()=>setup({writeApproved:true}),{code:'POINTS_MALL_RESERVATION_NOT_READY'});
 assert.throws(()=>setup({secret:Buffer.alloc(16)}));
});
