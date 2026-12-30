'use strict';
const express=require('express'),S=require('../services/commerce-store'),P=require('../services/commerce-policy'),V=require('../services/sku-validation'),R=require('../services/service-booking-requests');
function createRouter({pool,env=process.env,now=()=>new Date(),verifyLiff=null,limiter=null,mailer=null,log=console}){
 const router=express.Router(),enabled=()=>env.SERVICE_SLOTS_ENABLED==='true'&&env.SERVICE_BOOKING_REQUESTS_ENABLED==='true';
 const liffEnabled=()=>enabled()&&env.LINE_LIFF_BOOKING_APPROVED==='true'&&/^\d{5,20}-[A-Za-z0-9_-]+$/.test(env.LINE_LIFF_ID||'')&&/^\d{5,20}$/.test(env.LINE_LIFF_CHANNEL_ID||'');
 router.get('/capabilities',(_req,res)=>res.json({enabled:enabled(),holdHours:24,liffEnabled:liffEnabled(),liffId:liffEnabled()?env.LINE_LIFF_ID:null,requiresWebsiteSession:true,requiresExistingLineBinding:true}));
 router.use((_req,res,next)=>enabled()?next():res.status(503).json({code:'BOOKING_REQUESTS_DISABLED',message:'會員預約申請尚未開放'}));
 router.use((req,res,next)=>req.user?.role==='member'?next():res.status(403).json({code:'MEMBER_REQUIRED'}));
 const actor=req=>({id:req.user.id,role:req.user.role});
 const work=fn=>async(req,res)=>{try{
  let lineId=null;const client=req.get('X-Booking-Client'),token=req.get('X-Line-Id-Token');
  const throttle=limiter||require('../services/booking-rate-limit').createLimiter({pool,secret:Buffer.from(env.MEMBER_EMAIL_HMAC_KEY||'','base64'),now:()=>now().getTime()});
  const rate=await throttle.consume({userId:req.user.id,ip:req.ip,write:!['GET','HEAD','OPTIONS'].includes(req.method),line:Boolean(client||token)});
  if(!rate.allowed){res.set('Retry-After',String(rate.retryAfterSeconds));P.fail('BOOKING_RATE_LIMIT','操作過於頻繁，請稍後再試',429);}
  if(client||token){if(client!=='liff'||!liffEnabled())P.fail('LIFF_NOT_APPROVED','LIFF 尚未核准',503);const verify=verifyLiff||require('../services/line-liff-booking').createVerifier({channelId:env.LINE_LIFF_CHANNEL_ID,approved:true,now:()=>now().getTime()});lineId=await verify(token);}
  // later: work to do once the transaction has committed (an e-mail to the 後台).
  let later=null;res.json(await S.transaction(pool,async c=>{if(lineId)await require('../services/line-liff-booking').matchBinding(c,req.user.id,lineId);return fn(c,req,(job)=>{later=job;});}));if(later)setImmediate(later);
 }catch(e){res.status(e.status||503).json({code:e.code||'BOOKING_UNAVAILABLE',message:e.status?e.message:'操作未確認，請停止並保留請求鍵',outcome:e.outcome,retryAllowed:false});}};
 router.get('/',work((c,req)=>R.list(c,actor(req),now())));
 router.get('/orders',work(async(c,req)=>{await R.schema(c);const [rows]=await c.query("SELECT CAST(o.id AS CHAR) AS id,o.order_no,p.name FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id JOIN service_entitlements e ON e.order_id=o.id JOIN products p ON p.id=e.product_id WHERE o.user_id=? AND o.payment_status='已付款' AND o.order_status='已成立' AND t.kind='service' AND t.refund_state='none' AND e.status='available' ORDER BY o.id DESC LIMIT 100",[req.user.id]);const sessions=await require('../services/service-packages').sessionsFor(c,rows.map(r=>r.id));return {items:rows.map(r=>({...r,sessions:sessions.get(r.id)||null}))};}));
 router.get('/orders/:id/slots',work((c,req)=>R.choices(c,actor(req),req.params.id,now(),{reschedule:req.query.reschedule==='1'})));
 router.post('/',work((c,req)=>{V.fields(req.body,['orderId','slotId','reschedule']);return S.idempotent(c,actor(req),'booking-request',req.get('Idempotency-Key'),req.body,()=>R.submit(c,actor(req),req.body,now(),{clock:now}));}));
 router.post('/:id/cancel',work((c,req)=>{V.fields(req.body,['expectedVersion']);return S.idempotent(c,actor(req),'booking-cancel',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>R.decide(c,actor(req),req.params.id,req.body,now(),{cancel:true,clock:now}));}));
 // 會員取消已確認的預約 (090); the 後台 gets an e-mail when COMMERCE_ALERT_EMAIL is set.
 router.post('/appointments/:orderId/cancel',work(async(c,req,after)=>{V.fields(req.body,['expectedVersion']);const result=await S.idempotent(c,actor(req),'appointment-member-cancel',req.get('Idempotency-Key'),{id:req.params.orderId,...req.body},()=>require('../services/service-booking-member-changes').memberCancel(c,actor(req),req.params.orderId,req.body,now(),{clock:now}));
  if(mailer&&env.COMMERCE_ALERT_EMAIL&&result.startsAt){const [[info]]=await c.query('SELECT u.member_no AS memberNo,o.order_no AS orderNo,p.name AS productName FROM orders o JOIN users u ON u.id=o.user_id LEFT JOIN service_entitlements e ON e.order_id=o.id LEFT JOIN products p ON p.id=e.product_id WHERE o.id=?',[req.params.orderId]);const mail=require('../services/service-booking-member-changes').cancelMail({...info,startsAt:result.startsAt});
   after(()=>Promise.resolve().then(()=>mailer.sendMail({from:env.MAIL_FROM_NAME?{name:env.MAIL_FROM_NAME,address:env.MAIL_FROM}:env.MAIL_FROM,to:env.COMMERCE_ALERT_EMAIL,...mail})).catch(e=>log.warn('booking_member_cancel mail_failed',e&&e.message)));}
  return result;}));
 return router;
}
module.exports={createRouter};
