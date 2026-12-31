'use strict';
// In-memory HTTP streams + real Express/JWT/CSRF. No listener, DB driver or .env.
const test=require('node:test'),assert=require('node:assert/strict'),express=require('express'),jwt=require('jsonwebtoken'),path=require('node:path');
require.cache[require.resolve('../db')]={id:require.resolve('../db'),filename:require.resolve('../db'),loaded:true,exports:{query(){throw Error('Default DB forbidden');}}};
const {createVerifyToken}=require('../middleware/verifyToken'),{createCommerceRouter}=require('../routes/commerce'),S=require('../services/commerce-store'),P=require('../services/commerce-policy');
function fixture({enableRules=false}={}){
 const sqls=[],env={COMMERCE_RELEASE_ENABLED:'true',JWT_SECRET:'synthetic-commerce-jwt-'.repeat(3),MEMBER_EMAIL_HMAC_KEY:Buffer.alloc(32,1).toString('base64'),MEMBER_MAIL_ENCRYPTION_KEY:Buffer.alloc(32,2).toString('base64')};
 if(enableRules)env.POINTS_RULE_ACTIVATION_ENABLED='true';
 const state={rules:[{id:'1',name:'Current',status:'active',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8},{id:'2',name:'Draft',status:'draft',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8}],requests:[],audits:[],lastId:null},hooks={failAudit:false,failCommit:false};let snapshot;
 for(const k of ['POINTS_ENABLED','IN_APP_NOTIFICATIONS_ENABLED','MEMBER_SECURITY_ENABLED','MEMBER_PROFILE_ENABLED','MEMBER_ADDRESSES_ENABLED','MEMBER_EMAIL_CHANGE_ENABLED'])env[k]='true';
 const c={async query(sql,args=[]){sqls.push({sql,args});
  if(sql.startsWith('SET '))return [[]];
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...S.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[...['UPDATE','DELETE'].map(event=>({TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}))]];
  if(sql.includes('FROM points_rules ORDER BY'))return [[...state.rules]];
  if(sql.includes('FROM points_rules WHERE active_slot=1'))return [state.rules.filter(r=>r.status==='active').map(r=>({...r}))];
  if(sql.includes('FROM points_rules WHERE id=? FOR UPDATE'))return [state.rules.filter(r=>r.id===args[0]).map(r=>({...r}))];
  if(sql.startsWith('INSERT INTO points_rules')){state.lastId=String(state.rules.length+1);state.rules.push({id:state.lastId,name:args[0],status:'draft',earnPoints:args[1],perAmount:args[2],minOrderAmount:args[3],grantEvent:args[4],maturityDays:args[5]});return [{}];}
  if(sql.startsWith('SELECT CAST(LAST_INSERT_ID()'))return [[{id:state.lastId}]];
  if(sql.startsWith('UPDATE points_rules')){const r=state.rules.find(r=>r.id===args[0]),retire=sql.includes("status='retired'");if(!r||r.status!==(retire?'active':'draft'))return [{affectedRows:0}];r.status=retire?'retired':'active';return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO order_requests')){if(state.requests.some(r=>r.scope===args[0]&&r.key===args[1]))throw Object.assign(Error('duplicate'),{code:'ER_DUP_ENTRY'});state.requests.push({scope:args[0],key:args[1],payload_hash:args[2],result_json:null});return [{}];}
  if(sql.startsWith('SELECT payload_hash,result_json FROM order_requests'))return [state.requests.filter(r=>r.scope===args[0]&&r.key===args[1])];
  if(sql.startsWith('SELECT result_json FROM order_requests WHERE scope='))return [state.requests.filter(r=>r.scope===args[0]&&r.key===args[1])];
  if(sql.startsWith('UPDATE order_requests SET result_json=')){const r=state.requests.find(r=>r.scope===args[1]&&r.key===args[2]);r.result_json=args[0];return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO points_admin_audit')||sql.startsWith('INSERT INTO commerce_admin_audit')){if(hooks.failAudit)throw Error('audit unavailable');state.audits.push({sql,args});return [{}];}
  if(sql.includes('FROM order_payment_groups g'))return [[]];
  if(sql.startsWith('SELECT * FROM orders WHERE id='))return [[{id:30,user_id:1,order_status:'已成立',payment_status:'已付款',total_amount:100}]];
  if(sql.startsWith('SELECT t.*,CAST(t.version AS CHAR)'))return [[{order_id:30,policy_version:P.VERSION,kind:'physical',goods_paid:'90.00',shipping_paid:10,refunded_goods:'40.00',refunded_shipping:0,refund_state:'partial',version:'1'}]];
  if(sql.startsWith('SELECT CAST(r.id AS CHAR) AS id,r.goods_amount'))return [[{id:'7',goods_amount:'40.00',shipping_amount:0,reason:'Synthetic',status:'approved',refund_reference:'TEST'}]];
  if(sql.startsWith('SELECT CAST(i.id AS CHAR) AS id'))return [[{id:'8',product_name_snapshot:'Synthetic item',quantity:2,price:50,goods_paid_snapshot:'90.00',product_snapshot:'{}',refunded_quantity:1}]];
  if(sql.startsWith('SELECT id,payer_name,account_last5'))return [[]];
  if(sql.startsWith('SELECT r.*,CAST(r.id AS CHAR) AS id,o.receiver_name'))return [[{id:'7',order_id:30,goods_amount:'40.00',shipping_amount:0,reason:'Synthetic',status:'requested'}]];
  if(sql.startsWith('SELECT CAST(ri.refund_id AS CHAR) AS refund_id'))return [[{refund_id:'7',order_item_id:'8',quantity:1,goods_amount:'40.00',product_name_snapshot:'Synthetic item'}]];
  if(sql.startsWith('SELECT o.id')||sql.startsWith('SELECT p.id,p.name'))return [[]];
  if(sql.includes('FROM payment_method_settings'))return [state.paymentSettings||[]];
  if(sql.includes('FROM ecpay_card_refunds'))return [state.cardRefunds||[]];
  if(sql.includes('FROM commerce_refund_accounts'))return [state.refundAccounts||[]];
  if(/stored_value_/.test(sql))return [[]]; // 儲值金 (091): none here
  throw Error('Unexpected API SQL: '+sql);
 },beginTransaction:async()=>{snapshot=structuredClone(state);},commit:async()=>{snapshot=null;if(hooks.failCommit){hooks.failCommit=false;throw Error('lost acknowledgement');}},rollback:async()=>{if(snapshot){Object.assign(state,snapshot);snapshot=null;}},release(){},destroy(){}};
 const verifyToken=createVerifyToken({database:{query(_sql,ids,cb){cb(null,[{role:Number(ids[0])===2?'admin':'member',status:'active',is_deleted:0,auth_version:0}]);}},enabled:()=>true,secret:()=>env.JWT_SECRET});
 const pool={getConnection:async()=>c,query:(...args)=>c.query(...args)};
 const app=express();app.use(require('cookie-parser')());app.use('/api',require('../middleware/csrf'));app.use('/api/commerce',createCommerceRouter({pool,env,verifyToken,verifyAdmin:require('../middleware/verifyAdmin'),quoteKey:Buffer.alloc(32,3)}));
 app.use('/api/admin/points',require('../routes/points').createPointsRouters({pool,env,verifyToken,verifyAdmin:require('../middleware/verifyAdmin')}).admin);
 app.use((_req,res)=>res.status(404).json({code:'NOT_FOUND'}));
 const token=id=>jwt.sign({id,role:'admin',auth_version:0},env.JWT_SECRET),csrf='a'.repeat(64);
 return {app,sqls,state,hooks,headers:(id=1)=>({cookie:'csrf='+csrf+'; token='+token(id),'x-csrf-token':csrf})};
}
function request(app,url,{method='GET',headers={},body}={}){
 const http=require('node:http'),{Duplex}=require('node:stream'),chunks=[];
 const socket=new Duplex({read(){},write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});socket.remoteAddress='127.0.0.1';
 const req=new http.IncomingMessage(socket);Object.assign(req,{method,url,body,headers:{host:'127.0.0.1:4200',...headers},httpVersion:'1.1',httpVersionMajor:1,httpVersionMinor:1});
 const res=new http.ServerResponse(req);res.assignSocket(socket);
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Request timeout')),3000);res.once('finish',()=>{clearTimeout(timer);const raw=Buffer.concat(chunks).toString();resolve({status:res.statusCode,body:JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4))});socket.destroy();});res.once('error',reject);app.handle(req,res);req.push(null);});
}
test('release capabilities and service catalog are public; mutation requires CSRF and a valid member session',async()=>{
 const f=fixture(),capabilities=await request(f.app,'/api/commerce/capabilities');assert.equal(capabilities.body.enabled,true);assert.equal(capabilities.body.maturityDays,8);assert.equal(capabilities.body.expiryMonths,12);assert.deepEqual([capabilities.body.bankTransfer,capabilities.body.cashOnDelivery],[true,false],'068 defaults');assert.equal((await request(f.app,'/api/commerce/services')).status,200);
 const before=f.sqls.length;assert.equal((await request(f.app,'/api/commerce/service-orders',{method:'POST',body:{}})).status,403);
 assert.equal((await request(f.app,'/api/commerce/services/7/quote',{method:'POST',headers:{cookie:'csrf='+'a'.repeat(64),'x-csrf-token':'a'.repeat(64)},body:{}})).status,401);assert.equal(f.sqls.length,before);
 assert.ok(!Object.keys(require.cache).some(p=>p.endsWith(path.join('backend','server.js'))||p.includes(path.sep+'dotenv'+path.sep)));
});
test('new order API scopes members to their DB identity and never trusts an admin claim in JWT',async()=>{
 const f=fixture();const own=await request(f.app,'/api/commerce/orders',{headers:f.headers()});assert.equal(own.status,200);
 const query=f.sqls.find(q=>q.sql.startsWith('SELECT o.id'));assert.match(query.sql,/WHERE o.user_id=\?/);assert.deepEqual(query.args,[1]);assert.match(query.sql,/DATE_FORMAT\(t.created_at/);
 const before=f.sqls.length;assert.equal((await request(f.app,'/api/commerce/admin/refunds',{headers:f.headers()})).status,403);assert.equal(f.sqls.length,before);
});
test('admin refund queue includes the exact refunded order-item quantities and snapshots',async()=>{
 const f=fixture(),response=await request(f.app,'/api/commerce/admin/refunds',{headers:f.headers(2)});
 assert.equal(response.status,200);
 assert.deepEqual(response.body.items[0].items,[{refund_id:'7',order_item_id:'8',quantity:1,goods_amount:'40.00',product_name_snapshot:'Synthetic item'}]);
 assert.equal(response.body.cardRefund,false,'線上刷退 off without ECPAY_CARD_REFUND_ENABLED');assert.equal(response.body.items[0].card_refund,null);
 const lines=f.sqls.find(query=>query.sql.startsWith('SELECT CAST(ri.refund_id AS CHAR) AS refund_id'));
 assert.deepEqual(lines.args,['7']);
 assert.equal(response.body.items[0].refund_account,null);
 f.state.refundAccounts=[{refund_id:'7',bank_code:'812',branch:null,account_no:'012345678901',account_name:'王小明'}];
 const withAccount=await request(f.app,'/api/commerce/admin/refunds',{headers:f.headers(2)});
 assert.deepEqual(withAccount.body.items[0].refund_account,{bankCode:'812',branch:null,accountNo:'012345678901',accountName:'王小明'},'退款帳戶 the member gave (070)');
});
test('owned order detail exposes refunded item quantities and exact item refund rows',async()=>{
 const f=fixture(),response=await request(f.app,'/api/commerce/orders/30',{headers:f.headers()});
 assert.equal(response.status,200);
 assert.equal(response.body.items[0].refunded_quantity,1);
 assert.equal(response.body.items[0].goods_paid_snapshot,'90.00');
 assert.deepEqual(response.body.refunds[0].items,[{refund_id:'7',order_item_id:'8',quantity:1,goods_amount:'40.00',product_name_snapshot:'Synthetic item'}]);
 const itemQuery=f.sqls.find(query=>query.sql.startsWith('SELECT CAST(i.id AS CHAR) AS id'));
 assert.deepEqual(itemQuery.args,[30]);assert.match(itemQuery.sql,/rf\.status='approved'/);
});
test('rule replacement is admin-only, guarded, auditable and replayable by the original key',async()=>{
 const f=fixture({enableRules:true}),url='/api/admin/points/rules/2/activate',key='rule-replace-test-0001';
 const headers={...f.headers(2),'idempotency-key':key},body={expectedActiveId:'1'};
 const denied=await request(f.app,url,{method:'POST',headers:{...f.headers(1),'idempotency-key':key},body});assert.equal(denied.status,403);
 const first=await request(f.app,url,{method:'POST',headers,body});assert.equal(first.status,200);assert.deepEqual(first.body,{activeRuleId:'2',retiredRuleId:'1',replayed:false});
 const replay=await request(f.app,url,{method:'POST',headers,body});assert.equal(replay.status,200);assert.equal(replay.body.replayed,true);
 assert.deepEqual(f.state.rules.map(r=>r.status),['retired','active']);assert.equal(f.state.audits.length,2);
 const result=await request(f.app,'/api/admin/points/rules/activation-requests/'+key,{headers:f.headers(2)});assert.equal(result.body.status,'committed');assert.equal(result.body.result.activeRuleId,'2');
 const conflict=await request(f.app,url,{method:'POST',headers,body:{expectedActiveId:'2'}});assert.equal(conflict.status,409);
});
test('rule replacement is closed by default and rejects unsafe drafts without changing the active rule',async()=>{
 const closed=fixture(),path='/api/admin/points/rules/2/activate',body={expectedActiveId:'1'},key='rule-replace-test-0002';
 assert.equal((await request(closed.app,path,{method:'POST',headers:{...closed.headers(2),'idempotency-key':key},body})).status,404);
 const f=fixture({enableRules:true});f.state.rules[1].maturityDays=7;
 const response=await request(f.app,path,{method:'POST',headers:{...f.headers(2),'idempotency-key':key},body});
 assert.equal(response.status,409);assert.equal(response.body.code,'POINTS_RULE_NOT_APPROVED');
 assert.deepEqual(f.state.rules.map(r=>r.status),['active','draft']);assert.equal(f.state.requests.length,0);assert.equal(f.state.audits.length,0);
});
test('audit failure rolls back replacement; lost commit acknowledgement is reconciled by original key',async()=>{
 const f=fixture({enableRules:true}),path='/api/admin/points/rules/2/activate',body={expectedActiveId:'1'};
 f.hooks.failAudit=true;
 const failed=await request(f.app,path,{method:'POST',headers:{...f.headers(2),'idempotency-key':'rule-replace-test-0003'},body});
 assert.equal(failed.status,503);assert.deepEqual(f.state.rules.map(r=>r.status),['active','draft']);assert.equal(f.state.requests.length,0);
 f.hooks.failAudit=false;f.hooks.failCommit=true;const key='rule-replace-test-0004';
 const unknown=await request(f.app,path,{method:'POST',headers:{...f.headers(2),'idempotency-key':key},body});
 assert.equal(unknown.status,503);assert.equal(unknown.body.outcome,'unknown');assert.equal(unknown.body.retryAllowed,false);
 const found=await request(f.app,'/api/admin/points/rules/activation-requests/'+key,{headers:f.headers(2)});
 assert.equal(found.body.status,'committed');assert.equal(found.body.result.activeRuleId,'2');assert.equal(f.state.audits.length,2);
});
test('approved draft creation fixes policy fields and supports scoped lookup and idempotent replay',async()=>{
 const f=fixture({enableRules:true}),path='/api/admin/points/rules/approved-drafts',key='rule-draft-test-00001';
 const headers={...f.headers(2),'idempotency-key':key};
 const first=await request(f.app,path,{method:'POST',headers,body:{name:'New approved rule'}});
 assert.equal(first.status,200);assert.deepEqual(first.body,{ruleId:'3',status:'draft',replayed:false});
 assert.deepEqual(f.state.rules[2],{id:'3',name:'New approved rule',status:'draft',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8});
 const replay=await request(f.app,path,{method:'POST',headers,body:{name:'New approved rule'}});assert.equal(replay.body.replayed,true);assert.equal(f.state.rules.length,3);assert.equal(f.state.audits.length,2);
 const found=await request(f.app,'/api/admin/points/rules/draft-requests/'+key,{headers:f.headers(2)});assert.equal(found.body.result.ruleId,'3');
 const invalid=await request(f.app,path,{method:'POST',headers:{...f.headers(2),'idempotency-key':'rule-draft-test-00002'},body:{name:'Unsafe',maturityDays:7}});assert.equal(invalid.status,400);
});
test('a stale expected active rule cannot replace a newer rule',async()=>{
 const f=fixture({enableRules:true});f.state.rules[0].status='retired';
 f.state.rules.push({...f.state.rules[0],id:'3',status:'active'});
 const response=await request(f.app,'/api/admin/points/rules/2/activate',{method:'POST',headers:{...f.headers(2),'idempotency-key':'rule-replace-test-0005'},body:{expectedActiveId:'1'}});
 assert.equal(response.status,409);assert.equal(response.body.code,'POINTS_RULE_CONFLICT');
 assert.deepEqual(f.state.rules.map(r=>r.status),['retired','draft','active']);assert.equal(f.state.requests.length,0);assert.equal(f.state.audits.length,0);
});
test('online payment methods are public (the cart asks for visitors); starting a payment still needs a member session',async()=>{
 const f=fixture(),methods=await request(f.app,'/api/commerce/ecpay/methods');
 assert.equal(methods.status,200);assert.deepEqual(methods.body,{enabled:false,methods:[],bankTransfer:true});
 const csrf={cookie:'csrf='+'a'.repeat(64),'x-csrf-token':'a'.repeat(64)};
 assert.equal((await request(f.app,'/api/commerce/ecpay/orders/1/start',{method:'POST',headers:csrf,body:{method:'Credit'}})).status,401);
 assert.equal((await request(f.app,'/api/commerce/ecpay/orders/1')).status,401);
});
test('儲值方案 for the treatment page are public (visitors see the offer); the balance and top-ups still need a member session',async()=>{
 const f=fixture(),plans=await request(f.app,'/api/commerce/stored-value/plans');
 assert.equal(plans.status,200);assert.deepEqual(plans.body,{items:[]});
 assert.equal((await request(f.app,'/api/commerce/stored-value')).status,401);
 const csrf={cookie:'csrf='+'a'.repeat(64),'x-csrf-token':'a'.repeat(64)};
 assert.equal((await request(f.app,'/api/commerce/stored-value/topups',{method:'POST',headers:csrf,body:{planId:'1',method:'Credit'}})).status,401);
});
