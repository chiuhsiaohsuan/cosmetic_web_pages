'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {dispatchVersion}=require('../services/dispatch-version');
const shipment={id:7,carrier_name:'Synthetic',carrier_code:'SYN',tracking_number:'SYN-1',tracking_url:'https://example.test/track',updated_at:'2026-10-21 10:00:00'};
test('delivery content version detects every reviewed field even within the same updated_at second',()=>{
 const version=dispatchVersion(5,shipment);
 for(const field of ['id','carrier_name','carrier_code','tracking_number','tracking_url'])assert.notEqual(dispatchVersion(5,{...shipment,[field]:field==='id'?8:'changed'}),version);
 assert.notEqual(dispatchVersion(6,shipment),version);
});
test('timestamps and logistics progress are excluded; DB numeric and route string IDs canonicalize equally',()=>{
 const version=dispatchVersion(5,shipment);
 assert.equal(dispatchVersion('5',{...shipment,id:'7',updated_at:'other',status_updated_at:'other',logistics_status:'運送中',source:'manual'}),version);
});
test('missing shipment has no dispatch version',()=>assert.equal(dispatchVersion(5,null),null));
