'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {diagnose,classify}=require('../services/line-network-diagnostic');
async function server(){const s=http.createServer((req,res)=>{if(req.url==='/slow'){const t=setTimeout(()=>{res.writeHead(200);res.end('late')},2000);req.on('close',()=>clearTimeout(t));return;}res.writeHead(req.url==='/health'?200:404,{'Content-Type':'text/plain'});res.end('mock-only')});await new Promise(r=>s.listen(0,'127.0.0.1',r));return s;}
test('loopback mock validates DNS, TCP and Node fetch without external requests',async()=>{
  const s=await server(),names=['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy'],saved=Object.fromEntries(names.map(n=>[n,process.env[n]]));
  try{for(const n of names)delete process.env[n];const r=await diagnose(`http://127.0.0.1:${s.address().port}/health`);assert.equal(r.dns.ok,true);assert.equal(r.dns.addressCount>0,true);assert.equal(r.tcp.ok,true);assert.deepEqual(r.tls,{ok:null,skipped:'http_endpoint'});assert.equal(r.http.status,200);assert.equal(r.http.ok,true);assert.equal(JSON.stringify(r).includes('mock-only'),false);}finally{for(const n of names){if(saved[n]===undefined)delete process.env[n];else process.env[n]=saved[n]}await new Promise(r=>s.close(r));}
});
// The budget covers DNS and TCP too: 500 ms leaves room on a loaded machine and still ends long before the 2 s reply.
test('local mock timeout is bounded and classified without leaking error text',async()=>{
  const s=await server();try{const r=await diagnose(`http://127.0.0.1:${s.address().port}/slow`,{timeoutMs:500});assert.equal(r.dns.ok,true);assert.equal(r.tcp.ok,true);assert.equal(r.http.ok,false);assert.equal(r.http.class,'timeout');assert.equal(JSON.stringify(r).includes('late'),false);}finally{await new Promise(r=>s.close(r));}
});
test('network classifier exposes only allowlisted error classes/codes',()=>{
  assert.deepEqual(classify(Object.assign(new Error('private'),{code:'ENOTFOUND'})),{class:'dns',code:'ENOTFOUND'});
  assert.deepEqual(classify(Object.assign(new Error('private'),{code:'ERR_TLS_CERT_ALTNAME_INVALID'})),{class:'tls',code:'ERR_TLS_CERT_ALTNAME_INVALID'});
  assert.deepEqual(classify(Object.assign(new Error('private'),{cause:{code:'ECONNRESET'}})),{class:'connection',code:'ECONNRESET'});
  assert.deepEqual(classify(Object.assign(new Error('private token value'),{code:'OTHER_SECRET'})),{class:'network',code:null});
});
test('diagnostic timeout is range-limited and CLI target policy can be checked without network',async()=>{
  await assert.rejects(diagnose('http://127.0.0.1/',{timeoutMs:0}),/Invalid timeout/);
  const s=await server();try{const url=`http://127.0.0.1:${s.address().port}`;assert.equal((await diagnose(url)).http.status,404);}finally{await new Promise(r=>s.close(r));}
});
