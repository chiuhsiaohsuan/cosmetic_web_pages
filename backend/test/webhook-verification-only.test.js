const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path');
process.env.COSMETIC_ENV_FILE=path.join(__dirname,'../.env.example');
process.env.LINE_MESSAGING_CHANNEL_SECRET='synthetic-only';
process.env.LINE_BOT_USER_ID='U'+'a'.repeat(32);
const {webhook}=require('../routes/line');
test('verification-only accepts signed matching empty events, rejects real events and wrong signatures/destination',async()=>{
  async function call(body,badSignature=false){
    const raw=Buffer.from(JSON.stringify(body));let status;
    const signature=crypto.createHmac('sha256',badSignature?'wrong':'synthetic-only').update(raw).digest('base64');
    await webhook({body:raw,get:()=>signature,app:{locals:{lineWebhookVerificationOnly:true}}},{set(){},sendStatus(n){status=n;}});return status;
  }
  const empty={destination:process.env.LINE_BOT_USER_ID,events:[]};
  assert.equal(await call(empty),200);
  assert.equal(await call(empty,true),401);
  assert.equal(await call({...empty,destination:'U'+'b'.repeat(32)}),400);
  assert.equal(await call({...empty,events:[{type:'unfollow'}]}),503);
});
