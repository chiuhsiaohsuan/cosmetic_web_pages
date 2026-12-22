'use strict';
const P=require('./commerce-policy'),V=require('./sku-validation'),S=require('./commerce-store');
async function schema(c){
 const [cols]=await c.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='service_resource_qualifications'");
 for(const name of ['resource_id','product_id','is_active','version'])if(!cols.some(r=>r.COLUMN_NAME===name))P.fail('QUALIFICATION_SCHEMA_NOT_READY','服務資源資格結構尚未核准',503);
 const [checks]=await c.query("SELECT ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='service_resource_qualifications' AND CONSTRAINT_NAME='chk_service_qualification_values'");
 if(checks.length!==1||checks[0].ENFORCED!=='YES')P.fail('QUALIFICATION_SCHEMA_NOT_READY','服務資源資格約束尚未啟用',503);
 const [keys]=await c.query("SELECT COLUMN_NAME,SEQ_IN_INDEX,NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='service_resource_qualifications' AND INDEX_NAME='PRIMARY' ORDER BY SEQ_IN_INDEX");
 if(keys.length!==2||keys[0].COLUMN_NAME!=='resource_id'||keys[1].COLUMN_NAME!=='product_id'||keys.some(k=>Number(k.NON_UNIQUE)!==0))P.fail('QUALIFICATION_SCHEMA_NOT_READY','服務資源資格唯一約束尚未核准',503);
 const [foreign]=await c.query("SELECT COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='service_resource_qualifications' AND CONSTRAINT_NAME IN ('fk_service_qualification_resource','fk_service_qualification_product')");
 if(foreign.length!==2||!foreign.some(k=>k.COLUMN_NAME==='resource_id'&&k.REFERENCED_TABLE_NAME==='service_schedule_resources'&&k.REFERENCED_COLUMN_NAME==='id')||!foreign.some(k=>k.COLUMN_NAME==='product_id'&&k.REFERENCED_TABLE_NAME==='products'&&k.REFERENCED_COLUMN_NAME==='id'))P.fail('QUALIFICATION_SCHEMA_NOT_READY','服務資源資格外鍵尚未核准',503);
}
async function allowed(c,resourceId,productId,{lock=false}={}){const [[row]]=await c.query('SELECT is_active FROM service_resource_qualifications WHERE resource_id=? AND product_id=?'+(lock?' FOR SHARE':''),[V.id(String(resourceId)),V.id(String(productId))]);return Number(row?.is_active)===1;}
async function assertAllowed(c,resourceId,productId){if(!await allowed(c,resourceId,productId,{lock:true}))P.fail('RESOURCE_NOT_QUALIFIED','此服務資源未開放承接該療程，請選擇其他時段',409);}
async function save(c,actor,body,{holdsEnabled=false,now=new Date(),clock=()=>now}={}){
 if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);
 const resourceId=V.id(body.resourceId),productId=V.id(body.productId);if(typeof body.active!=='boolean')P.fail('QUALIFICATION_INVALID','資格狀態必須為布林值');
 const {removable}=await require('./service-schedule').schema(c);
 await require('./service-schedule').lockResources(c,[resourceId],{active:removable&&body.active});now=P.utc(clock());
 const [[product]]=await c.query("SELECT p.id FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND f.product_kind='service' FOR SHARE",[productId]);if(!product)P.fail('SERVICE_NOT_FOUND','找不到療程',404);
 const [[old]]=await c.query('SELECT CAST(version AS CHAR) AS version FROM service_resource_qualifications WHERE resource_id=? AND product_id=? FOR UPDATE',[resourceId,productId]);
 if(old?String(body.expectedVersion)!==old.version:body.expectedVersion!==null)P.fail('QUALIFICATION_CONFLICT','資格設定已變更，請重新載入',409);
 if(!body.active){
  const [[appointments]]=await c.query("SELECT COUNT(*) AS n FROM service_appointments a JOIN service_schedule_slots s ON s.id=a.slot_id JOIN service_entitlements e ON e.order_id=a.order_id WHERE s.resource_id=? AND e.product_id=? AND a.status='scheduled' AND a.ends_at>?",[resourceId,productId,P.sqlDate(now)]);
  let reserved=Number(appointments.n);
  if(holdsEnabled){const [[pending]]=await c.query("SELECT COUNT(*) AS n FROM service_booking_requests r JOIN service_schedule_slots s ON s.id=r.slot_id JOIN service_entitlements e ON e.order_id=r.order_id WHERE s.resource_id=? AND e.product_id=? AND r.status='pending' AND r.expires_at>?",[resourceId,productId,P.sqlDate(now)]);reserved+=Number(pending.n);}
  if(reserved>0)P.fail('QUALIFICATION_RESERVED','尚有未結束預約或有效暫占，請先處理後再停用資格',409);
 }
 if(old)await c.query('UPDATE service_resource_qualifications SET is_active=?,version=version+1 WHERE resource_id=? AND product_id=?',[body.active?1:0,resourceId,productId]);
 else await c.query('INSERT INTO service_resource_qualifications(resource_id,product_id,is_active) VALUES(?,?,?)',[resourceId,productId,body.active?1:0]);
 await S.audit(c,actor,null,'set_resource_qualification',{resourceId,productId,active:body.active});return {resourceId,productId,active:body.active};
}
module.exports={schema,allowed,assertAllowed,save};
