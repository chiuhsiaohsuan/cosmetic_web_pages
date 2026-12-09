'use strict';
// Offline boundary tests. No DB driver, server bootstrap, .env or external calls.
const test=require('node:test'),assert=require('node:assert/strict');
const boundary=require('../middleware/commerce-legacy-boundary');
const P=require('../services/commerce-policy');
const {verifyPaymentMoney}=require('../services/payment-money');
const {serialize,lineBookingUrl}=require('../routes/commerce');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');

test('release blocks legacy write bypasses and preserves reads/new transactional paths',()=>{
 const middleware=boundary({COMMERCE_RELEASE_ENABLED:'true'});
 function invoke(method,url){let next=false,status=200;middleware({method,originalUrl:url},{status(n){status=n;return this;},json(){}},()=>next=true);return {next,status};}
 for(const url of ['/api/orders','/api/orders/4/cancel','/api/cart/4','/api/payments','/api/admin/payments/4','/api/admin/products/4','/api/admin/product-categories','/api/admin/orders','/api/admin/orders/4/status'])assert.deepEqual(invoke('POST',url),{next:false,status:409},url);
 for(const url of ['/api/commerce/service-orders','/api/v2/orders','/api/admin/orders/4/ship','/api/orders/4/logistics/store'])assert.equal(invoke('POST',url).next,true,url);
 // Only the 綠界 store re-pick is let through under /api/orders.
 for(const url of ['/api/orders/4/logistics/store/x','/api/orders/x/logistics/store','/api/orders/4/logistics/book'])assert.deepEqual(invoke('POST',url),{next:false,status:409},url);
 assert.equal(invoke('GET','/api/orders').next,true);
 let next=false;boundary({})({method:'POST',url:'/api/orders'},{},()=>next=true);assert.equal(next,true);
});

test('original JSON numeric tokens cannot round fractional money into an approved integer',()=>{
 const old=process.env.COMMERCE_RELEASE_ENABLED;process.env.COMMERCE_RELEASE_ENABLED='true';
 try{
  for(const token of ['1.00000000000000000000000001','1.001','-1','1e2']){const req={url:'/api/commerce/admin/services'};verifyPaymentMoney(req,null,Buffer.from('{"price":'+token+'}'));assert.equal(req.commerceMoneyLexicalValid,false,token);}
  for(const token of ['1','100.00','"199.00"']){const req={url:'/api/commerce/admin/services'};verifyPaymentMoney(req,null,Buffer.from('{"price":'+token+'}'));assert.equal(req.commerceMoneyLexicalValid,true);}
 }finally{if(old===undefined)delete process.env.COMMERCE_RELEASE_ENABLED;else process.env.COMMERCE_RELEASE_ENABLED=old;}
});

test('release configuration fails closed on disabled features, missing keys or production mail',()=>{
 const env={COMMERCE_RELEASE_ENABLED:'true',JWT_SECRET:'x'.repeat(32),MEMBER_EMAIL_HMAC_KEY:Buffer.alloc(32,1).toString('base64'),MEMBER_MAIL_ENCRYPTION_KEY:Buffer.alloc(32,2).toString('base64')};
 const features=['POINTS_ENABLED','IN_APP_NOTIFICATIONS_ENABLED','MEMBER_SECURITY_ENABLED','MEMBER_PROFILE_ENABLED','MEMBER_ADDRESSES_ENABLED','MEMBER_EMAIL_CHANGE_ENABLED'];features.forEach(k=>env[k]='true');
 const key=Buffer.alloc(32,3);assert.doesNotThrow(()=>P.assertConfiguration(env,key));
 for(const k of features)assert.throws(()=>P.assertConfiguration({...env,[k]:'false'},key),{code:'COMMERCE_CONFIG_NOT_READY'});
 assert.throws(()=>P.assertConfiguration(env,null),{code:'COMMERCE_CONFIG_NOT_READY'});
 assert.throws(()=>P.assertConfiguration({...env,NODE_ENV:'production'},key),{code:'COMMERCE_MAIL_NOT_READY'});
 assert.throws(()=>P.assertConfiguration({...env,MEMBER_MAIL_ENCRYPTION_KEY:env.MEMBER_EMAIL_HMAC_KEY},key),{code:'MEMBER_KEYS_UNAVAILABLE'});
});

test('API timestamps are explicit UTC and official booking URLs cannot escape allowed domains',()=>{
 assert.equal(serialize({created_at:'2026-11-09T08:00:00.123000Z',order_id:4}).created_at,'2026-11-09T08:00:00.123Z');
 assert.throws(()=>serialize({created_at:new Date()}),{code:'UTC_TIME_REQUIRED'});
 assert.equal(lineBookingUrl('https://lin.ee/synthetic'),'https://lin.ee/synthetic');
 for(const url of ['http://line.me/a','https://line.me.evil.invalid/a','https://user:secret@line.me/a','javascript:alert(1)'])assert.equal(lineBookingUrl(url),null);
});

test('proposed migrations are additive and keep original Fresh Install evidence unchanged',()=>{
 const root=path.resolve(__dirname,'..');
 const migration=fs.readFileSync(path.join(root,'migrations/025_commerce_release.proposed.sql'),'utf8');
 assert.equal((migration.match(/CREATE TABLE /g)||[]).length,6);
 assert.equal((migration.match(/CHECK\s*\(/g)||[]).length,9);
 assert.equal((migration.match(/CREATE TRIGGER /g)||[]).length,2);
 assert.equal((migration.match(/FOREIGN KEY\s*\(/g)||[]).length,14);
 assert.doesNotMatch(migration,/\b(?:DROP|TRUNCATE)\s+(?:DATABASE|TABLE|TRIGGER)\b/i);
 const hash=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'schema/fresh-install-001.sql'))).digest('hex');
 assert.equal(hash,'4522680e8fe6a0de037d9780346015ec7bb6298b5c2f79ca40d977f3acb8d568');
 const guard=fs.readFileSync(path.join(root,'migrations/026_points_lot_null_guard.proposed.sql'),'utf8');
 assert.match(guard,/expires_at IS NOT NULL/i);assert.doesNotMatch(guard,/\b(?:INSERT INTO|DELETE FROM|UPDATE points_lots)\b/i);
});
