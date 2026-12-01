'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createLinePushSender,ENDPOINT}=require('../services/line-push-sender');
const recipient='U'+'a'.repeat(32),retryKey='123e4567-e89b-42d3-a456-426614174000';
const request={headers:{'X-Line-Retry-Key':retryKey},body:{to:recipient,messages:[{type:'text',text:'Synthetic order dispatched'}]}};
function response(status,headers={}){return {status,headers:{get:key=>headers[key.toLowerCase()]||null},body:{cancel:async()=>{}}};}
function sender(fetchImpl){return createLinePushSender({accessToken:'unit-test-token',fetchImpl,timeoutMs:1000});}
test('push uses official HTTPS endpoint, bearer auth, JSON and the supplied retry key',async()=>{
  let captured;const phases=[];const s=sender(async(url,options)=>{captured={url,options};return response(200,{'x-line-request-id':'1234567890123456'});});
  const result=await s.send(request,{onDiagnostic:event=>phases.push(event)});
  assert.equal(captured.url,ENDPOINT);assert.equal(captured.options.method,'POST');assert.equal(captured.options.redirect,'error');
  assert.equal(captured.options.headers.Authorization,'Bearer unit-test-token');assert.equal(captured.options.headers['Content-Type'],'application/json');assert.equal(captured.options.headers['X-Line-Retry-Key'],retryKey);
  assert.deepEqual(JSON.parse(captured.options.body),request.body);assert.equal(result.kind,'accepted');assert.equal(result.status,200);assert.equal(result.requestId,'1234567890123456');
  assert.deepEqual(phases.map(x=>x.phase),['preflight_passed','fetch_started','response_received']);assert.equal(phases[2].requestIdMasked,'1234****3456');assert.equal(JSON.stringify(phases).includes(recipient),false);assert.equal(JSON.stringify(phases).includes('unit-test-token'),false);
});
test('same retry key and exact body can be resent for LINE deduplication',async()=>{
  const calls=[];const s=sender(async(url,options)=>{calls.push({url,key:options.headers['X-Line-Retry-Key'],body:options.body});return response(500);});
  await s.send(request);await s.send(request);assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].key,retryKey);
});
test('accepted retry-key conflict is terminal accepted, not retryable',async()=>{
  const result=await sender(async()=>response(409,{'x-line-request-id':'retry-request','x-line-accepted-request-id':'accepted-request'})).send(request);
  assert.deepEqual(result,{kind:'already_accepted',status:409,requestId:'retry-request',acceptedRequestId:'accepted-request'});
});
test('409 without accepted-request-id is uncertain and is not treated as successful delivery',async()=>{
  const result=await sender(async()=>response(409,{'x-line-request-id':'retry-request'})).send(request);
  assert.deepEqual(result,{kind:'uncertain',status:409,requestId:'retry-request',retryable:false,reason:'conflict_without_accepted_request_id'});
});
for(const status of [400,401,403])test(`HTTP ${status} is a permanent non-retryable failure`,async()=>{
  const result=await sender(async()=>response(status)).send(request);assert.equal(result.kind,'permanent_failure');assert.equal(result.status,status);assert.equal(result.retryable,false);
});
test('HTTP 429 is surfaced for manual rate-limit handling and is not automatically retried',async()=>{
  const result=await sender(async()=>response(429,{'retry-after':'30'})).send(request);assert.equal(result.kind,'rate_limited');assert.equal(result.status,429);assert.equal(result.retryable,false);
});
test('HTTP 5xx is uncertain and can be retried using the same retry key',async()=>{
  const result=await sender(async()=>response(503)).send(request);assert.equal(result.kind,'uncertain');assert.equal(result.status,503);assert.equal(result.retryable,true);assert.equal(result.reason,'server_error');
});
test('timeout is uncertain and reports no response status',async()=>{
  const error=Object.assign(new Error('timeout'),{name:'TimeoutError'});const phases=[];const result=await sender(async()=>{throw error;}).send(request,{onDiagnostic:event=>phases.push(event)});assert.equal(result.kind,'uncertain');assert.equal(result.reason,'timeout');assert.equal(result.errorClass,'timeout');assert.equal(phases.at(-1).phase,'network_error');assert.equal(phases.at(-1).errorClass,'timeout');
});
test('network failure is uncertain and reports no error text',async()=>{
  const error=Object.assign(new Error('private detail must not leak'),{cause:{code:'ENOTFOUND'}}),phases=[];const result=await sender(async()=>{throw error;}).send(request,{onDiagnostic:event=>phases.push(event)});assert.equal(result.kind,'uncertain');assert.equal(result.errorClass,'dns');assert.equal(result.errorCode,'ENOTFOUND');assert.equal(JSON.stringify(result).includes('private detail'),false);assert.equal(JSON.stringify(phases).includes('private detail'),false);
});
test('reservation failure before fetch is definite not-sent',async()=>{
  let calls=0;const result=await sender(async()=>{calls++;return response(200);}).send(request,{onRequestStart:async()=>{throw Error('reservation denied')}});
  assert.deepEqual(result,{kind:'not_sent',status:0,retryable:false,reason:'request_reservation_failed'});assert.equal(calls,0);
});
test('missing token is rejected and invalid recipient or retry key is not sent before network',async()=>{
  let calls=0;const fetchImpl=async()=>{calls++;return response(200);};
  assert.throws(()=>createLinePushSender({accessToken:''}),/required/);
  const s=sender(fetchImpl);assert.equal((await s.send({...request,body:{...request.body,to:'invalid'}})).kind,'not_sent');
  assert.equal((await s.send({...request,headers:{}})).kind,'not_sent');assert.equal(calls,0);
});
test('sender returns accepted, not delivery confirmation, and never logs token or recipient',async()=>{
  const logs=[],old=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{const result=await sender(async()=>response(200)).send(request);assert.equal(result.kind,'accepted');}finally{console.log=old;}
  assert.deepEqual(logs,[]);assert.equal(JSON.stringify(logs).includes(recipient),false);
});
