'use strict';

const ENDPOINT='https://api.line.me/v2/bot/message/push';
const retryKeyPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const mask=value=>typeof value==='string'&&value.length>8?value.slice(0,4)+'****'+value.slice(-4):null;
function emit(hook,phase,details={}){try{hook?.({phase,...details});}catch{}}
function networkClass(error){
  const name=error?.name,code=error?.cause?.code||error?.code;
  if(name==='TimeoutError'||name==='AbortError')return {reason:'timeout',errorCode:null};
  if(['ENOTFOUND','EAI_AGAIN'].includes(code))return {reason:'dns',errorCode:code};
  if(typeof code==='string'&&(code.startsWith('ERR_TLS_')||code.startsWith('CERT_')))return {reason:'tls',errorCode:code};
  if(code==='UND_ERR_CONNECT_TIMEOUT'||code==='UND_ERR_HEADERS_TIMEOUT'||code==='UND_ERR_BODY_TIMEOUT')return {reason:'timeout',errorCode:code};
  if(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EPIPE','UND_ERR_SOCKET','UND_ERR_CLOSED'].includes(code))return {reason:'connection',errorCode:code};
  if(error instanceof TypeError&&!error.cause)return {reason:'request_construction',errorCode:null};
  return {reason:'network',errorCode:null};
}
const classificationNames={timeout:'timeout',dns:'dns_error',tls:'tls_error',connection:'connection_error',request_construction:'request_construction_error',network:'network_result_uncertain'};
const tokenPattern=/^[\x21-\x7E]+$/;
// Everything here is local and network-free; a failure proves nothing was transmitted.
function preflight(request,accessToken){
  const to=request?.body?.to,messages=request?.body?.messages,key=request?.headers?.['X-Line-Retry-Key'];
  if(typeof to!=='string'||!/^U[a-f0-9]{32}$/.test(to))return {reason:'invalid_recipient'};
  if(!Array.isArray(messages)||messages.length<1||messages.length>5)return {reason:'invalid_messages'};
  if(!retryKeyPattern.test(key||''))return {reason:'invalid_retry_key'};
  if(typeof accessToken!=='string'||!tokenPattern.test(accessToken)||/["'`\\]/.test(accessToken))return {reason:'invalid_token_format'};
  for(const m of messages){
    if(!m||typeof m!=='object'||Array.isArray(m)||typeof m.type!=='string'||!m.type)return {reason:'invalid_messages'};
    if(m.type==='text'&&(typeof m.text!=='string'||!m.text||m.text.length>5000))return {reason:'invalid_messages'};
  }
  let body;
  try{body=JSON.stringify({to,messages});}catch{return {reason:'invalid_payload_serialization'};}
  if(typeof body!=='string')return {reason:'invalid_payload_serialization'};
  const headers={Authorization:'Bearer '+accessToken,'Content-Type':'application/json','X-Line-Retry-Key':key};
  try{if(typeof Headers==='function')new Headers(headers);}catch{return {reason:'invalid_header_construction'};}
  return {to,messages,key,body,headers};
}

function createLinePushSender({accessToken=process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN,fetchImpl=globalThis.fetch,timeoutMs=10000}={}){
  if(typeof accessToken!=='string'||!accessToken.trim()) throw Error('LINE_MESSAGING_CHANNEL_ACCESS_TOKEN is required');
  if(typeof fetchImpl!=='function') throw Error('Fetch implementation is required');
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000) throw Error('Invalid LINE request timeout');
  return {
    mode:'line',
    async send(request,{onRequestStart,onDiagnostic}={}){
      const checked=preflight(request,accessToken);
      if(checked.reason){emit(onDiagnostic,'preflight_failed',{errorClass:'preflight_validation_failed',reason:checked.reason});return {kind:'not_sent',status:0,retryable:false,reason:checked.reason,errorClass:'preflight_validation_failed'};}
      const {key,body,headers}=checked;
      emit(onDiagnostic,'preflight_passed');
      if(onRequestStart){
        try{await onRequestStart();}
        catch{emit(onDiagnostic,'reservation_failed',{errorClass:'reservation'});return {kind:'not_sent',status:0,retryable:false,reason:'request_reservation_failed'};}
      }
      let response;
      try{
        emit(onDiagnostic,'fetch_started');
        response=await fetchImpl(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),        headers,body});
      }catch(error){
                // fetch already started: we cannot prove LINE never received it, so this stays uncertain.
                const classified=networkClass(error),classification=classificationNames[classified.reason];emit(onDiagnostic,'network_error',{errorClass:classified.reason,classification,errorCode:classified.errorCode});
                return {kind:'uncertain',status:0,retryable:classified.reason!=='request_construction',reason:classified.reason==='timeout'?'timeout':'network_error',errorClass:classified.reason,classification,errorCode:classified.errorCode};
      }
      const status=Number(response.status),requestId=response.headers?.get?.('x-line-request-id')||null,acceptedRequestId=response.headers?.get?.('x-line-accepted-request-id')||null;
      emit(onDiagnostic,'response_received',{httpStatus:Number.isFinite(status)?status:0,requestIdMasked:mask(requestId),acceptedRequestIdMasked:mask(acceptedRequestId)});
      try{await response.body?.cancel?.();}catch{}
      if(status>=200&&status<300) return {kind:'accepted',status,requestId};
      if(status===409&&acceptedRequestId) return {kind:'already_accepted',status,requestId,acceptedRequestId};
      if(status===409) return {kind:'uncertain',status,requestId,retryable:false,reason:'conflict_without_accepted_request_id'};
      if(status===429) return {kind:'rate_limited',status,requestId,retryAfter:response.headers?.get?.('retry-after')||null,retryable:false};
      if(status>=500&&status<=599) return {kind:'uncertain',status,requestId,retryable:true,reason:'server_error'};
      if(status>=400&&status<=499) return {kind:'permanent_failure',status,requestId,retryable:false};
      return {kind:'uncertain',status:Number.isFinite(status)?status:0,requestId,retryable:true,reason:'unexpected_response'};
    }
  };
}

module.exports={createLinePushSender,ENDPOINT,retryKeyPattern};
