'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { productionConfig, flags, protectedFile } = require('../services/sku-production-config');
const env = { NODE_ENV:'production', DB_HOST:'approved.invalid', DB_PORT:'3306', DB_NAME:'new_empty_release', SKU_PROD_APPROVAL_FILE:'/protected/approval.json', JWT_SECRET:'synthetic-independent-session-key' };
const policy = { version:'approved-policy-v1', ttlSeconds:300, maxQuantity:10, shippingMode:'fixed', shippingFee:'80.00', shippingRegions:['臺北市|中正區'], paymentMethods:['bank_transfer','cash_on_delivery'] };
const make = (scopes, change = {}) => ({version:1,approvalId:'synthetic-unit-approval',expiresAt:'2099-01-01T00:00:00Z',target:{host:env.DB_HOST,port:3306,schema:env.DB_NAME},scopes,policy,...change});
function resolve(scopes, approval = make(scopes), overrides = {}, readFile) {
  return productionConfig({...env,...Object.fromEntries(scopes.map(s=>[flags[s],'true'])),SKU_PROD_QUOTE_KEY_FILE:'/protected/key',...overrides},
    {readFile:readFile || (p=>p==='/protected/key'?Buffer.alloc(32,7).toString('base64'):JSON.stringify(approval))});
}
test('production defaults closed, including legacy/test-looking enable flags',()=>{
  const c=productionConfig({NODE_ENV:'production',SKU_CATALOG_READ_ENABLED:'true',SKU_ADMIN_WRITE_ENABLED:'true'});
  assert(Object.values(c.on).every(v=>v===false));assert.equal(c.adminEnv.SKU_CATALOG_READ_ENABLED,'false');
});
test('test approvals cannot activate production and production approval cannot activate test/development',()=>{
  assert.throws(()=>productionConfig({NODE_ENV:'production',SKU_TEST_EXECUTION_APPROVED:'true'}));
  for(const mode of ['test','development',undefined])assert.throws(()=>productionConfig({...env,NODE_ENV:mode}));
  assert.equal(productionConfig({NODE_ENV:'test',SKU_TEST_EXECUTION_APPROVED:'true'}),null);
});
test('every enabled scope must be explicitly approved',()=>{
  for(const scope of Object.keys(flags))assert.throws(()=>resolve([scope],make([])));
  assert.throws(()=>resolve(['publicRead'],make(['unknown'])));
});
test('approval binds exact host, port and schema; omitted/default identity is rejected',()=>{
  for(const key of ['host','port','schema'])assert.throws(()=>resolve(['publicRead'],make(['publicRead'],{target:{...make([]).target,[key]:'other'}})));
  assert.throws(()=>resolve(['publicRead'],make(['publicRead']),{DB_PORT:undefined}));
  assert.throws(()=>resolve(['publicRead'],make(['publicRead'],{target:{port:3306,schema:env.DB_NAME}}),{DB_HOST:undefined}));
  assert.throws(()=>resolve(['publicRead'],make(['publicRead'],{target:{...make([]).target,port:70000}}),{DB_PORT:'70000'}));
});
test('expired approval and malformed boolean fail closed',()=>{
  assert.throws(()=>resolve(['publicRead'],make(['publicRead'],{expiresAt:'2000-01-01'})));
  assert.throws(()=>resolve([],make([]),{SKU_PROD_CART_ENABLED:'yes'}));
});
test('expiry is checked against current time after startup',()=>{
  let time=Date.parse('2098-01-01');
  const c=productionConfig({...env,SKU_PROD_PUBLIC_READ_ENABLED:'true'},{readFile:()=>JSON.stringify(make(['publicRead'])),now:()=>time});
  assert.equal(c.valid(),true);time=Date.parse('2100-01-01');assert.equal(c.valid(),false);
});
test('admin and public read are independent; stock does not enable catalog writes or activation',()=>{
  const c=resolve(['adminRead','stock']);assert.equal(c.on.publicRead,false);assert.equal(c.on.adminWrite,false);assert.equal(c.adminEnv.SKU_INVENTORY_ADJUST_ENABLED,'true');
  assert.throws(()=>resolve(['stock']));assert.throws(()=>resolve(['adminRead','activation']));
});
test('cart can be on without quotes or a persisted quote key',()=>{
  const c=resolve(['publicRead','cart']);assert.equal(c.on.quote,false);assert.equal(c.quoteKey,null);
});
test('lookup and cancellation stay available without checkout/cart/policy/key',()=>{
  const c=resolve(['orderLookup','orderCancel'],make(['orderLookup','orderCancel'],{policy:undefined}));
  assert.equal(c.on.checkout,false);assert.equal(c.quoteKey,null);assert.equal(c.policy,null);
  assert.throws(()=>resolve(['orderCancel']));
});
test('checkout requires approved quote/cart/read/lookup dependencies',()=>{
  const scopes=['publicRead','cart','quote','checkout','orderLookup'];
  assert.equal(resolve(scopes).quoteKey.length,32);
  for(const dependency of ['publicRead','cart','quote','orderLookup'])assert.throws(()=>resolve(scopes.filter(s=>s!==dependency)));
});
test('unapproved shipping/payment/TTL/quantity policy is rejected',()=>{
  const scopes=['publicRead','cart'];
  for(const change of [{shippingRegions:['anywhere']},{paymentMethods:['credit_card']},{paymentMethods:[]},{ttlSeconds:0},{maxQuantity:101},{shippingFee:'-1.00'}])
    assert.throws(()=>resolve(scopes,make(scopes,{policy:{...policy,...change}})));
});
test('bad/missing secret and file failures do not disclose contents or fall back',()=>{
  const scopes=['publicRead','cart','quote'];
  for(const secret of ['SECRET_NOT_BASE64',Buffer.alloc(31).toString('base64')])
    assert.throws(()=>resolve(scopes,make(scopes),{},p=>p==='/protected/key'?secret:JSON.stringify(make(scopes))),e=>!e.message.includes(secret));
  assert.throws(()=>resolve(['publicRead'],make(['publicRead']),{},()=>{throw Error('SENSITIVE FILE CONTENT')}),e=>!e.message.includes('SENSITIVE'));
  assert.throws(()=>protectedFile('relative-key'));
});
test('quote key rejects absent JWT secret and shared text/base64/hex key material',()=>{
  const scopes=['publicRead','cart','quote'],key=Buffer.alloc(32,120);
  const read=p=>p==='/protected/key'?key.toString('base64'):JSON.stringify(make(scopes));
  for(const jwt of [undefined,'',key.toString('utf8'),key.toString('base64'),key.toString('hex')])
    assert.throws(()=>resolve(scopes,make(scopes),{JWT_SECRET:jwt},read),e=>e.message.includes('configuration invalid')&&!e.message.includes(key.toString('base64')));
  assert.equal(resolve(scopes,make(scopes),{},read).quoteKey.length,32);
  const urlKey=Buffer.alloc(32,255);
  assert.throws(()=>resolve(scopes,make(scopes),{JWT_SECRET:urlKey.toString('base64url')},p=>p==='/protected/key'?urlKey.toString('base64'):JSON.stringify(make(scopes))));
});
test('real HTTP gates: checkout disabled still permits authenticated lookup and cancellation',async t=>{
  const express=require('express'),R=require('../services/sku-orders');
  const original={schema:R.schema,detail:R.detail,cancel:R.cancel};let cancelCalls=0;
  Object.assign(R,{schema:async()=>{},detail:async(c,owner)=>({owner}),cancel:async()=>{cancelCalls++;return {cancelled:true}}});
  t.after(()=>Object.assign(R,original));
  const conn={query:async()=>[],beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}};
  const app=express();app.use(express.json());
  app.use(require('../routes/sku-orders').createSkuOrderRouter({pool:{getConnection:async()=>conn},env:{SKU_CASH_CHECKOUT_ENABLED:'false'},executionApproved:true,lookupApproved:true,cancelApproved:true,verifyToken:(req,res,next)=>{req.user={id:1};next()}}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(base+'/orders',{method:'POST'})).status,503);
  assert.equal((await fetch(base+'/orders/1')).status,200);
  assert.equal((await fetch(base+'/orders/1/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,200);assert.equal(cancelCalls,1);
});
test('real HTTP quote gate is independent and does not acquire a DB connection when off',async t=>{
  const express=require('express'),app=express();let connects=0;
  app.use(require('../routes/sku-cart').createSkuCartRouter({pool:{getConnection:async()=>{connects++;throw Error()}},verifyToken:(req,res,next)=>next(),env:{SKU_CART_ENABLED:'true'},cartApproved:true,quoteApproved:false,policy}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  const capabilities=await (await fetch(base+'/cart/capabilities')).json();assert.equal(capabilities.cartEnabled,true);assert.equal(capabilities.quoteEnabled,false);
  assert.equal((await fetch(base+'/checkout/quote',{method:'POST'})).status,503);assert.equal(connects,0);
});
