'use strict';
// Narrow continuation of one existing WEB order. No SQL, fixtures or cleanup here.
const crypto=require('node:crypto'),{isDeepStrictEqual:eq}=require('node:util');
const P=require('../../backend/services/commerce-policy'),V=require('../../backend/services/sku-validation');
const need=(ok)=>{if(!ok)throw Object.assign(Error('Receipt continuation scope mismatch; stop'),{code:'RESUME_PAYMENT_SCOPE',status:503});};
const key=row=>JSON.stringify(row),same=(a,b)=>key(a)===key(b);
const strip=(row,fields)=>Object.fromEntries(Object.entries(row).filter(([k])=>!fields.includes(k)));
const one=(rows,predicate)=>{const found=rows.filter(predicate);need(found.length===1);return found[0];};
const limits=Object.freeze({orders:0,payments:0,commerce_order_terms:0,order_requests:1,commerce_admin_audit:1,commerce_notifications:1,member_notifications:1});
function prepare(original,{tag,orderId}){
 need(tag==='WEB-e1c4f90f5b494e8a'&&orderId==='4');
 const admin=one(original.users,u=>u.email===tag.toLowerCase()+'-admin@example.invalid'&&u.role==='admin'&&u.status==='active'&&!Number(u.is_deleted));
 const member=one(original.users,u=>u.email===tag.toLowerCase()+'-member@example.invalid'&&u.role==='member'&&u.status==='active'&&!Number(u.is_deleted));
 const order=one(original.orders,o=>String(o.id)===orderId);
 need(String(order.user_id)===String(member.id)&&order.order_status==='待付款'&&order.payment_status==='待確認'&&order.payment_method==='bank_transfer'&&P.integerMoney(order.total_amount)==='118.00'&&!order.paid_at);
 const terms=one(original.commerce_order_terms,t=>String(t.order_id)===orderId);
 need(terms.kind==='physical'&&terms.policy_version===P.VERSION&&Number(terms.goods_paid)===38&&Number(terms.shipping_paid)===80&&terms.refund_state==='none'&&!Number(terms.refunded_goods)&&!Number(terms.refunded_shipping)&&terms.reported_at&&!terms.bank_received_at&&!terms.completed_at);
 const payment=one(original.payments,p=>String(p.order_id)===orderId);need(payment.status==='待確認'&&!payment.confirmed_at&&P.integerMoney(payment.amount)==='118.00');
 const item=one(original.order_items,i=>String(i.order_id)===orderId);need(Number(item.quantity)===2&&P.integerMoney(item.price)==='19.00');
 const product=one(original.products,p=>String(p.id)===String(item.product_id));need(product.name===tag+'-beauty'&&Number(product.stock)===8);
 const info=Object.freeze({tag,orderId,adminEmail:admin.email,memberEmail:member.email,operation:'CONFIRM_PAYMENT_ONLY',newFixtures:false});
 function verify(current,verifySnapshot){
  const o=one(current.orders,x=>String(x.id)===orderId),t=one(current.commerce_order_terms,x=>String(x.order_id)===orderId),p=one(current.payments,x=>String(x.id)===String(payment.id));
  need(eq(strip(o,['order_status','payment_status','paid_at']),strip(order,['order_status','payment_status','paid_at'])));
  need(eq(strip(t,['bank_received_at','version']),strip(terms,['bank_received_at','version'])));
  need(eq(strip(p,['status','confirmed_at']),strip(payment,['status','confirmed_at'])));
  const paid=o.payment_status==='已付款';
  if(paid){need(o.order_status==='已成立'&&p.status==='已確認'&&p.confirmed_at&&o.paid_at&&t.bank_received_at&&BigInt(t.version)===BigInt(terms.version)+1n);need(P.fromSql(o.paid_at)===P.fromSql(t.bank_received_at));}
  else need(eq(o,order)&&eq(t,terms)&&eq(p,payment));
  const a={...original,orders:original.orders.filter(x=>String(x.id)!==orderId),payments:original.payments.filter(x=>String(x.id)!==String(payment.id)),commerce_order_terms:original.commerce_order_terms.filter(x=>String(x.order_id)!==orderId)};
  const b={...current,orders:current.orders.filter(x=>String(x.id)!==orderId),payments:current.payments.filter(x=>String(x.id)!==String(payment.id)),commerce_order_terms:current.commerce_order_terms.filter(x=>String(x.order_id)!==orderId)};
  verifySnapshot(a,b,limits); // Protect every other original row, including all inventory and S4.
  const added=table=>current[table].filter(row=>!original[table].some(old=>same(old,row)));
  for(const table of ['order_requests','commerce_admin_audit','commerce_notifications','member_notifications'])need(added(table).length===(paid?1:0));
  if(!paid)return;
  const event='order:'+orderId+':payment_confirmed',audit=added('commerce_admin_audit')[0],outbox=added('commerce_notifications')[0],notice=added('member_notifications')[0],request=added('order_requests')[0];
  need(String(audit.actor_id)===String(admin.id)&&String(audit.order_id)===orderId&&audit.action==='confirm_payment');
  need(String(outbox.user_id)===String(member.id)&&outbox.kind==='payment_confirmed'&&outbox.event_key===event&&outbox.status==='pending');
  need(String(notice.user_id)===String(member.id)&&notice.kind==='payment_confirmed'&&notice.category==='payment'&&String(notice.reference_id)===orderId&&notice.event_key===crypto.createHash('sha256').update(P.VERSION+':'+event).digest('hex'));
  const result=typeof request.result_json==='string'?JSON.parse(request.result_json):request.result_json;
  need(request.scope==='commerce:confirm-payment:'+admin.id&&result&&String(result.orderId)===orderId&&result.status==='paid'&&request.payload_hash===V.digest({id:orderId,bankReceivedAt:P.fromSql(t.bank_received_at)}));
 }
 return {info,limits,verify};
}
function gate(orderId){return(req,res,next)=>{
 if(['GET','HEAD','OPTIONS'].includes(req.method))return next();const path=(req.originalUrl||req.url).split('?')[0];
 if(req.method==='POST'&&['/api/login','/api/logout','/api/commerce/admin/orders/'+orderId+'/confirm-payment'].includes(path))return next();
 res.status(403).json({code:'RESUME_PAYMENT_ONLY',message:'本輪只允許登入及指定訂單人工確認收款，不新增資料或執行其他交易。'});
};}
module.exports={prepare,gate};
