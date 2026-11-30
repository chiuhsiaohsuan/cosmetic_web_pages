'use strict';
const dns=require('node:dns').promises,net=require('node:net'),tls=require('node:tls');
const proxyNames=['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy'];
function classify(error){
  const code=error?.cause?.code||error?.code;
  if(error?.name==='TimeoutError'||error?.name==='AbortError'||code==='ETIMEDOUT')return {class:'timeout',code:code==='ETIMEDOUT'?code:null};
  if(code==='ENOTFOUND'||code==='EAI_AGAIN')return {class:'dns',code};
  if(typeof code==='string'&&(code.startsWith('ERR_TLS_')||code.startsWith('CERT_')))return {class:'tls',code};
  if(['ECONNREFUSED','ECONNRESET','EHOSTUNREACH','ENETUNREACH'].includes(code))return {class:'connection',code};
  return {class:'network',code:null};
}
function bounded(promise,ms,onTimeout){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(onTimeout()),ms);})]).finally(()=>clearTimeout(timer));}
async function tcpCheck(host,port,timeoutMs){
  return bounded(new Promise((resolve,reject)=>{const s=net.connect({host,port});s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',reject);}),timeoutMs,()=>Object.assign(Error('timeout'),{code:'ETIMEDOUT'})).then(()=>({ok:true})).catch(e=>({ok:false,...classify(e)}));
}
async function tlsCheck(host,port,timeoutMs){
  return bounded(new Promise((resolve,reject)=>{const s=tls.connect({host,port,servername:host,rejectUnauthorized:true});s.once('secureConnect',()=>{const result={authorized:s.authorized,protocol:s.getProtocol()||null};s.destroy();if(result.authorized)resolve(result);else reject(Object.assign(Error('TLS authorization failed'),{code:s.authorizationError||'CERT_AUTH'}));});s.once('error',reject);}),timeoutMs,()=>Object.assign(Error('timeout'),{code:'ETIMEDOUT'})).then(x=>({ok:true,...x})).catch(e=>({ok:false,...classify(e)}));
}
async function diagnose(url,{timeoutMs=5000,fetchImpl=globalThis.fetch,dnsLookup=dns.lookup,tcp=tcpCheck,tlsProbe=tlsCheck}={}){
  const u=new URL(url);if(!['http:','https:'].includes(u.protocol))throw Error('Only HTTP/HTTPS endpoints are supported');
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('Invalid timeout');
  const host=u.hostname,port=Number(u.port||(u.protocol==='https:'?443:80));
  let addresses=[];let dnsResult;
  try{const rows=await bounded(dnsLookup(host,{all:true,verbatim:true}),timeoutMs,()=>Object.assign(Error('DNS timeout'),{code:'ETIMEDOUT'}));addresses=rows.map(x=>x.address);dnsResult={ok:true,addressCount:addresses.length};}catch(e){dnsResult={ok:false,...classify(e)};}
  const tcpResult=dnsResult.ok?await tcp(host,port,timeoutMs):{ok:false,skipped:true};
  const tlsResult=u.protocol==='https:'&&tcpResult.ok?await tlsProbe(host,port,timeoutMs):{ok:null,skipped:u.protocol!=='https:'?'http_endpoint':'tcp_unavailable'};
  let httpResult={ok:null,skipped:true};
  if(tcpResult.ok&&tlsResult.ok!==false){
    try{const r=await fetchImpl(u.href,{method:'GET',redirect:'error',signal:AbortSignal.timeout(timeoutMs)});httpResult={ok:r.status>=200&&r.status<500,status:r.status};await r.body?.cancel?.();}
    catch(e){httpResult={ok:false,...classify(e)};}
  }
  const proxyEnvPresent=Object.fromEntries(proxyNames.map(k=>[k,!!process.env[k]]));
  return {protocol:u.protocol.replace(':',''),host,port,dns:dnsResult,tcp:tcpResult,tls:tlsResult,http:httpResult,proxyEnvPresent};
}
module.exports={diagnose,classify};
