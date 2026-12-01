'use strict';
// Loopback-only. Synthetic tokens; no LINE endpoint, no real token, no database.
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createLinePushSender}=require('../services/line-push-sender');
const {reserveSingleSend}=require('../services/line-push-approval');
const recipient='U'+'a'.repeat(32),retryKey='123e4567-e89b-42d3-a456-426614174000';
const request=(over={})=>({headers:{'X-Line-Retry-Key':retryKey,...(over.headers||{})},body:{to:recipient,messages:[{type:'text',text:'Synthetic'}],...(over.body||{})}});
async function attempt(token,req=request()){
  let hits=0,seenAuth=null,seenKey=null;
  const server=http.createServer((r,res)=>{hits++;seenAuth=r.headers.authorization;seenKey=r.headers['x-line-retry-key'];res.end('{}');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const phases=[];let reservations=0;
  try{
    const sender=createLinePushSender({accessToken:token,fetchImpl:(_u,o)=>fetch(url,o),timeoutMs:3000});
    const result=await sender.send(req,{onRequestStart:async()=>{reservations++;},onDiagnostic:e=>phases.push(e)});
    return {result,hits,reservations,phases,seenAuth,seenKey};
  }finally{server.closeAllConnections?.();await new Promise(r=>server.close(r));}
}
test('well-formed synthetic token builds Bearer header and sends exactly once',async()=>{
  const r=await attempt('SYNTH-token_123+/=');
  assert.equal(r.result.kind,'accepted');assert.equal(r.hits,1);assert.equal(r.reservations,1);
  assert.equal(r.seenAuth,'Bearer SYNTH-token_123+/=');assert.equal(r.seenKey,retryKey);
});
const bad=[['C0 control',"SYNTH\u0001tok"],['DEL',"SYNTH\u007Ftok"],['NUL',"SYNTH\u0000tok"],['LF',"SYNTH\ntok"],['CRLF',"SYNTH\r\ntok"],['BOM',"SYNTH\uFEFFtok"],['zero-width',"SYNTH\u200Btok"],['full-width',"SYNTH\uFF21tok"],['C1',"SYNTH\u0085tok"],['NBSP',"SYNTH\u00A0tok"],['inner space',"SYNTH tok"],['leading space',' SYNTHtok'],['trailing space','SYNTHtok '],['tab',"SYNTH\ttok"],['quote','"SYNTHtok"'],['apostrophe',"SYNTH'tok"],['backslash','SYNTH\\tok']];
for(const [name,token] of bad){
  test(`preflight rejects token with ${name}: 0 HTTP requests, no reservation, not_sent`,async()=>{
    const r=await attempt(token);
    assert.equal(r.hits,0);assert.equal(r.reservations,0);
    assert.equal(r.result.kind,'not_sent');assert.equal(r.result.reason,'invalid_token_format');assert.equal(r.result.errorClass,'preflight_validation_failed');
    assert.equal(r.phases.some(p=>p.phase==='fetch_started'),false);
    assert.equal(JSON.stringify([r.result,r.phases]).includes('SYNTH'),false);
  });
}
test('token is never trimmed or repaired',async()=>{
  const r=await attempt('SYNTHtok\n');assert.equal(r.hits,0);assert.equal(r.result.kind,'not_sent');
});
for(const [name,req,reason] of [
  ['bad recipient',request({body:{to:'U'+'A'.repeat(32)}}),'invalid_recipient'],
  ['bad retry key',request({headers:{'X-Line-Retry-Key':'nope'}}),'invalid_retry_key'],
  ['no messages',request({body:{messages:[]}}),'invalid_messages'],
  ['6 messages',request({body:{messages:Array(6).fill({type:'text',text:'x'})}}),'invalid_messages'],
  ['non-object message',request({body:{messages:['x']}}),'invalid_messages'],
  ['empty text',request({body:{messages:[{type:'text',text:''}]}}),'invalid_messages'],
  ['oversize text',request({body:{messages:[{type:'text',text:'x'.repeat(5001)}]}}),'invalid_messages'],
  ['circular payload',(()=>{const m={type:'text',text:'x'};m.self=m;return request({body:{messages:[m]}});})(),'invalid_payload_serialization'],
  ['bigint payload',request({body:{messages:[{type:'text',text:'x',n:1n}]}}),'invalid_payload_serialization']
]){
  test(`preflight rejects ${name} before reservation and network`,async()=>{
    const r=await attempt('SYNTH-token',req);
    assert.equal(r.hits,0);assert.equal(r.reservations,0);assert.equal(r.result.kind,'not_sent');assert.equal(r.result.reason,reason);
  });
}
test('network error after fetch started stays uncertain and is classified without leaking',async()=>{
  const phases=[];
  for(const [err,cls,errorClass] of [
    [Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNREFUSED'}}),'connection_error','connection'],
    [Object.assign(new TypeError('fetch failed'),{cause:{code:'ENOTFOUND'}}),'dns_error','dns'],
    [Object.assign(new TypeError('fetch failed'),{cause:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}}),'tls_error','tls'],
    [Object.assign(new TypeError('fetch failed'),{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}}),'timeout','timeout'],
    [Object.assign(new TypeError('fetch failed'),{cause:{code:'SOMETHING_NEW'}}),'network_result_uncertain','network']
  ]){
    const s=createLinePushSender({accessToken:'SYNTH-token',fetchImpl:async()=>{throw err;},timeoutMs:1000});
    const r=await s.send(request(),{onRequestStart:async()=>{},onDiagnostic:e=>phases.push(e)});
    assert.equal(r.kind,'uncertain');assert.equal(r.classification,cls);assert.equal(r.errorClass,errorClass);assert.equal(r.retryable,true);
  }
  assert.equal(JSON.stringify(phases).includes('SYNTH-token'),false);
});
test('TypeError thrown by fetch itself is NOT treated as definitely not sent',async()=>{
  const s=createLinePushSender({accessToken:'SYNTH-token',fetchImpl:async()=>{throw new TypeError('Invalid value');},timeoutMs:1000});
  let reserved=0;const r=await s.send(request(),{onRequestStart:async()=>{reserved++;}});
  assert.equal(r.kind,'uncertain');assert.notEqual(r.kind,'not_sent');assert.equal(r.classification,'request_construction_error');assert.equal(r.retryable,false);assert.equal(reserved,1);
});
test('concurrent senders cannot bypass the one-shot reservation',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'line-once-'));
  try{
    const file=path.join(dir,'once.json');let fetches=0;
    const writePrivate=(f,v)=>fs.writeFileSync(f,JSON.stringify(v),{flag:'wx'});
    const mk=()=>createLinePushSender({accessToken:'SYNTH-token',fetchImpl:async()=>{fetches++;await new Promise(r=>setTimeout(r,20));return {status:200,headers:{get:()=>null},body:{cancel:async()=>{}}};},timeoutMs:1000});
    const results=await Promise.all(Array.from({length:8},()=>mk().send(request(),{onRequestStart:async()=>reserveSingleSend(file,{state:'request_started'},writePrivate)})));
    assert.equal(fetches,1);
    assert.equal(results.filter(r=>r.kind==='accepted').length,1);
    assert.equal(results.filter(r=>r.kind==='not_sent'&&r.reason==='request_reservation_failed').length,7);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('preflight failure leaves one-shot reservation file uncreated',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'line-once-'));
  try{
    const file=path.join(dir,'once.json');
    const s=createLinePushSender({accessToken:'SYNTH\ntok',fetchImpl:async()=>assert.fail('fetch must not run'),timeoutMs:1000});
    const r=await s.send(request(),{onRequestStart:async()=>reserveSingleSend(file,{},(f,v)=>fs.writeFileSync(f,JSON.stringify(v),{flag:'wx'}))});
    assert.equal(r.kind,'not_sent');assert.equal(fs.existsSync(file),false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
