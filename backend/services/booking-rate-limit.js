'use strict';
// Reuse the member repository's persistent, atomic counters. No new schema or
// process-local quota that disappears when an application instance restarts.
const crypto=require('node:crypto'),S=require('./commerce-store'),P=require('./commerce-policy'),V=require('./sku-validation');
const LIMITS=Object.freeze({member:60,write:12,line:20,ip:240});
function createLimiter({pool,secret,now=Date.now,transaction=work=>S.transaction(pool,work)}){
 return {async consume({userId,ip,write=false,line=false}){
  if(!Buffer.isBuffer(secret)||secret.length!==32)P.fail('BOOKING_RATE_NOT_CONFIGURED','預約安全設定尚未完成',503);
  const id=V.id(String(userId)),at=now();if(!Number.isFinite(at))P.fail('BOOKING_RATE_CLOCK_INVALID','預約時間尚未確認',503);
  const bucket=new Date(Math.floor(at/60000)*60000),retryAfterSeconds=Math.max(1,Math.ceil((bucket.getTime()+60000-at)/1000));
  const scopes=[['member',id],['ip',String(ip||'unknown').slice(0,200)]];if(write)scopes.push(['write',id]);if(line)scopes.push(['line',id]);
  const counters=scopes.map(([scope,value])=>({key:crypto.createHmac('sha256',secret).update(JSON.stringify(['booking-rate-v1',scope,value])).digest('hex'),limit:LIMITS[scope]})).sort((a,b)=>a.key.localeCompare(b.key));
  // Return a denial instead of throwing inside the transaction: even failed
  // business attempts must retain their incremented counters after COMMIT.
  const allowed=await transaction(async c=>{const repo=require('./member-repository').createMemberRepository(c).read;let ok=true;for(const counter of counters)if(await repo.rate(counter.key,bucket)>counter.limit)ok=false;return ok;});
  return {allowed,retryAfterSeconds};
 }};
}
module.exports={createLimiter,LIMITS};
