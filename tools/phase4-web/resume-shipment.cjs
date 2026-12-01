'use strict';
// One retained, paid synthetic order; no SQL, cleanup or notification sender.
const crypto=require('node:crypto'),{isDeepStrictEqual:eq}=require('node:util');
const P=require('../../backend/services/commerce-policy');
const need=ok=>{if(!ok)throw Object.assign(Error('Shipment continuation scope mismatch; stop'),{code:'RESUME_SHIPMENT_SCOPE',status:503});};
const one=(rows,p)=>{const found=rows.filter(p);need(found.length===1);return found[0];};
const strip=(o,fields)=>Object.fromEntries(Object.entries(o).filter(([k])=>!fields.includes(k)));
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const limits=Object.freeze({orders:0,shipments:1,commerce_notifications:2,member_notifications:2});
function prepare(original,{tag,orderId}){
 need(tag==='WEB-e1c4f90f5b494e8a'&&orderId==='4');
 const member=one(original.users,u=>u.email===tag.toLowerCase()+'-member@example.invalid'&&u.role==='member'&&u.status==='active'&&!Number(u.is_deleted));
 const admin=one(original.users,u=>u.email===tag.toLowerCase()+'-admin@example.invalid'&&u.role==='admin'&&u.status==='active'&&!Number(u.is_deleted));
 const order=one(original.orders,o=>String(o.id)===orderId);
 need(String(order.user_id)===String(member.id)&&order.order_status==='已成立'&&order.payment_status==='已付款'&&order.payment_method==='bank_transfer'&&P.integerMoney(order.total_amount)==='118.00'&&order.paid_at&&!order.shipped_at);
 const terms=one(original.commerce_order_terms,t=>String(t.order_id)===orderId);
 need(terms.kind==='physical'&&terms.policy_version===P.VERSION&&Number(terms.goods_paid)===38&&Number(terms.shipping_paid)===80&&terms.refund_state==='none'&&!Number(terms.refunded_goods)&&!Number(terms.refunded_shipping)&&terms.bank_received_at&&!terms.completed_at);
 const payment=one(original.payments,p=>String(p.order_id)===orderId);need(payment.status==='已確認'&&payment.confirmed_at&&P.integerMoney(payment.amount)==='118.00');
 const item=one(original.order_items,i=>String(i.order_id)===orderId);need(Number(item.quantity)===2&&P.integerMoney(item.price)==='19.00');
 const product=one(original.products,p=>String(p.id)===String(item.product_id));need(product.name===tag+'-beauty'&&Number(product.stock)===8);
 need(!original.shipments.some(s=>String(s.order_id)===orderId));
 const delivery={carrier_name:'LOCAL 測試宅配',carrier_code:'',tracking_number:tag+'-ORDER-4',tracking_url:''};
 let firstShipped=null;
 function verify(current,verifySnapshot){
  const o=one(current.orders,x=>String(x.id)===orderId);
  need(eq(strip(o,['order_status','shipped_at']),strip(order,['order_status','shipped_at'])));
  const added=table=>current[table].filter(row=>!original[table].some(old=>eq(old,row)));
  const rows=added('shipments');need(rows.length<=1);
  const shipped=o.order_status==='已出貨';need(shipped||o.order_status==='已成立');
  if(!rows.length)need(!shipped&&!o.shipped_at);
  const events=[];
  if(rows.length){
   const s=rows[0];need(String(s.order_id)===orderId&&s.source==='manual'&&s.status_updated_at&&!s.delivered_at);
   for(const [k,v] of Object.entries(delivery))need(s[k]===v);
   need(s.logistics_status===(shipped?'運送中':'待交寄'));
   if(shipped){need(s.shipped_at&&o.shipped_at&&P.fromSql(s.shipped_at)===P.fromSql(o.shipped_at));if(firstShipped)need(P.fromSql(o.shipped_at)===firstShipped);}
   else need(!s.shipped_at&&!o.shipped_at);
   const digest=hash(JSON.stringify([...Object.values(delivery),'待交寄']));
   events.push(['shipment_updated','order:'+orderId+':delivery:'+digest]);
   if(shipped)events.push(['shipment_dispatched','shipment:'+s.id+':dispatched']);
  }
  const before={...original,orders:original.orders.filter(x=>String(x.id)!==orderId)};
  const after={...current,orders:current.orders.filter(x=>String(x.id)!==orderId)};
  verifySnapshot(before,after,limits);
  for(const table of ['commerce_notifications','member_notifications'])need(added(table).length===events.length);
  for(const [kind,event] of events){
   const out=one(added('commerce_notifications'),x=>x.kind===kind&&x.event_key===hash(event));
   const payload=typeof out.payload==='string'?JSON.parse(out.payload):out.payload;
   need(String(out.user_id)===String(member.id)&&out.status==='pending'&&String(payload.orderId)===orderId);
   const notice=one(added('member_notifications'),x=>x.kind===kind&&x.event_key===hash(JSON.stringify([String(member.id),kind,event])));
   need(String(notice.user_id)===String(member.id)&&notice.category==='shipment'&&String(notice.reference_id)===orderId);
  }
  if(shipped)firstShipped??=P.fromSql(o.shipped_at);
 }
 return {limits,verify,info:Object.freeze({tag,orderId,adminEmail:admin.email,memberEmail:member.email,operation:'SHIPMENT_ONLY',newFixtures:false,delivery,notificationDelivery:'NOT_TESTED_WORKER_DISABLED'})};
}
function gate(orderId){return(req,res,next)=>{
 const path=(req.originalUrl||req.url).split('?')[0];
 if(['GET','HEAD','OPTIONS'].includes(req.method)||req.method==='POST'&&['/api/login','/api/logout','/api/admin/orders/'+orderId+'/dispatch'].includes(path)||req.method==='PUT'&&path==='/api/admin/orders/'+orderId+'/shipment')return next();
 res.status(403).json({code:'RESUME_SHIPMENT_ONLY',message:'本輪僅允許指定訂單出貨；其他寫入未開放。'});
};}
module.exports={prepare,gate};
