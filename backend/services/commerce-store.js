'use strict';
const P=require('./commerce-policy'),V=require('./sku-validation');
const CONTRACT={commerce_order_terms:['order_id','policy_version','kind','pricing','goods_paid','refunded_goods','created_at','payment_due_at','completed_at','refund_state','points_recovered'],commerce_refunds:['id','order_id','request_key','goods_amount','status'],order_items:['id','order_id','quantity','goods_paid_snapshot'],commerce_refund_items:['refund_id','order_id','order_item_id','quantity','goods_amount'],service_entitlements:['order_id','order_item_id','status'],service_appointments:['id','order_id','starts_at','version'],commerce_notifications:['id','event_key','status','provider_key'],commerce_admin_audit:['id','actor_id','order_id']};
const CHECKS=['chk_commerce_pricing','chk_commerce_refunded','chk_commerce_refund_positive','chk_commerce_refund_decided','chk_commerce_refund_reference','chk_service_appointment_time','chk_commerce_notice_payload','chk_commerce_notice_version','chk_commerce_audit_details','chk_order_items_goods_paid_snapshot','chk_commerce_refund_items_values'];
const dateColumns=(alias,names)=>names.map(name=>`,DATE_FORMAT(${alias}.${name},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${name}`).join('');
// A separately approved, nonupdatable DEFINER view exposes only this table's metadata.
// Never query information_schema.TRIGGERS with the DML-only application account.
const AUDIT_BODY="BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END";
function auditBodyMatches(value){
 // Accept SQL whitespace/case and an optional statement terminator, not extra statements.
 return typeof value==='string'&&value.includes("'Commerce audit is append-only'")&&/^\s*BEGIN\s+SIGNAL\s+SQLSTATE\s+'45000'\s+SET\s+MESSAGE_TEXT\s*=\s*'Commerce audit is append-only'\s*;\s*END\s*;?\s*$/i.test(value);
}
async function assertAuditProtection(c){
 if(await require('./commerce-local-audit-review').validate(c))return;
 let triggers;
 try{[triggers]=await c.query('SELECT TRIGGER_NAME,ACTION_TIMING,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_ORIENTATION,ACTION_STATEMENT FROM commerce_audit_trigger_metadata WHERE TRIGGER_SCHEMA=DATABASE()');}
 catch{P.fail('COMMERCE_AUDIT_METADATA_UNAVAILABLE','管理者尚未建立或核准稽核 Metadata 唯讀 View',503);}
 assertAuditDefinitions(triggers);
}
function assertAuditDefinitions(triggers){
 if(!Array.isArray(triggers)||triggers.length!==2)P.fail('COMMERCE_AUDIT_NOT_PROTECTED','稽核 Trigger 數量尚未驗證',503);
 for(const [name,event]of [['commerce_audit_no_update','UPDATE'],['commerce_audit_no_delete','DELETE']])if(!triggers.some(r=>r.TRIGGER_NAME===name&&r.ACTION_TIMING==='BEFORE'&&r.EVENT_MANIPULATION===event&&r.EVENT_OBJECT_TABLE==='commerce_admin_audit'&&r.ACTION_ORIENTATION==='ROW'&&auditBodyMatches(r.ACTION_STATEMENT)))P.fail('COMMERCE_AUDIT_NOT_PROTECTED','財務稽核觸發器定義尚未驗證',503);
}
async function assertSchema(c){
 const [rows]=await c.query("SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('commerce_order_terms','commerce_refunds','order_items','commerce_refund_items','service_entitlements','service_appointments','commerce_notifications','commerce_admin_audit')");
 for(const [table,cols]of Object.entries(CONTRACT))for(const col of cols)if(!rows.some(r=>r.TABLE_NAME===table&&r.COLUMN_NAME===col))P.fail('COMMERCE_SCHEMA_NOT_READY','上線功能資料結構尚未驗證',503);
 const [checks]=await c.query("SELECT t.CONSTRAINT_NAME,t.ENFORCED,k.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS k ON k.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.CONSTRAINT_SCHEMA=DATABASE() AND t.CONSTRAINT_TYPE='CHECK'");
 for(const name of [...CHECKS,'chk_points_lot_values'])if(!checks.some(r=>r.CONSTRAINT_NAME===name&&r.ENFORCED==='YES'))P.fail('COMMERCE_SCHEMA_NOT_READY','上線 CHECK 尚未啟用',503);
 const lot=checks.find(r=>r.CONSTRAINT_NAME==='chk_points_lot_values');if(!/expires_at\s+is\s+not\s+null/i.test(String(lot.CHECK_CLAUSE).replace(/[`()]/g,' ').replace(/\s+/g,' ')))P.fail('POINTS_NULL_GUARD_REQUIRED','點數 NULL 約束尚未修補',503);
 await assertAuditProtection(c);
}
async function transaction(pool,work){
 const c=await pool.getConnection();let committing=false,discard=false;
 try{await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');await c.beginTransaction();await assertSchema(c);const value=await work(c);committing=true;await c.commit();return value;}
 catch(e){if(committing){discard=true;c.destroy();throw Object.assign(Error('交易結果不明，請查詢原請求，勿重試'),{code:'COMMERCE_COMMIT_UNKNOWN',status:503,outcome:'unknown',retryAllowed:false});}
  try{await c.rollback();}catch{discard=true;c.destroy();throw Object.assign(Error('回滾結果不明，請停止操作'),{code:'COMMERCE_ROLLBACK_UNKNOWN',status:503,outcome:'unknown',retryAllowed:false});}throw e;
 }finally{if(!discard)c.release();}
}
async function idempotent(c,actor,action,key,input,work){
 key=P.key(key);const scope='commerce:'+action+':'+actor.id,hash=V.digest(input);let inserted=true;
 try{await c.query('INSERT INTO order_requests(scope,request_key,payload_hash) VALUES(?,?,?)',[scope,key,hash]);}catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;inserted=false;}
 const [[r]]=await c.query('SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE',[scope,key]);
 if(!r||r.payload_hash!==hash)P.fail('COMMERCE_REQUEST_CONFLICT','相同請求鍵不可對應不同內容',409);
 if(r.result_json)return {...(typeof r.result_json==='string'?JSON.parse(r.result_json):r.result_json),replayed:true};
 if(!inserted)P.fail('COMMERCE_REQUEST_UNKNOWN','原請求結果尚未確認',503);
 const result=await work();await c.query('UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?',[JSON.stringify(result),scope,key]);return {...result,replayed:false};
}
async function locked(c,id,actor){
 const [[order]]=await c.query('SELECT * FROM orders WHERE id=? FOR UPDATE',[V.id(String(id),'sku')]);
 if(!order||actor&&actor.role!=='admin'&&String(order.user_id)!==String(actor.id))P.fail('ORDER_NOT_FOUND','找不到訂單',404);
 const [[terms]]=await c.query('SELECT t.*,CAST(t.version AS CHAR) AS version'+dateColumns('t',['created_at','payment_due_at','reported_at','bank_received_at','completed_at'])+' FROM commerce_order_terms t WHERE order_id=? FOR UPDATE',[id]);
 if(!terms||terms.policy_version!==P.VERSION)P.fail('COMMERCE_ORDER_NOT_SUPPORTED','此訂單不屬於本版上線流程，請人工覆核',409);
 return {order,terms};
}
async function audit(c,actor,orderId,action,details){await c.query('INSERT INTO commerce_admin_audit(actor_id,order_id,action,details,created_at) VALUES(?,?,?,?,UTC_TIMESTAMP(3))',[actor.id,orderId,action,JSON.stringify(details)]);}
module.exports={CONTRACT,CHECKS,dateColumns,assertSchema,transaction,idempotent,locked,audit,AUDIT_BODY,assertAuditProtection,auditBodyMatches,assertAuditDefinitions};
