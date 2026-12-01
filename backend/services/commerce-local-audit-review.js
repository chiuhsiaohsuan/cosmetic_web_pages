'use strict';
// Explicit LOCAL TEST startup review, not a live DDL monitor or production alternative.
// No file/manifest, credential cache, automatic fallback, DDL, DML or privilege changes.
const {performance}=require('node:perf_hooks'),P=require('./commerce-policy'),Local=require('./local-commerce-target');
const MIGRATOR='cosmetic_phase4_migrator',TTL=60*60*1000,reviews=new WeakMap(),connections=new WeakMap();
const stop=code=>P.fail(code,'本機稽核驗證未完成或已失效，停止操作',503);
function state(review){const s=reviews.get(review);if(!s||process.env.NODE_ENV==='production')stop('LOCAL_AUDIT_REVIEW_REQUIRED');if(s.revoked||s.clock()>=s.deadline)stop('LOCAL_AUDIT_REVIEW_EXPIRED');return s;}
async function read(c,sql,args=[]){
 if(!/^(SELECT|SHOW)\b/.test(sql))stop('LOCAL_AUDIT_READ_ONLY');
 const [rows]=await c.query(sql,args),[warnings]=await c.query('SHOW WARNINGS');if(warnings.length)stop('LOCAL_AUDIT_REVIEW_WARNING');return rows;
}
async function review(c,{clock=()=>performance.now()}={}){
 if(process.env.NODE_ENV==='production')stop('LOCAL_AUDIT_REVIEW_REQUIRED');
 const [r]=await read(c,'SELECT VERSION() AS version,@@server_uuid AS uuid,@@port AS port,@@bind_address AS bindAddress,DATABASE() AS db,CURRENT_USER() AS account,CURRENT_ROLE() AS activeRole,@@SESSION.sql_mode AS mode,@@SESSION.foreign_key_checks AS fk,@@GLOBAL.partial_revokes AS partialRevokes');
 const t=Local.TARGET;if(!r||r.version!=='8.4.13'||r.uuid!==t.uuid||Number(r.port)!==t.port||r.bindAddress!==t.host||r.db!==t.database||r.account!==MIGRATOR+'@127.0.0.1'||r.activeRole!=='NONE'||Number(r.fk)!==1||Number(r.partialRevokes)!==0||!String(r.mode).split(',').includes('STRICT_TRANS_TABLES'))stop('LOCAL_AUDIT_REVIEW_WRONG_TARGET');
 const grants=await read(c,'SHOW GRANTS'),required=['SELECT','CREATE','REFERENCES','ALTER','CREATE VIEW','SHOW VIEW','TRIGGER'];let scoped=false;
 for(const row of grants){const g=String(Object.values(row)[0]);if(g==='GRANT USAGE ON *.* TO `cosmetic_phase4_migrator`@`127.0.0.1`')continue;const m=/^GRANT ([A-Z, ]+) ON `([^`]+)`\.\* TO `cosmetic_phase4_migrator`@`127\.0\.0\.1`$/.exec(g);if(!m||m[2]!==t.database.replace(/_/g,'\\_')||m[1].split(', ').length!==required.length||!required.every(p=>m[1].split(', ').includes(p)))stop('LOCAL_AUDIT_REVIEW_GRANTS');scoped=true;}if(!scoped)stop('LOCAL_AUDIT_REVIEW_GRANTS');
 // READ ONLY applies to subsequent implicit transactions. This connection is metadata-only.
 await c.query('SET SESSION TRANSACTION READ ONLY');const [warnings]=await c.query('SHOW WARNINGS');if(warnings.length)stop('LOCAL_AUDIT_REVIEW_WARNING');
 const [mode]=await read(c,'SELECT @@SESSION.transaction_read_only AS readOnly');if(Number(mode?.readOnly)!==1)stop('LOCAL_AUDIT_READ_ONLY');
 const rows=await read(c,"SELECT TRIGGER_SCHEMA,TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT,DEFINER FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=? AND EVENT_OBJECT_TABLE='commerce_admin_audit' ORDER BY TRIGGER_NAME",[t.database]);
 require('./commerce-store').assertAuditDefinitions(rows);
 if(rows.some(row=>row.TRIGGER_SCHEMA!==t.database||row.DEFINER!==MIGRATOR+'@127.0.0.1'))stop('LOCAL_AUDIT_REVIEW_WRONG_DEFINER');
 const result=Object.freeze({mode:'LOCAL_ADMIN_STARTUP_REVIEW',validForSeconds:TTL/1000,liveDdlMonitoring:false});
 reviews.set(result,{rows:rows.map(row=>Object.freeze({...row})),clock,deadline:clock()+TTL,revoked:false});return result;
}
function bind(c,reviewed){state(reviewed);connections.set(c,reviewed);return c;}
function inherit(source,destination){const reviewed=connections.get(source);if(reviewed)connections.set(destination,reviewed);return destination;}
async function validate(c){const reviewed=connections.get(c);if(!reviewed)return false;const s=state(reviewed);await Local.verify(c);state(reviewed);require('./commerce-store').assertAuditDefinitions(s.rows);return true;}
function wrapPool(raw,reviewed){state(reviewed);return {async getConnection(){state(reviewed);const c=await raw.getConnection();try{await Local.verify(c);return bind(c,reviewed);}catch(e){c.destroy();throw e;}},end:()=>raw.end()};}
function revoke(reviewed){const s=reviews.get(reviewed);if(s)s.revoked=true;}
function remaining(reviewed){const s=reviews.get(reviewed);return !s||s.revoked||process.env.NODE_ENV==='production'?0:Math.max(0,s.deadline-s.clock());}
function assertActive(c){const reviewed=connections.get(c);if(reviewed)state(reviewed);}
async function promptReview(){
 let password=await require('./terminal-password')('Migrator password for ONE read-only startup audit (hidden): '),c;
 try{c=await require('mysql2/promise').createConnection({host:Local.TARGET.host,port:Local.TARGET.port,database:Local.TARGET.database,user:MIGRATOR,password,multipleStatements:false,dateStrings:true,supportBigNumbers:true,bigNumberStrings:true,charset:'utf8mb4',connectTimeout:5000});return await review(c);}
 finally{if(c)c.destroy();c=null;password=null;}
}
module.exports={review,bind,inherit,validate,wrapPool,revoke,promptReview,remaining,assertActive};
