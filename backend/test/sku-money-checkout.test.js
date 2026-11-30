'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const Cart=require('../services/sku-cart'), Q=require('../services/sku-quote'), Orders=require('../services/sku-orders');
const {fixture,policy,recipient}=require('./sku-orders-memory.cjs');
test('decimal SKU prices agree across cart, quote, order and immutable snapshots (SQL double)',async()=>{
  const f=fixture(),p=f.state.products[0];p.price='29.99';p.member_price='19.99';
  const before=await Cart.get(f,'1000',policy);
  await Cart.mutate(f,'1000',[{skuId:String(p.id),quantity:2}],before.revision,'decimal-cart-00000001',policy);
  const codec=Q.codec(Buffer.alloc(32,11)), approved={...policy,shippingFee:'80.00'};
  const quote=await Q.quote(f,'1000',{recipient},{codec,policy:approved});
  assert.equal(quote.result.lines[0].subtotal,'39.98');assert.equal(quote.result.regularSubtotal,'59.98');
  assert.equal(quote.result.subtotal,'39.98');assert.equal(quote.result.total,'119.98');
  assert.equal(codec.read(quote.result.quoteToken).calculationVersion,Q.CALCULATION_VERSION);
  const body={items:[{skuId:String(p.id),quantity:2}],quoteToken:quote.result.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'synthetic@example.invalid'};
  const run=key=>f.pool.getConnection().then(async c=>{try{await c.beginTransaction();const r=await Orders.create(c,'1000',body,{key,codec,policy:approved,isolationLevel:'READ COMMITTED'});await c.commit();return r;}catch(e){await c.rollback();throw e;}finally{c.release();}});
  const result=await run('decimal-order-0000001');assert.equal(result.total,'119.98');
  assert.equal(f.state.orders[0].total_amount,'119.98');assert.equal(f.state.items[0].price,'19.99');
  const saved=structuredClone(f.state.items);p.price='999.00';
  assert.equal((await run('decimal-order-0000001')).orderId,result.orderId);
  assert.equal(f.state.orders.length,1);assert.deepEqual(f.state.items,saved);
});
test('obsolete cash calculation version refuses fresh checkout but does not change token-purpose version',()=>{
  const codec=Q.codec(Buffer.alloc(32,12));
  const old=codec.read(codec.issue({lines:[],total:'38.00'},300));
  assert.equal(old.v,1);assert.throws(()=>Q.assertCalculationVersion(old),{code:'SKU_QUOTE_RECALCULATION_REQUIRED'});
  assert.doesNotThrow(()=>Q.assertCalculationVersion({calculationVersion:Q.CALCULATION_VERSION}));
});

test('new cash order pins the approved test earn policy in the same transaction; replay never adopts a later rule',async()=>{
  const E=require('../services/points-earn-policy');
  const configured={NODE_ENV:'test',POINTS_ENABLED:'true',POINTS_EARN_POLICY_VERSION:E.VERSION,POINTS_EARN_POLICY_TEST_APPROVED:'true',POINTS_EARN_POLICY_SHIPPING:'excluded',POINTS_EARN_POLICY_OLD_ORDERS:'preserve'};
  const prior=Object.fromEntries(Object.keys(configured).map(k=>[k,process.env[k]]));Object.assign(process.env,configured);
  try{
    const f=fixture();f.state.earnRules=[{id:'7',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8}];
    const p=f.state.products[0],cart=await Cart.get(f,'1000',policy);await Cart.mutate(f,'1000',[{skuId:String(p.id),quantity:1}],cart.revision,'policy-cart-00000001',policy);
    const codec=Q.codec(Buffer.alloc(32,13)),quote=await Q.quote(f,'1000',{recipient},{codec,policy});
    const body={items:[{skuId:String(p.id),quantity:1}],quoteToken:quote.result.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'synthetic@example.invalid'};
    const run=async()=>{const c=await f.pool.getConnection();try{await c.beginTransaction();const value=await Orders.create(c,'1000',body,{key:'policy-order-0000001',codec,policy,isolationLevel:'READ COMMITTED'});await c.commit();return value;}catch(e){await c.rollback();throw e;}finally{c.release();}};
    const first=await run();assert.equal(f.state.orders[0].points_earn_policy.ruleId,'7');
    f.state.earnRules[0].id='8';assert.equal((await run()).orderId,first.orderId);assert.equal(f.state.orders[0].points_earn_policy.ruleId,'7');
    assert.equal(f.state.movements.length,1);
  }finally{for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
