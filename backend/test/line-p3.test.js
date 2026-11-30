'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {memory,config}=require('./line-p3-memory.cjs');
const {validateP3Config,checkP3Identity,checkP3Member}=require('../services/line-p3-config');
const {createP3Binding}=require('../services/line-p3-binding');
const {createP3Identity}=require('../services/line-p3-identity');
const {createApp}=require('../tools/line-p3-binding-server.cjs');
const {runOperation}=require('./line-push-acceptance.cjs');
const {checkBindingEvidence}=require('../tools/line-p3-context.cjs');
const SYNTHETIC='P3_SYNTHETIC_LOGIN_ACCESS_ONLY';
async function mock(t,handler){const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return `http://127.0.0.1:${server.address().port}`;}
function seeded(){const db=memory();db.state.users.push({id:1001,email:'p3@example.test',role:'user',status:'active',is_deleted:0,password:'synthetic-only'});return db;}
function transaction(db){return async fn=>{await db.beginTransaction();try{const r=await fn(db);await db.commit();return r;}catch(e){await db.rollback();throw e;}};}
function oauthHandler({friendFlag=true,friendStatus=200,scope='openid profile',claim={},hang=false,invalid=false,redirect=false}={}){
  const calls=[];const handler=async(req,res)=>{
    let body='';for await(const x of req)body+=x;const form=new URLSearchParams(body);calls.push({path:req.url,method:req.method,auth:req.headers.authorization,form});
    const send=(status,b)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(b));};
    if(req.url==='/oauth2/v2.1/token')return send(200,{scope,token_type:'Bearer',access_token:SYNTHETIC,id_token:'SYNTHETIC_ID_TOKEN'});
    if(req.url==='/oauth2/v2.1/verify')return send(200,{iss:'https://access.line.me',aud:'123',nonce:form.get('nonce'),exp:Math.floor(Date.now()/1000)+300,sub:'U'+'a'.repeat(32),...claim});
    if(req.url==='/friendship/v1/status'){if(hang)return;if(redirect){res.writeHead(302,{Location:'/leak'});return res.end();}if(invalid){res.writeHead(200);return res.end('invalid '+SYNTHETIC);}return send(friendStatus,{friendFlag,sensitive:SYNTHETIC});}
    return send(500,{});
  };return {handler,calls};
}
function identityAt(url,timeoutMs=500){return createP3Identity({fetchImpl:(u,o)=>fetch(url+new URL(u).pathname,o),timeoutMs});}
const challenge={nonce:'synthetic-nonce',code_verifier:'synthetic-verifier'},login={clientId:'123',secret:'synthetic-login-secret',callback:'https://p3.example.test/api/line/callback'};

test('P3 allowlist accepts explicit isolated target; rejects protected DB, missing pin, credentials and obsolete ports',()=>{
  validateP3Config(config());
  for(const mutate of [c=>c.target.database='cosmetic_copy_categories_010',c=>c.target.port=33306,c=>c.target.serverUuid='',c=>c.allowedDatabases=[],c=>c.memberId=1,c=>c.apiPort=3102,c=>c.password='synthetic',c=>c.association.operatorConfirmed=false,c=>c.association.messagingProviderId='wrong',c=>c.association.companyBotId='wrong',c=>c.association.expiresAt=Date.now()-1,c=>c.callback='http://example.test/api/line/callback']){const c=config();mutate(c);assert.throws(()=>validateP3Config(c),/p3_configuration_not_ready/);}
});
test('P3 DB identity is SELECT only and requires exact server UUID, port, bind and database',async()=>{
  const c=config(),queries=[];const row={db:c.target.database,port:c.target.port,bind_address:c.target.host,server_uuid:c.target.serverUuid};
  await checkP3Identity(async sql=>{queries.push(sql);return [[row]];},c);
  for(const key of Object.keys(row))await assert.rejects(checkP3Identity(async()=>[[{...row,[key]:'wrong'}]],c),/identity_mismatch/);
  assert.ok(queries.every(sql=>sql.startsWith('SELECT ')));
});
test('P3 synthetic member guard rejects admin, old member, real email, disabled/deleted and existing orders',async()=>{
  const db=seeded(),c=config();await checkP3Member(db.query.bind(db),c);
  for(const field of [{role:'admin'},{id:1},{email:'real@example.com'},{status:'disabled'},{is_deleted:1}]){const before={...db.state.users[0]};Object.assign(db.state.users[0],field);await assert.rejects(checkP3Member(db.query.bind(db),c));Object.assign(db.state.users[0],before);}
  db.state.orders.push({id:1002,user_id:1001});await assert.rejects(checkP3Member(db.query.bind(db),c),/order_history/);
});
test('Friendship success uses current OAuth token, profile+openid, fixed GET, PKCE and verified ID token, returns no token',async t=>{
  const o=oauthHandler(),url=await mock(t,o.handler);const r=await identityAt(url)('code',challenge,login);
  assert.equal(r.friendship_confirmed,true);assert.equal(o.calls.length,3);assert.equal(o.calls[0].form.get('code_verifier'),challenge.code_verifier);assert.equal(o.calls[1].form.get('nonce'),challenge.nonce);assert.equal(o.calls[2].method,'GET');assert.equal(o.calls[2].auth,'Bearer '+SYNTHETIC);assert.ok(!JSON.stringify(r).includes(SYNTHETIC));
});
for(const [name,opts,classification] of [
  ['not friend',{friendFlag:false},'friendship_not_confirmed'],['blocked',{friendFlag:false},'friendship_not_confirmed'],['403',{friendStatus:403},'friendship_forbidden'],['500',{friendStatus:500},'friendship_http_failed'],['timeout',{hang:true},'friendship_timeout'],['malformed body',{invalid:true},'oauth_response_invalid'],['redirect',{redirect:true},'friendship_network_unknown'],['profile missing',{scope:'openid'},'oauth_required_scope_or_token_missing'],['openid missing',{scope:'profile'},'oauth_required_scope_or_token_missing'],['nonce wrong',{claim:{nonce:'wrong'}},'id_token_claims_invalid'],['issuer wrong',{claim:{iss:'wrong'}},'id_token_claims_invalid'],['audience wrong',{claim:{aud:'wrong'}},'id_token_claims_invalid'],['expired ID',{claim:{exp:1}},'id_token_claims_invalid'],['subject malformed',{claim:{sub:'wrong'}},'id_token_claims_invalid']]){
  test(`P3 OAuth/Friendship fail closed: ${name}`,async t=>{const o=oauthHandler(opts),url=await mock(t,o.handler);await assert.rejects(identityAt(url,opts.hang?40:500)('code',challenge,login),e=>{assert.equal(e.code,classification);assert.ok(!String(e).includes(SYNTHETIC));return true;});assert.ok(!o.calls.some(x=>x.path==='/leak'));});
}
test('Friendship network unknown fails closed with safe error; no automatic retry',async()=>{
  let calls=0;const f=createP3Identity({fetchImpl:async(u,o)=>{calls++;if(calls<3)return new Response(JSON.stringify(calls===1?{scope:'openid profile',token_type:'Bearer',id_token:'synthetic',access_token:SYNTHETIC}:{iss:'https://access.line.me',aud:'123',nonce:challenge.nonce,exp:Math.floor(Date.now()/1000)+60,sub:'U'+'a'.repeat(32)}));throw Error(SYNTHETIC);}});
  await assert.rejects(f('code',challenge,login),/friendship_network_unknown/);assert.equal(calls,3);
});
test('P3 binding retains authenticated member/session, consent, state, nonce, PKCE and replay rejection',async t=>{
  const db=seeded(),o=oauthHandler(),url=await mock(t,o.handler),proof=[];
  const binding=createP3Binding({config:config(),query:db.query.bind(db),transaction:transaction(db),loginSecret:'synthetic',fetchImpl:(u,v)=>fetch(url+new URL(u).pathname,v),onConfirmed:async x=>proof.push(x)}),auth={id:1001,scope:'p3-binding'};
  await assert.rejects(binding.start({id:1,scope:'p3-binding'},'session',true));await assert.rejects(binding.start(auth,'session',false));
  const result=await binding.start(auth,'session',true),u=new URL(result.authorization_url),r=db.state.challenges[0];
  assert.equal(u.searchParams.get('scope'),'openid profile');assert.equal(u.searchParams.get('nonce'),r.nonce);assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('code_challenge'),crypto.createHash('sha256').update(r.code_verifier).digest('base64url'));
  const state=u.searchParams.get('state');assert.notEqual(state,r.state_hash);
  await assert.rejects(binding.complete(auth,'wrong-session',state,'code'));await assert.rejects(binding.complete(auth,'session','a'.repeat(64),'code'));
  await binding.complete(auth,'session',state,'code');assert.equal(db.state.bindingAudit.length,1);assert.equal(proof.length,1);assert.ok(!JSON.stringify(proof).includes('U'+'a'.repeat(32)));assert.equal(db.state.bindings[0].line_user_id,'U'+'a'.repeat(32));
  await assert.rejects(binding.complete(auth,'session',state,'code'));assert.equal(o.calls.length,3);
});
test('P3 binding rejects expired state and 30 minute service expiry without HTTP',async()=>{
  const db=seeded();let now=Date.now(),calls=0;const b=createP3Binding({config:config(),query:db.query.bind(db),transaction:transaction(db),loginSecret:'synthetic',now:()=>now,fetchImpl:async()=>{calls++;throw Error('unexpected');}}),a={id:1001,scope:'p3-binding'};
  const u=new URL((await b.start(a,'session',true)).authorization_url);db.state.challenges[0].valid=0;await assert.rejects(b.complete(a,'session',u.searchParams.get('state'),'code'));now+=1800001;await assert.rejects(b.start(a,'session',true),/window_expired/);assert.equal(calls,0);
});
test('Private binding HTTP Host, Origin, scoped member login and callback fail closed (synthetic local server)',async t=>{
  const c={...config(),configDigest:'a'.repeat(64)},db=seeded();db.state.users[0].password=await require('bcrypt').hash('synthetic-password',4);
  const app=createApp({config:c,query:db.query.bind(db),transaction:transaction(db),loginSecret:'synthetic'}),server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));const url=`http://127.0.0.1:${server.address().port}`;
  // node:http preserves an explicit Host header; fetch may replace it with the loopback authority.
  const request=(route,{headers={},method='GET',body}={})=>new Promise((resolve,reject)=>{const r=http.request(url+route,{method,headers},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode,headers:{get:k=>[].concat(res.headers[k]||[]).join(';')}}));});r.on('error',reject);r.end(body);});
  assert.equal((await fetch(url+'/')).status,403);
  const headers={Host:'p3.example.test',Origin:'https://p3.example.test','Content-Type':'application/json'};
  assert.equal((await request('/api/line/callback?state=wrong&code=synthetic',{headers:{Host:'p3.example.test'}})).status,400);
  assert.equal((await request('/session',{method:'POST',headers:{...headers,Origin:'https://evil.test'},body:'{}'})).status,403);
  assert.equal((await request('/session',{method:'POST',headers,body:JSON.stringify({email:'p3@example.test',password:'wrong'})})).status,401);
  const r=await request('/session',{method:'POST',headers,body:JSON.stringify({email:'p3@example.test',password:'synthetic-password'})});assert.equal(r.status,200);assert.match(r.headers.get('set-cookie'),/__Host-p3-binding=/);assert.match(r.headers.get('set-cookie'),/Secure/);assert.match(r.headers.get('set-cookie'),/HttpOnly/);
});
test('Fresh friendship receipt binds config and binding version, expires and contains no recipient/token',async t=>{
  const c={...config(),configDigest:'a'.repeat(64)},db=seeded();c.privateStateDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'p3-proof-mock-'));t.after(()=>fs.rmSync(c.privateStateDirectory,{recursive:true,force:true}));
  db.state.bindings.push({user_id:1001,binding_version:'v1',line_user_id:'U'+'a'.repeat(32),notifications_enabled:1,consent_at:'now',blocked:0});
  const file=path.join(c.privateStateDirectory,'p3-friendship-1001.json'),e={memberId:1001,bindingVersion:'v1',configDigest:c.configDigest,confirmedAt:Date.now(),expiresAt:Date.now()+60000};
  await assert.rejects(checkBindingEvidence(db,c));fs.writeFileSync(file,JSON.stringify(e));await checkBindingEvidence(db,c);
  for(const edit of [{configDigest:'wrong'},{bindingVersion:'wrong'},{expiresAt:1}]){fs.writeFileSync(file,JSON.stringify({...e,...edit}));await assert.rejects(checkBindingEvidence(db,c));}
});
for(const [name,code,fault] of [['accepted',200,null],['rejected',400,null],['uncertain',500,null],['timeout',0,null],['finalize failure',200,'fail'],['commit acknowledgement lost',200,'commit_unknown']]){
  test(`Pure Mock acceptance full lifecycle: ${name}, permanent reservation and restart guard`,async t=>{
    const db=memory(),stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-lifecycle-mock-')),cfg={database:'cosmetic_test_line_p3_abcdef123456',stateDir,transport:'mock'};
    t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));let hits=0;
    const url=await mock(t,(req,res)=>{hits++;if(code){res.writeHead(code,{'x-line-request-id':'synthetic-request-id'});res.end('{}');}});
    const old={url:process.env.P3_MOCK_URL,fault:process.env.P3_ACCEPTANCE_FINALIZE_FAULT};process.env.P3_MOCK_URL=url+'/push';if(fault)process.env.P3_ACCEPTANCE_FINALIZE_FAULT=fault;else delete process.env.P3_ACCEPTANCE_FINALIZE_FAULT;
    t.after(()=>{for(const [k,v] of [['P3_MOCK_URL',old.url],['P3_ACCEPTANCE_FINALIZE_FAULT',old.fault]])if(v===undefined)delete process.env[k];else process.env[k]=v;});
    const op=(mode,run,args=[])=>runOperation({db,cfg,mode,run,args});
    const p=await op('prepare'),run=p.runId;assert.ok([p.memberId,p.orderId,p.shipmentId,p.outboxId].every(n=>n>=1000));
    const preview=await op('preview',run),args=['--approval',preview.approvalDigest,'--confirm',`SEND-ONE-LINE-PUSH:${run}`];
    const before=JSON.stringify(db.state);await op('readiness',run,args);assert.equal(JSON.stringify(db.state),before);
    const result=await op('send-once',run,args);assert.equal(hits,1);assert.equal(db.state.reservations.length,1);assert.equal(db.state.attempts.length,1);assert.equal(db.state.attempts[0].retry_key,db.state.reservations[0].retry_key);assert.equal(db.state.attempts[0].lease_token,db.state.reservations[0].lease_token);
    await assert.rejects(op('send-once',run,args));assert.equal(hits,1);await op('verify',run);
    if(fault==='fail'){assert.equal(result.status,'processing');assert.equal(result.finalize,'unknown');await assert.rejects(op('cleanup',run));}
    else {assert.equal(result.status,code===200?'accepted':code===400?'dead':'uncertain');const a=structuredClone(db.state.attempts),r=structuredClone(db.state.reservations);await op('cleanup',run);assert.deepEqual(db.state.attempts,a);assert.deepEqual(db.state.reservations,r);assert.equal(db.state.outboxes[0].recipient_id,null);await op('verify',run);assert.equal((await op('cleanup',run)).idempotent,true);}
    const logs=fs.readdirSync(stateDir).map(n=>fs.readFileSync(path.join(stateDir,n),'utf8')).join('');assert.ok(!logs.includes('SYNTHETIC-P3-ACCEPTANCE'));assert.ok(!logs.includes(db.state.bindings[0].line_user_id||'IMPOSSIBLE-SENTINEL'));
  });
}
test('Acceptance missing schema fails before prepare, claim, reservation or HTTP',async t=>{
  const db=memory(),cfg={database:'cosmetic_test_line_p3_abcdef123456',stateDir:os.tmpdir(),transport:'mock'},original=db.query;
  db.query=async(sql,v)=>{if(sql.includes('information_schema.columns'))return [[]];return original(sql,v);};
  await assert.rejects(runOperation({db,cfg,mode:'prepare'}));assert.equal(db.state.users.length,0);assert.ok(db.statements.every(sql=>sql.startsWith('SELECT ')));
});
test('Pure Mock acceptance preserves unrelated nine attempts, seven reservations and protected fault sample',async t=>{
  const db=memory(),stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-preserve-mock-')),cfg={database:'cosmetic_test_line_p3_abcdef123456',stateDir,transport:'mock'};
  t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));
  db.state.outboxes.push({id:10,status:'processing',order_id:115,user_id:1,lease_token:'historical-synthetic'});
  for(let i=0;i<9;i++)db.state.attempts.push({outbox_id:10,lease_token:`synthetic-old-${i}`,phase:'request_started'});
  for(let i=0;i<7;i++)db.state.reservations.push({outbox_id:10,retry_key:`synthetic-old-${i}`,lease_token:`synthetic-old-${i}`});
  const old={ob:structuredClone(db.state.outboxes[0]),a:structuredClone(db.state.attempts),r:structuredClone(db.state.reservations)};
  const url=await mock(t,(req,res)=>{res.writeHead(200);res.end('{}');}),prior=process.env.P3_MOCK_URL;process.env.P3_MOCK_URL=url+'/push';t.after(()=>{if(prior===undefined)delete process.env.P3_MOCK_URL;else process.env.P3_MOCK_URL=prior;});
  const op=(mode,run,args=[])=>runOperation({db,cfg,mode,run,args}),p=await op('prepare'),v=await op('preview',p.runId);
  await op('send-once',p.runId,['--approval',v.approvalDigest,'--confirm',`SEND-ONE-LINE-PUSH:${p.runId}`]);await op('cleanup',p.runId);
  assert.deepEqual(db.state.outboxes.find(x=>x.id===10),old.ob);assert.deepEqual(db.state.attempts.filter(x=>x.outbox_id===10),old.a);assert.deepEqual(db.state.reservations.filter(x=>x.outbox_id===10),old.r);assert.equal(db.state.attempts.length,10);assert.equal(db.state.reservations.length,8);
});
