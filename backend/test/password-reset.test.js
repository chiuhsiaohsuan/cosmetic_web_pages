'use strict';
// Offline route checks: SQL and mail are doubles, never a MySQL connection.
const test=require('node:test'),assert=require('node:assert/strict'),express=require('express');
const policy=require('../services/password-reset-token');
let queries=[],mail,mailMode='success',consumeError=false,selected,server,base;
const db={query(sql,args,cb){queries.push({sql,args});if(sql.trim().startsWith('SELECT'))return cb(null,[{id:1,email:'synthetic@example.invalid',reset_token:selected}]);if(sql.includes('SET password'))return cb(consumeError?Error('synthetic connection loss'):null,{affectedRows:1});cb(null,{affectedRows:1});}};
for(const [path,exports] of [['../db',db],['../middleware/mailer',{sendMail(options,cb){mail=options;if(mailMode==='throw')throw Error('synthetic mail failure');cb(mailMode==='error'?Error('synthetic mail failure'):null,{});}}]])require.cache[require.resolve(path)]={id:require.resolve(path),filename:require.resolve(path),loaded:true,exports};
test.before(async()=>{const app=express();app.use(express.json());app.use(require('../routes/forgotPass'));server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));base='http://127.0.0.1:'+server.address().port;});
test.after(()=>new Promise(r=>server.close(r)));
test('password policy accepts eight characters without composition rules and caps UTF-8 bytes',()=>{
  for(const value of ['12345678','a'.repeat(72),'密'.repeat(24),'😀'.repeat(8)])assert.equal(policy.validPassword(value),true);
  for(const value of ['1234567','a'.repeat(73),'密'.repeat(25),'😀'.repeat(7),null,{}])assert.equal(policy.validPassword(value),false);
});
async function post(path,body){return fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
test('rejects non-string and over-72-byte passwords before any SQL',async()=>{for(const password of [{},'', '密'.repeat(25)]){queries=[];assert.equal((await post('/reset-password',{token:'a'.repeat(64),newPassword:password})).status,400);assert.equal(queries.length,0);}assert.equal(policy.validPassword('密'.repeat(24)),true);assert.equal(policy.validToken(policy.storedToken('a'.repeat(64))),false);});
test('new link stores only versioned hash and an explicit UTC deadline',async()=>{queries=[];mailMode='success';const r=await post('/forgot-password',{email:'synthetic@example.invalid'});assert.equal((await r.json()).accepted,true);const token=/token=([a-f0-9]{64})/.exec(mail.text)[1];assert.equal(queries[1].args[0],policy.storedToken(token));assert.match(queries[1].args[1],/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/);assert.match(queries[0].sql,/status='active' AND is_deleted=0/);});
test('current hashed link consumes the selected token using UTC and never retries unknown writes',async()=>{const token='b'.repeat(64);selected=policy.storedToken(token);consumeError=true;queries=[];const r=await post('/reset-password',{token,newPassword:'synthetic-password'});assert.equal(r.status,503);assert.equal((await r.json()).code,'RESET_OUTCOME_UNKNOWN');assert.equal(queries.length,2);assert.match(queries[1].sql,/reset_token_expiry > UTC_TIMESTAMP\(3\)/);assert.equal(queries[1].args[2],selected);consumeError=false;});
test('callback and synchronous mail failures return neutral acceptance',async()=>{for(const mode of ['error','throw']){mailMode=mode;const r=await post('/forgot-password',{email:'synthetic@example.invalid'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{accepted:true,message:policy.acceptedMessage});}});
