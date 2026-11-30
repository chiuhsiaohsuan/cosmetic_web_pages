'use strict';
const fail=code=>{throw Object.assign(Error(code),{status:502,code});};
async function boundedJson(response){
  const reader=response.body?.getReader();if(!reader)fail('oauth_response_invalid');
  const chunks=[];let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();fail('oauth_response_invalid');}chunks.push(Buffer.from(value));}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch(e){if(['AbortError','TimeoutError'].includes(e?.name))throw e;fail('oauth_response_invalid');}finally{reader.releaseLock();}
}
function createLineIdentity({fetchImpl=globalThis.fetch,timeoutMs=10000,now=Date.now,assertOpen=()=>{}}={}){
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw Error('invalid_identity_timeout');
  return async function identity(code,challenge,c){
    let tokens=null,claims=null;
    async function call(endpoint,options,phase){
      assertOpen();
      try{
        const response=await fetchImpl('https://api.line.me'+endpoint,{...options,redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
        if(response.status!==200)fail(phase==='friendship'&&response.status===403?'friendship_forbidden':phase+'_http_failed');
        return await boundedJson(response);
      }catch(e){
        if(e?.code&&/^(oauth_|id_token_|friendship_)/.test(e.code)){e.phase=phase;throw e;}
        fail(phase+(['AbortError','TimeoutError'].includes(e?.name)?'_timeout':'_network_unknown'));
      }
    }
    const post=(url,data,phase)=>call(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data)},phase);
    try{
      tokens=await post('/oauth2/v2.1/token',{grant_type:'authorization_code',code,redirect_uri:c.callback,client_id:c.clientId,client_secret:c.secret,code_verifier:challenge.code_verifier},'oauth');
      if(!tokens||typeof tokens!=='object'||Array.isArray(tokens))fail('oauth_response_invalid');
      const scopes=new Set(typeof tokens.scope==='string'?tokens.scope.split(/\s+/):[]);
      if(!scopes.has('openid')||!scopes.has('profile')||tokens.token_type!=='Bearer'||typeof tokens.id_token!=='string'||typeof tokens.access_token!=='string'||! /^[\x21-\x7e]{1,2048}$/.test(tokens.access_token))fail('oauth_required_scope_or_token_missing');
      claims=await post('/oauth2/v2.1/verify',{id_token:tokens.id_token,client_id:c.clientId,nonce:challenge.nonce},'id_token');
      if(!claims||claims.iss!=='https://access.line.me'||String(claims.aud)!==c.clientId||claims.nonce!==challenge.nonce||!Number.isFinite(claims.exp)||claims.exp*1000<=now()||!/^U[a-f0-9]{32}$/.test(claims.sub||''))fail('id_token_claims_invalid');
      const friend=await call('/friendship/v1/status',{method:'GET',headers:{Authorization:'Bearer '+tokens.access_token}},'friendship');
      if(friend?.friendFlag!==true)fail('friendship_not_confirmed');
      // Never return OAuth tokens or profile data to the caller/browser.
      return {iss:claims.iss,aud:claims.aud,nonce:claims.nonce,exp:claims.exp,sub:claims.sub,friendship_confirmed:true};
    }finally{tokens=claims=null;}
  };
}
module.exports={createLineIdentity,boundedJson};

