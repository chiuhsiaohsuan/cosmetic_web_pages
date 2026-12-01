'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const fail=()=>{throw Error('p3_configuration_not_ready');};
function validateP3Config(input,{now=Date.now(),requireBinding=true}={}){
  const c=structuredClone(input),t=c?.target,a=c?.association;
  if(![1,2].includes(c?.version)||!t||t.host!=='127.0.0.1'||t.port!==33307||!/^cosmetic_test_line_(p3|acceptance)_[a-f0-9]{12,32}$/.test(t.database||'')||t.database==='cosmetic_test_line_p3_1ab2076ee776d555'||!Array.isArray(c.allowedDatabases)||!c.allowedDatabases.includes(t.database)||c.allowedDatabases.some(n=>!/^cosmetic_test_line_(p3|acceptance)_[a-f0-9]{12,32}$/.test(n)))fail();
  if(c.version===2&&(!require('./line-p3-isolation').validDatabase(t.database)||c.allowedDatabases.length!==1||c.dbReservation!==true||c.schedulerEnabled!==false||!c.security?.planFile||!c.security.baselineFile))fail();
  if(!/^[a-f0-9-]{36}$/i.test(t.serverUuid||'')||!Number.isSafeInteger(c.memberId)||c.memberId<1000||!Number.isInteger(c.apiPort)||c.apiPort<1024||c.apiPort>65535||[3101,3102,4310,4312].includes(c.apiPort))fail();
  function noSecrets(v){if(v&&typeof v==='object')for(const [k,x] of Object.entries(v)){if(/password|secret|access.?token|refresh.?token/i.test(k))fail();noSecrets(x);}}
  noSecrets(c);
  if(c.version===2&&!requireBinding)return c;
  let site,callback;try{site=new URL(c.site);callback=new URL(c.callback);}catch{fail();}
  if(site.protocol!=='https:'||site.pathname!=='/'||site.search||site.hash||site.username||site.password||callback.href!==new URL('/api/line/callback',site).href)fail();
  if(c.version===2&&(!c.httpsApproval?.approved||!c.httpsApproval.reference||/REPLACE|PLACEHOLDER|example\.(test|com|org)|\.invalid|localhost|127\.0\.0\.1/i.test(site.hostname)))fail();
  if(!/^[0-9]+$/.test(c.loginChannelId||'')||! /^[0-9]+$/.test(c.messagingChannelId||'')||!/^U[a-f0-9]{32}$/.test(c.companyBotId||'')||!c.privateStateDirectory||!require('node:path').isAbsolute(c.privateStateDirectory))fail();
  if(!a||a.operatorConfirmed!==true||a.loginChannelId!==c.loginChannelId||a.messagingChannelId!==c.messagingChannelId||a.companyBotId!==c.companyBotId||!a.loginProviderId||a.loginProviderId!==a.messagingProviderId||!Number.isFinite(a.reviewedAt)||!Number.isFinite(a.expiresAt)||a.reviewedAt>now||a.expiresAt<=now||a.expiresAt-a.reviewedAt>86400000)fail();
  if(c.version===2&&!a.reference)fail();
  // Configuration is metadata only; actual credentials must be process supplied.
  return c;
}
function loadP3Config(file,options){const raw=fs.readFileSync(file);return {...validateP3Config(JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,'')),options),configDigest:crypto.createHash('sha256').update(raw).digest('hex')};}
async function checkP3Identity(query,c){
  const [[r]]=await query('SELECT DATABASE() AS db,@@port AS port,@@bind_address AS bind_address,@@server_uuid AS server_uuid');
  if(r?.db!==c.target.database||Number(r.port)!==c.target.port||r.bind_address!==c.target.host||r.server_uuid!==c.target.serverUuid)throw Error('p3_database_identity_mismatch');
}
async function checkP3Member(query,c,{fresh=true}={}){
  const [[r]]=await query('SELECT id,email,role,status,is_deleted,password FROM users WHERE id=?',[c.memberId]);
  if(!r||Number(r.id)!==c.memberId||r.role!=='user'||r.status!=='active'||r.is_deleted||!/@example\.test$/i.test(r.email||''))throw Error('p3_member_not_eligible');
  if(fresh){const [[n]]=await query('SELECT COUNT(*) n FROM orders WHERE user_id=?',[c.memberId]);if(Number(n?.n)!==0)throw Error('p3_member_has_order_history');}
  return r;
}
module.exports={validateP3Config,loadP3Config,checkP3Identity,checkP3Member};
