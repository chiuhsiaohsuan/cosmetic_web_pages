'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const Write=require('../services/points-mall-mysql-write-store'),Read=require('../services/points-mall-mysql-read-store');
const {fixture}=require('./points-mall-mysql-memory.cjs');
const at=Date.parse('2026-11-13T00:00:00.000Z'),member={ownerId:'9',authVersion:1},admin={ownerId:'1',authVersion:1};
function setup(patch={}) {
  const f=fixture();let now=at;
  const options={pool:f.pool,verifyConnection:async()=>({verified:true,targetKey:'synthetic-only'}),
    verifyReadSchema:async()=>({verified:true,contract:Read.CONTRACT}),
    verifyWriteSchema:async()=>({verified:true,contract:Write.CONTRACT,storeAddressNullable:f.control.storeAddressNullable}),
    reviewWrite:async()=>({verified:true,targetKey:'synthetic-only',expiresAt:at+3600000}),
    writeApproved:true,clock:()=>now,deliveryCodes:['seven_eleven'],...patch};
  const store=Write.create(options),tokens=require('../services/points-mall-token').codec(crypto.randomBytes(32),()=>now);
  const application=require('../services/points-mall-application').create({store,tokens,clock:()=>new Date(now)});
  const request={skuId:'12',quantity:2,deliveryCode:'seven_eleven',destination:{recipientName:'合成會員',phone:'0912345678',storeId:'001234',storeName:'合成門市',storeAddress:'合成路一號'}};
  async function body(){const quote=await application.quote(member,request);return {request,confirmationToken:quote.confirmationToken};}
  return {f,store,application,options,body,time:n=>{now=n;}};
}

test('uncertain BEGIN or setup rollback is UNKNOWN and permanently blocks further commands',async()=>{
 for(const stage of ['begin','rollback']){
  const s=setup({verifyWriteSchema:async()=>{throw Error('schema check failed');}}),input=await s.body();
  let acquisitions=0,rollbacks=0,destroys=0;
  s.f.pool.getConnection=async()=>{acquisitions++;return {
   query:async()=>[[]],beginTransaction:async()=>{if(stage==='begin')throw Error('lost begin ACK');},
   rollback:async()=>{rollbacks++;throw Error('lost rollback ACK');},destroy:()=>destroys++,
  };};
  await assert.rejects(s.application.command(member,'redeem',input,'synthetic-setup-unknown-0001'),
   {code:'POINTS_MALL_TRANSACTION_UNKNOWN',outcome:'unknown',retryAllowed:false});
  await assert.rejects(s.application.command(member,'redeem',input,'synthetic-setup-unknown-0002'),{code:'POINTS_MALL_SESSION_HALTED'});
  assert.equal(acquisitions,1);assert.equal(destroys,1);assert.equal(rollbacks,stage==='rollback'?1:0);
 }
});

test('known schema failure with acknowledged rollback preserves the original error',async()=>{
 const s=setup({verifyWriteSchema:async()=>{throw Object.assign(Error('schema'),{code:'SCHEMA_REJECTED'});}});
 let rollbacks=0,destroys=0;
 s.f.pool.getConnection=async()=>({query:async()=>[[]],beginTransaction:async()=>{},rollback:async()=>{rollbacks++;},destroy:()=>destroys++});
 await assert.rejects(s.store.begin(),{code:'SCHEMA_REJECTED'});assert.equal(rollbacks,1);assert.equal(destroys,1);
});
test('SQL-backed application creates paid-shipping order with real FEFO ledger, inventory CAS and audit primitives',async()=>{
  const {f,application,body}=setup(),input=await body();
  const result=await application.command(member,'redeem',input,'synthetic-redeem-0001');
  const id=result.orderId;
  assert.equal(f.state.orders[id].total_amount,'60.00');assert.equal(f.state.product.stock,8);assert.equal(f.state.account,450);
  assert.deepEqual(f.state.allocations.map(a=>[a.lot_id,a.points]),[['21',150],['22',50]]);
  assert.equal(f.state.redemptions[id].shipping_mode,'fixed');assert.equal(f.state.redemptions[id].shipping_payment_status,'unpaid');
  assert.equal(JSON.parse(f.state.fulfillments[id].envelope).destination.storeId,'001234');
  assert.equal(f.state.movements.length,1);assert.equal(f.state.movements[0].stock_version_after,'2');
  assert.equal(f.state.audits.length,1);
  const replay=await application.command(member,'redeem',input,'synthetic-redeem-0001');assert.equal(replay.replayed,true);
  assert.equal(f.state.txns.length,1);assert.equal(Object.keys(f.state.orders).length,1);
  await application.command(admin,'confirm_payment',{orderId:id,expectedVersion:'1',amount:'60.00',bankReceivedAt:'2026-11-12T23:00:00.000Z',reference:'合成核款'},'synthetic-payment-0001');
  assert.equal(f.state.orders[id].payment_status,'已付款');assert.equal(f.state.redemptions[id].shipping_payment_status,'paid');
  assert.equal(f.state.fulfillments[id].version,'2');assert.equal(f.state.receipts[id].amount,60);assert.equal(f.state.txns.length,1);
  const inspect=await application.inspect(admin,id,true);assert.equal(inspect.receipt.reference,'合成核款');
});
test('write approval and fresh target-bound review are required before any connection',async()=>{
  for(const patch of [{writeApproved:false},{reviewWrite:async()=>({verified:false})},
    {reviewWrite:async()=>({verified:true,targetKey:'synthetic-only',expiresAt:at})},
    {reviewWrite:async()=>({verified:true,targetKey:'synthetic-only',expiresAt:at+3600001})}]){
    const {f,store}=setup(patch);await assert.rejects(store.begin());assert.equal(f.stats.connections,0);
  }
  const {f,store}=setup({verifyConnection:async()=>({verified:true,targetKey:'wrong'})});
  await assert.rejects(store.begin(),{code:'POINTS_MYSQL_TARGET_NOT_VERIFIED'});assert.equal(f.trace.length,0);assert.equal(f.stats.destroys,1);
});
test('every redemption persistence failure discards the entire synthetic transaction',async()=>{
  for(const fault of ['INSERT INTO orders(','INSERT INTO order_items(','INSERT INTO points_transactions(','INSERT INTO points_allocations',
    'UPDATE products SET','INSERT INTO sku_inventory_movements(','INSERT INTO points_redemption_orders(',
    'INSERT INTO points_mall_fulfillment(','INSERT INTO commerce_admin_audit(','UPDATE order_requests SET']){
    const {f,application,body}=setup(),input=await body(),before=structuredClone(f.state);f.control.fault=fault;
    await assert.rejects(application.command(member,'redeem',input,'synthetic-redeem-0001'),{code:'INJECTED'});
    assert.deepEqual(f.state,before,fault);assert.equal(f.stats.commits,0);
  }
});
test('receipt and projection failures never publish paid or partial receipt state',async()=>{
  for(const fault of ['INSERT INTO points_mall_shipping_receipts(','UPDATE points_mall_fulfillment','UPDATE points_redemption_orders','UPDATE orders SET payment_status','INSERT INTO commerce_admin_audit(','UPDATE order_requests SET']){
    const {f,application,body}=setup(),result=await application.command(member,'redeem',await body(),'synthetic-redeem-0001'),before=structuredClone(f.state);
    f.control.fault=fault;
    await assert.rejects(application.command(admin,'confirm_payment',{orderId:result.orderId,expectedVersion:'1',amount:'60.00',bankReceivedAt:'2026-11-12T23:00:00.000Z',reference:'合成核款'},'synthetic-payment-0001'),{code:'INJECTED'});
    assert.deepEqual(f.state,before,fault);
  }
});
test('lost commit ACK destroys the connection without rollback retry, halts writes and permits readonly lookup',async()=>{
  const {f,application,body}=setup(),input=await body();f.control.commit='after';const before=f.stats.rollbacks;
  await assert.rejects(application.command(member,'redeem',input,'synthetic-redeem-0001'),{code:'POINTS_MALL_TRANSACTION_UNKNOWN'});
  assert.equal(f.stats.rollbacks,before);assert.equal(f.stats.destroys,1);assert.equal(f.stats.commits,1);
  const found=await application.lookup(member,'redeem','synthetic-redeem-0001');assert.equal(found.status,'committed');
  await assert.rejects(application.command(member,'redeem',input,'synthetic-redeem-0001'),{code:'POINTS_MALL_SESSION_HALTED'});
});
test('rollback uncertainty destroys once and does not retry or commit',async()=>{
  const {f,application,body}=setup(),input=await body(),before=f.stats.rollbacks;
  f.control.fault='INSERT INTO order_items(';f.control.rollbackFail=true;
  await assert.rejects(application.command(member,'redeem',input,'synthetic-redeem-0001'),{code:'POINTS_MALL_TRANSACTION_UNKNOWN'});
  assert.equal(f.stats.rollbacks,before+1);assert.equal(f.stats.destroys,1);assert.equal(f.stats.commits,0);assert.equal(Object.keys(f.state.orders).length,0);
});
test('unreviewed store address columns cannot write orders and unknown actions cannot reserve requests',async()=>{
  const {f,application,body}=setup(),input=await body();f.control.storeAddressNullable=false;
  await assert.rejects(application.command(member,'redeem',input,'synthetic-redeem-0001'),{code:'POINTS_STORE_ADDRESS_SCHEMA_NOT_READY'});
  assert.equal(Object.keys(f.state.orders).length,0);
  const {store}=setup(),unit=await store.begin();
  await assert.rejects(unit.repo.request('points-mall-v1:refund:9','synthetic-refund-0001','a'.repeat(64)),{code:'POINTS_MYSQL_ACTION_NOT_IMPLEMENTED'});
  await unit.rollback();await unit.release();
});
test('incomplete unit cannot commit; closed units cannot execute new commands or be reused',async()=>{
  const {f,store}=setup(),unit=await store.begin();
  await assert.rejects(unit.commit(),{code:'POINTS_MYSQL_INCOMPLETE_TRANSACTION'});await unit.rollback();
  await assert.rejects(unit.repo.request('points-mall-v1:redeem:9','synthetic-redeem-0001','a'.repeat(64)),{code:'POINTS_MYSQL_TRANSACTION_CLOSED'});
  await unit.release();await unit.release();
  const before=f.trace.length;
  await assert.rejects(unit.repo.usage('9','12'),{code:'POINTS_MYSQL_TRANSACTION_CLOSED'});
  assert.equal(f.trace.length,before);
});
test('unverified write schema rolls back once and destroys without performing business DML',async()=>{
  const {f,store}=setup({verifyWriteSchema:async()=>({verified:true,contract:'old'})});
  await assert.rejects(store.begin(),{code:'POINTS_MYSQL_SCHEMA_NOT_VERIFIED'});
  assert.equal(f.stats.rollbacks,1);assert.equal(f.stats.destroys,1);
  assert.equal(f.trace.some(q=>/^(INSERT|UPDATE|DELETE)/.test(q.sql)),false);
});
test('review expiry is rechecked before raw COMMIT and cannot be extended by mutating caller proof',async()=>{
  const proof={verified:true,targetKey:'synthetic-only',expiresAt:at+10};let clocks=0;
  const {f,application,body}=setup({reviewWrite:async()=>proof,clock:()=>{
    if(++clocks===1)return at;proof.expiresAt=at+3600000;return at+11;
  }});
  await assert.rejects(application.command(member,'redeem',await body(),'synthetic-redeem-0001'),{code:'POINTS_MALL_TRANSACTION_UNKNOWN'});
  assert.equal(f.stats.commits,0);assert.equal(f.stats.rollbacks,2); // quote read snapshot plus rejected write
  assert.equal(Object.keys(f.state.orders).length,0);
});
test('a valid initial stock version zero advances to one without bypassing CAS',async()=>{
  const {f,application,body}=setup();f.state.product.stock_version='0';
  await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
  assert.equal(f.state.product.stock_version,'1');assert.equal(f.state.movements[0].stock_version_after,'1');
});
const pay=(application,id)=>application.command(admin,'confirm_payment',{orderId:id,expectedVersion:'1',amount:'60.00',bankReceivedAt:'2026-11-12T23:00:00.000Z',reference:'合成核款'},'synthetic-payment-0001');
test('paid shipment atomically saves immutable carrier, tracking, UTC basis, order and sidecar projections',async()=>{
  const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
  await pay(application,orderId);
  const command={orderId,expectedVersion:'2',carrierCode:'seven_eleven',trackingNumber:'SYNTHETIC-001'};
  const result=await application.command(admin,'ship',command,'synthetic-shipment-0001');
  assert.equal(result.fulfillmentStatus,'shipped');assert.equal(f.state.orders[orderId].order_status,'已出貨');
  assert.equal(f.state.shipments[orderId].carrier_code,'seven_eleven');assert.equal(f.state.shipments[orderId].shipped_at_basis,'UTC');
  assert.equal(f.state.orders[orderId].shipped_at_basis,'UTC');assert.equal(f.state.fulfillments[orderId].version,'3');
  assert.equal(f.state.txns.length,1);assert.equal(f.state.product.stock,8);
  assert.equal((await application.command(admin,'ship',command,'synthetic-shipment-0001')).replayed,true);
  assert.equal(Object.keys(f.state.shipments).length,1);
  await assert.rejects(application.command(member,'cancel',{orderId,expectedVersion:'3',reason:'合成取消'},'synthetic-cancel-0001'),{code:'POINTS_FULFILLMENT_TERMINAL'});
});
test('unpaid, missing receipt or preexisting shipment blocks dispatch without overwriting history',async()=>{
  for(const scenario of ['unpaid','receipt','existing']){
    const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
    if(scenario!=='unpaid')await pay(application,orderId);
    if(scenario==='receipt')delete f.state.receipts[orderId];
    if(scenario==='existing')f.state.shipments[orderId]={id:'99',shipped_at:null,logistics_status:'待交寄',tracking_number:'PRESERVE'};
    const before=structuredClone(f.state);
    await assert.rejects(application.command(admin,'ship',{orderId,expectedVersion:scenario==='unpaid'?'1':'2',carrierCode:'seven_eleven',trackingNumber:'SYNTHETIC-001'},'synthetic-shipment-0001'));
    assert.deepEqual(f.state,before,scenario);
  }
});
test('unpaid and paid cancellation restore original lots once, preserve receipt and append linked audit facts',async()=>{
  for(const paid of [false,true]){
    const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
    if(paid)await pay(application,orderId);
    const command={orderId,expectedVersion:paid?'2':'1',reason:'合成取消'};
    const result=await application.command(member,'cancel',command,'synthetic-cancel-0001');
    assert.equal(result.restoredPoints,200);assert.equal(result.expiredPoints,0);assert.equal(result.refundReviewRequired,paid);
    assert.equal(f.state.account,650);assert.equal(f.state.product.stock,10);assert.equal(f.state.product.stock_version,'3');
    assert.equal(f.state.orders[orderId].order_status,'已取消');assert.equal(f.state.orders[orderId].cancel_reason,'合成取消');
    assert.equal(f.state.redemptions[orderId].shipping_payment_status,paid?'paid':'unpaid');assert.equal(!!f.state.receipts[orderId],paid);
    assert.equal(f.state.cancelLines.length,2);assert.ok(f.state.cancelLines.every(l=>l.reversal_txn_id&&l.expiry_txn_id===null));
    assert.equal(f.state.movements[1].movement_type,'approved_return');
    assert.equal((await application.command(member,'cancel',command,'synthetic-cancel-0001')).replayed,true);
    assert.equal(f.state.cancelLines.length,2);assert.equal(f.state.product.stock,10);
    const detail=await application.inspect(member,orderId);assert.equal(detail.cancellation.restoredPoints,200);
  }
});
test('at exact expiry cancellation reverses and expires in one transaction without reviving points',async()=>{
  const {f,application,body,time}=setup();f.state.lots[0].expires='2026-11-13T00:00:02.000Z';
  const {orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');time(at+2000);
  const result=await application.command(member,'cancel',{orderId,expectedVersion:'1',reason:'合成到期取消'},'synthetic-cancel-0001');
  assert.equal(result.restoredPoints,50);assert.equal(result.expiredPoints,150);assert.equal(f.state.account,500);
  assert.equal(f.state.allocations.filter(a=>a.lot_id==='21').reduce((n,a)=>n+a.points,0),150);
  const first=f.state.cancelLines.find(l=>l.lot_id==='21');assert.ok(first.expiry_txn_id);assert.equal(first.original_expires_at,'2026-11-13 00:00:02.000');
  assert.equal(f.state.txns.filter(t=>t.type==='expire').length,1);assert.equal(f.state.product.stock,10);
  assert.equal(f.state.lots[0].expires,'2026-11-13T00:00:02.000Z');
});
test('source recovery, voided lots, debt or corrupted original allocations stop cancellation before any refund',async()=>{
  for(const scenario of ['recovered','unknown','voided','debt','allocation','snapshot']){
    const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
    if(scenario==='recovered')f.state.lots[0].sourceReversed=1;
    if(scenario==='unknown')f.state.lots[0].sourceReversed=null;
    if(scenario==='voided')f.state.lots[0].voidedAt='2026-11-13T00:00:00.000Z';
    if(scenario==='debt')f.state.debt=1;
    if(scenario==='allocation')f.state.allocations[0].points=-150;
    if(scenario==='snapshot')Object.values(f.state.items)[0].product_snapshot='{}';
    const before=structuredClone(f.state);
    await assert.rejects(application.command(member,'cancel',{orderId,expectedVersion:'1',reason:'合成取消'},'synthetic-cancel-0001'));
    assert.deepEqual(f.state,before,scenario);
  }
});
test('every shipment and cancellation persistence fault rolls back ledger, stock and all projections',async()=>{
  for(const action of ['ship','cancel'])for(const fault of action==='ship'
    ?['INSERT INTO shipments(','UPDATE points_mall_fulfillment SET fulfillment_status',"UPDATE orders SET order_status='已出貨'",'INSERT INTO commerce_admin_audit(','UPDATE order_requests SET']
    :['INSERT INTO points_transactions(','INSERT INTO points_allocations','UPDATE points_accounts SET available_points=available_points+',
      'UPDATE products SET stock=stock+','INSERT INTO sku_inventory_movements(','INSERT INTO points_mall_cancellations(',
      'INSERT INTO points_mall_cancellation_lots(','UPDATE points_mall_fulfillment SET fulfillment_status',"UPDATE orders SET order_status='已取消'",'INSERT INTO commerce_admin_audit(','UPDATE order_requests SET']){
    const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
    if(action==='ship')await pay(application,orderId);
    const before=structuredClone(f.state);f.control.fault=fault;
    const command=action==='ship'?{orderId,expectedVersion:'2',carrierCode:'seven_eleven',trackingNumber:'SYNTHETIC-001'}:{orderId,expectedVersion:'1',reason:'合成取消'};
    await assert.rejects(application.command(action==='ship'?admin:member,action,command,'synthetic-action-0001'),{code:'INJECTED'});
    assert.deepEqual(f.state,before,action+':'+fault);
  }
});
test('cancel ACK uncertainty permits only original-result lookup, never a second stock or point return',async()=>{
  const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
  f.control.commit='after';
  const command={orderId,expectedVersion:'1',reason:'合成取消'};
  await assert.rejects(application.command(member,'cancel',command,'synthetic-cancel-0001'),{code:'POINTS_MALL_TRANSACTION_UNKNOWN'});
  assert.equal((await application.lookup(member,'cancel','synthetic-cancel-0001')).status,'committed');
  assert.equal(f.state.product.stock,10);assert.equal(f.state.account,650);
  await assert.rejects(application.command(member,'cancel',command,'synthetic-cancel-0001'),{code:'POINTS_MALL_SESSION_HALTED'});
});
test('cancelling a lot already processed by expiry appends a distinct expiry and reconciles signed reversals',async()=>{
  const R=require('../services/points-repository');
  for(const workerRan of [false,true]){
    const {f,application,body,time}=setup();f.state.lots[0].points=250;f.state.lots[0].expires='2026-11-13T00:00:02.000Z';f.state.account=750;
    const {orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');time(at+2000);
    if(workerRan){
      f.state.txns.push({id:'900',user_id:9,type:'expire',pending_delta:0,available_delta:-50,debt_delta:0,lot_id:'21',order_id:null,
        idem_key:R.ledgerKey('expire',9,'21'),request_hash:'b'.repeat(64)});
      f.state.allocations.push({txn_id:'900',lot_id:'21',points:50});f.state.account-=50;
    }
    const oldWorker=structuredClone(f.state.txns.find(t=>t.id==='900'));
    const result=await application.command(member,'cancel',{orderId,expectedVersion:'1',reason:'合成到期取消'},'synthetic-cancel-0001');
    assert.equal(result.restoredPoints,0);assert.equal(result.expiredPoints,200);
    assert.equal(f.state.txns.filter(t=>t.type==='expire').length,workerRan?2:1);
    assert.deepEqual(f.state.txns.find(t=>t.id==='900'),oldWorker);
    const c=await f.pool.getConnection();
    const reconciliation=await R.reconcileMember(c,9,{now:new Date(at+2000)});
    const summary=await R.getSummary(c,9,{now:new Date(at+2000)});c.release();
    assert.equal(reconciliation.ok,true);assert.equal(summary.available,500);assert.equal(summary.expiredAwaitingWriteOff,workerRan?0:50);
  }
});
test('review-only migration covers every new table column emitted by the real SQL adapter',async()=>{
  const fs=require('node:fs'),path=require('node:path');
  const ddl=fs.readFileSync(path.join(__dirname,'../migrations/032_points_mall_shipping.proposed.sql'),'utf8');
  assert.ok(ddl.indexOf("SIGNAL SQLSTATE '45000'")<ddl.indexOf('CREATE TABLE'));
  assert.match(ddl,/\{\{ORDER_ID_TYPE\}\}/);assert.match(ddl,/\{\{POINTS_LOT_ID_TYPE\}\}/);
  assert.doesNotMatch(ddl,/^\s*(DROP|DELETE|TRUNCATE|ALTER)\b/im);
  const tables=new Map([...ddl.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\) ENGINE/g)].map(m=>
    [m[1],new Set([...m[2].matchAll(/^ ([a-z][a-z_]*) (?:\{\{[A-Z_]+\}\}|[A-Z]+)/gm)].map(c=>c[1]))]));
  assert.equal(tables.size,4);const seen=new Set();
  for(const action of ['ship','cancel']){
    const {f,application,body}=setup(),{orderId}=await application.command(member,'redeem',await body(),'synthetic-redeem-0001');
    if(action==='ship')await pay(application,orderId);
    await application.command(action==='ship'?admin:member,action,action==='ship'
      ?{orderId,expectedVersion:'2',carrierCode:'seven_eleven',trackingNumber:'SYNTHETIC-001'}:{orderId,expectedVersion:'1',reason:'合成取消'},'synthetic-action-0001');
    for(const query of f.trace){const match=/^INSERT INTO (points_mall_\w+)\(([^)]+)\)/.exec(query.sql);if(!match)continue;
      assert.ok(tables.has(match[1]),match[1]);seen.add(match[1]);
      for(const column of match[2].split(','))assert.ok(tables.get(match[1]).has(column),match[1]+'.'+column);
    }
  }
  assert.equal(seen.size,4);
});
