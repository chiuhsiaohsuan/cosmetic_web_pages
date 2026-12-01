'use strict';
const P=require('./commerce-policy'),{boundedJson}=require('./line-oauth-identity');
function createVerifier({channelId,approved=false,fetchImpl=globalThis.fetch,now=Date.now}){
 if(approved!==true||typeof channelId!=='string'||!/^\d{5,20}$/.test(channelId))P.fail('LIFF_NOT_APPROVED','LIFF 驗證尚未核准',503);
 return async token=>{
  if(typeof token!=='string'||token.length>8192||! /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))P.fail('LIFF_TOKEN_INVALID','LINE 身分驗證失敗',401);
  let claims;
  try{const response=await fetchImpl('https://api.line.me/oauth2/v2.1/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({id_token:token,client_id:channelId}),redirect:'error',signal:AbortSignal.timeout(8000)});if(response.status!==200)P.fail('LIFF_TOKEN_INVALID','LINE 身分驗證失敗',401);claims=await boundedJson(response);}
  catch(e){if(e.code==='LIFF_TOKEN_INVALID')throw e;P.fail('LIFF_VERIFICATION_UNAVAILABLE','LINE 身分驗證暫時無法完成，未送出預約',503);}
  if(claims?.iss!=='https://access.line.me'||String(claims.aud)!==channelId||!/^U[a-f0-9]{32}$/.test(claims.sub||'')||!Number.isFinite(claims.exp)||claims.exp*1000<=now()||!Number.isFinite(claims.iat)||claims.iat*1000>now()+60000)P.fail('LIFF_TOKEN_INVALID','LINE 身分驗證失敗',401);
  return claims.sub;
 };
}
async function matchBinding(c,userId,lineId){const [[binding]]=await c.query('SELECT line_user_id,consent_at,blocked FROM line_bindings WHERE user_id=? FOR SHARE',[userId]);if(!binding||binding.line_user_id!==lineId||!binding.consent_at||Number(binding.blocked))P.fail('LIFF_BINDING_MISMATCH','請先登入官網並綁定同一個 LINE 帳號',403);}
module.exports={createVerifier,matchBinding};
