'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memory}=require('./line-p3-memory.cjs');
const {metadata,schemaReply}=require('./line-schema-fixture.cjs');
const {createOfficialWorker,RIGHTS,FRIENDSHIP_SQL,IDENTITY_SQL,PICK_SQL,assertGrants}=require('../services/line-official-worker');
const {sourceReason,officialPolicy}=require('../services/line-official-policy');
const database='cosmetic_test_line_worker_20261021_7e8c41d2',serverUuid='123e4567-e89b-42d3-a456-426614174000',activationId='123e4567-e89b-42d3-a456-426614174001';
const envFor=()=>({LINE_OFFICIAL_ENABLED:'true',LINE_SENDER_MODE:'line',LINE_DB_RESERVATION:'true',LINE_RESERVATION_STRATEGY:'db',DB_NAME:database,LINE_OFFICIAL_DATABASE:database,LINE_OFFICIAL_SERVER_UUID:serverUuid,LINE_OFFICIAL_ACTIVATION_ID:activationId,LINE_OFFICIAL_ACTIVATED_AT:'2026-10-20T00:00:00.000Z',DB_USER:'lnw_send_7e8c41d2',DB_PORT:'33307'});
function fixture(){
  const db=memory(),raw=db.query.bind(db),env=envFor(),schema=metadata();let tokenReads=0,hits=0,failFinalize=false,failCommitAck=false;
  const grants=Object.entries(RIGHTS).map(([table,rights])=>({grant:`GRANT ${rights.join(', ')} ON \`${database}\`.\`${table}\` TO \`${env.DB_USER}\`@\`127.0.0.1\``}));
  const server={database_name:database,server_version:'8.4.11',server_uuid:serverUuid,server_port:33307,account:env.DB_USER+'@127.0.0.1',active_roles:'NONE'};
  const friendship={column_type:'datetime(3)',is_nullable:'YES',column_default:null};
  db.state.users.push({id:1000,status:'active',is_deleted:0});
  db.state.bindings.push({user_id:1000,line_user_id:'U'+'a'.repeat(32),binding_version:'binding',notifications_enabled:1,consent_at:'synthetic',friendship_confirmed_at:'2026-10-20',blocked:0});
  db.state.orders.push({id:2001,user_id:1000,order_status:'已出貨'});
  db.state.shipments.push({id:3001,order_id:2001,carrier_name:'Synthetic',tracking_number:'SYN-1',shipped_at:'synthetic'});
  db.state.outboxes.push({id:4001,event_key:'shipment:3001:dispatched',order_id:2001,user_id:1000,recipient_id:'U'+'a'.repeat(32),binding_version:'binding',payload:{type:'text',text:'Synthetic notification',_notification:{source:'official-site-v1',activationId,createdAt:'2026-10-21T00:00:00.000Z'}},sender_mode:'line',status:'pending',retry_key:'123e4567-e89b-42d3-a456-426614174002',attempts:0,first_attempt_at:null});
  db.query=async(sql,v=[])=>{
    if(sql===IDENTITY_SQL)return [[server]];
    if(sql===FRIENDSHIP_SQL)return [[friendship]];
    if(sql==='SHOW GRANTS FOR CURRENT_USER')return [grants];
    if(sql==='SELECT DATABASE() AS database_name,@@server_uuid AS server_uuid')return [[server]];
    if(sql.startsWith('SELECT id FROM notification_outbox WHERE event_key IN'))return [db.state.outboxes.filter(r=>v.includes(r.event_key))];
    if(sql.startsWith('INSERT INTO notification_outbox(event_key')){
      db.state.outboxes.push({id:4001,event_key:v[0],order_id:v[1],user_id:v[2],recipient_id:v[3],binding_version:v[4],payload:v[5],sender_mode:v[6],status:v[7],retry_key:v[8],last_result:v[9],attempts:0,first_attempt_at:null});return [{affectedRows:1}];
    }
    const meta=schemaReply(sql,schema);if(meta)return meta;
    if(sql===PICK_SQL)return [db.state.outboxes.filter(row=>!sourceReason(row,db.state.shipments[0],officialPolicy(env))&&db.state.bindings[0].friendship_confirmed_at&&!db.state.reservations.some(r=>r.retry_key===row.retry_key||r.outbox_id===row.id)&&!db.state.attempts.some(a=>a.outbox_id===row.id)).map(r=>({id:r.id})).slice(0,1)];
    if(sql.startsWith('SELECT retry_key FROM notification_send_reservations'))return [db.state.reservations.filter(r=>r.retry_key===v[0]||r.outbox_id===v[1])];
    if(sql.startsWith('UPDATE notification_outbox SET status=\'cancelled\'')){db.state.outboxes[0].status='cancelled';return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE notification_outbox SET status=?,last_result=')&&failFinalize)throw Error('synthetic_finalize_failure');
    return raw(sql,v);
  };
  let chain=Promise.resolve();
  const transaction=fn=>{
    const r=chain.then(async()=>{await db.beginTransaction();try{const result=await fn(db);await db.commit();if(failCommitAck&&db.state.outboxes[0].status==='accepted'){failCommitAck=false;throw Error('commit_ack_lost');}return result;}catch(e){await db.rollback();throw e;}});
    chain=r.catch(()=>{});return r;
  };
  const make=(response=async()=>new Response('{}',{status:200}))=>createOfficialWorker({env,query:db.query,transaction,
    tokenProvider:async()=>{tokenReads++;return 'SYNTHETIC_TOKEN_ONLY';},fetchImpl:async(_url,options)=>{hits++;assert.deepEqual(Object.keys(JSON.parse(options.body).messages[0]).sort(),['text','type']);return response(options);}});
  return {db,env,server,schema,grants,friendship,make,get hits(){return hits;},get tokenReads(){return tokenReads;},failFinalize(){failFinalize=true;},loseCommitAck(){failCommitAck=true;}};
}
test('official worker defaults disabled without DB, token provider or transport access',async()=>{
  let reads=0;const w=createOfficialWorker({env:{},query:()=>{reads++;throw Error('forbidden');},tokenProvider:()=>{reads++;throw Error('forbidden');}});
  assert.equal((await w.check()).status,'disabled');assert.equal((await w.tick()).status,'disabled');assert.equal(reads,0);
});
test('official readiness is read-only, checks 004/005/006 and never reads token',async()=>{
  const f=fixture();assert.equal((await f.make().check()).schema,'004+005+006');assert.equal(f.tokenReads,0);assert.equal(f.hits,0);assert.equal(f.db.state.attempts.length,0);
});
for(const key of ['server_uuid','database_name','server_port','active_roles','account'])test(`official database identity mismatch ${key} stops before claim/token`,async()=>{
  const f=fixture();f.server[key]='wrong';await assert.rejects(f.make().tick());assert.equal(f.tokenReads,0);assert.equal(f.db.state.attempts.length,0);
});
for(const patch of [{column_type:'datetime'},{is_nullable:'NO'},{column_default:'CURRENT_TIMESTAMP(3)'}])test(`006 wrong attributes ${Object.keys(patch)[0]} fail closed`,async()=>{
  const f=fixture();Object.assign(f.friendship,patch);await assert.rejects(f.make().tick());assert.equal(f.tokenReads,0);
});
test('only exact table privileges accepted; missing, global, cross DB, roles and Reservation mutation rejected',()=>{
  const f=fixture();assertGrants(f.grants,database,f.server.account);
  for(const extra of ['GRANT ALL PRIVILEGES ON *.* TO `u`@`127.0.0.1`',`GRANT SELECT ON \`other\`.\`users\` TO \`${f.env.DB_USER}\`@\`127.0.0.1\``,f.grants[0].grant+' WITH GRANT OPTION',`GRANT UPDATE, DELETE ON \`${database}\`.\`notification_send_reservations\` TO \`${f.env.DB_USER}\`@\`127.0.0.1\``,'GRANT `role`@`%` TO `u`@`%`'])assert.throws(()=>assertGrants([...f.grants,{grant:extra}],database,f.server.account));
  assert.throws(()=>assertGrants(f.grants.slice(1),database,f.server.account));
});
for(const db of ['cosmetic_copy_categories_010','cosmetic_test_line_p3_1ab2076ee776d555','cosmetic_test_line_acceptance_5047e416bd5f3e3b'])test(`official configuration rejects protected DB ${db}`,()=>{
  assert.throws(()=>officialPolicy({...envFor(),DB_NAME:db,LINE_OFFICIAL_DATABASE:db}));
});
for(const state of ['accepted','uncertain','processing','retry'])test(`historical ${state} is never claimed`,async()=>{
  const f=fixture();f.db.state.outboxes[0].status=state;const before=structuredClone(f.db.state);assert.equal((await f.make().tick()).status,'idle');assert.deepEqual(f.db.state,before);assert.equal(f.tokenReads,0);
});
for(const change of ['mock','no_marker','old_activation','before_activation','short_key','legacy_key','prior_attempt','reserved','unconfirmed_friend'])test(`historical/unknown source ${change} is untouched`,async()=>{
  const f=fixture(),r=f.db.state.outboxes[0];
  if(change==='mock')r.sender_mode='mock';if(change==='no_marker')delete r.payload._notification;
  if(change==='old_activation')r.payload._notification.activationId='old';if(change==='before_activation')r.payload._notification.createdAt='2026-01-01T00:00:00.000Z';
  if(change==='short_key')r.event_key='shipment:3001';if(change==='legacy_key')r.event_key+=':v1';
  if(change==='prior_attempt')f.db.state.attempts.push({outbox_id:r.id});
  if(change==='reserved')f.db.state.reservations.push({retry_key:r.retry_key,outbox_id:r.id,lease_token:'old'});
  if(change==='unconfirmed_friend')f.db.state.bindings[0].friendship_confirmed_at=null;
  const before=structuredClone(f.db.state);assert.equal((await f.make().tick()).status,'idle');assert.deepEqual(f.db.state,before);assert.equal(f.hits,0);assert.equal(f.tokenReads,0);
});
for(const [code,status] of [[200,'accepted'],[400,'dead'],[500,'uncertain']])test(`official Mock HTTP ${code}: one request and permanent reservation`,async()=>{
  const f=fixture(),w=f.make(async()=>new Response('{}',{status:code}));assert.equal((await w.tick()).status,status);
  assert.equal((await w.tick()).status,'idle');assert.equal(f.hits,1);assert.equal(f.db.state.reservations.length,1);assert.equal(f.db.state.attempts.length,1);
});
test('official Mock timeout is terminal uncertain, never retries',async()=>{
  const f=fixture(),w=f.make(async()=>{throw Object.assign(Error('synthetic timeout'),{name:'TimeoutError'});});
  assert.equal((await w.tick()).status,'uncertain');await w.tick();assert.equal(f.hits,1);
});
test('multiple official workers claim one event and consume one DB reservation',async()=>{
  const f=fixture();await Promise.all(Array.from({length:5},()=>f.make().tick()));assert.equal(f.hits,1);assert.equal(f.db.state.attempts.length,1);assert.equal(f.db.state.reservations.length,1);
});
test('Finalize failure and unknown commit acknowledgement never repeat HTTP',async()=>{
  for(const failure of ['failFinalize','loseCommitAck']){const f=fixture();f[failure]();const w=f.make(),r=await w.tick();assert.ok(['accepted','finalize_failed'].includes(r.status));await w.tick();assert.equal(f.hits,1);assert.equal(f.db.state.reservations.length,1);}
});
test('flag revoked after precheck prevents transport',async()=>{
  const f=fixture(),w=f.make();await w.check();f.env.LINE_OFFICIAL_ENABLED='false';await assert.rejects(w.tick());assert.equal(f.hits,0);assert.equal(f.tokenReads,0);
});
for(const defect of ['missing_005','event_key_not_unique','reservation_not_unique','not_innodb'])test(`official 004/005 schema defect ${defect} stops before token/claim`,async()=>{
  const f=fixture();
  if(defect==='missing_005')f.schema.columns=f.schema.columns.filter(c=>c.column_name!=='phase');
  if(defect==='event_key_not_unique')f.schema.indexes=f.schema.indexes.filter(i=>i.column_name!=='event_key');
  if(defect==='reservation_not_unique')f.schema.indexes=f.schema.indexes.filter(i=>i.table_name!=='notification_send_reservations'||i.column_name!=='outbox_id');
  if(defect==='not_innodb')f.schema.tables[0].engine='MyISAM';
  await assert.rejects(f.make().tick());assert.equal(f.hits,0);assert.equal(f.tokenReads,0);assert.equal(f.db.state.attempts.length,0);
});
test('permanent Reservation created by a competing process after Claim blocks transport and is preserved',async()=>{
  const f=fixture(),commit=f.db.commit.bind(f.db),old={retry_key:f.db.state.outboxes[0].retry_key,outbox_id:4001,lease_token:'competing-lease'};let inserted=false;
  f.db.commit=async()=>{await commit();if(!inserted&&f.db.state.attempts[0]?.phase==='claimed'){inserted=true;f.db.state.reservations.push({...old});}};
  assert.equal((await f.make().tick()).status,'dead');assert.equal(f.hits,0);assert.deepEqual(f.db.state.reservations,[old]);
  assert.equal((await f.make().tick()).status,'idle');assert.equal(f.hits,0);
});
test('actual enqueue output flows through official source checks to one Mock HTTP request',async t=>{
  const f=fixture(),values={...f.env,LINE_BINDING_ENABLED:'true',LINE_SITE_URL:'https://shop.example.test/',LINE_CALLBACK_URL:'https://api.example.test/api/line/callback',LINE_LOGIN_CHANNEL_ID:'123',LINE_LOGIN_CHANNEL_SECRET:'SYNTHETIC_LOGIN',LINE_MESSAGING_CHANNEL_SECRET:'SYNTHETIC_SIGNATURE',LINE_BOT_USER_ID:'U'+'b'.repeat(32)};
  const before=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));Object.assign(process.env,values);
  t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  f.db.state.outboxes=[];
  await require('../services/notification-outbox').enqueueShipment(f.db,f.db.state.orders[0],f.db.state.shipments[0]);
  const payload=JSON.parse(f.db.state.outboxes[0].payload);assert.equal(payload._notification.source,'official-site-v1');
  const w=f.make();assert.equal((await w.tick()).status,'accepted');await w.tick();assert.equal(f.hits,1);
});
