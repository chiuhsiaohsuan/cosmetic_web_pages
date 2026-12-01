'use strict';
// Local-only transaction boundary. Existing rows are immutable for this process.
const crypto=require('node:crypto');
const {TARGET,need}=require('./server.cjs');
const tables=require('../../verification/mysql/phase4-schema-static.json').tables.map(t=>t.name);
const BOOKING_TABLES=Object.freeze(['service_schedule_rules','service_schedule_resources','service_schedule_slots','service_booking_requests','service_resource_qualifications']);
const BOOKING_LIMITS=Object.freeze({service_schedule_rules:1,service_schedule_resources:1,service_schedule_slots:4,service_booking_requests:4,service_resource_qualifications:1,member_security_rates:100});
const LIMITS=Object.freeze({users:2,business_divisions:2,product_category_groups:3,product_categories:3,product_media_assets:12,product_families:3,products:3,product_family_media:18,product_detail_images:18,product_skin_types:12,cart_item:3,orders:3,order_items:9,order_requests:80,payments:3,shipments:3,catalog_admin_audit:100,sku_inventory_movements:40,product_content_templates:5,home_banners:5,articles:5,news:5,skin_analysis_records:5,member_addresses:5,member_address_defaults:1,member_address_requests:30,member_security_rates:30,member_security_audit:50,notification_outbox:3});
const digest=row=>crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
async function capture(c,tableList=tables){
 const result={};
 for(const table of tableList){need(/^[a-z_]+$/.test(table),'TABLE_NAME');const [rows]=await c.query('SELECT * FROM `'+table+'`');need(rows.length<=5000,'TEST_DATABASE_TOO_LARGE');result[table]=rows;}
 return result;
}
function verifySnapshot(original,current,limits=LIMITS){
 for(const table of Object.keys(original)){
  const before=original[table],after=current[table];need(Array.isArray(after),'SNAPSHOT_INCOMPLETE');
  const counts=new Map();for(const row of after){const key=digest(row);counts.set(key,(counts.get(key)||0)+1);}
  for(const row of before){const key=digest(row),n=counts.get(key)||0;need(n>0,'EXISTING_DATA_PROTECTED');counts.set(key,n-1);}
  need(after.length-before.length<=(limits[table]||0),'LOCAL_ROW_LIMIT');
 }
}
async function createInteractivePool(raw,{release=false,resume=null,utcSmoke=false,booking=false,mall=false}={}){
 const {identity,privileges}=require('../phase4-simple/run.cjs'),checks=release?require('./release-checks.cjs').checks:require('../phase4-simple/run.cjs').checks;
 need(!booking||release&&!resume&&!utcSmoke,'BOOKING_PROFILE_REQUIRED');
 need(!mall||release&&!resume&&!utcSmoke&&!booking,'MALL_PROFILE_REQUIRED');
 const profile=mall?require('./points-mall-profile.cjs'):null;
 const checkSchema=mall?async c=>{need(await require('../../backend/services/commerce-local-audit-review').validate(c),'LOCAL_AUDIT_REVIEW_REQUIRED');await require('../../backend/services/points-mall-schema').verify(c,{write:true});}:c=>checks(c,{booking});
 const tableList=mall?profile.tables:release?[...tables,...Object.keys(require('../../backend/services/commerce-store').CONTRACT),...(booking?BOOKING_TABLES:[])]:tables;
 let limits=release?{...LIMITS,points_accounts:2,points_lots:10,points_transactions:100,points_allocations:100,member_notifications:100,member_email_change_requests:10,member_mail_jobs:30,commerce_order_terms:3,commerce_refunds:10,service_entitlements:3,service_appointments:3,commerce_notifications:100,commerce_admin_audit:100}:LIMITS;
 let original,halted=false,continuation;
 if(booking)limits={...limits,...BOOKING_LIMITS};
 if(mall)limits=profile.limits;
 const initial=await raw.getConnection();
 try{await identity(initial);await privileges(initial);if(mall)await initial.query("SET SESSION time_zone='+00:00'");await checkSchema(initial);await initial.query('SET SESSION TRANSACTION READ ONLY');await initial.beginTransaction();original=await capture(initial,tableList);await initial.commit();}finally{initial.release();}
 if(resume){need(release,'RESUME_REQUIRES_RELEASE');continuation=require(resume.shipment?'./resume-shipment.cjs':'./resume-payment.cjs').prepare(original,resume);limits=continuation.limits;}
 if(utcSmoke){need(release&&!resume,'UTC_SMOKE_REQUIRES_NEW_RELEASE');limits=require('./utc-smoke.cjs').limits(limits);}
 async function acquire(){
  need(!halted,'LOCAL_SESSION_HALTED');const c=await raw.getConnection();let active=false,dirty=false,discarded=false;
  try{need(!halted,'LOCAL_SESSION_HALTED');await identity(c);await privileges(c);if(mall)await c.query("SET SESSION time_zone='+00:00'");await checkSchema(c);await c.query('SET SESSION TRANSACTION READ WRITE');}catch(e){c.destroy();throw e;}
  const failUnknown=e=>{halted=true;return Object.assign(Error('Unknown local transaction outcome; stop without retry'),{code:'LOCAL_TRANSACTION_UNKNOWN',status:503,outcome:'unknown',causeCode:e.code});};
  const wrapper={
   async query(sql,args=[]){
    require('../../backend/services/commerce-local-audit-review').assertActive(c);
    need(!halted,'LOCAL_SESSION_HALTED');need(typeof sql==='string'&&!/;|\/\*|--/.test(sql),'LOCAL_SQL_REJECTED');
    const q=sql.trim(),write=/^(INSERT|UPDATE|DELETE)\b/i.test(q);
    for(const ref of q.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+`?([a-z_]+)`?\s*\./gi))need(!write&&ref[1].toLowerCase()==='information_schema','CROSS_SCHEMA_REJECTED');
    if(/^SELECT\b/i.test(q))need(!/\bINTO\b|\b(?:LOAD_FILE|GET_LOCK|SLEEP)\s*\(/i.test(q),'LOCAL_SQL_REJECTED');
    if(write){
     need(active,'EXPLICIT_TRANSACTION_REQUIRED');
     const match=/^(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+`?([a-z_]+)`?(?:\s|\()/i.exec(q);
     need(match&&Object.hasOwn(limits,match[1]),'LOCAL_TABLE_NOT_WRITABLE');
     if(/^(UPDATE|DELETE)\b/i.test(q))need(/\bWHERE\b/i.test(q),'UNSCOPED_WRITE_REJECTED');
     dirty=true;
    }else need(/^(SELECT|SHOW)\b/i.test(q)||/^SET TRANSACTION ISOLATION LEVEL (READ COMMITTED|REPEATABLE READ)(, READ ONLY)?$/i.test(q)||(mall&&profile.sessionStatement(q)),'LOCAL_SQL_REJECTED');
    return c.query(sql,args);
   },
   async beginTransaction(){need(!active&&!halted,'TRANSACTION_STATE');try{await c.beginTransaction();active=true;}catch(e){discarded=true;c.destroy();throw failUnknown(e);}},
   async commit(){
    require('../../backend/services/commerce-local-audit-review').assertActive(c);
    need(active&&!halted,'TRANSACTION_STATE');
    if(dirty)try{const current=await capture(c,tableList);if(continuation)continuation.verify(current,verifySnapshot);else verifySnapshot(original,current,limits);}catch(e){
     // Existing services conservatively call a commit-boundary error UNKNOWN.
     // Latch the process even though the protection rollback can be acknowledged.
     halted=true;try{await c.rollback();active=false;}catch(r){throw failUnknown(r);}throw Object.assign(e,{status:503,outcome:'rolled_back'});
    }
    try{require('../../backend/services/commerce-local-audit-review').assertActive(c);await c.commit();active=false;}catch(e){active=false;discarded=true;c.destroy();throw failUnknown(e);}
   },
   async rollback(){if(!active)return;try{await c.rollback();active=false;}catch(e){active=false;discarded=true;c.destroy();throw failUnknown(e);}},
   release(){if(discarded)return;if(active){halted=true;discarded=true;c.destroy();}else c.release();},
   destroy(){halted=true;if(!discarded){discarded=true;c.destroy();}},
  };
  return require('../../backend/services/commerce-local-audit-review').inherit(c,wrapper);
 }
 return Object.freeze({profile:mall?'points-mall-local-v1':null,getConnection:acquire,resumeInfo:continuation?.info,get halted(){return halted;},isExisting(table,id){if(continuation&&table==='orders'&&String(id)===continuation.info.orderId)return false;return original[table]?.some(r=>String(r.id)===String(id))||false;},
  async query(sql,args=[]){const c=await acquire();try{if(/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)){await c.beginTransaction();const value=await c.query(sql,args);await c.commit();return value;}return await c.query(sql,args);}catch(e){await c.rollback();throw e;}finally{c.release();}},
 });
}
module.exports={LIMITS,BOOKING_TABLES,BOOKING_LIMITS,tables,capture,verifySnapshot,createInteractivePool};
