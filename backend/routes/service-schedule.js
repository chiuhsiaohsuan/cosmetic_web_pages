'use strict';
const express=require('express'),S=require('../services/commerce-store'),V=require('../services/sku-validation'),B=require('../services/service-schedule'),Services=require('../services/commerce-services');
function createRouter({pool,verifyAdmin,env=process.env,now=()=>new Date()}){
 const router=express.Router();router.use(verifyAdmin);
 router.get('/capabilities',(_req,res)=>res.json({enabled:env.SERVICE_SLOTS_ENABLED==='true',requestsEnabled:env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',mode:'admin_confirmation',selfService:false}));
 router.use((_req,res,next)=>env.SERVICE_SLOTS_ENABLED==='true'?next():res.status(503).json({code:'SERVICE_SLOTS_DISABLED',message:'時段管理尚未核准啟用'}));
 const work=fn=>async(req,res)=>{try{res.json(await S.transaction(pool,c=>fn(c,req)));}catch(e){res.status(e.status||503).json({code:e.code||'SCHEDULE_UNAVAILABLE',message:e.status?e.message:'操作未確認，請停止並保留請求鍵',outcome:e.outcome,retryAllowed:false});}};
 const actor=req=>({id:req.user.id,role:req.user.role});
 const holdOptions=()=>({holdsEnabled:env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',now:now()});
 router.get('/',work((c,req)=>B.list(c,actor(req),holdOptions())));
 router.post('/qualifications',work((c,req)=>{V.fields(req.body,['resourceId','productId','active','expectedVersion']);return S.idempotent(c,actor(req),'resource-qualification',req.get('Idempotency-Key'),req.body,()=>require('../services/service-resource-qualifications').save(c,actor(req),req.body,{...holdOptions(),clock:now}));}));
 router.get('/requests',work((c,req)=>{if(env.SERVICE_BOOKING_REQUESTS_ENABLED!=='true')throw Object.assign(Error('會員申請尚未開放'),{code:'BOOKING_REQUESTS_DISABLED',status:503});return require('../services/service-booking-requests').list(c,actor(req),now());}));
 router.post('/requests/:id/decision',work((c,req)=>{if(env.SERVICE_BOOKING_REQUESTS_ENABLED!=='true')throw Object.assign(Error('會員申請尚未開放'),{code:'BOOKING_REQUESTS_DISABLED',status:503});V.fields(req.body,['expectedVersion','approved','reason']);return S.idempotent(c,actor(req),'booking-decision',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>require('../services/service-booking-requests').decide(c,actor(req),req.params.id,req.body,now(),{clock:now}));}));
 // 會員線上改期 / 取消 (090): how many hours before a confirmed appointment members may still change it (0 = off).
 router.get('/member-change-settings',work(c=>require('../services/service-booking-member-changes').settings(c)));
 router.put('/member-change-settings',work((c,req)=>{V.fields(req.body,['hours','expectedVersion']);return require('../services/service-booking-member-changes').saveSettings(c,actor(req),req.body,now());}));
 router.get('/orders',work((c,req)=>B.eligibleOrders(c,actor(req))));
 router.post('/rules',work((c,req)=>{V.fields(req.body,['productId','durationMinutes','bufferBeforeMinutes','bufferAfterMinutes','expectedVersion']);return S.idempotent(c,actor(req),'service-duration',req.get('Idempotency-Key'),req.body,()=>B.saveRule(c,actor(req),req.body));}));
 const weeklyFields=['resourceId','fromDate','toDate','weekdays','opensAt','closesAt','slotMinutes','capacity','excludeDates'];
 router.post('/weekly/preview',work((c,req)=>{V.fields(req.body,weeklyFields);return B.weekly(c,actor(req),req.body,now());}));
 router.post('/weekly/apply',work((c,req)=>{V.fields(req.body,[...weeklyFields,'previewHash']);return S.idempotent(c,actor(req),'weekly-slots',req.get('Idempotency-Key'),req.body,()=>B.weekly(c,actor(req),req.body,now(),true));}));
 router.post('/resources',work((c,req)=>{V.fields(req.body,['name']);return S.idempotent(c,actor(req),'schedule-resource',req.get('Idempotency-Key'),req.body,()=>B.createResource(c,actor(req),req.body));}));
 router.post('/resources/:id/remove',work((c,req)=>S.idempotent(c,actor(req),'schedule-resource-remove',req.get('Idempotency-Key'),{id:req.params.id},()=>B.removeResource(c,actor(req),req.params.id,holdOptions()))));
 router.post('/slots',work((c,req)=>{V.fields(req.body,['resourceId','startsAt','endsAt','capacity']);return S.idempotent(c,actor(req),'schedule-slot',req.get('Idempotency-Key'),req.body,()=>B.createSlot(c,actor(req),req.body,now()));}));
 router.patch('/slots/:id',work((c,req)=>{V.fields(req.body,['expectedVersion','capacity','status']);return S.idempotent(c,actor(req),'schedule-slot-edit',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>B.changeSlot(c,actor(req),req.params.id,req.body,holdOptions()));}));
 router.post('/orders/:id/appointment',work((c,req)=>{V.fields(req.body,['slotId','startsAt','endsAt','expectedVersion','cancel']);return S.idempotent(c,actor(req),'appointment',req.get('Idempotency-Key'),{id:req.params.id,...req.body},()=>Services.appointment(c,actor(req),req.params.id,req.body,now(),{slotsEnabled:true,holdsEnabled:env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',clock:now}));}));
 return router;
}
module.exports={createRouter};
