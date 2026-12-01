const {test}=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');
const {signatureValid,settings}=require('../services/line');
test('webhook requires configured destination; valid signed empty events succeed without sending',async t=>{
  const keys=['COSMETIC_ENV_FILE','LINE_MESSAGING_CHANNEL_SECRET','LINE_BOT_USER_ID'];
  const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  t.after(()=>{for(const k of keys)if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];});
  process.env.COSMETIC_ENV_FILE=require('node:path').join(__dirname,'../.env.example');
  process.env.LINE_MESSAGING_CHANNEL_SECRET='synthetic-webhook-secret';
  process.env.LINE_BOT_USER_ID='U'+'b'.repeat(32);
  const {webhook}=require('../routes/line');
  const diagnostics=[];
  async function check(body,signature){
    const raw=Buffer.from(JSON.stringify(body));let status;
    await webhook({body:raw,app:{locals:{lineWebhookDiagnostic:d=>diagnostics.push(d)}},get:()=>signature||crypto.createHmac('sha256',process.env.LINE_MESSAGING_CHANNEL_SECRET).update(raw).digest('base64')},{set(){return this;},sendStatus(value){status=value;return this;}});
    return status;
  }
  assert.equal(await check({destination:process.env.LINE_BOT_USER_ID,events:[]}),200);
  assert.equal(await check({destination:process.env.LINE_BOT_USER_ID,events:[]},Buffer.alloc(32).toString('base64')),401);
  assert.equal(diagnostics.length,0);
  assert.equal(await check({destination:'U'+'c'.repeat(32),events:[]}),400);
  assert.deepEqual(diagnostics,[{status:400,reason:'destination_mismatch',destination:'U'+'c'.repeat(32)}]);
  delete process.env.LINE_BOT_USER_ID;
  assert.equal(await check({events:[]}),503);
});
test('LINE signature validates the exact raw bytes and rejects altered, absent and malformed signatures',()=>{
  const raw=Buffer.from('{ "events": [] }'),secret='local-test-only';
  const sig=crypto.createHmac('sha256',secret).update(raw).digest('base64');
  assert.equal(signatureValid(raw,sig,secret),true);
  for(const [b,s,k] of [[Buffer.from('{"events":[]}'),sig,secret],[raw,'',secret],[raw,sig,'wrong'],[raw,sig+'x',secret],[{},sig,secret]])assert.equal(signatureValid(b,s,k),false);
});
test('LINE binding is unavailable without explicit complete backend settings',()=>{assert.equal(settings().enabled,false);});
test('official OAuth adapter sends PKCE verifier then verifies ID token server-side without persisting tokens',async(t)=>{
  const calls=[];
  const previous=global.fetch;t.after(()=>{global.fetch=previous;});
  global.fetch=async(url,options)=>{
    calls.push({url,data:options.body?Object.fromEntries(options.body):null,options});
    const data=calls.length===1?{id_token:'synthetic-id-token',access_token:'synthetic-access-token',token_type:'Bearer',scope:'openid profile'}:
      calls.length===2?{iss:'https://access.line.me',aud:'123',nonce:'synthetic-nonce',exp:Math.floor(Date.now()/1000)+60,sub:'U'+'a'.repeat(32)}:{friendFlag:true};
    return new Response(JSON.stringify(data),{status:200});
  };
  const {officialIdentity}=require('../services/line');
  const result=await officialIdentity('synthetic-code',{code_verifier:'synthetic-verifier',nonce:'synthetic-nonce'},{callback:'https://example.test/api/line/callback',clientId:'123',secret:'synthetic-secret'});
  assert.equal(calls[0].url,'https://api.line.me/oauth2/v2.1/token');assert.equal(calls[0].data.code_verifier,'synthetic-verifier');
  assert.equal(calls[1].url,'https://api.line.me/oauth2/v2.1/verify');assert.equal(calls[1].data.id_token,'synthetic-id-token');assert.equal(calls[1].data.nonce,'synthetic-nonce');assert.equal(calls[1].data.client_id,'123');
  assert.equal(calls[2].url,'https://api.line.me/friendship/v1/status');assert.equal(calls[2].options.headers.Authorization,'Bearer synthetic-access-token');
  assert.equal(result.friendship_confirmed,true);assert.equal(JSON.stringify(result).includes('synthetic-access-token'),false);
});
