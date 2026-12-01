'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const express=require('express'), jwt=require('jsonwebtoken');
const {createRouter}=require('../routes/points-mall-checkout');
const {createVerifyToken}=require('../middleware/verifyToken');
const Isolated=require('../services/points-mall-checkout-isolated');
const secret=Buffer.alloc(32,7), csrfToken='a'.repeat(64);
async function harness(t,enabled=true) {
  const calls=[], application={};
  for(const name of ['quote','redeem','command','lookup','list','inspect','catalog','expirable','expireBatch','publicCatalog','publicItem','publicAssetPath']) application[name]=async(...args)=>{calls.push({name,args});return {ok:true};};
  const auth=createVerifyToken({enabled:()=>true,secret:()=>secret,database:{query(_sql,args,cb){cb(null,[{role:Number(args[0])===1?'admin':'member',status:'active',is_deleted:0,auth_version:1}]);}}});
  const app=express();app.use(express.json());app.use(require('cookie-parser')());
  app.use(createRouter({application,enabled,verifyToken:auth,verifyAdmin:require('../middleware/verifyAdmin'),csrf:require('../middleware/csrf')}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const request=async(url,{id=2,version=1,method='GET',body,csrf=true}={})=>{
    const headers={};if(id) headers.Cookie='token='+jwt.sign({id,auth_version:version},secret,{expiresIn:60})+'; csrf='+csrfToken;
    if(csrf) headers['X-CSRF-Token']=csrfToken;
    if(body!==undefined)headers['Content-Type']='application/json';
    return fetch('http://127.0.0.1:'+server.address().port+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  };
  return {request,calls,application};
}
test('closed by default; isolated target and production configuration fail closed',async t=>{
  const h=await harness(t,false);
  assert.equal((await h.request('/member/points/mall/redemptions',{method:'POST',body:{}})).status,503);
  assert.equal(h.calls.length,0);
  await assert.rejects(Isolated.create({approved:true,environment:'production',target:Isolated.TARGET,secret}),/isolated/);
  await assert.rejects(Isolated.verify({query:async()=>[[{db:'wrong',account:'root@localhost'}]]}),{code:'POINTS_ISOLATED_TARGET_MISMATCH'});
});
test('real Cookie authentication, auth version, administrator checks and CSRF protect writes',async t=>{
  const h=await harness(t),url='/member/points/mall/redemptions';
  assert.equal((await h.request(url,{method:'POST',body:{},id:null})).status,401);
  assert.equal((await h.request(url,{method:'POST',body:{},version:0})).status,401);
  assert.equal((await h.request(url,{method:'POST',body:{},csrf:false})).status,403);
  assert.equal((await h.request('/admin/points/mall/orders/10/confirm',{method:'POST',body:{}})).status,403);
  assert.equal(h.calls.length,0);
  assert.equal((await h.request(url,{method:'POST',body:{items:[]}})).status,200);
  assert.deepEqual(h.calls[0].args[0],{ownerId:'2',authVersion:1});
});
test('resource ownership comes from Cookie; command bodies cannot override order or actor; unsupported actions absent',async t=>{
  const h=await harness(t);
  await h.request('/member/points/mall/orders/10');
  assert.deepEqual(h.calls[0],{name:'inspect',args:[{ownerId:'2',authVersion:1},'10',false]});
  assert.equal((await h.request('/member/points/mall/orders/10/cancel',{method:'POST',body:{orderId:'99',reason:'x'}})).status,400);
  for(const action of ['partial-refund','shipped-refund','resolve','deliver']) assert.equal((await h.request('/admin/points/mall/orders/10/'+action,{id:1,method:'POST',body:{}})).status,404);
  for(const action of ['confirm','reject','refund','expire','delivery','ship']) assert.equal((await h.request('/member/points/mall/orders/10/'+action,{method:'POST',body:{}})).status,404);
  assert.equal((await h.request('/member/points/mall/orders',{id:1})).status,403);
  assert.equal(h.calls.length,1);
});
test('Express 5 null-prototype query reaches list/catalog; allow-list and repeated keys still rejected',async t=>{
  const h=await harness(t);
  assert.equal((await h.request('/member/points/mall/orders')).status,200);
  assert.equal((await h.request('/admin/points/mall/orders?state=awaiting_review&before=99',{id:1})).status,200);
  assert.equal((await h.request('/member/points/mall/catalog?before=5')).status,200);
  assert.deepEqual(h.calls.map(c=>[c.name,c.args.slice(1)]),[
    ['list',[{before:null,state:null},false]],['list',[{before:'99',state:'awaiting_review'},true]],['catalog',['5']]]);
  assert.deepEqual(h.calls[1].args[0],{ownerId:'1',authVersion:1});
  for(const u of ['/member/points/mall/orders?ownerId=3','/member/points/mall/orders?state=a&state=b','/member/points/mall/catalog?state=x'])
    assert.equal((await h.request(u)).status,400);
  assert.equal(h.calls.length,3);
});
test('production server mounts only the closed-by-default production composition; never isolated, legacy or 037 routers',()=>{
  const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../server.js'),'utf8');
  assert.equal(src.match(/points-mall-checkout/g).length,1); assert.match(src,/points-mall-checkout-production/);
  assert.doesNotMatch(src,/points-mall-checkout-isolated|points-mall-runtime|points-mall-shipping|points-mall-refund-cases/);
});
test('lookup separates roles and actions; storage details never leak',async t=>{
  const h=await harness(t);
  assert.equal((await h.request('/member/points/mall/confirm/by-request/test-request-0001')).status,404);
  await h.request('/admin/points/mall/refund/by-request/test-request-0001',{id:1});
  assert.equal(h.calls[0].args[1],'refund');
  h.application.inspect=async()=>{throw Object.assign(Error('private SQL password'),{code:'ER_SECRET'});};
  const r=await h.request('/member/points/mall/orders/10');assert.equal(r.status,503);
  assert.deepEqual(await r.json(),{code:'POINTS_CHECKOUT_UNAVAILABLE',retryAllowed:false});
});
test('admin delivery/ship routes: admin + CSRF + strict fields; order id and actor come from URL and Cookie',async t=>{
  const h=await harness(t),url='/admin/points/mall/orders/10/';
  assert.equal((await h.request(url+'ship',{id:1,method:'POST',body:{expectedState:'paid'},csrf:false})).status,403);
  assert.equal((await h.request(url+'ship',{method:'POST',body:{expectedState:'paid'}})).status,403);
  assert.equal((await h.request(url+'ship',{id:1,method:'POST',body:{expectedState:'paid',orderId:'99'}})).status,400);
  assert.equal((await h.request(url+'delivery',{id:1,method:'POST',body:{expectedState:'paid',carrierName:'C',trackingNumber:'T',logistics_status:'已送達'}})).status,400);
  assert.equal(h.calls.length,0);
  assert.equal((await h.request(url+'delivery',{id:1,method:'POST',body:{expectedState:'paid',paymentId:'5',carrierName:'C',trackingNumber:'T',expectedDispatchVersion:null}})).status,200);
  assert.equal((await h.request(url+'ship',{id:1,method:'POST',body:{expectedState:'paid',paymentId:'5',expectedDispatchVersion:'a'.repeat(64)}})).status,200);
  assert.deepEqual(h.calls.map(c=>[c.name,c.args[0].ownerId,c.args[1],c.args[2].orderId]),[['command','1','delivery','10'],['command','1','ship','10']]);
  await h.request('/admin/points/mall/ship/by-request/test-request-0001',{id:1});
  assert.equal(h.calls[2].args[1],'ship');
});
test('batch expiry routes are admin-only and CSRF-protected; bodies pass through unchanged',async t=>{
  const h=await harness(t);
  assert.equal((await h.request('/admin/points/mall/expirable')).status,403);
  assert.equal((await h.request('/admin/points/mall/expire-batch',{id:1,method:'POST',body:{orderIds:['5']},csrf:false})).status,403);
  assert.equal((await h.request('/member/points/mall/expire-batch',{method:'POST',body:{orderIds:['5']}})).status,404);
  assert.equal(h.calls.length,0);
  assert.equal((await h.request('/admin/points/mall/expirable?before=9',{id:1})).status,200);
  assert.equal((await h.request('/admin/points/mall/expirable?state=x',{id:1})).status,400);
  assert.equal((await h.request('/admin/points/mall/expire-batch',{id:1,method:'POST',body:{orderIds:['5','6']}})).status,200);
  assert.deepEqual(h.calls.map(c=>[c.name,c.args[1]]),[['expirable',{before:'9'}],['expireBatch',{orderIds:['5','6']}]]);
});
test('guests browse the public catalog and items without a token; closed when checkout is closed',async t=>{
  const h=await harness(t);
  assert.equal((await h.request('/points-mall/public/catalog?before=9',{id:null})).status,200);
  assert.equal((await h.request('/points-mall/public/items/42',{id:null})).status,200);
  assert.deepEqual(h.calls.map(c=>[c.name,c.args]),[['publicCatalog',['9']],['publicItem',['42']]]);
  assert.equal((await h.request('/points-mall/public/catalog?ownerId=3',{id:null})).status,400);
  h.application.publicAssetPath=async()=>{throw Object.assign(Error('POINTS_ASSET_NOT_PUBLIC'),{code:'POINTS_ASSET_NOT_PUBLIC',status:404});};
  assert.equal((await h.request('/points-mall/public/assets/5',{id:null})).status,404);
  const closed=await harness(t,false);
  assert.equal((await closed.request('/points-mall/public/catalog',{id:null})).status,503);
  assert.equal(closed.calls.length,0);
});
