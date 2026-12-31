'use strict';
const P=require('./commerce-policy'),S=require('./commerce-store'),Points=require('./commerce-points'),V=require('./sku-validation');
function createWorker({pool,sender,verifyTarget,env={},now=()=>new Date(),userIds=null,notificationIds=null}){
 if(typeof verifyTarget!=='function')throw Error('Explicit worker identity verifier required');
 const scope=userIds===null?null:Object.freeze([...userIds]);
 if(scope&&(!scope.length||scope.length>3||scope.some(id=>typeof id!=='string'||! /^[1-9]\d{0,19}$/.test(id))))throw Error('Explicit bounded worker member scope required');
 const notices=notificationIds===null?null:Object.freeze([...notificationIds]);
 if(notices&&(!scope||notices.length!==1||notices.some(id=>typeof id!=='string'||! /^[1-9]\d{0,19}$/.test(id))))throw Error('Explicit single notification scope required');
 const owned=id=>!scope||scope.includes(String(id));
 async function scoped(c,sql,args,field){
  if(!scope)return c.query(sql,args);
  const notificationScope=notices&&['user_id','n.user_id'].includes(field);
  const predicate=' AND '+field+' IN ('+scope.map(()=>'?').join(',')+')'+(notificationScope?' AND '+(field.startsWith('n.')?'n.id':'id')+' IN (?)':'');
  return c.query(sql.includes(' ORDER BY ')?sql.replace(' ORDER BY ',predicate+' ORDER BY '):sql+predicate,[...args,...scope,...(notificationScope?notices:[])]);
 }
 let halted=false,lastCoupons=-Infinity,lastEcpay=-Infinity,lastRestock=-Infinity,lastCart=-Infinity,lastPriceDrops=-Infinity;
 const verifiedPool={async getConnection(){const c=await pool.getConnection();try{await verifyTarget(c);return c;}catch(e){c.destroy();throw e;}}};
 const transaction=async work=>{try{return await S.transaction(verifiedPool,async c=>{const value=await work(c);require('./commerce-local-audit-review').assertActive(c);return value;});}catch(e){if(e.outcome==='unknown')halted=true;throw e;}};
 const REMIND_BEFORE_MS=6*3600000; // 匯款期限提醒: this long before the deadline
 async function maintenance(){
  if(halted)return {status:'halted',retryAllowed:false};if(!P.enabled(env))return {status:'disabled'};const at=now(),result={expiredOrders:[],activated:[],expiredLots:[],reminders:0};
  const due=await transaction(async c=>(await scoped(c,"SELECT t.order_id FROM commerce_order_terms t JOIN orders o ON o.id=t.order_id WHERE t.payment_due_at<=? AND t.reported_at IS NULL AND o.payment_status='未付款' AND o.order_status='待付款' ORDER BY t.order_id LIMIT 50",[P.sqlDate(at)],'o.user_id'))[0]);
  for(const row of due){const value=await transaction(async c=>{
   const {order,terms}=await S.locked(c,row.order_id);if(!owned(order.user_id))throw Error('Worker scope mismatch');if(order.payment_status!=='未付款'||order.order_status!=='待付款'||terms.reported_at||new Date(P.fromSql(terms.payment_due_at))>at)return {skipped:true};
   if(terms.kind==='physical')await require('./sku-orders').cancel(c,String(order.user_id),String(order.id),{reason:'當日匯款期限已過，未回報付款'},{key:'commerce-expiry-order-'+order.id,systemExpiry:true,expiryAt:at,notificationEnv:{COMMERCE_RELEASE_ENABLED:'true',IN_APP_NOTIFICATIONS_ENABLED:'true'}});
   else{await c.query("UPDATE orders SET order_status='已取消',cancel_reason='付款逾期',cancelled_at=? WHERE id=?",[P.sqlDate(at),order.id]);await c.query("UPDATE service_entitlements SET status='cancelled' WHERE order_id=?",[order.id]);await require('./coupons').release(c,order.id);await require('./stored-value').returnForCancelled(c,order.id,at);await require('./commerce-notifications').enqueue(c,{userId:order.user_id,kind:'order_cancelled',eventKey:'order:'+order.id+':cancelled'});}
   return {orderId:String(order.id)};
  });result.expiredOrders.push(value);}
  // 匯款期限提醒: once, when a bank-transfer order's deadline is within REMIND_BEFORE (6 h) and it was placed at least
  // 8 h before its deadline (no reminder right after ordering); not yet reported. A 合併付款 group is reminded once, on
  // its first order.
  const remind=await transaction(async c=>(await scoped(c,"SELECT CAST(t.order_id AS CHAR) AS orderId,o.user_id AS userId"+S.dateColumns('t',['payment_due_at'])+" FROM commerce_order_terms t JOIN orders o ON o.id=t.order_id JOIN users u ON u.id=o.user_id WHERE o.payment_method='bank_transfer' AND o.payment_status='未付款' AND o.order_status='待付款' AND t.reported_at IS NULL AND t.payment_due_at>? AND t.payment_due_at<=? AND t.created_at<=t.payment_due_at-INTERVAL 8 HOUR AND u.role<>'guest' AND NOT EXISTS(SELECT 1 FROM order_payment_groups g JOIN order_payment_groups f ON f.group_id=g.group_id AND f.order_id<g.order_id WHERE g.order_id=t.order_id) AND NOT EXISTS(SELECT 1 FROM commerce_notifications n WHERE n.event_key=CONCAT('order:',t.order_id,':payment-due')) ORDER BY t.order_id LIMIT 50",[P.sqlDate(at),P.sqlDate(new Date(at.getTime()+REMIND_BEFORE_MS))],'o.user_id'))[0]);
  for(const r of remind){if(!owned(r.userId))throw Error('Worker scope mismatch');await transaction(c=>require('./commerce-notifications').enqueue(c,{userId:r.userId,kind:'payment_due_soon',eventKey:'order:'+r.orderId+':payment-due',details:{orderId:r.orderId,dueAt:new Date(P.fromSql(r.payment_due_at)).toISOString()}}));result.paymentReminders=(result.paymentReminders||0)+1;}
  // 到貨通知 (072): requests whose SKU is back in stock, at most every 5 minutes (not in a scoped run).
  if(!scope&&at.getTime()-lastRestock>=300000){lastRestock=at.getTime();const sent=await transaction(c=>require('./restock').notifyBack(c,{now:at}));if(sent)result.restockNotices=sent;}
  // 購物車遺留提醒 (074): carts unchanged for a day, at most every 10 minutes (not in a scoped run).
  if(!scope&&at.getTime()-lastCart>=600000){lastCart=at.getTime();const sent=await transaction(c=>require('./cart-reminders').run(c,{now:at}));if(sent)result.cartReminders=sent;}
  // 收藏降價通知 (077): favourites whose lowest member price fell, at most every 30 minutes (not in a scoped run).
  if(!scope&&at.getTime()-lastPriceDrops>=1800000){lastPriceDrops=at.getTime();const told=await transaction(c=>require('./favorite-price-drops').run(c,{now:at})).catch(e=>{result.priceDropError=e.code||'UNKNOWN';return 0;});if(told)result.priceDrops=told;}
  // 優惠券 (063): 生日券 in the birthday month and 首購券 to members with no order (all members; not in a scoped run),
  // at most every 10 minutes (a member opening 我的優惠券 gets a due coupon at once), and the 3-day 到期提醒.
  if(!scope&&at.getTime()-lastCoupons>=600000){lastCoupons=at.getTime();const Coupons=require('./coupons');const [given,reminded]=await transaction(async c=>[await Coupons.issueAutomatic(c,{now:at}),await Coupons.remindExpiring(c,{now:at})]);if(given)result.couponsGiven=given;if(reminded)result.couponReminders=reminded;
   // 推薦好友 (075): the referrer's coupon once the new member's first order is completed.
   const referrals=await transaction(c=>require('./referrals').rewardDue(c,{now:at}));if(referrals)result.referralRewards=referrals;
   // 會員等級 (084): tiers whose 12 months are up are renewed or lowered, missed upgrades are made, and members are told 30 days before.
   const tiers=await transaction(c=>require('./member-tiers').review(c,{now:at})).catch(e=>{result.tierError=e.code||'UNKNOWN';return null;});if(tiers&&(tiers.reviewed||tiers.upgraded||tiers.reminded))result.tiers=tiers;
   // 顯示用會員號 (085): members registered by a site older than 085 get their number.
   const numbered=await transaction(c=>require('./member-numbers').assignMissing(c,{now:at})).catch(e=>{result.memberNoError=e.code||'UNKNOWN';return 0;});if(numbered)result.memberNumbers=numbered;
   // 療程後續關懷 (088): 包堂剩餘堂數提醒, 療程回訪提醒 and 體驗問卷 invitations.
   const followups=await transaction(c=>require('./service-followups').run(c,{now:at})).catch(e=>{result.followupError=e.code||'UNKNOWN';return null;});if(followups&&(followups.packageReminders||followups.revisitReminders))result.followups=followups;
   // 評論邀請: once per order with physical goods, 3 days after it is completed.
   const invited=await transaction(c=>require('./review-invites').run(c,{now:at})).catch(e=>{result.reviewInviteError=e.code||'UNKNOWN';return 0;});if(invited)result.reviewInvites=invited;
   // 問卷 (088): invitations for the surveys sent automatically (after a treatment session / a completed order).
   const surveys=await transaction(c=>require('./surveys').run(c,{now:at})).catch(e=>{result.surveyError=e.code||'UNKNOWN';return null;});if(surveys&&surveys.surveyInvites)result.surveys=surveys;
   // 登入紀錄 (075): kept 90 days.
   const purged=await transaction(c=>require('./login-events').purge(c)).catch(e=>{result.loginEventsError=e.code||'UNKNOWN';return 0;});if(purged)result.loginEventsPurged=purged;
   // 線上客服 (076): threads with no message for a year.
   const chats=await transaction(c=>require('./customer-chat').purge(c)).catch(e=>{result.chatPurgeError=e.code||'UNKNOWN';return 0;});if(chats)result.chatsPurged=chats;}
  // 綠界金流 (066): ask ECPay about payments whose result may have been missed, at most every 5 minutes (not in a scoped run).
  if(!scope&&at.getTime()-lastEcpay>=300000){const Ecpay=require('./ecpay-payments'),cfg=Ecpay.config(env);if(cfg.enabled){lastEcpay=at.getTime();try{const swept=await Ecpay.sweep(verifiedPool,cfg,{now:()=>at});if(swept.checked)result.ecpay=swept;}catch(e){result.ecpayError=e.code||'UNKNOWN';}
   // 儲值金 (091): online top-ups whose result may have been missed.
   try{const topups=await require('./stored-value').sweep(verifiedPool,cfg,{now:()=>at});if(topups.checked)result.storedValueTopups=topups;}catch(e){result.storedValueError=e.code||'UNKNOWN';}}}
  if(env.POINTS_ENABLED!=='true')return {status:'processed',...result};
  const lots=await transaction(async c=>(await scoped(c,"SELECT CAST(l.id AS CHAR) AS lotId,l.user_id AS userId FROM points_lots l JOIN commerce_order_terms t ON t.order_id=CAST(l.source_ref AS UNSIGNED) WHERE l.source_type='order_earn' AND l.effective_at IS NULL AND l.voided_at IS NULL AND l.matures_at<=? AND t.refund_state<>'full' AND NOT EXISTS(SELECT 1 FROM commerce_refunds r WHERE r.order_id=t.order_id AND r.status='requested') ORDER BY l.id LIMIT 50",[P.sqlDate(at)],'l.user_id'))[0]);
  for(const lot of lots){if(!owned(lot.userId))throw Error('Worker scope mismatch');result.activated.push(await transaction(c=>Points.activate(c,lot,{now:at})));}
  const active=await transaction(async c=>(await scoped(c,"SELECT CAST(l.id AS CHAR) AS lotId,l.user_id AS userId"+S.dateColumns('l',['expires_at'])+" FROM points_lots l JOIN commerce_order_terms t ON t.order_id=CAST(l.source_ref AS UNSIGNED) WHERE l.source_type='order_earn' AND l.effective_at IS NOT NULL AND l.voided_at IS NULL AND l.expires_at<=? AND l.points>COALESCE((SELECT SUM(a.points) FROM points_allocations a WHERE a.lot_id=l.id),0) AND (l.expires_at<=? OR NOT EXISTS(SELECT 1 FROM commerce_notifications n WHERE n.event_key=CONCAT('points:',l.id,':expires:',IF(l.expires_at<=?,'7','30')))) ORDER BY l.id LIMIT 50",[P.sqlDate(new Date(at.getTime()+30*86400000)),P.sqlDate(at),P.sqlDate(new Date(at.getTime()+7*86400000))],'l.user_id'))[0]);
  for(const lot of active){if(!owned(lot.userId))throw Error('Worker scope mismatch');await transaction(async c=>{
   const expires=new Date(P.fromSql(lot.expires_at));
   if(expires<=at){result.expiredLots.push(await require('./points-lifecycle').expireLot(c,lot,{now:at}));return;}
   const [[remaining]]=await c.query('SELECT l.points-COALESCE(SUM(a.points),0) AS n FROM points_lots l LEFT JOIN points_allocations a ON a.lot_id=l.id WHERE l.id=? GROUP BY l.id',[lot.lotId]);if(!remaining||Number(remaining.n)<=0)return;
   const days=expires-at<=7*86400000?7:30;await require('./commerce-notifications').enqueue(c,{userId:lot.userId,kind:'points_expiring_'+days,eventKey:'points:'+lot.lotId+':expires:'+days,details:{expiresAt:expires.toISOString()}});result.reminders++;
  });}
  return {status:'processed',...result};
 }
 async function dispatchOne(){
  if(halted)return {status:'halted',retryAllowed:false};if(!P.enabled(env))return {status:'disabled'};if(!sender||!['mock','line'].includes(sender.mode))throw Error('Explicit mock or LINE sender required');
  if(sender.mode==='line'&&env.COMMERCE_LINE_SEND_APPROVED!=='true')throw Error('LINE send not approved');
  const at=now(),claim=await transaction(async c=>{
   // A crashed processing job is uncertain, never automatically resent.
   const [stale]=await scoped(c,"UPDATE commerce_notifications SET status='unknown',finished_at=? WHERE status='processing' AND not_before<?",[P.sqlDate(at),P.sqlDate(new Date(at.getTime()-5*60000))],'user_id');if(stale.affectedRows>0)return {status:'unknown',reason:'stale_processing'};
   const [[event]]=await scoped(c,"SELECT n.*,CAST(n.id AS CHAR) AS id,CAST(n.appointment_id AS CHAR) AS appointment_id,CAST(n.appointment_version AS CHAR) AS appointment_version FROM commerce_notifications n WHERE status='pending' AND not_before<=? ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED",[P.sqlDate(at)],'n.user_id');if(!event)return null;if(!owned(event.user_id)||notices&&!notices.includes(String(event.id)))throw Error('Worker scope mismatch');
   const suppress=async reason=>{await c.query("UPDATE commerce_notifications SET status='suppressed',finished_at=? WHERE id=?",[P.sqlDate(at),event.id]);return {status:'suppressed',reason};};
   const [[u]]=await c.query('SELECT status,is_deleted FROM users WHERE id=?',[event.user_id]);if(!u||u.status!=='active'||Number(u.is_deleted)!==0)return suppress('member_unavailable');
   if(event.appointment_id){
    const [[appointment]]=await c.query('SELECT a.*,CAST(a.version AS CHAR) AS version'+S.dateColumns('a',['starts_at','ends_at'])+' FROM service_appointments a WHERE id=?',[event.appointment_id]);
    const expectedStatus=event.kind==='appointment_cancelled'?'cancelled':'scheduled';
    if(!appointment||String(appointment.version)!==String(event.appointment_version)||appointment.status!==expectedStatus)return suppress('appointment_changed');
    if(event.kind==='appointment_reminder'){
     if(new Date(P.fromSql(appointment.starts_at))<=at)return suppress('appointment_started');
     const {order,terms}=await S.locked(c,appointment.order_id);if(order.payment_status!=='已付款'||terms.refund_state==='full')return suppress('booking_not_eligible');
     if(await Points.openRefunds(c,order.id)){await c.query('UPDATE commerce_notifications SET not_before=? WHERE id=?',[P.sqlDate(new Date(at.getTime()+5*60000)),event.id]);return {status:'held_refund'};}
    }
   }
   if(event.kind==='appointment_reminder')await require('./commerce-notifications').recordInApp(c,{userId:event.user_id,kind:event.kind,eventKey:event.event_key,appointmentId:event.appointment_id,details:typeof event.payload==='string'?JSON.parse(event.payload):event.payload});
   let to=null,message=null;
   // Kinds not listed in COMMERCE_LINE_KINDS stay in-app only (monthly LINE quota).
   const payloadLine=()=>{try{const p=typeof event.payload==='string'?JSON.parse(event.payload):event.payload;return event.kind==='survey_invite'&&p?.line===true;}catch{return false;}};
   if(sender.mode==='line'&&!require('./commerce-line-kinds').pushesToLine(env,event.kind)&&!payloadLine())return suppress('line_kind_off');
   if(sender.mode==='line'){
    const [[binding]]=await c.query('SELECT line_user_id,notifications_enabled,consent_at,blocked,friendship_confirmed_at FROM line_bindings WHERE user_id=?',[event.user_id]);
    if(!binding||!/^U[a-f0-9]{32}$/.test(binding.line_user_id||'')||!binding.notifications_enabled||!binding.consent_at||binding.blocked||!binding.friendship_confirmed_at)return suppress('line_not_consented_or_not_friend');to=binding.line_user_id;
    // The full LINE message (order, goods, amount, parcel), read before the claim; null = the short sentence.
    message=await require('./commerce-line-message').lineMessage(c,event,typeof event.payload==='string'?JSON.parse(event.payload):event.payload);
   }
   const [claimed]=await c.query("UPDATE commerce_notifications SET status='processing',not_before=? WHERE id=? AND status='pending'",[P.sqlDate(at),event.id]);
   if(claimed.affectedRows!==1)throw Object.assign(Error('Notification claim was not confirmed'),{code:'NOTICE_CLAIM_UNCONFIRMED',retryAllowed:false});
   return {event,to,message};
  });
  if(!claim||!claim.event){if(claim?.status==='unknown')halted=true;return claim||{status:'idle'};}
  let status=sender.mode==='mock'?'mock_sent':'sent';
  try{await sender.send({to:claim.to,event:claim.event,message:claim.message,payload:typeof claim.event.payload==='string'?JSON.parse(claim.event.payload):claim.event.payload});}catch(e){status=e.definitelyRejected===true?'failed':'unknown';}
  try{await transaction(async c=>{
   const [saved]=await c.query('UPDATE commerce_notifications SET status=?,finished_at=? WHERE id=? AND status=\'processing\'',[status,P.sqlDate(now()),claim.event.id]);
   if(saved.affectedRows!==1)throw Object.assign(Error('Notification delivery status was not confirmed'),{code:'NOTICE_RESULT_UNCONFIRMED'});
  });}catch(e){halted=true;throw Object.assign(e,{outcome:'unknown',retryAllowed:false});}finally{if(status==='unknown')halted=true;}
  return {status,id:String(claim.event.id),mode:sender.mode};
 }
 return {maintenance,dispatchOne};
}
function createLineSender({token,fetchImpl=globalThis.fetch,siteUrl,approved=false}){
 if(!approved||typeof token!=='string'||!token||typeof fetchImpl!=='function')throw Error('Approved explicit LINE credentials required');
 const site=new URL(siteUrl);if(site.protocol!=='https:'||site.username||site.password||site.pathname!=='/'||site.search||site.hash)throw Error('Approved HTTPS site required');
 return {mode:'line',async send({to,event,payload,message=null}){
  const path=event.kind==='survey_invite'?'/member/surveys':event.kind==='package_sessions_left'||event.kind==='service_revisit'?'/member/booking':event.kind?.startsWith('redemption_')?'/member/points/redemptions':event.kind?.startsWith('points_')?'/member/points':event.kind?.startsWith('booking_request_')||event.kind?.startsWith('appointment_')?'/member/booking':event.kind==='email_changed'?'/member/profile':'/orders';
  // A full message ends with its own link label; otherwise the short sentence is followed by the page for its kind.
  const text=message?message.lines.join('\n')+'\n\n'+message.linkLabel+'：'+new URL(message.path,site).href:String(payload.text)+'\n'+new URL(path,site).href;
  const response=await fetchImpl('https://api.line.me/v2/bot/message/push',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':event.provider_key},body:JSON.stringify({to,messages:[{type:'text',text}]})});
  // 429 = LINE refused (monthly quota or rate limit): not delivered, so mark failed instead of halting the worker.
  if(!response.ok)throw Object.assign(Error('LINE delivery not acknowledged'),{definitelyRejected:response.status>=400&&response.status<500&&![408,409].includes(response.status)});
 }};
}
module.exports={createWorker,createLineSender};
