'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../services/commerce-policy'),Q=require('../services/sku-quote'),Cart=require('../services/sku-cart'),Orders=require('../services/sku-orders'),S=require('../services/commerce-store');
const {fixture,policy,recipient}=require('./sku-orders-memory.cjs');
function metadata(sql){
 if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[{TRIGGER_NAME:'commerce_audit_no_update',ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:'UPDATE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"},{TRIGGER_NAME:'commerce_audit_no_delete',ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:'DELETE',EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}]];
 if(sql.includes('SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
 if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES',CHECK_CLAUSE:'1'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
 return null;
}
async function releaseEnv(work){const old=process.env.COMMERCE_RELEASE_ENABLED;process.env.COMMERCE_RELEASE_ENABLED='true';try{return await work();}finally{if(old===undefined)delete process.env.COMMERCE_RELEASE_ENABLED;else process.env.COMMERCE_RELEASE_ENABLED=old;}}
test('integer merchandise, discount and final ceiling use BigInt once for the entire order',()=>{
 assert.deepEqual(P.pricing(['199.00'],'80.00',1500),{version:P.MONEY_MODE,discountBps:1500,itemsSubtotal:'199.00',subtotal:'170.00',itemPaidAmounts:['170.00'],shippingFee:'80.00',total:'250.00',discountAmount:'29.85',roundingAdjustment:'0.85',exactDiscountedCentsNumerator:'169150000',exactDiscountedCentsDenominator:'10000'});
 assert.equal(P.pricing(['199.00','199.00'],'80.00',1500).subtotal,'339.00'); // not 340
 assert.equal(P.pricing(['100.00'],'80.00').total,'180.00');
 for(const amount of ['19.99','-1','1.001','1e2'])assert.throws(()=>P.integerMoney(amount));
 for(const discount of [-1,10001,1.5,NaN])assert.throws(()=>P.pricing(['100.00'],'0.00',discount));
 assert.throws(()=>P.pricing(['2147483647.00'],'1.00'));
});
test('payment cutoff is exactly 24 hours after creation across midnight and leap day; SQL parsing never guesses a timezone',()=>{
 assert.equal(P.paymentDeadline('2026-11-09T15:01:03.123Z').toISOString(),'2026-11-10T15:01:03.123Z');
 assert.equal(P.paymentDeadline('2024-02-28T15:59:59.999Z').toISOString(),'2024-02-29T15:59:59.999Z');
 assert.equal(P.paymentDeadline('2024-02-29T15:59:59.999Z').toISOString(),'2024-03-01T15:59:59.999Z');
 assert.equal(P.paymentDeadline('2026-11-09T15:59:59.999Z').getTime()-Date.parse('2026-11-09T15:59:59.999Z'),86400000);
 assert.equal(P.fromSql('2026-11-09 16:00:00.123000'),'2026-11-09T16:00:00.123Z');
 assert.equal(P.fromSql('2026-11-09T16:00:00.123000Z'),'2026-11-09T16:00:00.123Z');
 assert.throws(()=>P.fromSql(new Date()),{code:'UTC_TIME_REQUIRED'});
});
test('release quoting refuses v2 tokens while the old calculation contract stays available',async()=>releaseEnv(async()=>{
 const p=P.configureShipping(policy);assert.equal(Q.calculationVersion(p),3);assert.equal(Q.calculationVersion(policy),2);
 assert.throws(()=>Q.assertCalculationVersion({calculationVersion:2},p),{code:'SKU_QUOTE_RECALCULATION_REQUIRED'});
 assert.doesNotThrow(()=>Q.assertCalculationVersion({calculationVersion:2}));
}));
test('physical cart, signed quote, immutable item snapshots and release settlement reconcile (SQL double)',async()=>releaseEnv(async()=>{
 const f=fixture(),product=f.state.products[0];product.price='199.00';product.member_price='199.00';f.state.commerceTerms=[];
 const wrapped={query:async(sql,args)=>metadata(sql)||f.query(sql,args)},p={...P.configureShipping({...policy,shippingFee:'80.00'}),discountBps:1500};
 const cart=await Cart.get(f,'1000',policy);await Cart.mutate(f,'1000',[{skuId:String(product.id),quantity:1}],cart.revision,'release-cart-00000001',policy);
 const codec=Q.codec(Buffer.alloc(32,9)),quote=await Q.quote(wrapped,'1000',{recipient},{codec,policy:p});assert.equal(quote.result.total,'250.00');
 const body={items:[{skuId:String(product.id),quantity:1}],quoteToken:quote.result.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'synthetic@example.invalid'};
 const c=await f.pool.getConnection();const original=c.query.bind(c);c.query=async(sql,args)=>{const m=metadata(sql);if(m)return m;if(sql.startsWith('INSERT INTO commerce_order_terms')){f.state.commerceTerms.push(args);return [{affectedRows:1}];}return original(sql,args);};
 try{await c.beginTransaction();const result=await Orders.create(c,'1000',body,{key:'release-order-0000001',codec,policy:p,isolationLevel:'READ COMMITTED'});await c.commit();assert.equal(result.total,'250.00');assert.equal(f.state.orders[0].total_amount,'250.00');assert.equal(f.state.items[0].price,'199.00');assert.equal(f.state.items[0].goods_paid_snapshot,'170.00');const price=JSON.parse(f.state.commerceTerms[0][3]);assert.equal(price.discountAmount,'29.85');assert.equal(price.roundingAdjustment,'0.85');assert.deepEqual(price.itemPaidAmounts,['170.00']);assert.equal(f.state.orders[0].points_earn_policy.version,P.VERSION);}finally{c.release();}
}));
test('v2 completed request replays its original decimal amount under a later release policy',async()=>{
 const f=fixture(),product=f.state.products[0];product.price='29.99';product.member_price='19.99';
 const before=await Cart.get(f,'1000',policy);await Cart.mutate(f,'1000',[{skuId:String(product.id),quantity:1}],before.revision,'old-cart-00000000001',policy);
 const codec=Q.codec(Buffer.alloc(32,10)),q=await Q.quote(f,'1000',{recipient},{codec,policy}),body={items:[{skuId:String(product.id),quantity:1}],quoteToken:q.result.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'synthetic@example.invalid'};
 const run=p=>Orders.create(f,'1000',body,{key:'old-order-0000000001',codec,policy:p,isolationLevel:'READ COMMITTED'});
 const first=await run(policy);await releaseEnv(async()=>{const replay=await run(P.configureShipping(policy));assert.equal(replay.replayed,true);assert.equal(replay.total,first.total);assert.equal(f.state.orders.length,1);});
});
test('missing release CHECK / NULL guard prevents a transaction before business writes',async()=>{
 let ran=false,rolled=false;const c={query:async sql=>sql.startsWith('SET')?[[]]:metadata(sql)||[[]],beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{rolled=true;},release(){}};
 const bad={...c,query:async sql=>sql.includes('k.CHECK_CLAUSE')?[[{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at > effective_at'}]]:c.query(sql)};
 await assert.rejects(S.transaction({getConnection:async()=>bad},async()=>{ran=true;}),{code:'COMMERCE_SCHEMA_NOT_READY'});assert.equal(ran,false);assert.equal(rolled,true);
});
test('unknown COMMIT destroys connection, never retries or sends another rollback',async()=>{
 let commits=0,rollbacks=0,destroys=0,releases=0;const c={query:async sql=>metadata(sql)||[[]],beginTransaction:async()=>{},commit:async()=>{commits++;throw Error('lost ACK');},rollback:async()=>{rollbacks++;},destroy(){destroys++;},release(){releases++;}};
 await assert.rejects(S.transaction({getConnection:async()=>c},async()=>({ok:true})),{code:'COMMERCE_COMMIT_UNKNOWN',outcome:'unknown'});assert.equal(commits,1);assert.equal(rollbacks,0);assert.equal(destroys,1);assert.equal(releases,0);
});
module.exports={metadata,releaseEnv};

test('滿額優惠: the best threshold promotion takes money off and waives shipping in quote and order alike',async()=>releaseEnv(async()=>{
 const f=fixture(),product=f.state.products[0];product.price='2000.00';product.member_price='2000.00';f.state.commerceTerms=[];
 const at=(d)=>new Date(Date.now()+d*86400e3).toISOString().replace('T',' ').replace('Z','');
 const running={is_enabled:1,starts_at:at(-1),ends_at:at(5),kind:'threshold',audience:'all'};
 f.state.promotions.push(
  {...running,id:'1',name:'滿 1500 折 100',min_amount:1500,discount_amount:100,free_shipping:0},
  {...running,id:'2',name:'滿 1500 折 50 免運',min_amount:1500,discount_amount:50,free_shipping:1}, // 50 + 80 shipping: worth more
  {...running,id:'3',name:'滿 5000 折 1000',min_amount:5000,discount_amount:1000,free_shipping:0}, // not reached
 );
 const wrapped={query:async(sql,args)=>metadata(sql)||f.query(sql,args)},p={...P.configureShipping({...policy,shippingFee:'80.00'}),discountBps:0};
 const cart=await Cart.get(f,'1000',policy);await Cart.mutate(f,'1000',[{skuId:String(product.id),quantity:1}],cart.revision,'release-cart-00000002',policy);
 const codec=Q.codec(Buffer.alloc(32,9)),quote=(await Q.quote(wrapped,'1000',{recipient},{codec,policy:p})).result;
 assert.deepEqual([quote.subtotal,quote.shippingFee,quote.total],['1950.00','0.00','1950.00']);
 assert.deepEqual([quote.threshold.promotionId,quote.threshold.discount,quote.threshold.freeShipping,quote.threshold.waivedShippingFee],['2','50.00',true,'80.00']);
 assert.equal(quote.pricing.promotionDiscount,'50.00');
 assert.deepEqual(quote.points,{estimated:1950}); // goods paid after the discount, shipping not counted
 const body={items:[{skuId:String(product.id),quantity:1}],quoteToken:quote.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'synthetic@example.invalid'};
 const c=await f.pool.getConnection();const original=c.query.bind(c);c.query=async(sql,args)=>{const m=metadata(sql);if(m)return m;if(sql.startsWith('INSERT INTO commerce_order_terms')){f.state.commerceTerms.push(args);return [{affectedRows:1}];}return original(sql,args);};
 try{await c.beginTransaction();const result=await Orders.create(c,'1000',body,{key:'release-order-0000002',codec,policy:p,isolationLevel:'READ COMMITTED'});await c.commit();
  assert.equal(result.total,'1950.00');assert.equal(f.state.items[0].goods_paid_snapshot,'1950.00');
  const price=JSON.parse(f.state.commerceTerms[0][3]);assert.equal(price.promotionDiscount,'50.00');assert.equal(price.shippingFee,'0.00');
  const snap=typeof f.state.items[0].product_snapshot==='string'?JSON.parse(f.state.items[0].product_snapshot):f.state.items[0].product_snapshot;
  assert.equal(snap.orderPromotion.name,'滿 1500 折 50 免運');}
 finally{c.release();}
}));

test('pricing spreads a 滿額 discount over lines in whole NT$ and never below zero',()=>{
 const r=P.pricing(['1000.00','1000.00','1000.00'],'0.00',0,10000n);
 assert.deepEqual([r.subtotal,r.total,r.promotionDiscount],['2900.00','2900.00','100.00']);
 assert.deepEqual(r.itemPaidAmounts,['966.00','967.00','967.00']);
 assert.equal(P.pricing(['100.00'],'80.00',0).promotionDiscount,undefined); // unchanged shape without a discount
 assert.throws(()=>P.pricing(['100.00'],'0.00',0,150n),{code:'DISCOUNT_INVALID'}); // not whole NT$
});

test('點數贈點 is pinned on a member order when it is placed',async()=>releaseEnv(async()=>{
 const f=fixture(),product=f.state.products[0];product.price='2000.00';product.member_price='2000.00';f.state.commerceTerms=[];
 const at=(d)=>new Date(Date.now()+d*86400e3).toISOString().replace('T',' ').replace('Z','');
 f.state.promotions.push({is_enabled:1,starts_at:at(-1),ends_at:at(5),kind:'bonus_points',audience:'members',id:'9',name:'點數加倍',min_amount:1000,points_multiplier:2});
 const wrapped={query:async(sql,args)=>metadata(sql)||f.query(sql,args)},p={...P.configureShipping({...policy,shippingFee:'80.00'}),discountBps:0};
 const cart=await Cart.get(f,'1000',policy);await Cart.mutate(f,'1000',[{skuId:String(product.id),quantity:1}],cart.revision,'release-cart-00000003',policy);
 const codec=Q.codec(Buffer.alloc(32,9)),quote=(await Q.quote(wrapped,'1000',{recipient},{codec,policy:p})).result;
 assert.deepEqual(quote.bonus,{promotionId:'9',name:'點數加倍',estimatedPoints:4000});
 assert.deepEqual(quote.points,{estimated:4000}); // the order's whole estimate, bonus included
 const body={items:[{skuId:String(product.id),quantity:1}],quoteToken:quote.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'synthetic@example.invalid'};
 const c=await f.pool.getConnection();const original=c.query.bind(c);c.query=async(sql,args)=>{const m=metadata(sql);if(m)return m;if(sql.startsWith('INSERT INTO commerce_order_terms')){f.state.commerceTerms.push(args);return [{affectedRows:1}];}return original(sql,args);};
 try{await c.beginTransaction();await Orders.create(c,'1000',body,{key:'release-order-0000003',codec,policy:p,isolationLevel:'READ COMMITTED'});await c.commit();
  const pinned=f.state.orders[0].points_earn_policy;assert.deepEqual(pinned.bonus,{promotionId:'9',name:'點數加倍',minAmount:1000,bonusPoints:null,pointsMultiplier:2});}
 finally{c.release();}
}));
