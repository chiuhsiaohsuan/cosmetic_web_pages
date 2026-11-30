'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createVerifier,matchBinding}=require('../services/line-liff-booking');
const at=Date.parse('2026-11-12T01:00:00.000Z'),token='synthetic.payload.signature',channelId='1234567890',sub='U'+'a'.repeat(32),claims=()=>({iss:'https://access.line.me',aud:channelId,sub,exp:at/1000+3600,iat:at/1000});
test('LIFF verifier cannot be created without explicit approval or channel configuration',()=>{
 assert.throws(()=>createVerifier({channelId}),{code:'LIFF_NOT_APPROVED'});assert.throws(()=>createVerifier({approved:true,channelId:'other'}),{code:'LIFF_NOT_APPROVED'});
});
test('only official verify endpoint is called once; server verifies audience, issuer, expiry and LINE subject',async()=>{
 let calls=0;const verify=createVerifier({channelId,approved:true,now:()=>at,fetchImpl:async(url,options)=>{calls++;assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');assert.equal(options.redirect,'error');assert.equal(options.method,'POST');assert.equal(options.body.get('id_token'),token);assert.equal(options.body.get('client_id'),channelId);return new Response(JSON.stringify(claims()));}});
 assert.equal(await verify(token),sub);assert.equal(calls,1);
 for(const patch of [{iss:'other'},{aud:'other'},{exp:at/1000},{iat:at/1000+120},{sub:'forged'},{exp:'999999999999'}]){const wrong=createVerifier({channelId,approved:true,now:()=>at,fetchImpl:async()=>new Response(JSON.stringify({...claims(),...patch}))});await assert.rejects(wrong(token),{code:'LIFF_TOKEN_INVALID'});}
});
test('invalid tokens, oversized responses and network uncertainty never retry or echo token',async()=>{
 let calls=0;const verify=createVerifier({channelId,approved:true,now:()=>at,fetchImpl:async()=>{calls++;throw Error(token);}});
 await assert.rejects(verify('not-a-token'),{code:'LIFF_TOKEN_INVALID'});assert.equal(calls,0);
 await assert.rejects(verify(token),e=>e.code==='LIFF_VERIFICATION_UNAVAILABLE'&&!e.message.includes(token));assert.equal(calls,1);
 const huge=createVerifier({channelId,approved:true,now:()=>at,fetchImpl:async()=>new Response('x'.repeat(65537))});await assert.rejects(huge(token),{code:'LIFF_VERIFICATION_UNAVAILABLE'});
});
test('verified LINE subject must match this website member binding with consent and no block',async()=>{
 const row={line_user_id:sub,consent_at:'2026-11-01 00:00:00',blocked:0};
 await matchBinding({query:async(sql,a)=>{assert.ok(sql.endsWith('FOR SHARE'));assert.deepEqual(a,[1000]);return [[row]];}},1000,sub);
 for(const value of [null,{...row,line_user_id:'U'+'b'.repeat(32)},{...row,consent_at:null},{...row,blocked:1}])await assert.rejects(matchBinding({query:async()=>[value?[value]:[]]},1000,sub),{code:'LIFF_BINDING_MISMATCH'});
});
test('default capability is disabled and never touches pool or LINE',()=>{
 const router=require('../routes/service-booking-requests').createRouter({pool:{getConnection(){throw Error('must not connect');}},env:{}});let result;
 router.stack.find(layer=>layer.route?.path==='/capabilities').route.stack[0].handle({}, {json(value){result=value;}});
 assert.equal(result.enabled,false);assert.equal(result.liffEnabled,false);assert.equal(result.liffId,null);
});
