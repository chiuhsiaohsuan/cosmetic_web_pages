'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const Store = require('../services/points-mall-mysql-read-store');
const Snapshot = require('../services/points-mall-snapshot');
function fixture(answer = () => []) {
  const trace = [], controls = { rollbackFail: false, beginFail: false }, stats = { connections: 0, rollbacks: 0, releases: 0, destroys: 0 };
  const c = {
    async query(sql, args = []) {
      trace.push({ sql, args });
      assert.match(sql, /^(SELECT\b|SET SESSION time_zone='\+00:00'$|SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY$)/);
      return [await answer(sql,args)];
    },
    async beginTransaction() { trace.push({sql:'BEGIN'}); if (controls.beginFail) throw Error('begin failed'); },
    async rollback() { stats.rollbacks++; if (controls.rollbackFail) throw Error('rollback lost ACK'); },
    release() { stats.releases++; }, destroy() { stats.destroys++; },
    commit() { assert.fail('Read adapter must not commit'); },
  };
  const options = { pool: { async getConnection() { stats.connections++; return c; } },
    verifyConnection: async () => ({verified:true}), verifySchema: async () => ({verified:true,contract:Store.CONTRACT}),
    deliveryCodes: ['pelican','post','seven_eleven','family_mart'] };
  return {c,options,trace,controls,stats};
}
function envelope() { return Snapshot.assemble({ownerId:'9',authVersion:1,skuId:'12',offerVersion:'2',familyVersion:'3',skuVersion:'4',specDigest:'a'.repeat(64),
  pointsEach:100,quantity:2,availablePoints:300,deliveryCode:'seven_eleven',destination:{recipientName:'合成會員',phone:'0912345678',storeId:'001234',storeName:'合成門市',storeAddress:'合成路一號'}}).envelope; }
function row() { const e = envelope(); return {orderId:'1',version:'1',envelope:JSON.stringify(e),policy_version:e.policyVersion,delivery_code:e.deliveryCode,
  shipping_fee:60,fulfillment_status:'pending',ownerId:'9',payment_method:'points',total_amount:'60.00',payment_status:'未付款',order_status:'已成立',
  redemptionOwner:'9',productId:'12',quantity:2,points_each:100,points_spent:200,shipping_mode:'fixed',redemptionFee:60,shipping_payment_status:'unpaid'}; }
test('requires explicit target/schema review and refuses write entry before acquiring a connection', async () => {
  assert.throws(() => Store.create());
  const f = fixture(), store = Store.create(f.options);
  await assert.rejects(store.begin(),{code:'POINTS_MALL_MYSQL_WRITES_NOT_READY'});
  assert.equal(f.stats.connections,0); assert.equal(f.trace.length,0);
  assert.throws(() => Store.create({...f.options,deliveryCodes:['post','post']}));
  assert.throws(() => Store.create({...f.options,deliveryCodes:['free']}));
});
test('target review precedes session settings and schema review precedes all application reads', async () => {
  const f = fixture(() => []), markers = [];
  const store = Store.create({...f.options,verifyConnection:async () => { markers.push('target'); assert.equal(f.trace.length,0); return {verified:true}; },
    verifySchema:async () => { markers.push('schema'); assert.equal(f.trace.at(-1).sql,'BEGIN'); return {verified:true,contract:Store.CONTRACT}; }});
  const result = await store.read(async repo => { markers.push('read'); assert.equal(repo.createOrder,undefined); return repo.findRequest('points-mall-v1:redeem:9','synthetic-key-0001'); });
  assert.equal(result,null); assert.deepEqual(markers,['target','schema','read']);
  assert.equal(f.stats.rollbacks,1); assert.equal(f.stats.releases,1); assert.equal(f.stats.destroys,0);
});
test('unknown target/schema cannot read business rows and rollback is never retried', async () => {
  for (const stage of ['target','schema','begin','rollback']) {
    const f = fixture(); let ran = false;
    if (stage === 'begin') f.controls.beginFail = true;
    if (stage === 'rollback') f.controls.rollbackFail = true;
    const store = Store.create({...f.options,
      verifyConnection:async () => ({verified:stage !== 'target'}),
      verifySchema:async () => ({verified:true,contract:stage === 'schema' ? 'old' : Store.CONTRACT})});
    await assert.rejects(store.read(async () => { ran=true; return 'read'; }));
    assert.equal(ran,stage === 'rollback',stage);
    assert.equal(f.stats.rollbacks,stage === 'schema' || stage === 'rollback' ? 1 : 0);
    assert.equal(f.stats.destroys,stage === 'schema' ? 0 : 1);
  }
  const f = fixture();
  await assert.rejects(Store.create(f.options).read(async () => { throw Error('callback failed'); }),/callback failed/);
  assert.equal(f.stats.rollbacks,1); assert.equal(f.stats.releases,1);
});
test('SQL order reader verifies every monetary, ownership and projection snapshot', async () => {
  const good = fixture(() => [row()]);
  const result = await Store.create(good.options).read(repo => repo.order('1'));
  assert.equal(result.state.shippingFee,'60.00'); assert.equal(result.envelope.destination.storeId,'001234');
  for (const patch of [{ownerId:'10'},{redemptionOwner:'10'},{productId:'13'},{points_spent:1},{quantity:1},
    {total_amount:'0.00'},{redemptionFee:0},{shipping_mode:'free'},{payment_method:'bank_transfer'},
    {payment_status:'已付款'},{order_status:'已取消'},{policy_version:'old'},{delivery_code:'post'}]) {
    const f = fixture(() => [{...row(),...patch}]);
    await assert.rejects(Store.create(f.options).read(repo => repo.order('1')));
    assert.equal(f.stats.rollbacks,1);
  }
});
test('request queries stay parameterized, scoped and preserve BIGINT JSON result strings', async () => {
  const f = fixture(() => [{payload_hash:'a'.repeat(64),result_json:JSON.stringify({txnId:'18446744073709551615'})}]);
  const result = await Store.create(f.options).read(repo => repo.findRequest('points-mall-v1:redeem:9','synthetic-key-0001'));
  assert.equal(result.result.txnId,'18446744073709551615');
  assert.deepEqual(f.trace.at(-1).args,['points-mall-v1:redeem:9','synthetic-key-0001']);
  await assert.rejects(Store.create(f.options).read(repo => repo.findRequest('other:9','synthetic-key-0001')));
});
test('database time projection preserves UTC milliseconds and rejects coercion or precision loss', () => {
  assert.equal(Store.instant('2026-11-13T00:00:00.123000Z'),'2026-11-13T00:00:00.123Z');
  assert.equal(Store.instant(null),null);
  for (const value of [undefined,new Date(),'2026-11-13 00:00:00','2026-11-13T00:00:00.123001Z','2026-02-30T00:00:00.000000Z'])
    assert.throws(() => Store.instant(value));
});
test('receipt and cancellation map integer fees and UTC without reading unrelated orders', async () => {
  const f = fixture((sql,args) => {
    if (!sql.startsWith('SELECT')) return [];
    assert.deepEqual(args,['1']);
    if (sql.includes('points_mall_shipping_receipts')) return [{amount:60,reference:'合成核款',confirmedBy:'1',bankReceivedAt:'2026-11-13T00:00:00.000000Z',confirmedAt:'2026-11-13T00:01:00.000000Z',delivery_code:'seven_eleven'}];
    if (sql.includes('points_mall_cancellations')) return [{reason:'合成取消',restored_points:50,expired_points:150,cancelledAt:'2026-11-14T00:00:00.000000Z'}];
    return [];
  });
  const result = await Store.create(f.options).read(async repo => ({receipt:await repo.receipt('1'),cancellation:await repo.cancellation('1')}));
  assert.equal(result.receipt.amount,'60.00'); assert.equal(result.receipt.bankReceivedAt,'2026-11-13T00:00:00.000Z');
  assert.equal(result.cancellation.expiredPoints,150);
});
test('quote reads reuse public SKU eligibility, preserve offer versions and scope stored addresses', async () => {
  const {areas,version} = require('../services/data/taiwan-postal-areas.json');
  const p = {sku_id:'12',family_id:'2',product_kind:'fixed_physical',fulfillment_type:'physical',catalog_visibility:'points_only',
    family_status:'active',main_status:'attached',division_active:1,category_active:1,group_active:1,show_in_nav:1,division:'beauty',
    sku_version:'4',family_version:'3',options_json:JSON.stringify({schemaVersion:1,size:'30ml'}),price:'100.00',member_price:'90.00',
    sku_status:'active',stock:10,fulfillment_profile:{kind:'shipping',temperature:'ambient',policyVersion:envelope().policyVersion}};
  const f = fixture((sql,args) => {
    if (sql.startsWith('SELECT role')) return [{role:'member',status:'active',is_deleted:0,auth_version:1}];
    if (sql.includes('SUM(pending_delta)')) return [{pending:0,available:300,debt:0}];
    if (sql.includes('FROM products p JOIN product_families')) return [p];
    if (sql.includes('FROM points_redemption_items i')) return [{status:'active',per_order_limit:2,points_cost:100,
      startsAt:null,endsAt:null,member_limit_unit:'unlimited',member_limit_scope:'sku_lifetime',per_member_limit:null,offerVersion:'18446744073709551615'}];
    if (sql.includes('FROM member_addresses')) {
      assert.deepEqual(args,['9','5']);
      return [{recipient_name:'合成會員',phone:'0912345678',county:areas[0].county,district:areas[0].district,postal_code:areas[0].postalCode,
        address_detail:'合成路一號',address_data_version:version,addressVersion:'3'}];
    }
    if (sql.includes('COUNT(*)')) return [{requests:'2',units:'3'}];
    return [];
  });
  const result = await Store.create(f.options).read(async repo => ({member:await repo.member('9'),offer:await repo.offer('12'),
    address:await repo.address('9','5'),usage:await repo.usage('9','12')}));
  assert.equal(result.member.active,true); assert.equal(result.offer.offerVersion,'18446744073709551615');
  assert.equal(result.offer.specDigest,require('../services/sku-validation').digest(JSON.parse(p.options_json)));
  assert.equal(result.address.version,'3'); assert.equal(result.usage.units,3);
  p.fulfillment_profile = {...p.fulfillment_profile,policyVersion:'old'};
  await assert.rejects(Store.create(f.options).read(repo => repo.offer('12')),{code:'POINTS_SHIPPING_PROFILE_NOT_READY'});
});
