'use strict';
// Offline only: no mysql2 connection, listener, fixture or external sender.
const test=require('node:test'),assert=require('node:assert/strict');
const L=require('./points-mall-local.cjs');
const fixture={tag:'WEB-0123456789abcdef',memberId:'10',adminId:'11',skuId:'12'};
test('local composition is closed unless explicitly approved; imports open no connection',async()=>{
 let connections=0;await assert.rejects(L.create({pool:{getConnection(){connections++;}}}),{code:'MALL_LOCAL_NOT_APPROVED'});assert.equal(connections,0);
});
test('scope accepts only distinct new synthetic actors and one new SKU',()=>{
 const pool={isExisting:()=>false};assert.deepEqual(L.scope(fixture,pool),fixture);
 for(const patch of [{tag:'S4-old'},{memberId:'root'},{memberId:'11'},{skuId:12},{skuId:'0'}])assert.throws(()=>L.scope({...fixture,...patch},pool),{code:'MALL_SYNTHETIC_SCOPE_REQUIRED'});
 for(const [table,id]of [['users','10'],['users','11'],['products','12']])assert.throws(()=>L.scope(fixture,{isExisting:(t,i)=>t===table&&i===id}),{code:'MALL_EXISTING_DATA_PROTECTED'});
});
test('missing secret, CSRF or provenance stops before acquisition',async()=>{
 let connections=0;const next=()=>{};
 const options={approved:true,fixture,pool:{profile:'points-mall-local-v1',query(){},getConnection(){connections++;},isExisting:()=>false},secret:Buffer.alloc(32),verifyToken:next,verifyAdmin:next,csrf:next};
 for(const patch of [{secret:Buffer.alloc(16)},{csrf:null},{pool:{query(){},getConnection(){connections++;}}}])await assert.rejects(L.create({...options,...patch}));
 assert.equal(connections,0);
});
test('legacy local composition stops before acquiring a database connection',async()=>{
 let queries=0,connections=0;
 const noop=()=>{},pool={profile:'points-mall-local-v1',isExisting:()=>false,query(){queries++;},async getConnection(){connections++;throw Error('must not connect');}};
 await assert.rejects(L.create({approved:true,pool,fixture,secret:Buffer.alloc(32),verifyToken:noop,verifyAdmin:noop,csrf:noop,review:{validForSeconds:3600}}),{code:'POINTS_MALL_RESERVATION_NOT_READY'});
 assert.equal(queries,0);assert.equal(connections,0);
});
