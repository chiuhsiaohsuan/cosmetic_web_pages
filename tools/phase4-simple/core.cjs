'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'../..');
const Cart=require(path.join(ROOT,'backend/services/sku-cart'));
const Q=require(path.join(ROOT,'backend/services/sku-quote'));
const Orders=require(path.join(ROOT,'backend/services/sku-orders'));
const Money=require(path.join(ROOT,'backend/services/money'));
const V=require(path.join(ROOT,'backend/services/sku-validation'));
const CASES=['H4-money-and-orders','B-stock-shortage','B-write-rollback','C-cancel-once','C-illegal-cancel','D-old-quote','D-committed-replay'];
// Conservative retained-row ceilings include ONE unexpected successful negative
// test before immediate stop. Normal successful execution has only two orders.
const TABLE_LIMITS={users:2,business_divisions:1,product_category_groups:1,product_categories:1,product_media_assets:1,product_families:1,products:3,cart_item:1,orders:3,order_items:3,order_requests:8,sku_inventory_movements:4};
function environment(){
 for(const key of Object.keys(process.env))if(key.startsWith('POINTS_'))delete process.env[key];
 Object.assign(process.env,{NODE_ENV:'test',POINTS_ENABLED:'false',IN_APP_NOTIFICATIONS_ENABLED:'false',LINE_OFFICIAL_ENABLED:'false'});
}
function unknown(error,phase){return Object.assign(Error('UNKNOWN'),{code:'UNKNOWN',phase,causeCode:error.code||error.name||'ERROR'});}
// One acquired connection, no retries. A missing COMMIT/ROLLBACK ACK is never FAIL.
async function transaction(pool,verify,work,onCommitAck=()=>{}){
 let c,phase='acquire',discard=false;
 try{
  c=await pool.getConnection();phase='verify';await verify(c);
  phase='begin';await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');await c.beginTransaction();
  phase='work';const result=await work(c);phase='commit';await c.commit();phase='committed';onCommitAck();return result;
 }catch(error){
  if(error.code==='WRONG_TARGET'&&phase==='verify')throw error;
  if(phase!=='work'||error.fatal||/PROTOCOL|TIMEOUT|ECONN|EPIPE|DEADLOCK|LOCK_WAIT/i.test(error.code||'')){
   discard=true;throw unknown(error,phase);
  }
  try{await c.rollback();}catch(rollbackError){discard=true;const e=unknown(rollbackError,'rollback');e.originalCode=error.code||error.name;throw e;}
  throw error;
 }finally{if(c){if(discard){try{c.destroy();}catch{/* already UNKNOWN; never reuse */}}else{try{c.release();}catch(e){throw unknown(e,'release');}}}}
}
async function expectRejected(operation,code){
 try{await operation;}catch(error){if(error.code==='UNKNOWN')throw error;assert.equal(error.code,code);return;}assert.fail('Expected '+code);
}
const json=x=>typeof x==='string'?JSON.parse(x):x;
async function inspect(db,f){
 const out={};
 for(const [name,sql,args] of [
  ['products','SELECT * FROM products WHERE family_id=? ORDER BY id',[f.family]],
  ['orders','SELECT * FROM orders WHERE user_id=? ORDER BY id',[f.member]],
  ['items','SELECT i.* FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.user_id=? ORDER BY i.id',[f.member]],
  ['movements','SELECT * FROM sku_inventory_movements WHERE actor_user_id=? ORDER BY id',[f.member]],
  ['cart','SELECT * FROM cart_item WHERE user_id=? ORDER BY id',[f.member]],
  ['requests','SELECT * FROM order_requests WHERE request_key LIKE ? ORDER BY scope,request_key',[f.tag.toLowerCase()+'-%']],
 ])out[name]=(await db.query(sql,args))[0];return out;
}
async function exercise(db,f,record){
 environment();let now=Date.now();const codec=Q.codec(crypto.randomBytes(32),()=>now);
 const policy={version:'simple-phase4-v1',ttlSeconds:300,maxQuantity:10,shippingMode:'fixed',shippingFee:'80.00',shippingRegions:['臺北市|中正區'],paymentMethods:['bank_transfer']};
 const recipient={name:f.tag,phone:'0912345678',city:'臺北市',district:'中正區',postalCode:'100',address:'合成測試路1號'};
 const notificationEnv={IN_APP_NOTIFICATIONS_ENABLED:'false',LINE_OFFICIAL_ENABLED:'false'};
 const snapshot=()=>db.inspect(f),key=s=>f.tag+'-'+s;
 const create=(c,body,k)=>Orders.create(c,f.member,body,{key:k,codec,policy,notificationEnv,isolationLevel:'READ COMMITTED'});
 const cancel=(c,id,k)=>Orders.cancel(c,f.member,id,{reason:'合成測試取消'},{key:k,notificationEnv});
 async function prepare(sku,quantity,label){
  await db.tx(async c=>{const old=await Cart.get(c,f.member,policy);const items=[...old.items.filter(x=>x.skuId!==sku).map(x=>({skuId:x.skuId,quantity:0})),{skuId:sku,quantity}];await Cart.mutate(c,f.member,items,old.revision,key('cart-'+label),policy);});
  const q=await db.tx(c=>Q.quote(c,f.member,{recipient},{codec,policy}));assert.deepEqual(q.result.blockers,[]);
  return {q:q.result,body:{items:[{skuId:sku,quantity}],quoteToken:q.result.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:(f.tag+'@example.invalid').toLowerCase()}};
 }
 async function run(id,fn){record(id,'UNKNOWN');try{await fn();record(id,'PASS');}catch(e){if(e.code==='REPORT_WRITE_FAILED')throw e;try{record(id,e.code==='UNKNOWN'?'UNKNOWN':'FAIL',{code:e.code||e.name,phase:e.phase,causeCode:e.causeCode,originalCode:e.originalCode});}catch(writeError){if(e.code==='UNKNOWN'){e.reportWriteCode=writeError.code;throw e;}throw writeError;}throw e;}}
 let regular,member,regularResult,memberResult,probe;
 await run(CASES[0],async()=>{
  regular=await prepare(f.skus.regular,2,'regular');assert.equal(regular.q.regularSubtotal,'59.98');assert.equal(regular.q.subtotal,'59.98');assert.equal(regular.q.total,'139.98');
  regularResult=await db.tx(c=>create(c,regular.body,key('order-regular')));
  member=await prepare(f.skus.member,2,'member');assert.equal(member.q.regularSubtotal,'59.98');assert.equal(member.q.subtotal,'39.98');assert.equal(member.q.total,'119.98');
  memberResult=await db.tx(c=>create(c,member.body,key('order-member')));
  const s=await snapshot();assert.equal(s.orders.length,2);assert.equal(s.items.length,2);assert.equal(s.movements.length,2);
  for(const [r,sku,unit,total,remaining] of [[regularResult,f.skus.regular,'29.99','139.98',1],[memberResult,f.skus.member,'19.99','119.98',0]]){
   const o=s.orders.find(x=>String(x.id)===r.orderId),items=s.items.filter(x=>String(x.order_id)===r.orderId);assert.equal(items.length,1);
   const i=items[0],p=s.products.find(x=>String(x.id)===sku),saved=json(i.product_snapshot);
   assert.equal(r.total,total);assert.equal(o.total_amount,total);assert.equal(i.price,unit);assert.equal(i.quantity,2);assert.equal(i.snapshot_version,1);assert.equal(i.price_basis,'member');assert.equal(i.regular_price_snapshot,'29.99');assert.equal(i.member_price_snapshot,unit);assert.equal(saved.regularPrice,'29.99');assert.equal(saved.memberPrice,unit);assert.equal(saved.unitPrice,unit);assert.equal(saved.shipping.fee,'80.00');
   assert.equal(Money.parseMoneyToCents(o.total_amount),Money.parseMoneyToCents(i.price)*2n+8000n);assert.equal(p.stock,remaining);assert.equal(String(p.stock_version),'1');
  }
 });
 await run(CASES[1],async()=>{
  probe=await prepare(f.skus.probe,1,'probe');const before=await snapshot();
  await expectRejected(db.tx(async c=>{const [r]=await c.query('UPDATE products SET stock=0,stock_version=stock_version+1 WHERE id=? AND family_id=?',[f.skus.probe,f.family]);assert.equal(r.affectedRows,1);const blocked=await Q.quote(c,f.member,{recipient,previousQuoteToken:probe.body.quoteToken},{codec,policy});assert.ok(blocked.result.blockers.some(x=>x.code==='SKU_QUANTITY_UNAVAILABLE'));return create(c,probe.body,key('shortage'));}),'SKU_PRICE_OR_POLICY_CHANGED');
  assert.deepEqual(await snapshot(),before);
 });
 await run(CASES[2],async()=>{
  const before=await snapshot();let hit=false;
  await expectRejected(db.tx(c=>create({...c,query:async(sql,args)=>{const r=await c.query(sql,args);if(sql.startsWith('UPDATE products SET stock=stock-')){assert.equal(r[0].affectedRows,1);hit=true;throw Object.assign(Error('injected after real stock write'),{code:'INJECTED_TEST_FAILURE'});}return r;}},probe.body,key('rollback'))),'INJECTED_TEST_FAILURE');
  assert.equal(hit,true);assert.deepEqual(await snapshot(),before);
 });
 await run(CASES[3],async()=>{
  await db.tx(c=>cancel(c,memberResult.orderId,key('cancel-first')));let s=await snapshot();
  assert.equal(s.products.find(p=>String(p.id)===f.skus.member).stock,2);assert.equal(s.orders.find(o=>String(o.id)===memberResult.orderId).order_status,'已取消');
  assert.equal(s.movements.filter(m=>m.movement_type==='legacy_cancel').length,1);assert.equal(String(s.products.find(p=>String(p.id)===f.skus.member).stock_version),'2');
  await db.tx(c=>cancel(c,memberResult.orderId,key('cancel-first')));assert.deepEqual(await snapshot(),s);
  await db.tx(c=>cancel(c,memberResult.orderId,key('cancel-repeat')));const again=await snapshot();assert.deepEqual(again.products,s.products);assert.deepEqual(again.movements,s.movements);assert.equal(again.requests.length,s.requests.length+1);
 });
 await run(CASES[4],async()=>{
  const before=await snapshot();
  await expectRejected(db.tx(async c=>{const [r]=await c.query("UPDATE orders SET order_status='已完成' WHERE id=? AND user_id=?",[regularResult.orderId,f.member]);assert.equal(r.affectedRows,1);return cancel(c,regularResult.orderId,key('cancel-illegal'));}),'SKU_CANCEL_NOT_APPROVED');
  assert.deepEqual(await snapshot(),before);
 });
 await run(CASES[5],async()=>{
  const before=await snapshot(),old={...probe.body,quoteToken:codec.issue({...codec.read(probe.body.quoteToken),calculationVersion:1},300)};
  await expectRejected(db.tx(c=>create(c,old,key('old-version'))),'SKU_QUOTE_RECALCULATION_REQUIRED');assert.deepEqual(await snapshot(),before);
 });
 await run(CASES[6],async()=>{
  const before=await snapshot();now+=600000;
  const replay=await db.tx(c=>create(c,member.body,key('order-member')));assert.equal(replay.replayed,true);
  const {replayed:_a,...original}=memberResult,{replayed:_b,...result}=replay;assert.deepEqual(result,original);assert.deepEqual(await snapshot(),before);
 });
 const end=await snapshot();assert.equal(end.orders.length,2);assert.equal(end.items.length,2);assert.equal(end.movements.length,3);assert.equal(end.requests.length,7);assert.equal(end.cart.length,1);assert.equal(end.products.length,3);
 return {orders:2,items:2,movements:3,requests:7,cart:1};
}
module.exports={ROOT,CASES,TABLE_LIMITS,Cart,Q,Orders,V,environment,unknown,transaction,expectRejected,inspect,exercise};
