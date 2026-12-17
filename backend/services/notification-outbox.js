const crypto=require('node:crypto');
const {settings,hash}=require('./line');
const {officialPolicy}=require('./line-official-policy');
const uuid=()=>crypto.randomUUID();
function shipmentMessage(order,shipment,site){
  let link=null;
  try{const u=new URL('/orders',site);if(u.protocol==='https:'||(process.env.NODE_ENV==='test'&&['127.0.0.1','localhost'].includes(u.hostname)))link=u.href;}catch{}
  return {link,payload:{type:'text',text:`您的訂單 ${order.order_no||('#'+order.id)} 已出貨\n宅配公司：${shipment.carrier_name}\n託運單號：${shipment.tracking_number}\n登入官網查詢：${link||'尚未設定'}`}};
}
function shipmentEligibility({user,binding,link}){
  if(!user||user.status!=='active'||user.is_deleted)return {eligible:false,reason:'member_inactive'};
  if(!binding?.line_user_id)return {eligible:false,reason:'member_unbound'};
  if(!binding.notifications_enabled)return {eligible:false,reason:'notifications_disabled'};
  if(!binding.consent_at)return {eligible:false,reason:'consent_missing'};
  if(binding.blocked)return {eligible:false,reason:'official_account_blocked'};
  if(!link)return {eligible:false,reason:'site_url_unavailable'};
  return {eligible:true,reason:null};
}
// Called only inside the order transaction, after dispatch changes, before commit.
async function enqueueShipment(c,order,shipment,{senderMode}={}) {
  // Release notifications are emitted by the transactional in-app event bridge.
  if(require('./commerce-policy').enabled())return;
  // Explicit internal modes keep the P3 harness unchanged. Browser routes pass no mode.
  const official=senderMode===undefined?officialPolicy():{enabled:false};
  senderMode??=official.enabled?'line':'mock';
  if(!['mock','line'].includes(senderMode))throw Error('Invalid outbox sender mode');
  const eventKey=`shipment:${shipment.id}:dispatched`;
  // Caller holds the order/shipment locks. Preserve any legacy event verbatim;
  // changing the key spelling must never create a second event for that shipment.
  const [[existing]]=await c.query('SELECT id FROM notification_outbox WHERE event_key IN (?,?,?) LIMIT 1',[eventKey,eventKey+':v1',`shipment:${shipment.id}`]);
  if(existing)return;
  let b;
  let u;
  if(order.user_id!=null) {
    [[u]]=await c.query('SELECT id,status,is_deleted FROM users WHERE id=? FOR UPDATE',[order.user_id]);
    const [[row]]=await c.query('SELECT * FROM line_bindings WHERE user_id=? FOR UPDATE',[order.user_id]);
    b=row;
  }
  const cfg=settings(),notice=shipmentMessage(order,shipment,cfg.site),eligibility=shipmentEligibility({user:u,binding:b,link:notice.link});
  if(official.enabled){
    const [[identity]]=await c.query('SELECT DATABASE() AS database_name,@@server_uuid AS server_uuid');
    if(identity.database_name!==official.database||identity.server_uuid!==official.serverUuid)throw Error('official_line_database_mismatch');
    if(Date.now()<Date.parse(official.activatedAt))throw Error('official_line_activation_not_started');
    if(!b?.friendship_confirmed_at){eligibility.eligible=false;eligibility.reason='friendship_not_confirmed';}
    notice.payload._notification={source:'official-site-v1',activationId:official.activationId,createdAt:new Date().toISOString()};
  }
  await c.query("INSERT INTO notification_outbox(event_key,order_id,user_id,recipient_id,binding_version,payload,sender_mode,status,retry_key,last_result) VALUES(?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE event_key=event_key",[
    eventKey,order.id,order.user_id,b?.line_user_id||null,b?.binding_version||null,JSON.stringify(notice.payload),senderMode,eligibility.eligible?'pending':'cancelled',uuid(),eligibility.reason
  ]);
}
function worker({pool,transaction,sender,now=()=>Date.now()}) {
  if(!sender||sender.mode!=='mock') throw Error('Phase one permits mock sender only');
  async function claim() {
    return transaction(async c=>{
      const [[row]]=await c.query("SELECT * FROM notification_outbox WHERE sender_mode='mock' AND ((status IN ('pending','retry') AND available_at<=NOW(3)) OR (status='processing' AND lease_until<=NOW(3))) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED");
      if(!row) return null;
      if(row.lease_token) await c.query("UPDATE notification_attempts SET outcome='lease_expired',finished_at=NOW(3) WHERE lease_token=? AND outcome='started'",[row.lease_token]);
      if(row.first_attempt_at&&(now()-new Date(row.first_attempt_at).getTime()>=23*3600000||row.attempts>=8)) {
        await c.query("UPDATE notification_outbox SET status='uncertain',last_result='retry_budget_or_window_exhausted',lease_token=NULL,lease_until=NULL,finished_at=NOW(3) WHERE id=?",[row.id]);
        return {terminal:true,id:row.id};
      }
      const token=uuid();
      await c.query("UPDATE notification_outbox SET status='processing',attempts=attempts+1,lease_token=?,lease_until=DATE_ADD(NOW(3),INTERVAL 60 SECOND),first_attempt_at=COALESCE(first_attempt_at,NOW(3)) WHERE id=?",[token,row.id]);
      await c.query("INSERT INTO notification_attempts(outbox_id,lease_token,sender_mode) VALUES(?,?,'mock')",[row.id,token]);
      return {...row,lease_token:token,attempts:row.attempts+1};
    });
  }
  async function finish(row,status,result,httpStatus=null,requestId=null) {
    await transaction(async c=>{
      await c.query('UPDATE notification_attempts SET outcome=?,http_status=?,request_id=?,finished_at=NOW(3) WHERE lease_token=?',[result,httpStatus,requestId,row.lease_token]);
      const delay=Math.min(3600,30*2**Math.min(row.attempts-1,7));
      await c.query("UPDATE notification_outbox SET status=?,last_result=?,lease_token=NULL,lease_until=NULL,available_at=DATE_ADD(NOW(3),INTERVAL ? SECOND),finished_at=IF(?='retry',NULL,NOW(3)) WHERE id=? AND status='processing' AND lease_token=?",[status,result,delay,status,row.id,row.lease_token]);
    });
  }
  async function deliver(row) {
    if(!row||row.terminal) return row;
    // Fresh DB read directly before sender; never use a cached subscription.
    const [[current]]=await pool.query("SELECT n.status,n.lease_token,n.lease_until>NOW(3) AS leased,b.line_user_id,b.binding_version,b.notifications_enabled,b.consent_at,b.blocked,u.status AS user_status,u.is_deleted FROM notification_outbox n LEFT JOIN line_bindings b ON b.user_id=n.user_id LEFT JOIN users u ON u.id=n.user_id WHERE n.id=?",[row.id]);
    if(current.status!=='processing'||current.lease_token!==row.lease_token||!current.leased) return {id:row.id,stale:true};
    if(current.user_status!=='active'||current.is_deleted||!current.notifications_enabled||!current.consent_at||current.blocked||current.line_user_id!==row.recipient_id||current.binding_version!==row.binding_version) {
      await finish(row,'cancelled','recipient_no_longer_eligible');return {id:row.id,status:'cancelled'};
    }
    const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;
    const request={headers:{'X-Line-Retry-Key':row.retry_key},body:{to:row.recipient_id,messages:[payload]}};
    let result;
    try { result=await sender.send(request); } catch { result={status:0}; }
    let status='dead',outcome='permanent_failure';
    if(result.status>=200&&result.status<300) {status='simulated';outcome='mock_accepted';}
    else if(result.status===409&&result.acceptedRequestId) {status='simulated';outcome='mock_already_accepted';}
    else if(result.status===0||result.status>=500) {status='retry';outcome='uncertain_retry';}
    await finish(row,status,outcome,result.status||null,result.acceptedRequestId||result.requestId||null);
    return {id:row.id,status,mode:'mock'};
  }
  return {claim,deliver,async tick(){return deliver(await claim());}};
}
// Durable mock ledger models acceptance followed by a lost network response.
function mockSender(pool,{scenario='success'}={}) {
  if(!['success','timeout','server_error','permanent','accepted_timeout'].includes(scenario)) throw Error('Invalid mock scenario');
  return {mode:'mock',async send(request) {
    if(scenario==='timeout') throw Error('mock timeout');
    if(scenario==='server_error') return {status:503};
    if(scenario==='permanent') return {status:400};
    const key=request.headers['X-Line-Retry-Key'],digest=hash(JSON.stringify(request.body)),id=uuid();
    const [r]=await pool.query('INSERT IGNORE INTO notification_mock_receipts(retry_key,request_hash,request_id) VALUES(?,?,?)',[key,digest,id]);
    const [[receipt]]=await pool.query('SELECT * FROM notification_mock_receipts WHERE retry_key=?',[key]);
    if(receipt.request_hash!==digest) throw Error('Mock retry payload changed');
    if(!r.affectedRows) return {status:409,acceptedRequestId:receipt.request_id};
    if(scenario==='accepted_timeout') throw Error('mock response lost after acceptance');
    return {status:200,requestId:id};
  }};
}
module.exports={enqueueShipment,shipmentMessage,shipmentEligibility,worker,mockSender};
