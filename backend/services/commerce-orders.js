'use strict';
const P=require('./commerce-policy'),S=require('./commerce-store'),N=require('./commerce-notifications'),Points=require('./commerce-points'),V=require('./sku-validation'),M=require('./money');
const parse=v=>typeof v==='string'?JSON.parse(v):v;
async function record(c,{orderId,kind,pricing,bonus=null,now=new Date()}){
 await S.assertSchema(c);if(!['physical','service'].includes(kind)||pricing.version!==P.MONEY_MODE)P.fail('COMMERCE_POLICY_INVALID','訂單政策不正確',503);
 const goods=P.integerMoney(pricing.subtotal),shipping=Number(M.parseMoneyToCents(P.integerMoney(pricing.shippingFee))/100n);
 await c.query('INSERT INTO commerce_order_terms(order_id,policy_version,kind,pricing,goods_paid,shipping_paid,payment_due_at,created_at) VALUES(?,?,?,?,?,?,?,?)',[orderId,P.VERSION,kind,JSON.stringify(pricing),goods,shipping,P.sqlDate(P.paymentDeadline(now)),P.sqlDate(now)]);
 await c.query('UPDATE orders SET points_earn_policy=? WHERE id=? AND points_earn_policy IS NULL',[JSON.stringify({version:P.VERSION,grantEvent:'order_completed',maturityDays:8,expiryMonths:12,shipping:'excluded',oldOrders:'preserve',...(bonus?{bonus}:{})}),orderId]);
 return {paymentDueAt:P.paymentDeadline(now).toISOString(),goodsPaid:Number(goods),shippingPaid:shipping};
}
async function reportPayment(c,actor,id,body,now=new Date()){
 if(!(await require('./payment-settings').read(c)).enabled.bank_transfer)P.fail('BANK_TRANSFER_DISABLED','目前不接受銀行轉帳回報，請改用線上付款或聯絡客服',409);
 const {order,terms}=await S.locked(c,id,actor);if(order.payment_status!=='未付款'||order.order_status!=='待付款')P.fail('PAYMENT_NOT_REPORTABLE','目前不能重複回報付款',409);
 if(now>=new Date(P.fromSql(terms.payment_due_at)))P.fail('PAYMENT_DEADLINE_PASSED','付款回報已逾期，請聯絡客服核對',409);
 if(M.parseMoneyToCents(body.amount)!==BigInt(await require('./stored-value').dueOf(c,order))*100n||typeof body.payerName!=='string'||!body.payerName.trim()||body.payerName.length>50||!/^\d{5}$/.test(body.accountLast5))P.fail('PAYMENT_DETAILS_INVALID','匯款資料或金額不符');
 const [r]=await c.query("INSERT INTO payments(order_id,payer_name,account_last5,amount,status) VALUES(?,?,?,?,'待確認')",[id,body.payerName.trim(),body.accountLast5,P.integerMoney(body.amount)]);
 await c.query("UPDATE orders SET payment_status='待確認' WHERE id=?",[id]);await c.query('UPDATE commerce_order_terms SET reported_at=?,version=version+1 WHERE order_id=?',[P.sqlDate(now),id]);return {paymentId:String(r.insertId),status:'awaiting_review'};
}
async function confirmPayment(c,actor,id,body,now=new Date()){
 if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);const {order,terms}=await S.locked(c,id,actor);
 if(order.payment_status==='已付款')return {orderId:String(id),status:'paid',replayed:true};
 const received=P.utc(body.bankReceivedAt);if(received>now||received<new Date(P.fromSql(terms.created_at))||received>=new Date(P.fromSql(terms.payment_due_at)))P.fail('PAYMENT_MANUAL_REVIEW_REQUIRED','匯款逾期或時間不符，不能直接復原訂單，請人工處理',409);
 if(order.order_status!=='待付款'||!['未付款','待確認'].includes(order.payment_status))P.fail('PAYMENT_STATE_INVALID','訂單不可直接確認付款',409);
 await c.query("UPDATE payments SET status='已確認',confirmed_at=? WHERE order_id=? AND status='待確認'",[P.sqlDate(now),id]);
 await markPaid(c,order,terms,received);
 await S.audit(c,actor,id,'confirm_payment',{bankReceivedAt:received.toISOString()});
 return {orderId:String(id),status:'paid',bookingAllowed:terms.kind==='service'};
}
// What every confirmed payment does to a locked 待付款 order (bank transfer by the admin, or 綠界金流).
async function markPaid(c,order,terms,received){
 const id=order.id;
 await c.query("UPDATE orders SET payment_status='已付款',order_status='已成立',paid_at=? WHERE id=?",[P.sqlDate(received),id]);
 await c.query('UPDATE commerce_order_terms SET bank_received_at=?,version=version+1 WHERE order_id=?',[P.sqlDate(received),id]);
 if(terms.kind==='service')await c.query("UPDATE service_entitlements SET status='available' WHERE order_id=? AND status='unpaid'",[id]);
 await N.enqueue(c,{userId:order.user_id,kind:'payment_confirmed',details:{orderId:String(id)},eventKey:'order:'+id+':payment_confirmed'});
}
// 綠界金流: ECPay says the money was received (CheckMacValue verified by the caller). No deadline check: the money is in;
// an order that is no longer waiting (cancelled, or already paid another way) is left alone and reported back, so the
// payment is kept for the admin to refund in ECPay's back office or settle by hand. A bank-transfer report still waiting
// for review stays as it is (pendingBankReport) for the admin to look at.
async function confirmOnlinePayment(c,id,{paidAt,tradeNo,actor=null},now=new Date()){
 const {order,terms}=await S.locked(c,id);
 if(order.payment_status==='已付款')return {applied:false,reason:'already_paid'};
 if(order.order_status!=='待付款'||!['未付款','待確認'].includes(order.payment_status))return {applied:false,reason:'not_awaiting_payment'};
 let received=P.utc(paidAt||now);if(received>now)received=now;const created=new Date(P.fromSql(terms.created_at));if(received<created)received=created;
 await markPaid(c,order,terms,received);
 if(actor&&actor.role==='admin')await S.audit(c,actor,id,'confirm_payment_ecpay',{tradeNo:tradeNo||null,receivedAt:received.toISOString()});
 return {applied:true,pendingBankReport:order.payment_status==='待確認',kind:terms.kind};
}
// 超商取貨付款: 綠界物流 reports the parcel picked up, so the store collected the order total. The order keeps its
// status (已出貨; the admin completes it as usual); only the payment becomes 已付款 at the pickup time.
async function markCollected(c,id,at){
 const [[o]]=await c.query('SELECT * FROM orders WHERE id=? FOR UPDATE',[id]);
 if(!o||o.payment_method!=='cash_on_delivery'||o.payment_status!=='未付款'||o.order_status==='已取消')return false;
 const received=P.sqlDate(P.fromSql(at));
 await c.query("UPDATE orders SET payment_status='已付款',paid_at=? WHERE id=?",[received,id]);
 await c.query('UPDATE commerce_order_terms SET bank_received_at=?,version=version+1 WHERE order_id=?',[received,id]);
 if(o.user_id)await N.enqueue(c,{userId:o.user_id,kind:'payment_confirmed',details:{orderId:String(id)},eventKey:'order:'+id+':payment_confirmed'});
 return true;
}
async function complete(c,actor,id,now=new Date(),{service=false,noShow=false}={}){
 if(service&&actor.role!=='admin')P.fail('ADMIN_REQUIRED','療程須由管理員確認完成',403);
 const {order,terms}=await S.locked(c,id,actor);if(order.order_status==='已完成'&&terms.completed_at)return {orderId:String(id),completed:true,replayed:true};
 if(order.payment_status!=='已付款'||terms.refund_state==='full'||await Points.openRefunds(c,id))P.fail('COMPLETION_NOT_ALLOWED','未收款或退款處理中，不能完成訂單',409);
 if(service!== (terms.kind==='service')||(!service&&order.order_status!=='已出貨')||(service&&order.order_status!=='已成立'))P.fail('COMPLETION_NOT_ALLOWED','訂單狀態不允許完成',409);
 let session=null;
 if(service){const [[a]]=await c.query('SELECT a.status,a.slot_id'+S.dateColumns('a',['starts_at','ends_at'])+' FROM service_appointments a WHERE order_id=? FOR UPDATE',[id]);// 未到並扣堂 (093): may be marked once the appointment has started.
  if(!a||a.status!=='scheduled'||now<new Date(P.fromSql(noShow?a.starts_at:a.ends_at)))P.fail('SERVICE_NOT_FINISHED','療程須到預約結束時間後由後台核銷',409);
  // 包堂 (080): every session but the last is logged and the order stays open for the next booking.
  session=await require('./service-packages').completeSession(c,actor,id,a,now);
  if(!session.last){await S.audit(c,actor,id,'complete_service_session',{session:session.done,sessions:session.total});return {orderId:String(id),completed:false,sessionCompleted:session.done,sessionsTotal:session.total};}}
 await c.query("UPDATE orders SET order_status='已完成',completed_at=? WHERE id=?",[P.sqlDate(now),id]);await c.query('UPDATE commerce_order_terms SET completed_at=?,version=version+1 WHERE order_id=?',[P.sqlDate(now),id]);
 if(service){await c.query("UPDATE service_entitlements SET status='completed' WHERE order_id=?",[id]);await c.query("UPDATE service_appointments SET status='completed',version=version+1,updated_at=? WHERE order_id=?",[P.sqlDate(now),id]);}
 const result=await Points.postCompletion(c,{...order,order_status:'已完成'},{...terms,completed_at:P.sqlDate(now)},now);
 await N.enqueue(c,{userId:order.user_id,kind:'points_pending',eventKey:'order:'+id+':points_pending'});if(actor.role==='admin')await S.audit(c,actor,id,'complete_order',{});
 return {orderId:String(id),completed:true,points:result.status,...(session?{sessionCompleted:session.done,sessionsTotal:session.total}:{})};
}
function refundItemAmount(totalCents,totalQuantity,startQuantity,quantity){
 const total=BigInt(totalCents),units=BigInt(totalQuantity),start=BigInt(startQuantity),count=BigInt(quantity);
 const base=total/units,remainder=total%units,end=start+count;
 const extra=(end<remainder?end:remainder)-(start<remainder?start:remainder);
 return base*count+extra;
}
async function validatePhysicalRefundItems(c,order,refund){
 const [items]=await c.query('SELECT CAST(id AS CHAR) AS id,quantity,CAST(goods_paid_snapshot AS CHAR) AS goods_paid_snapshot FROM order_items WHERE order_id=? ORDER BY id FOR UPDATE',[order.id]);
 const [requested]=await c.query('SELECT order_item_id,quantity,CAST(goods_amount AS CHAR) AS goods_amount FROM commerce_refund_items WHERE refund_id=? AND order_id=? ORDER BY order_item_id FOR UPDATE',[refund.id,order.id]);
 const [approved]=await c.query("SELECT ri.order_item_id,ri.quantity FROM commerce_refund_items ri JOIN commerce_refunds r ON r.id=ri.refund_id WHERE r.order_id=? AND r.id<>? AND r.status='approved' FOR UPDATE",[order.id,refund.id]);
 const byId=new Map(items.map(item=>[String(item.id),item])),approvedByItem=new Map(),seen=new Set();
 for(const row of approved){
  const itemId=String(row.order_item_id),quantity=Number(row.quantity),item=byId.get(itemId);
  if(!item||!Number.isSafeInteger(quantity)||quantity<=0)P.fail('REFUND_QUANTITY_INVALID','既有退款商品數量資料不正確',409);
  const refunded=(approvedByItem.get(itemId)||0)+quantity;
  if(!Number.isSafeInteger(refunded))P.fail('REFUND_QUANTITY_INVALID','既有退款商品數量資料不正確',409);
  approvedByItem.set(itemId,refunded);
 }
 let totalCents=0n;
 for(const row of requested){
  const itemId=String(row.order_item_id),quantity=Number(row.quantity),item=byId.get(itemId);
  if(seen.has(itemId)||!item||!Number.isSafeInteger(quantity)||quantity<=0||item.goods_paid_snapshot==null)P.fail('REFUND_QUANTITY_INVALID','退款商品明細資料不正確',409);
  seen.add(itemId);
  const totalQuantity=Number(item.quantity),start=approvedByItem.get(itemId)||0;
  if(!Number.isSafeInteger(totalQuantity)||totalQuantity<=0||!Number.isSafeInteger(start+quantity)||start+quantity>totalQuantity)P.fail('REFUND_QUANTITY_INVALID','退款數量超出商品尚可退款數量',409);
  const expected=refundItemAmount(M.parseMoneyToCents(String(item.goods_paid_snapshot)),totalQuantity,start,quantity);
  const actual=M.parseMoneyToCents(String(row.goods_amount));
  if(actual!==expected)P.fail('REFUND_AMOUNT_INVALID','退款商品金額與下單快照不符',409);
  totalCents+=actual;
 }
 if(totalCents!==M.parseMoneyToCents(String(refund.goods_amount)))P.fail('REFUND_AMOUNT_INVALID','退款商品明細合計與退款申請不符',409);
}
async function requestRefund(c,actor,id,body,key,now=new Date()){
 return S.idempotent(c,actor,'refund',key,{orderId:String(id),...body},async()=>{
  const {order,terms}=await S.locked(c,id,actor);if(order.payment_status!=='已付款')P.fail('REFUND_NOT_PAID','未收款訂單請使用取消流程',409);
  if(await Points.openRefunds(c,id))P.fail('REFUND_ALREADY_PENDING','已有退款申請處理中',409);
  const account=require('./refund-accounts').parse(body.refundAccount);
  const shipping=P.whole(body.shippingAmount||0);let goodsCents=0n,refundItems=[];
  if(terms.kind==='physical'){
   const lines=body.items===undefined?[]:body.items;
   if(body.goodsAmount!==undefined||!Array.isArray(lines)||(!lines.length&&shipping===0))P.fail('REFUND_ITEMS_REQUIRED','商品退款需指定商品列與數量');
   const requested=new Map();
   for(const item of lines){
    if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['orderItemId','quantity'].includes(k)))P.fail('REFUND_ITEMS_INVALID','商品退款資料不正確');
    const itemId=String(item.orderItemId??''),quantity=item.quantity;
    if(!/^[1-9][0-9]*$/.test(itemId)||!Number.isSafeInteger(quantity)||quantity<=0||requested.has(itemId))P.fail('REFUND_ITEMS_INVALID','商品退款資料不正確');
    requested.set(itemId,quantity);
   }
   const [orderItems]=requested.size?await c.query('SELECT CAST(id AS CHAR) AS id,quantity,CAST(goods_paid_snapshot AS CHAR) AS goods_paid_snapshot FROM order_items WHERE order_id=? ORDER BY id FOR UPDATE',[order.id]):[[]];
   const [priorRows]=requested.size?await c.query("SELECT ri.order_item_id,ri.quantity FROM commerce_refund_items ri JOIN commerce_refunds r ON r.id=ri.refund_id WHERE r.order_id=? AND r.status='approved' FOR UPDATE",[order.id]):[[]];
   const refundedByItem=new Map();
   for(const row of priorRows)refundedByItem.set(String(row.order_item_id),(refundedByItem.get(String(row.order_item_id))||0)+Number(row.quantity));
   const itemById=new Map(orderItems.map(item=>[String(item.id),item]));
   for(const [itemId,quantity] of requested){
    const item=itemById.get(itemId);if(!item)P.fail('REFUND_ITEM_INVALID','商品不屬於此訂單');
    if(item.goods_paid_snapshot==null)P.fail('REFUND_ITEM_SNAPSHOT_MISSING','訂單商品缺少退款金額快照',409);
    const totalQuantity=Number(item.quantity),start=refundedByItem.get(itemId)||0;
    if(!Number.isSafeInteger(totalQuantity)||totalQuantity<=0||start+quantity>totalQuantity)P.fail('REFUND_QUANTITY_INVALID','退款數量超出尚可退款數量');
    const lineCents=M.parseMoneyToCents(String(item.goods_paid_snapshot));
    const amount=refundItemAmount(lineCents,totalQuantity,start,quantity);
    goodsCents+=amount;refundItems.push({orderItemId:itemId,quantity,goodsAmount:M.formatCents(amount)});
   }
   const paidCents=M.parseMoneyToCents(String(terms.goods_paid)),alreadyRefunded=M.parseMoneyToCents(String(terms.refunded_goods));
   if(alreadyRefunded+goodsCents>paidCents)P.fail('REFUND_AMOUNT_INVALID','退款超出尚可退款金額');
  }else{
   if(body.items!==undefined)P.fail('REFUND_ITEMS_INVALID','非商品訂單不可指定商品列');
   const goods=P.whole(body.goodsAmount);goodsCents=BigInt(goods)*100n;
   if(goods>Number(terms.goods_paid)-Number(terms.refunded_goods))P.fail('REFUND_AMOUNT_INVALID','退款超出尚可退款金額');
   // 包堂 (080): the refund is the sessions not used yet at the plan's average price, nothing else.
   const plan=terms.kind==='service'?(await require('./service-packages').sessionsFor(c,[String(id)],{lock:true})).get(String(id)):null;
   // 包堂加贈 (087): only the paid sessions are refunded (they are used first); free sessions are not.
   if(plan&&plan.total>1){const {cents:left,paidLeft}=require('./service-packages').refundValue(terms.goods_paid,terms.refunded_goods,plan);
    if(paidLeft<=0||left===0n)P.fail('REFUND_NOT_ALLOWED',plan.bonus?'這筆包堂的付費堂數已全部使用（加贈堂數不退費），無法退款':'這筆包堂的堂數已全部使用，無法退款',409);
    if(goodsCents!==left)P.fail('REFUND_AMOUNT_INVALID',`包堂退款為未使用的 ${paidLeft} 堂，共 NT$ ${M.formatCents(left).replace(/\.00$/,'')}`);}
  }
  if(goodsCents+BigInt(shipping)*100n===0n||shipping>Number(terms.shipping_paid)-Number(terms.refunded_shipping))P.fail('REFUND_AMOUNT_INVALID','退款超出尚可退款金額');
  const goods=terms.kind==='physical'?M.formatCents(goodsCents):Number(goodsCents/100n),reason=V.text(body.reason,255);
  const [r]=await c.query('INSERT INTO commerce_refunds(order_id,user_id,request_key,goods_amount,shipping_amount,reason,created_at) VALUES(?,?,?,?,?,?,?)',[id,order.user_id,P.key(key),goods,shipping,reason,P.sqlDate(now)]);
  const refundId=await require('./sku-repository').lastId(c);
  for(const item of refundItems)await c.query('INSERT INTO commerce_refund_items(refund_id,order_id,order_item_id,quantity,goods_amount) VALUES(?,?,?,?,?)',[refundId,order.id,item.orderItemId,item.quantity,item.goodsAmount]);
  await require('./refund-accounts').save(c,refundId,account,now);
  await c.query("UPDATE commerce_order_terms SET refund_state='requested',version=version+1 WHERE order_id=?",[id]);
  await N.enqueue(c,{userId:order.user_id,kind:'refund_requested',details:{orderId:String(id)},eventKey:'refund:'+refundId+':requested'});return {refundId,status:'requested'};
 });
}
async function decideRefund(c,actor,id,body,now=new Date()){
 if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);
 const [[hint]]=await c.query('SELECT order_id FROM commerce_refunds WHERE id=?',[id]);if(!hint)P.fail('REFUND_NOT_FOUND','找不到退款',404);
 const {order,terms}=await S.locked(c,hint.order_id,actor);const [[r]]=await c.query('SELECT r.*,CAST(r.id AS CHAR) AS id FROM commerce_refunds r WHERE id=? FOR UPDATE',[id]);
 if(!r||String(r.order_id)!==String(order.id))P.fail('REFUND_NOT_FOUND','找不到退款',404);
 const status=body.approved===true?'approved':body.approved===false?'rejected':null;if(!status)P.fail('REFUND_DECISION_INVALID','請選擇審核結果');
 if(r.status!=='requested'){if(r.status!==status)P.fail('REFUND_DECISION_CONFLICT','已完成的退款審核不可覆寫',409);return {refundId:String(id),status:r.status,replayed:true};}
 let reference=null,result={recovered:0,debt:0},finishPlan=false;
 if(status==='approved'){
  if(terms.kind==='physical')await validatePhysicalRefundItems(c,order,r);
  reference=V.text(body.refundReference,100);const goodsCents=M.parseMoneyToCents(String(terms.refunded_goods))+M.parseMoneyToCents(String(r.goods_amount)),paidCents=M.parseMoneyToCents(String(terms.goods_paid)),goods=terms.kind==='physical'?M.formatCents(goodsCents):Number(goodsCents/100n),shipping=Number(terms.refunded_shipping)+Number(r.shipping_amount);
  if(goodsCents>paidCents||shipping>terms.shipping_paid)P.fail('REFUND_AMOUNT_INVALID','累計退款超額',409);
  const state=goodsCents===paidCents?'full':'partial';
  await c.query('UPDATE commerce_order_terms SET refunded_goods=?,refunded_shipping=?,refund_state=?,version=version+1 WHERE order_id=?',[goods,shipping,state,order.id]);
  // 儲值金 (091): the balance gets back its share of a refund of an order it paid for (the rest is refunded as usual).
  if(terms.kind==='service')result.storedValue=await require('./stored-value').applyRefund(c,{order,terms,refundId:id,amount:r.goods_amount,actor,now});
  result={...result,...(await Points.recover(c,{order,terms:{...terms,refunded_goods:goods,refunded_shipping:shipping,refund_state:state},refundId:id,actor,now}))};
  // 會員等級 (084): if the tier rested on this order and no longer reaches it, the member goes back down.
  await require('./member-tiers').afterRefund(c,order.user_id,order.id,now);
  // 包堂 (080) with sessions used: the refund of the unused sessions ends the plan; the order is then completed for what was used.
  const plan=terms.kind==='service'?(await require('./service-packages').sessionsFor(c,[String(order.id)],{lock:true})).get(String(order.id)):null;
  finishPlan=state==='partial'&&!!plan&&plan.total>1&&plan.used>0;
  if(finishPlan){
   await c.query("UPDATE service_entitlements SET status='refunded' WHERE order_id=?",[order.id]);
   await c.query("UPDATE service_appointments SET status='cancelled',version=version+1,updated_at=? WHERE order_id=? AND status='scheduled'",[P.sqlDate(now),order.id]);
  }
  if(state==='full'&&terms.kind==='service'){
   await c.query("UPDATE service_entitlements SET status='refunded' WHERE order_id=?",[order.id]);
   await c.query("UPDATE service_appointments SET status='cancelled',version=version+1,updated_at=? WHERE order_id=? AND status='scheduled'",[P.sqlDate(now),order.id]);
  }
 }else {const refundedCents=M.parseMoneyToCents(String(terms.refunded_goods)),paidCents=M.parseMoneyToCents(String(terms.goods_paid));await c.query('UPDATE commerce_order_terms SET refund_state=?,version=version+1 WHERE order_id=?',[refundedCents===0n?'none':refundedCents===paidCents?'full':'partial',order.id]);}
 await c.query('UPDATE commerce_refunds SET status=?,refund_reference=?,decided_by=?,decided_at=? WHERE id=?',[status,reference,actor.id,P.sqlDate(now),id]);
 if(finishPlan){
  const done=await S.locked(c,order.id,actor);
  await c.query("UPDATE orders SET order_status='已完成',completed_at=? WHERE id=?",[P.sqlDate(now),order.id]);await c.query('UPDATE commerce_order_terms SET completed_at=?,version=version+1 WHERE order_id=?',[P.sqlDate(now),order.id]);
  const points=await Points.postCompletion(c,{...done.order,order_status:'已完成'},{...done.terms,completed_at:P.sqlDate(now)},now);
  if(points.status!=='no_points'&&points.status!=='guest_no_points')await N.enqueue(c,{userId:order.user_id,kind:'points_pending',eventKey:'order:'+order.id+':points_pending'});
  result={...result,planFinished:true,points:points.status};
 }
 await S.audit(c,actor,order.id,'refund_'+status,{refundId:String(id),reference,...result});await N.enqueue(c,{userId:order.user_id,kind:status==='approved'?'refund_approved':'refund_rejected',details:{orderId:String(order.id)},eventKey:'refund:'+id+':'+status});
 return {refundId:String(id),status,...result};
}
/**
 * Member cancels an unpaid order. A 合併付款 group is cancelled as a whole (its cash orders here, locked ascending; its
 * redemptions are returned as mallCancels for the client to cancel through the points mall). Refused while an online
 * payment can still arrive (ATM / 超商代碼 number open, or a payment started in the last 30 minutes).
 */
async function cancel(c,actor,id,body,key,now=new Date()){
 id=String(id);
 const group=(await require('./payment-groups').forOrders(c,[id])).get(id)||null;
 const cash=group?group.parts.filter(p=>p.kind==='cash').map(p=>p.orderId):[id];
 if(!cash.includes(id))P.fail('ORDER_NOT_FOUND','找不到訂單',404);
 for(const x of cash)await S.locked(c,x,actor);
 const {order}=await S.locked(c,id,actor);
 if(order.order_status==='待付款'&&order.payment_status==='未付款')await require('./ecpay-payments').assertNoOpenPayment(c,id,now);
 if(!group)return cancelOne(c,actor,id,body,key,now);
 // One request key per order of the group, derived from the member's key (a retry replays every one of them).
 const results=[];
 for(const x of cash)results.push(await cancelOne(c,actor,x,body,x===id?key:String(key).slice(0,80)+'-g'+x,now));
 return {...results[cash.indexOf(id)],groupId:group.groupId,cancelledOrderIds:cash,mallCancels:group.parts.filter(p=>p.kind==='points_shipping').map(p=>p.orderId),mallOrderIds:group.parts.filter(p=>p.kind==='points_shipping').map(p=>p.orderId)};
}
async function cancelOne(c,actor,id,body,key,now){
 const {order,terms}=await S.locked(c,id,actor);
 if(terms.kind==='physical')return require('./sku-orders').cancel(c,String(order.user_id),String(id),{reason:body.reason},{key,notificationEnv:{COMMERCE_RELEASE_ENABLED:'true',IN_APP_NOTIFICATIONS_ENABLED:'true'}});
 return S.idempotent(c,actor,'cancel-service',key,{orderId:String(id),reason:body.reason},async()=>{
  if(order.order_status==='已取消')return {orderId:String(id),cancelled:true};
  if(order.payment_status!=='未付款'||order.order_status!=='待付款')P.fail('CANCEL_NOT_ALLOWED','收款或核帳中請先由客服處理退款',409);
  const reason=V.text(body.reason,200);await c.query("UPDATE orders SET order_status='已取消',cancel_reason=?,cancelled_at=? WHERE id=?",[reason,P.sqlDate(now),id]);await c.query("UPDATE service_entitlements SET status='cancelled' WHERE order_id=?",[id]);await require('./coupons').release(c,id);await require('./stored-value').returnForCancelled(c,id,now);await N.enqueue(c,{userId:order.user_id,kind:'order_cancelled',details:{orderId:String(id)},eventKey:'order:'+id+':cancelled'});return {orderId:String(id),cancelled:true};
 });
}
async function rejectReport(c,actor,id,reason,now=new Date()){
 if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);const {order}=await S.locked(c,id,actor);reason=V.text(reason,255);
 if(order.payment_status!=='待確認'||order.order_status!=='待付款')P.fail('PAYMENT_STATE_INVALID','沒有待核對的付款回報',409);
 await c.query("UPDATE payments SET status='已拒絕' WHERE order_id=? AND status='待確認'",[id]);await c.query("UPDATE orders SET payment_status='未付款' WHERE id=?",[id]);await c.query('UPDATE commerce_order_terms SET reported_at=NULL,version=version+1 WHERE order_id=?',[id]);await S.audit(c,actor,id,'reject_payment_report',{reason});await N.enqueue(c,{userId:order.user_id,kind:'payment_report_rejected',details:{orderId:String(id)},eventKey:'order:'+id+':report-rejected:'+now.getTime()});return {orderId:String(id),status:'report_rejected'};
}
async function assertPhysicalFulfillment(c,id){
 const [[terms]]=await c.query('SELECT kind,refund_state FROM commerce_order_terms WHERE order_id=? FOR UPDATE',[id]);
 if(!terms)return; // Preserve legacy shipping history; never fabricate release terms.
 if(terms.kind!=='physical')P.fail('SERVICE_HAS_NO_SHIPMENT','療程應使用預約核銷，不可建立實體出貨',409);
 if(['full','requested','processing'].includes(terms.refund_state)||await Points.openRefunds(c,id))P.fail('REFUND_FULFILLMENT_HELD','退款中或已全額退款，不可出貨',409);
}
module.exports={record,markPaid,reportPayment,confirmPayment,confirmOnlinePayment,markCollected,complete,requestRefund,decideRefund,cancel,rejectReport,assertPhysicalFulfillment};
