'use strict';
// In-memory schema and synthetic identity only. Never loads mysql2 or live credentials.
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {memory}=require('./line-p3-memory.cjs');
const {service}=require('../services/line');
const {createLineIdentity}=require('../services/line-oauth-identity');
test('binding status reports configured enqueue mode without claiming worker delivery',async()=>{
  const env={COMMERCE_LINE_SEND_APPROVED:undefined,LINE_MESSAGING_CHANNEL_ACCESS_TOKEN:undefined,LINE_OFFICIAL_ENABLED:'false',LINE_SENDER_MODE:'mock',LINE_DB_RESERVATION:'true',LINE_RESERVATION_STRATEGY:'db',DB_NAME:'cosmetic_test_review_mode',LINE_OFFICIAL_DATABASE:'cosmetic_test_review_mode',LINE_OFFICIAL_SERVER_UUID:'123e4567-e89b-42d3-a456-426614174000',LINE_OFFICIAL_ACTIVATION_ID:'123e4567-e89b-42d3-a456-426614174001',LINE_OFFICIAL_ACTIVATED_AT:'2026-10-20T00:00:00.000Z'};
  const before=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));for(const [k,v] of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
  try{const f=fixture();assert.equal((await f.api.status(1000)).sender_mode,'mock');process.env.LINE_OFFICIAL_ENABLED='true';process.env.LINE_SENDER_MODE='line';assert.equal((await f.api.status(1000)).sender_mode,'line');
    // v2: the commerce worker sends through the same binding (official v1 sender off).
    process.env.LINE_OFFICIAL_ENABLED='false';process.env.COMMERCE_LINE_SEND_APPROVED='true';
    assert.equal((await f.api.status(1000)).sender_mode,'mock','approval without a Messaging token is not a real sender');
    process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN='synthetic-token';assert.equal((await f.api.status(1000)).sender_mode,'line');}
  finally{for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
function fixture(identity){
  const db=memory(),raw=db.query.bind(db);let calls=0;
  db.state.users.push({id:1000,status:'active',is_deleted:0});
  db.query=async(sql,v=[])=>{
    if(sql.startsWith('UPDATE line_bindings SET line_user_id=')&&!sql.includes('notifications_enabled=TRUE')){
      Object.assign(db.state.bindings.find(x=>x.user_id===v[5]),{line_user_id:v[0],binding_version:v[1],notifications_enabled:v[2],consent_at:v[3],consent_version:v[4]});
      if(sql.includes('friendship_confirmed_at=NULL'))db.state.bindings[0].friendship_confirmed_at=null;
      return [{affectedRows:1}];
    }
    if(sql.startsWith('UPDATE notification_outbox')){
      assert.match(sql,/status IN \('pending','retry'\)/);assert.ok(!sql.includes('processing'));
      for(const row of db.state.outboxes)if(['pending','retry'].includes(row.status))row.status='cancelled';return [{affectedRows:1}];
    }
    if(sql.startsWith('UPDATE notification_attempts'))throw Error('API must not write attempts');
    const r=await raw(sql,v);
    if(sql.includes('friendship_confirmed_at=NOW(3)'))db.state.bindings[0].friendship_confirmed_at='2026-10-21T10:00:00.000Z';
    return r;
  };
  const transaction=async fn=>{await db.beginTransaction();try{const r=await fn(db);await db.commit();return r;}catch(e){await db.rollback();throw e;}};
  const config=()=>({enabled:true,clientId:'123',secret:'SYNTHETIC',site:'https://shop.example.test/',callback:'https://api.example.test/api/line/callback'});
  const api=service({pool:db,transaction,config,identity:async(...args)=>{calls++;return identity?identity(...args):{iss:'https://access.line.me',aud:'123',nonce:args[1].nonce,exp:Math.floor(Date.now()/1000)+60,sub:'U'+'a'.repeat(32),friendship_confirmed:true};}});
  const start=async()=>new URL((await api.start(1000,'synthetic-session',true)).authorization_url).searchParams.get('state');
  return {api,db,start,get calls(){return calls;}};
}
test('production binding requires explicit consent, State/Nonce/PKCE and same session; single-use challenge',async()=>{
  const f=fixture();await assert.rejects(f.api.start(1000,'session',false));assert.equal(f.db.state.challenges.length,0);
  const url=new URL((await f.api.start(1000,'synthetic-session',true)).authorization_url),r=f.db.state.challenges[0],state=url.searchParams.get('state');
  assert.equal(url.searchParams.get('scope'),'openid profile');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.equal(url.searchParams.get('code_challenge'),crypto.createHash('sha256').update(r.code_verifier).digest('base64url'));assert.equal(url.searchParams.get('nonce'),r.nonce);
  await assert.rejects(f.api.complete(1000,'wrong',state,'code'));assert.equal(f.calls,0);
  await f.api.complete(1000,'synthetic-session',state,'code');
  assert.equal(f.db.state.bindings[0].notifications_enabled,1);assert.ok(f.db.state.bindings[0].friendship_confirmed_at);
  const status=await f.api.status(1000);assert.equal(status.current_friendship,'unknown');assert.ok(status.friendship_confirmed_at);
  assert.equal('line_user_id' in status,false);assert.equal(JSON.stringify(status).includes('U'+'a'.repeat(32)),false);
  await assert.rejects(f.api.complete(1000,'synthetic-session',state,'code'));assert.equal(f.calls,1);
});
for(const kind of ['friend_false','403','timeout','unexpected','invalid_claim'])test(`production binding does not persist false binding: ${kind}`,async()=>{
  const f=fixture(async(_code,r)=>{
    if(['403','timeout','unexpected'].includes(kind))throw Object.assign(Error('safe_failure'),{code:'friendship_'+kind,status:502});
    return {iss:'https://access.line.me',aud:'123',nonce:kind==='invalid_claim'?'wrong':r.nonce,exp:Math.floor(Date.now()/1000)+60,sub:'U'+'a'.repeat(32),friendship_confirmed:kind!=='friend_false'};
  });
  const state=await f.start();await assert.rejects(f.api.complete(1000,'synthetic-session',state,'code'));
  assert.equal(f.db.state.bindings[0].line_user_id,null);assert.equal(f.db.state.bindingAudit.length,0);
  await assert.rejects(f.api.complete(1000,'synthetic-session',state,'code'));assert.equal(f.calls,1);
});
test('missing proposed column stops before OAuth identity or authorization URL',async()=>{
  const f=fixture(),query=f.db.query;
  f.db.query=(sql,v)=>{if(sql.startsWith('SELECT friendship_confirmed_at'))throw Object.assign(Error('synthetic missing column'),{code:'ER_BAD_FIELD_ERROR'});return query(sql,v);};
  await assert.rejects(f.start());assert.equal(f.calls,0);assert.equal(f.db.state.challenges.length,0);
});
test('legacy binding is not assumed a friend; notifications cannot be enabled without evidence',async()=>{
  const f=fixture();f.db.state.bindings.push({user_id:1000,line_user_id:'U'+'b'.repeat(32),notifications_enabled:0,binding_version:'old'});
  const status=await f.api.status(1000);assert.equal(status.friendship_confirmed_at,null);assert.equal(status.current_friendship,'unknown');
  await assert.rejects(f.api.change(1000,true),e=>e.status===409);
});
test('opt-out and unlink cancel only pending/retry and retain processing / accepted / uncertain attempts',async()=>{
  const f=fixture(),state=await f.start();await f.api.complete(1000,'synthetic-session',state,'code');
  f.db.state.outboxes.push(...['pending','retry','processing','accepted','uncertain'].map((status,id)=>({id,status})));
  f.db.state.attempts.push({phase:'request_started',outcome:'started'},{phase:'accepted',outcome:'accepted_by_line'});
  const attempts=structuredClone(f.db.state.attempts);
  await f.api.change(1000,false);assert.deepEqual(f.db.state.outboxes.map(x=>x.status),['cancelled','cancelled','processing','accepted','uncertain']);
  await f.api.change(1000,true);assert.equal(f.db.state.outboxes[0].status,'cancelled');
  await f.api.change(1000,false,true);assert.deepEqual(f.db.state.attempts,attempts);assert.equal(f.db.state.bindings[0].line_user_id,null);
  assert.equal((await f.api.status(1000)).friendship_confirmed_at,null);
});
test('consent changed during identity exchange invalidates callback binding transaction',async()=>{
  let f;f=fixture(async(_code,r)=>{await f.api.change(1000,false,true);return {iss:'https://access.line.me',aud:'123',nonce:r.nonce,exp:Math.floor(Date.now()/1000)+60,sub:'U'+'a'.repeat(32),friendship_confirmed:true};});
  const state=await f.start();await assert.rejects(f.api.complete(1000,'synthetic-session',state,'code'));
  assert.equal(f.db.state.bindings[0].line_user_id,null);
});
test('P3 compatibility entry point uses exactly the shared production OAuth implementation',()=>{
  assert.equal(require('../services/line-p3-identity').createP3Identity,createLineIdentity);
});
for(const invalid of ['expired','consumed','different_member'])test(`production callback rejects ${invalid} State before identity HTTP`,async()=>{
  const f=fixture(),state=await f.start(),r=f.db.state.challenges[0];
  if(invalid==='expired')r.valid=0;
  if(invalid==='consumed')r.consumed_at='synthetic-used';
  if(invalid==='different_member')r.user_id=1001;
  await assert.rejects(f.api.complete(1000,'synthetic-session',state,'code'));assert.equal(f.calls,0);
  assert.equal(f.db.state.bindings[0].line_user_id,null);
});
for(const [label,body] of [['null',null],['string','true'],['array',[]],['non_boolean',{friendFlag:'true'}]])test(`shared Friendship rejects unexpected ${label} JSON without retry`,async()=>{
  let calls=0;
  const identity=createLineIdentity({fetchImpl:async()=>{
    calls++;return new Response(JSON.stringify(calls===1?{scope:'openid profile',token_type:'Bearer',id_token:'synthetic-id',access_token:'synthetic-access'}:
      calls===2?{iss:'https://access.line.me',aud:'123',nonce:'nonce',exp:Math.floor(Date.now()/1000)+60,sub:'U'+'a'.repeat(32)}:body));
  }});
  await assert.rejects(identity('code',{nonce:'nonce',code_verifier:'synthetic'},{clientId:'123',secret:'synthetic',callback:'https://api.example.test/api/line/callback'}),e=>e.code==='friendship_not_confirmed');
  assert.equal(calls,3);
});
