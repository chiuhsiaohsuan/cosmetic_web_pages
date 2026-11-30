'use strict';
// Explicit local-only owner review for one operation; not live DDL monitoring.
const Ready=require('./p4d-readiness.cjs'),Diagnostic=require('./p4d-audit-diagnostic.cjs');
const Store=require('../../backend/services/commerce-store');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
async function verify(owner){
 const c=await Diagnostic.identity(owner,Ready.TARGET.account);
 const [rows]=await c.query("SELECT TRIGGER_SCHEMA,TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT,DEFINER FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE='commerce_admin_audit'");
 const [warnings]=await c.query('SHOW WARNINGS');
 need(Array.isArray(warnings)&&warnings.length===0,'P4D_AUDIT_REVIEW_WARNING');
 Store.assertAuditDefinitions(rows);
 need(rows.every(r=>r.TRIGGER_SCHEMA===Ready.TARGET.schema&&r.DEFINER===Ready.TARGET.account),'P4D_AUDIT_REVIEW_WRONG_DEFINER');
 return {mode:'LOCAL_OWNER_AUDIT_REVIEW',liveDdlMonitoring:false};
}
module.exports={verify};
