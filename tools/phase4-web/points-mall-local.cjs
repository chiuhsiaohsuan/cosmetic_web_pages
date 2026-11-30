'use strict';
// Local composition only. Caller owns credentials, fixtures, listener and expiry shutdown.
const Local=require('../../backend/services/local-commerce-target');
const Audit=require('../../backend/services/commerce-local-audit-review');
const Runtime=require('../../backend/services/points-mall-runtime');
const Schema=require('../../backend/services/points-mall-schema');
const TARGET_KEY=JSON.stringify(Local.TARGET);
function stop(code){throw Object.assign(Error(code),{code,status:503});}
function scope(value,pool){
 if(!value||!/^WEB-[a-f0-9]{16}$/.test(value.tag)||
 !['memberId','adminId','skuId'].every(k=>typeof value[k]==='string'&&/^[1-9]\d{0,9}$/.test(value[k]))||
 value.memberId===value.adminId||typeof pool?.isExisting!=='function')stop('MALL_SYNTHETIC_SCOPE_REQUIRED');
 for(const [table,id] of [['users',value.memberId],['users',value.adminId],['products',value.skuId]])
  if(pool.isExisting(table,id))stop('MALL_EXISTING_DATA_PROTECTED');
 return Object.freeze({tag:value.tag,memberId:value.memberId,adminId:value.adminId,skuId:value.skuId});
}
async function create({pool,review,fixture,secret,verifyToken,verifyAdmin,csrf,approved=false,clock=Date.now}={}){
 if(approved!==true)stop('MALL_LOCAL_NOT_APPROVED');
 if(pool?.profile!=='points-mall-local-v1'||typeof pool?.getConnection!=='function'||typeof pool.query!=='function'||
 ![verifyToken,verifyAdmin,csrf,clock].every(f=>typeof f==='function')||!Buffer.isBuffer(secret)||secret.length!==32)stop('MALL_LOCAL_CONFIGURATION');
 // This composition still requests the legacy immediate-debit implementation.
 stop('POINTS_MALL_RESERVATION_NOT_READY');
 const selected=scope(fixture,pool);
 function active(){if(Audit.remaining(review)<=0)stop('LOCAL_AUDIT_REVIEW_EXPIRED');}
 async function identity(c){active();await Local.verify(c);if(await Audit.validate(c)!==true)stop('LOCAL_AUDIT_REVIEW_REQUIRED');active();return {verified:true,targetKey:TARGET_KEY};}
 const c=await pool.getConnection();
 try{
  await identity(c);await Schema.verify(c,{write:true});
  const [users]=await c.query('SELECT id,email,role,status,is_deleted FROM users WHERE id IN (?,?)',[selected.memberId,selected.adminId]);
  for(const [id,role]of [[selected.memberId,'member'],[selected.adminId,'admin']]){
   const row=users.find(u=>String(u.id)===id);
   if(!row||row.role!==role||row.status!=='active'||Number(row.is_deleted)!==0||row.email!==`${selected.tag.toLowerCase()}-${role}@example.invalid`)stop('MALL_SYNTHETIC_ACTOR_MISMATCH');
  }
  const [[sku]]=await c.query('SELECT product_code FROM products WHERE id=?',[selected.skuId]);
  if(!sku||!sku.product_code.startsWith(selected.tag+'-'))stop('MALL_SYNTHETIC_SKU_MISMATCH');
 }finally{c.release();}
 const scopedToken=(req,res,next)=>verifyToken(req,res,()=>{
  try{active();const id=String(req.user?.id);if(![selected.memberId,selected.adminId].includes(id)||
   (id===selected.memberId?req.user.role!=='member':req.user.role!=='admin'))return res.status(403).json({code:'MALL_SYNTHETIC_ACTOR_REQUIRED'});
   next();}catch(e){res.status(503).json({code:e.code,retryAllowed:false});}
 });
 const runtime=Runtime.create({pool,secret,verifyToken:scopedToken,verifyAdmin,csrf,clock,
  verifyConnection:identity,readApproved:true,lookupApproved:true,writeApproved:true,
  deliveryCodes:['pelican','post','seven_eleven','family_mart'],
  reviewWrite:async()=>{active();return {verified:true,targetKey:TARGET_KEY,expiresAt:clock()+Math.floor(Audit.remaining(review))};}});
 const express=require('../../backend/node_modules/express'),router=express.Router();
 router.use(async(req,res,next)=>{
  try{
   active();
   if(req.method==='POST'){
    const skuId=req.path.endsWith('/quote')?req.body?.skuId:req.path.endsWith('/redemptions')?req.body?.request?.skuId:null;
    if(skuId!==null&&skuId!==selected.skuId)return res.status(403).json({code:'MALL_SYNTHETIC_SKU_REQUIRED'});
   }
   const order=/\/orders\/([1-9]\d*)(?:\/|$)/.exec(req.path);
   if(order){
    if(pool.isExisting('orders',order[1]))return res.status(403).json({code:'MALL_EXISTING_DATA_PROTECTED'});
    const [[row]]=await pool.query('SELECT user_id FROM orders WHERE id=?',[order[1]]);
    if(!row||String(row.user_id)!==selected.memberId)return res.status(404).json({code:'MALL_SYNTHETIC_ORDER_REQUIRED'});
   }
   next();
  }catch(e){res.status(503).json({code:e.code||'MALL_LOCAL_UNAVAILABLE',retryAllowed:false});}
 });
 router.use(runtime.router);
 return Object.freeze({router,fixture:selected});
}
module.exports={create,scope};
