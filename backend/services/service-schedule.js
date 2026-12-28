'use strict';
const P=require('./commerce-policy'),V=require('./sku-validation'),S=require('./commerce-store');
function admin(actor){if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);}
function capacity(value){if(!Number.isInteger(value)||value<1||value>20)P.fail('SLOT_CAPACITY_INVALID','容量須為 1 至 20 的整數');return value;}
function interval(body,now){const start=P.utc(body.startsAt),end=P.utc(body.endsAt);if(start<=now||end<=start||end-start>86400000)P.fail('SLOT_TIME_INVALID','時段須在未來且不超過一天');return {start,end};}
async function schema(c){
 const [rows]=await c.query("SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('service_schedule_resources','service_schedule_slots','service_schedule_rules','service_appointments')");
 for(const [table,columns]of Object.entries({service_schedule_rules:['product_id','duration_minutes','buffer_before_minutes','buffer_after_minutes','version'],service_schedule_resources:['id','name'],service_schedule_slots:['id','resource_id','starts_at','ends_at','capacity','status','version'],service_appointments:['slot_id']}))for(const column of columns)if(!rows.some(r=>r.TABLE_NAME===table&&r.COLUMN_NAME===column))P.fail('SCHEDULE_SCHEMA_NOT_READY','預約時段結構尚未核准',503);
 const [checks]=await c.query("SELECT CONSTRAINT_NAME,ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='service_schedule_slots' AND CONSTRAINT_NAME='chk_service_slot_values'");
 if(checks.length!==1||checks[0].ENFORCED!=='YES')P.fail('SCHEDULE_SCHEMA_NOT_READY','時段約束尚未啟用',503);
 const [ruleChecks]=await c.query("SELECT ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='service_schedule_rules' AND CONSTRAINT_NAME='chk_service_rule_minutes'");
 if(ruleChecks.length!==1||ruleChecks[0].ENFORCED!=='YES')P.fail('SCHEDULE_SCHEMA_NOT_READY','療程時間約束尚未啟用',503);
 const [keys]=await c.query("SELECT TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_NAME IN ('fk_service_slot_resource','fk_service_appointment_slot')");
 if(keys.length!==2||!keys.some(k=>k.TABLE_NAME==='service_schedule_slots'&&k.COLUMN_NAME==='resource_id'&&k.REFERENCED_TABLE_NAME==='service_schedule_resources'&&k.REFERENCED_COLUMN_NAME==='id')||!keys.some(k=>k.TABLE_NAME==='service_appointments'&&k.COLUMN_NAME==='slot_id'&&k.REFERENCED_TABLE_NAME==='service_schedule_slots'&&k.REFERENCED_COLUMN_NAME==='id'))P.fail('SCHEDULE_SCHEMA_NOT_READY','時段外鍵尚未核准',503);
 const [ruleKeys]=await c.query("SELECT COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='service_schedule_rules' AND CONSTRAINT_NAME='fk_service_rule_product'");
 if(ruleKeys.length!==1||ruleKeys[0].COLUMN_NAME!=='product_id'||ruleKeys[0].REFERENCED_TABLE_NAME!=='products'||ruleKeys[0].REFERENCED_COLUMN_NAME!=='id')P.fail('SCHEDULE_SCHEMA_NOT_READY','療程時間外鍵尚未核准',503);
 await require('./service-resource-qualifications').schema(c);
 // 079: a removed 服務人員 keeps its row (past slots and appointments point at it) and gets removed_at.
 return {removable:rows.some(r=>r.TABLE_NAME==='service_schedule_resources'&&r.COLUMN_NAME==='removed_at')};
}
async function lockResources(c,ids,{active=false}={}){for(const id of [...new Set(ids.map(String))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1)){const [[r]]=await c.query('SELECT id FROM service_schedule_resources WHERE id=? FOR UPDATE',[id]);if(!r)P.fail('RESOURCE_NOT_FOUND','找不到預約資源',404);
 if(active){const [[x]]=await c.query('SELECT removed_at FROM service_schedule_resources WHERE id=?',[id]);if(x?.removed_at)P.fail('RESOURCE_REMOVED','此服務人員已移除',409);}}}
// active: refuse a removed 服務人員 (pass only once 079 is applied, i.e. schema() said removable).
async function used(c,slot,exclude=null,{holdsEnabled=process.env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',excludeRequestId=null,now=new Date()}={}){
 // Legacy, unassigned appointments conservatively occupy every overlapping resource.
 const [[r]]=await c.query("SELECT COUNT(*) AS n FROM service_appointments WHERE status='scheduled' AND (? IS NULL OR id<>?) AND (slot_id=? OR (slot_id IS NULL AND starts_at<? AND ends_at>?))",[exclude,exclude,slot.id,P.sqlDate(P.fromSql(slot.ends_at)),P.sqlDate(P.fromSql(slot.starts_at))]);
 if(!holdsEnabled)return Number(r.n);
 const [[holds]]=await c.query("SELECT COUNT(*) AS n FROM service_booking_requests WHERE slot_id=? AND status='pending' AND expires_at>? AND (? IS NULL OR id<>?)",[slot.id,P.sqlDate(now),excludeRequestId,excludeRequestId]);return Number(r.n)+Number(holds.n);
}
async function list(c,actor,options={}){admin(actor);const {removable}=await schema(c);
 const [resources]=await c.query('SELECT CAST(id AS CHAR) AS id,name'+(removable?',removed_at IS NOT NULL AS removed':',0 AS removed')+' FROM service_schedule_resources ORDER BY id LIMIT 100');
 for(const r of resources)r.removed=Number(r.removed)===1;
 const [slots]=await c.query('SELECT s.*,CAST(s.id AS CHAR) AS id,CAST(s.resource_id AS CHAR) AS resource_id,CAST(s.version AS CHAR) AS version'+S.dateColumns('s',['starts_at','ends_at'])+' FROM service_schedule_slots s ORDER BY starts_at DESC LIMIT 200');
 for(const slot of slots){slot.starts_at=P.fromSql(slot.starts_at);slot.ends_at=P.fromSql(slot.ends_at);slot.reserved=await used(c,slot,null,options);}
 const [rules]=await c.query('SELECT r.*,CAST(r.product_id AS CHAR) AS product_id,CAST(r.version AS CHAR) AS version,p.name FROM service_schedule_rules r JOIN products p ON p.id=r.product_id ORDER BY r.product_id LIMIT 100');
 const [qualifications]=await c.query('SELECT CAST(resource_id AS CHAR) AS resource_id,CAST(product_id AS CHAR) AS product_id,is_active,CAST(version AS CHAR) AS version FROM service_resource_qualifications ORDER BY resource_id,product_id LIMIT 1000');
 return {resources,slots,rules,qualifications};
}
async function createResource(c,actor,body){admin(actor);const {removable}=await schema(c);const name=V.text(body.name,100);
 if(removable){const [[same]]=await c.query('SELECT CAST(id AS CHAR) AS id,removed_at FROM service_schedule_resources WHERE name=? FOR UPDATE',[name]);
  if(same&&!same.removed_at)P.fail('RESOURCE_NAME_TAKEN','已有同名的服務人員',409);
  // Adding a removed name again brings that person back; their 可承接療程 stay off until ticked again.
  if(same){await c.query('UPDATE service_schedule_resources SET removed_at=NULL WHERE id=?',[same.id]);await S.audit(c,actor,null,'restore_booking_resource',{resourceId:same.id,name});return {id:same.id,restored:true};}}
 const [r]=await c.query('INSERT INTO service_schedule_resources(name) VALUES(?)',[name]);await S.audit(c,actor,null,'create_booking_resource',{resourceId:String(r.insertId),name});return {id:String(r.insertId)};}
async function createSlot(c,actor,body,now=new Date()){admin(actor);const {removable}=await schema(c);const {start,end}=interval(body,now),resourceId=V.id(body.resourceId),count=capacity(body.capacity);
 await lockResources(c,[resourceId],{active:removable});
 const [overlap]=await c.query('SELECT id FROM service_schedule_slots WHERE resource_id=? AND starts_at<? AND ends_at>? LIMIT 1',[resourceId,P.sqlDate(end),P.sqlDate(start)]);
 if(overlap.length)P.fail('SLOT_OVERLAP','此資源已有重疊時段；請調整時間或開關原時段',409);
 const [r]=await c.query('INSERT INTO service_schedule_slots(resource_id,starts_at,ends_at,capacity) VALUES(?,?,?,?)',[resourceId,P.sqlDate(start),P.sqlDate(end),count]);await S.audit(c,actor,null,'create_booking_slot',{slotId:String(r.insertId),resourceId});return {id:String(r.insertId)};
}
async function slotRow(c,id){const [[s]]=await c.query('SELECT s.*,CAST(s.id AS CHAR) AS id,CAST(s.resource_id AS CHAR) AS resource_id,CAST(s.version AS CHAR) AS version'+S.dateColumns('s',['starts_at','ends_at'])+' FROM service_schedule_slots s WHERE s.id=?',[V.id(String(id))]);if(!s)P.fail('SLOT_NOT_FOUND','找不到預約時段',404);return s;}
async function changeSlot(c,actor,id,body,options={}){admin(actor);const {removable}=await schema(c);const initial=await slotRow(c,id);await lockResources(c,[initial.resource_id],{active:removable&&body.status==='open'});const slot=await slotRow(c,id);
 if(String(body.expectedVersion)!==String(slot.version))P.fail('SLOT_VERSION_CONFLICT','時段已變更，請重新載入',409);
 if(!['open','closed'].includes(body.status))P.fail('SLOT_STATUS_INVALID','時段狀態不正確');const count=capacity(body.capacity);
 if(count<await used(c,slot,null,options))P.fail('SLOT_CAPACITY_RESERVED','不可將容量縮減至低於既有預約',409);
 await c.query('UPDATE service_schedule_slots SET status=?,capacity=?,version=version+1 WHERE id=?',[body.status,count,slot.id]);await S.audit(c,actor,null,'update_booking_slot',{slotId:slot.id,status:body.status,capacity:count});return {id:slot.id};
}
async function reserve(c,{old,body,start,end,cancel,productId,holdsEnabled,excludeRequestId=null,now=new Date(),clock=()=>now}){
 await schema(c);const target=cancel?null:await slotRow(c,body.slotId),previous=old?.slot_id?await slotRow(c,old.slot_id):null;
 await lockResources(c,[target?.resource_id,previous?.resource_id].filter(Boolean));
 if(cancel)return previous?.id||null;
 now=P.utc(clock());
 const slot=await slotRow(c,target.id);
 if(new Date(P.fromSql(slot.starts_at))<=now||start<=now)P.fail('SLOT_STARTED','時段已開始，請選擇其他時段',409);
 await require('./service-resource-qualifications').assertAllowed(c,slot.resource_id,productId);
 const [[rule]]=await c.query('SELECT duration_minutes,buffer_before_minutes,buffer_after_minutes FROM service_schedule_rules WHERE product_id=? FOR SHARE',[V.id(String(productId))]);
 if(!rule)P.fail('SERVICE_DURATION_REQUIRED','請先設定此療程的時間與緩衝',409);
 const expected=treatmentTimes(slot,rule);
 if(slot.status!=='open'||expected.startsAt!==start.toISOString()||expected.endsAt!==end.toISOString())P.fail('SLOT_NOT_AVAILABLE','時段、療程長度或緩衝不相符，請重新載入',409);
 if(await used(c,slot,old?.id||null,{holdsEnabled,excludeRequestId,now})>=Number(slot.capacity))P.fail('SLOT_FULL','此時段已額滿',409);
 return slot.id;
}
function ruleMinutes(body){const d=body.durationMinutes,b=body.bufferBeforeMinutes,a=body.bufferAfterMinutes;if(!Number.isInteger(d)||d<5||d>480||![b,a].every(x=>Number.isInteger(x)&&x>=0&&x<=120))P.fail('SERVICE_DURATION_INVALID','療程須為 5–480 分鐘，前後緩衝須各為 0–120 分鐘');return {d,b,a};}
function treatmentTimes(slot,rule){const {d,b,a}=ruleMinutes({durationMinutes:Number(rule.duration_minutes),bufferBeforeMinutes:Number(rule.buffer_before_minutes),bufferAfterMinutes:Number(rule.buffer_after_minutes)}),open=Date.parse(P.fromSql(slot.starts_at)),close=Date.parse(P.fromSql(slot.ends_at));if(open+(b+d+a)*60000>close)P.fail('SERVICE_DURATION_DOES_NOT_FIT','此時段無法容納療程及前後緩衝',409);return {startsAt:new Date(open+b*60000).toISOString(),endsAt:new Date(open+(b+d)*60000).toISOString()};}
async function saveRule(c,actor,body){admin(actor);await schema(c);const id=V.id(body.productId),{d,b,a}=ruleMinutes(body);
 const [[product]]=await c.query("SELECT p.id FROM products p JOIN product_families f ON f.id=p.family_id WHERE p.id=? AND f.product_kind='service' FOR UPDATE",[id]);if(!product)P.fail('SERVICE_NOT_FOUND','找不到療程',404);
 const [[old]]=await c.query('SELECT CAST(version AS CHAR) AS version FROM service_schedule_rules WHERE product_id=? FOR UPDATE',[id]);if(old?String(body.expectedVersion)!==old.version:body.expectedVersion!==null)P.fail('SERVICE_RULE_CONFLICT','療程時間已變更，請重新載入',409);
 if(old)await c.query('UPDATE service_schedule_rules SET duration_minutes=?,buffer_before_minutes=?,buffer_after_minutes=?,version=version+1 WHERE product_id=?',[d,b,a,id]);
 else await c.query('INSERT INTO service_schedule_rules(product_id,duration_minutes,buffer_before_minutes,buffer_after_minutes) VALUES(?,?,?,?)',[id,d,b,a]);
 await S.audit(c,actor,null,'update_service_duration',{productId:id,durationMinutes:d,bufferBeforeMinutes:b,bufferAfterMinutes:a});return {productId:id};
}
async function weekly(c,actor,body,now=new Date(),apply=false){admin(actor);const slots=require('./service-weekly-slots').expand(body,now);const {removable}=await schema(c);await lockResources(c,[body.resourceId],{active:removable});
 if(apply&&body.previewHash!==V.digest(slots))P.fail('WEEKLY_PREVIEW_REQUIRED','請先預覽並確認相同的時段清單',409);
 for(const slot of slots){const [rows]=await c.query('SELECT id FROM service_schedule_slots WHERE resource_id=? AND starts_at<? AND ends_at>? LIMIT 1',[slot.resourceId,P.sqlDate(slot.endsAt),P.sqlDate(slot.startsAt)]);if(rows.length)P.fail('SLOT_OVERLAP','批次包含既有時段，未建立任何時段',409);}
 if(!apply)return {slots,count:slots.length,previewHash:V.digest(slots)};
 for(const slot of slots)await c.query('INSERT INTO service_schedule_slots(resource_id,starts_at,ends_at,capacity) VALUES(?,?,?,?)',[slot.resourceId,P.sqlDate(slot.startsAt),P.sqlDate(slot.endsAt),slot.capacity]);
 await S.audit(c,actor,null,'create_weekly_slots',{resourceId:body.resourceId,count:slots.length,fromDate:body.fromDate,toDate:body.toDate});return {count:slots.length};
}
// 移除服務人員 (079): refused while a future slot of theirs holds an appointment or a pending request; otherwise their
// future open slots close, their 可承接療程 switch off and the row is kept (marked removed) for past slots and orders.
async function removeResource(c,actor,id,{holdsEnabled=process.env.SERVICE_BOOKING_REQUESTS_ENABLED==='true',now=new Date()}={}){admin(actor);
 const {removable}=await schema(c);if(!removable)P.fail('RESOURCE_REMOVAL_NOT_READY','資料庫尚未套用 079，暫時無法移除服務人員',409);
 const resourceId=V.id(String(id));await lockResources(c,[resourceId],{active:true});
 const [slots]=await c.query('SELECT s.*,CAST(s.id AS CHAR) AS id'+S.dateColumns('s',['starts_at','ends_at'])+' FROM service_schedule_slots s WHERE s.resource_id=? AND s.ends_at>? FOR UPDATE',[resourceId,P.sqlDate(now)]);
 let busy=0;for(const slot of slots)if(await used(c,slot,null,{holdsEnabled,now})>0)busy++;
 if(busy)P.fail('RESOURCE_HAS_BOOKINGS','此服務人員還有 '+busy+' 個未來時段已有預約或待確認的申請，請先改期或取消後再移除',409);
 const [closed]=await c.query("UPDATE service_schedule_slots SET status='closed',version=version+1 WHERE resource_id=? AND ends_at>? AND status='open'",[resourceId,P.sqlDate(now)]);
 await c.query('UPDATE service_resource_qualifications SET is_active=0,version=version+1 WHERE resource_id=? AND is_active=1',[resourceId]);
 await c.query('UPDATE service_schedule_resources SET removed_at=? WHERE id=?',[P.sqlDate(now),resourceId]);
 await S.audit(c,actor,null,'remove_booking_resource',{resourceId,closedSlots:Number(closed.affectedRows||0)});return {id:resourceId,closedSlots:Number(closed.affectedRows||0)};
}
async function eligibleOrders(c,actor){admin(actor);await schema(c);const [rows]=await c.query("SELECT CAST(o.id AS CHAR) AS id,o.order_no,o.receiver_name,CAST(e.product_id AS CHAR) AS service_product_id,CAST(a.version AS CHAR) AS appointment_version,a.status AS appointment_status"+S.dateColumns('a',['starts_at','ends_at'])+" FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id JOIN service_entitlements e ON e.order_id=o.id LEFT JOIN service_appointments a ON a.order_id=o.id WHERE t.kind='service' AND o.order_status='已成立' AND o.payment_status='已付款' AND t.refund_state='none' AND e.status IN ('available','booked') AND NOT EXISTS (SELECT 1 FROM commerce_refunds r WHERE r.order_id=o.id AND r.status IN ('requested','processing')) ORDER BY o.id DESC LIMIT 100");const sessions=await require('./service-packages').sessionsFor(c,rows.map(r=>r.id));return {items:rows.map(r=>({...r,sessions:sessions.get(r.id)||null}))};}
module.exports={schema,list,createResource,removeResource,createSlot,changeSlot,reserve,capacity,interval,ruleMinutes,treatmentTimes,saveRule,weekly,eligibleOrders,used,lockResources,slotRow};
