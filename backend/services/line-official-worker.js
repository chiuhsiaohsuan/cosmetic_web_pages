'use strict';
const {officialPolicy,sourceReason}=require('./line-official-policy');
const {assertLineSchema}=require('./line-push-schema');
const {createLinePushWorker}=require('./line-push-worker');
const {createLinePushSender}=require('./line-push-sender');
const RIGHTS={users:['SELECT'],orders:['SELECT'],shipments:['SELECT'],line_bindings:['SELECT'],notification_outbox:['SELECT','UPDATE'],notification_attempts:['SELECT','INSERT','UPDATE'],notification_send_reservations:['SELECT','INSERT']};
const FRIENDSHIP_SQL="SELECT column_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='line_bindings' AND column_name='friendship_confirmed_at'";
const IDENTITY_SQL='SELECT DATABASE() AS database_name,VERSION() AS server_version,@@server_uuid AS server_uuid,@@port AS server_port,CURRENT_USER() AS account,CURRENT_ROLE() AS active_roles';
const PICK_SQL=`SELECT n.id FROM notification_outbox n JOIN line_bindings b ON b.user_id=n.user_id
 WHERE n.sender_mode='line' AND n.status='pending' AND n.attempts=0 AND n.first_attempt_at IS NULL
 AND JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$._notification.createdAt'))>=? AND n.available_at<=NOW(3) AND b.friendship_confirmed_at IS NOT NULL
 AND JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$._notification.source'))='official-site-v1'
 AND JSON_UNQUOTE(JSON_EXTRACT(n.payload,'$._notification.activationId'))=?
 AND NOT EXISTS(SELECT 1 FROM notification_send_reservations r WHERE r.retry_key=n.retry_key OR r.outbox_id=n.id)
 AND NOT EXISTS(SELECT 1 FROM notification_attempts a WHERE a.outbox_id=n.id)
 ORDER BY n.id LIMIT 1`;
function assertGrants(rows,database,account){
  const seen={};
  for(const row of rows){
    const grant=String(Object.values(row)[0]);
    if(/^GRANT USAGE ON \*\.\* TO /.test(grant)&&!grant.includes('WITH GRANT OPTION'))continue;
    const m=/^GRANT ([A-Z, ]+) ON `([^`]+)`\.`([^`]+)` TO `([^`]+)`@`([^`]+)`$/.exec(grant);
    if(!m||m[2]!==database||!RIGHTS[m[3]]||`${m[4]}@${m[5]}`!==account)throw Error('official_worker_grants_rejected');
    const rights=m[1].split(', ').sort();
    if(rights.join()!==[...RIGHTS[m[3]]].sort().join()||seen[m[3]])throw Error('official_worker_grants_rejected');
    seen[m[3]]=rights;
  }
  if(Object.keys(seen).length!==Object.keys(RIGHTS).length)throw Error('official_worker_grants_incomplete');
}
async function assertOfficialReady(query,policy,env){
  const [[s]]=await query(IDENTITY_SQL);
  if(s.database_name!==policy.database||s.server_uuid!==policy.serverUuid||!/^8\./.test(s.server_version)||
    Number(s.server_port)!==Number(env.DB_PORT)||!env.DB_USER||env.DB_USER==='root'||
    !s.account?.startsWith(env.DB_USER+'@')||s.active_roles!=='NONE')throw Error('official_worker_identity_mismatch');
  await assertLineSchema(query);
  const [[f]]=await query(FRIENDSHIP_SQL);
  if(f?.column_type?.toLowerCase()!=='datetime(3)'||f.is_nullable!=='YES'||f.column_default!==null)throw Error('official_worker_schema_006_required');
  const [grants]=await query('SHOW GRANTS FOR CURRENT_USER');assertGrants(grants,policy.database,s.account);
  return {status:'ready',schema:'004+005+006',reservationStrategy:'db',lineApiCalled:false};
}
function createOfficialWorker({query,transaction,env=process.env,tokenProvider,fetchImpl,journal=null}={}){
  const initial=officialPolicy(env);
  const current=()=>{const p=officialPolicy(env);if(!p.enabled||JSON.stringify(p)!==JSON.stringify(initial))throw Error('official_worker_activation_changed');return p;};
  const check=async()=>initial.enabled?assertOfficialReady(query,current(),env):{status:'disabled',lineApiCalled:false};
  let worker;
  async function tick(){
    if(!initial.enabled)return {status:'disabled',lineApiCalled:false};
    await check();
    const [rows]=await query(PICK_SQL,[initial.activatedAt,initial.activationId]);
    if(!rows.length)return {status:'idle',lineApiCalled:false};
    if(!worker){
      const sender={mode:'line',async send(request,options){
        current();
        if(typeof tokenProvider!=='function')throw Error('official_worker_token_provider_required');
        const token=await tokenProvider();
        return createLinePushSender({accessToken:token,fetchImpl}).send(request,options);
      }};
      worker=createLinePushWorker({transaction,sender,database:initial.database,dbReservation:true,requireFriendship:true,journal,
        beforeClaim:async()=>{await assertOfficialReady(query,current(),env);},
        validateClaim:async(c,snapshot)=>{
          const p=current(),r=snapshot.shipment?sourceReason(snapshot.outbox,snapshot.shipment,p):'record_missing';if(r)return r;
          const [reserved]=await c.query('SELECT retry_key FROM notification_send_reservations WHERE retry_key=? OR outbox_id=? LIMIT 1',[snapshot.outbox.retry_key,snapshot.outbox.id]);
          if(reserved.length)return 'reservation_exists';
          const [attempts]=await c.query('SELECT id FROM notification_attempts WHERE outbox_id=? LIMIT 1',[snapshot.outbox.id]);
          return attempts.length?'attempt_exists':null;
        }});
    }
    return worker.dispatchOne(Number(rows[0].id),{beforeRequest:async()=>{current();}});
  }
  return {check,tick};
}
module.exports={createOfficialWorker,assertOfficialReady,assertGrants,RIGHTS,FRIENDSHIP_SQL,IDENTITY_SQL,PICK_SQL};
