'use strict';
// Worker scheduling with the existing SKU SQL double. No database or real timer.
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,policy,recipient}=require('./sku-orders-memory.cjs');
const Cart=require('../services/sku-cart'),Q=require('../services/sku-quote'),Orders=require('../services/sku-orders'),P=require('../services/commerce-policy'),S=require('../services/commerce-store'),{createWorker}=require('../services/commerce-worker');
async function setup({reported=false,failure=false}={}){
 const f=fixture(),p=f.state.products[0],owner='1000',codec=Q.codec(Buffer.alloc(32,5));
 const cart=await Cart.get(f,owner,policy);await Cart.mutate(f,owner,[{skuId:String(p.id),quantity:1}],cart.revision,'maintenance-cart-00001',policy);
 const q=await Q.quote(f,owner,{recipient},{codec,policy});
 const order=await Orders.create(f,owner,{items:[{skuId:String(p.id),quantity:1}],quoteToken:q.result.quoteToken,recipient,paymentMethod:'bank_transfer',receiverEmail:'maintenance@example.invalid'},{key:'maintenance-order-0001',codec,policy,isolationLevel:'READ COMMITTED'});
 const beforeStock=f.state.products[0].stock,terms={order_id:order.orderId,policy_version:P.VERSION,kind:'physical',payment_due_at:'2026-11-09 16:00:00.000',reported_at:reported?'2026-11-09 15:00:00.000':null};
 let checks=0,pointQueries=0;const c=await f.pool.getConnection(),base=c.query.bind(c);
 c.query=async(sql,a=[])=>{
  if(sql.startsWith('SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[...['UPDATE','DELETE'].map(event=>({TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}))]];
  if(sql.startsWith('SELECT t.order_id FROM commerce_order_terms'))return [[...f.state.orders.filter(o=>o.order_status==='待付款'&&o.payment_status==='未付款'&&!terms.reported_at).map(o=>({order_id:o.id}))]];
  if(sql==='SELECT * FROM orders WHERE id=? FOR UPDATE')return [f.state.orders.filter(o=>String(o.id)===String(a[0]))];
  if(sql.startsWith('SELECT CAST(t.order_id AS CHAR) AS orderId'))return [[]]; // 匯款期限提醒: not what these tests are about
  if(sql.includes('FROM commerce_order_terms t'))return [[{...terms}]];
  if(sql.startsWith('INSERT INTO commerce_notifications'))return [{affectedRows:1}];
  if(sql.includes('FROM points_lots')){pointQueries++;return [[]];}
  return base(sql,a);
 };
 if(failure)f.fail('UPDATE products SET stock=stock+');
 const worker=createWorker({pool:{getConnection:async()=>c},verifyTarget:async()=>{checks++;},env:{COMMERCE_RELEASE_ENABLED:'true',POINTS_ENABLED:'false'},now:()=>new Date('2026-11-09T16:00:00.000Z'),sender:{mode:'mock',send:async()=>{throw Error('Maintenance must not send');}}});
 return {f,worker,beforeStock,order,terms,checks:()=>checks,pointQueries:()=>pointQueries};
}
test('midnight unpaid expiration uses existing cancellation, restores stock exactly once and sends nothing',async()=>{
 const x=await setup();const first=await x.worker.maintenance();assert.equal(first.expiredOrders.length,1);assert.equal(x.f.state.orders[0].order_status,'已取消');assert.equal(x.f.state.products[0].stock,x.beforeStock+1);const movements=x.f.state.movements.length;
 assert.equal((await x.worker.maintenance()).expiredOrders.length,0);assert.equal(x.f.state.movements.length,movements);assert.equal(x.pointQueries(),0);assert.equal(x.checks(),17);// 3 + one 優惠券 issuing pass (063; at most every 10 minutes) + 推薦好友 reward, 會員等級 review (084), 會員號 (085), 回訪提醒, 評論邀請 and 問卷 (088) and 登入紀錄 purge with it (075) + 線上客服 purge (076) + 收藏降價 pass (077; at most every 30 minutes) + 匯款期限提醒 each run (2) + one 到貨通知 pass (072; at most every 5 minutes) + one 購物車遺留提醒 pass (074; at most every 10 minutes)
});
test('timely reported bank payment stays on hold for manual review after the cutoff',async()=>{
 const x=await setup({reported:true});assert.equal((await x.worker.maintenance()).expiredOrders.length,0);assert.equal(x.f.state.orders[0].order_status,'待付款');assert.equal(x.f.state.products[0].stock,x.beforeStock);
});
test('stock restoration failure rolls back cancellation and retains original evidence',async()=>{
 const x=await setup({failure:true});await assert.rejects(x.worker.maintenance(),/Injected failure/);assert.equal(x.f.state.orders[0].order_status,'待付款');assert.equal(x.f.state.products[0].stock,x.beforeStock);
});
