'use strict';
const P=require('./commerce-policy'),V=require('./sku-validation'),S=require('./commerce-store'),B=require('./service-schedule'),N=require('./commerce-notifications');
const HOLD_MS=24*3600000;
function member(actor){if(actor.role!=='member')P.fail('MEMBER_REQUIRED','需要會員權限',403);}
function effectiveStatus(row,now=new Date()){return row.status==='pending'&&Date.parse(P.fromSql(row.expires_at))<=now.getTime()?'expired':row.status;}
function expiry(now,slotStart){const end=new Date(Math.min(now.getTime()+HOLD_MS,Date.parse(P.fromSql(slotStart))));if(end<=now)P.fail('SLOT_STARTED','時段已開始，無法申請',409);return end;}
async function schema(c){await B.schema(c);
 const [cols]=await c.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='service_booking_requests'");
 for(const name of ['id','order_id','user_id','slot_id','starts_at','ends_at','status','expires_at','created_at','updated_at','version','expected_appointment_version','appointment_id','active_order_id','decision_reason'])if(!cols.some(r=>r.COLUMN_NAME===name))P.fail('BOOKING_REQUEST_SCHEMA_NOT_READY','會員預約申請結構尚未核准',503);
 const [checks]=await c.query("SELECT CONSTRAINT_NAME,ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='service_booking_requests' AND CONSTRAINT_NAME IN ('chk_booking_request_time','chk_booking_request_approved')");
 if(checks.length!==2||!checks.every(r=>r.ENFORCED==='YES'))P.fail('BOOKING_REQUEST_SCHEMA_NOT_READY','預約申請約束尚未啟用',503);
 const [indexes]=await c.query("SELECT COLUMN_NAME,NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='service_booking_requests' AND INDEX_NAME='uq_booking_pending_order'");
 if(indexes.length!==1||indexes[0].COLUMN_NAME!=='active_order_id'||Number(indexes[0].NON_UNIQUE)!==0)P.fail('BOOKING_REQUEST_SCHEMA_NOT_READY','待確認申請唯一約束尚未核准',503);
}
async function eligible(c,actor,orderId){const {order,terms}=await S.locked(c,orderId,actor);
 if(String(order.user_id)!==String(actor.id)&&actor.role!=='admin')P.fail('ORDER_NOT_FOUND','找不到訂單',404);
 if(terms.kind!=='service'||order.payment_status!=='已付款'||order.order_status!=='已成立'||terms.refund_state!=='none'||await require('./commerce-points').openRefunds(c,orderId))P.fail('BOOKING_NOT_ALLOWED','此療程尚未付款、已退款或正在處理退款',409);
 const [[entitlement]]=await c.query('SELECT status,product_id FROM service_entitlements WHERE order_id=? FOR UPDATE',[orderId]);
 if(!entitlement||entitlement.status!=='available')P.fail('BOOKING_NOT_ALLOWED','此療程已有預約或尚不可預約，改期請聯絡客服',409);
 const [[old]]=await c.query('SELECT CAST(version AS CHAR) AS version,status FROM service_appointments WHERE order_id=? FOR UPDATE',[orderId]);
 // A completed row on an available order is a 包堂 session already done (080): the next session is booked on it.
 if(old?.status==='scheduled')P.fail('BOOKING_NOT_ALLOWED','此療程已有預約',409);
 return {order,productId:String(entitlement.product_id),appointmentVersion:old?.version??null};
}
async function submit(c,actor,body,now=new Date(),{clock=()=>now}={}){member(actor);await schema(c);const orderId=V.id(body.orderId),slotId=V.id(body.slotId),qualified=await eligible(c,actor,orderId);
 const [pending]=await c.query("SELECT r.*,CAST(r.id AS CHAR) AS id FROM service_booking_requests r WHERE order_id=? AND status='pending' FOR UPDATE",[orderId]);
 now=P.utc(clock());
 if(pending.some(r=>effectiveStatus(r,now)==='pending'))P.fail('BOOKING_ALREADY_PENDING','此療程已有待確認申請',409);
 const target=await B.slotRow(c,slotId),resources=[target.resource_id];
 for(const row of pending)resources.push((await B.slotRow(c,row.slot_id)).resource_id);
 await B.lockResources(c,resources);now=P.utc(clock());const slot=await B.slotRow(c,slotId);
 for(const row of pending)await c.query("UPDATE service_booking_requests SET status='expired',version=version+1,updated_at=? WHERE id=?",[P.sqlDate(now),row.id]);
 const expires=expiry(now,slot.starts_at);
 if(slot.status!=='open')P.fail('SLOT_NOT_AVAILABLE','此時段已關閉',409);
 await require('./service-resource-qualifications').assertAllowed(c,slot.resource_id,qualified.productId);
 const [[rule]]=await c.query('SELECT duration_minutes,buffer_before_minutes,buffer_after_minutes FROM service_schedule_rules WHERE product_id=? FOR SHARE',[qualified.productId]);if(!rule)P.fail('SERVICE_DURATION_REQUIRED','此療程尚未設定預約時間',409);
 const times=B.treatmentTimes(slot,rule);
 if(await B.used(c,slot,null,{holdsEnabled:true,now})>=Number(slot.capacity))P.fail('SLOT_FULL','此時段已額滿',409);
 const [r]=await c.query('INSERT INTO service_booking_requests(order_id,user_id,slot_id,starts_at,ends_at,expected_appointment_version,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',[orderId,actor.id,slotId,P.sqlDate(times.startsAt),P.sqlDate(times.endsAt),qualified.appointmentVersion,P.sqlDate(expires),P.sqlDate(now),P.sqlDate(now)]);
 const id=await require('./sku-repository').lastId(c);
 await N.enqueue(c,{userId:actor.id,kind:'booking_request_received',eventKey:'booking:'+id+':received',details:{orderId,requestId:id,expiresAt:expires.toISOString()}});
 await S.audit(c,actor,orderId,'submit_booking_request',{requestId:id,slotId,expiresAt:expires.toISOString()});
 return {id,status:'pending',expiresAt:expires.toISOString()};
}
async function decide(c,actor,id,body,now=new Date(),{cancel=false,clock=()=>now}={}){await schema(c);id=V.id(id);
 if(cancel)member(actor);else if(actor.role!=='admin')P.fail('ADMIN_REQUIRED','需要管理員權限',403);
 const [[identity]]=await c.query('SELECT order_id,user_id FROM service_booking_requests WHERE id=?',[id]);if(!identity||cancel&&String(identity.user_id)!==String(actor.id))P.fail('BOOKING_REQUEST_NOT_FOUND','找不到預約申請',404);
 await S.locked(c,String(identity.order_id),actor);
 const [[row]]=await c.query('SELECT r.*,CAST(r.id AS CHAR) AS id,CAST(r.version AS CHAR) AS version,CAST(r.expected_appointment_version AS CHAR) AS expected_appointment_version'+S.dateColumns('r',['starts_at','ends_at','expires_at'])+' FROM service_booking_requests r WHERE id=? FOR UPDATE',[id]);
 if(String(body.expectedVersion)!==row.version)P.fail('BOOKING_REQUEST_CONFLICT','申請已變更，請重新載入',409);
 if(row.status!=='pending')P.fail('BOOKING_REQUEST_DECIDED','申請已處理，不可重複變更',409);
 const slot=await B.slotRow(c,row.slot_id),resources=[slot.resource_id];
 // The order lock serializes all writers of this order's appointment. Collect
 // BOTH resources before locking either; appointment() later reuses these locks.
 const [[previous]]=await c.query('SELECT slot_id FROM service_appointments WHERE order_id=?',[row.order_id]);
 if(previous?.slot_id)resources.push((await B.slotRow(c,previous.slot_id)).resource_id);
 await B.lockResources(c,resources);
 // A request may expire while waiting for a resource lock. Routes supply a live
 // clock; fixed clocks in offline tests keep boundary cases deterministic.
 now=P.utc(clock());
 let status=effectiveStatus(row,now),appointment=null,reason=null;
 if(status!=='expired'){
  if(cancel)status='cancelled';
  else if(body.approved===true){
   await eligible(c,actor,String(row.order_id));
   appointment=await require('./commerce-services').appointment(c,actor,String(row.order_id),{slotId:String(row.slot_id),startsAt:P.fromSql(row.starts_at),endsAt:P.fromSql(row.ends_at),expectedVersion:row.expected_appointment_version,cancel:false},now,{slotsEnabled:true,holdsEnabled:true,excludeRequestId:id});status='approved';
  }else if(body.approved===false){reason=V.text(body.reason,300);status='rejected';}
  else P.fail('BOOKING_DECISION_INVALID','請選擇核准或拒絕');
 }
 await c.query('UPDATE service_booking_requests SET status=?,decision_reason=?,appointment_id=?,version=version+1,updated_at=? WHERE id=?',[status,reason,appointment?.appointmentId??null,P.sqlDate(now),id]);
 if(status==='rejected'||status==='cancelled')await N.enqueue(c,{userId:row.user_id,kind:'booking_request_'+status,eventKey:'booking:'+id+':'+status,details:{orderId:String(row.order_id),requestId:id}});
 await S.audit(c,actor,row.order_id,'decide_booking_request',{requestId:id,status,reason});return {id,status,appointmentId:appointment?.appointmentId??null};
}
async function list(c,actor,now=new Date()){await schema(c);const admin=actor.role==='admin';if(!admin)member(actor);
 const [rows]=await c.query('SELECT r.*,CAST(r.id AS CHAR) AS id,CAST(r.order_id AS CHAR) AS order_id,CAST(r.slot_id AS CHAR) AS slot_id,CAST(r.version AS CHAR) AS version'+S.dateColumns('r',['starts_at','ends_at','created_at','updated_at','expires_at'])+' FROM service_booking_requests r'+(admin?'':' WHERE r.user_id=?')+' ORDER BY r.id DESC LIMIT 100',admin?[]:[actor.id]);return {items:rows.map(r=>({...r,status:effectiveStatus(r,now),starts_at:P.fromSql(r.starts_at),ends_at:P.fromSql(r.ends_at),expires_at:P.fromSql(r.expires_at)}))};
}
async function choices(c,actor,orderId,now=new Date()){member(actor);await schema(c);const qualified=await eligible(c,actor,V.id(orderId));
 const [[rule]]=await c.query('SELECT duration_minutes,buffer_before_minutes,buffer_after_minutes FROM service_schedule_rules WHERE product_id=? FOR SHARE',[qualified.productId]);if(!rule)P.fail('SERVICE_DURATION_REQUIRED','此療程尚未設定預約時間',409);
 const [slots]=await c.query("SELECT s.*,CAST(s.id AS CHAR) AS id"+S.dateColumns('s',['starts_at','ends_at'])+" FROM service_schedule_slots s WHERE s.status='open' AND s.starts_at>? ORDER BY s.starts_at LIMIT 100",[P.sqlDate(now)]),items=[];
 for(const slot of slots){if(!await require('./service-resource-qualifications').allowed(c,slot.resource_id,qualified.productId))continue;let times;try{times=B.treatmentTimes(slot,rule);}catch(e){if(e.code==='SERVICE_DURATION_DOES_NOT_FIT')continue;throw e;}const remaining=Number(slot.capacity)-await B.used(c,slot,null,{holdsEnabled:true,now});if(remaining>0)items.push({id:slot.id,...times,remaining});}
 return {items,holdHours:24};
}
module.exports={schema,submit,decide,list,choices,eligible,effectiveStatus,expiry,HOLD_MS};
