'use strict';
const {TARGET,need}=require('./server.cjs');
const TIME_CHECKS=Object.freeze([
 ['orders','chk_order_shipped_basis','shipped_at'],
 ['shipments','chk_shipment_shipped_basis','shipped_at'],
 ['shipments','chk_shipment_delivered_basis','delivered_at'],
 ['shipments','chk_shipment_status_basis','status_updated_at'],
]);
function assertTimeChecks(rows){
 // mysql.exe with the local Big5 session exposes this exact ASCII literal
 // as _big5\'UTC\'. Normalize only reviewed literal spellings; retain the
 // complete expression comparison so extra predicates still fail closed.
 const normalize=s=>String(s).replace(/\\'UTC\\'/gi,"'UTC'").replace(/_(?:utf8mb4|utf8mb3|utf8|ascii|big5)(?=')/gi,'').replace(/[\s`()]/g,'').toLowerCase();
 for(const [table,name,field]of TIME_CHECKS){
  const matches=rows.filter(r=>r.TABLE_NAME===table&&r.CONSTRAINT_NAME===name);
  need(matches.length===1&&matches[0].ENFORCED==='YES'&&normalize(matches[0].CHECK_CLAUSE)===normalize(`${field}_basis IS NULL OR (${field}_basis='UTC' AND ${field} IS NOT NULL)`),'SHIPMENT_TIME_CHECKS_NOT_VERIFIED');
 }
}
const BOOKING_CHECKS=['chk_service_rule_minutes','chk_service_slot_values','chk_booking_request_time','chk_booking_request_approved','chk_service_qualification_values'];
function expectedChecks({booking=false,mall=false}={}){
 const baseline=require('../../verification/mysql/phase4-schema-static.json').tables.flatMap(t=>t.checks),store=require('../../backend/services/commerce-store'),expected=[...baseline,...store.CHECKS,...TIME_CHECKS.map(x=>x[1])];
 if(booking)expected.push(...BOOKING_CHECKS);
 if(mall)expected.push(...require('../../backend/services/data/points-mall-schema-032.json').checks.map(r=>r.CONSTRAINT_NAME));
 return expected;
}
function expectedReleaseCount(proof){
 if(!proof||proof.bookingSchema!==undefined&&proof.bookingSchema!=='BOOKING_029_031_V1'||
  proof.mallSchema!==undefined&&proof.mallSchema!=='POINTS_MALL_032_V1'||proof.mallSchema&&!proof.bookingSchema)return null;
 return expectedChecks({booking:!!proof.bookingSchema,mall:!!proof.mallSchema}).length;
}
async function checks(c,{booking=false,mall=false}={}){
 need(!mall||booking,'MALL_BOOKING_SCHEMA_REQUIRED');
 const store=require('../../backend/services/commerce-store'),expected=expectedChecks({booking,mall});
 const [rows]=await c.query("SELECT CONSTRAINT_NAME,ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=? AND CONSTRAINT_TYPE='CHECK'",[TARGET.database]);
 need(rows.length===expected.length&&rows.every(r=>r.ENFORCED==='YES')&&expected.every(name=>rows.some(r=>r.CONSTRAINT_NAME===name)),'RELEASE_CHECKS_NOT_VERIFIED');await store.assertSchema(c);
 await require('../../backend/services/shipment-schema').assertShipmentSchema(c);
 const [definitions]=await c.query("SELECT t.TABLE_NAME,t.CONSTRAINT_NAME,t.ENFORCED,k.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS k ON k.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=? AND t.CONSTRAINT_TYPE='CHECK' AND t.CONSTRAINT_NAME IN (?,?,?,?)",[TARGET.database,...TIME_CHECKS.map(x=>x[1])]);
 assertTimeChecks(definitions);
 if(booking)await require('../../backend/services/service-booking-requests').schema(c);
 if(mall)await require('../../backend/services/points-mall-schema').verify(c,{write:true});
 return {count:rows.length,enforced:rows.length,baselineCount:48,shipmentTimeBasis:'UTC_MARKED_V1',...(booking?{bookingSchema:'BOOKING_029_031_V1'}:{}),...(mall?{mallSchema:'POINTS_MALL_032_V1'}:{})};
}
module.exports={checks,TIME_CHECKS,assertTimeChecks,BOOKING_CHECKS,expectedChecks,expectedReleaseCount};
