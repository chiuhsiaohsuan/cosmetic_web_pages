'use strict';
// Explicitly started private HTTP origin behind operator-controlled fixed HTTPS. Never starts a tunnel.
const express=require('express'),cookieParser=require('cookie-parser'),jwt=require('jsonwebtoken'),bcrypt=require('bcrypt');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {openContext,safeError}=require('./line-p3-context.cjs');
const {checkP3Identity,checkP3Member}=require('../services/line-p3-config');
const {createP3Binding}=require('../services/line-p3-binding');
function createApp({config,query,transaction,loginSecret,fetchImpl,now=Date.now,onConfirmed,deadline=now()+1800000}){
  const app=express(),key=crypto.randomBytes(48),cookie='__Host-p3-binding';let failures=0;
  app.disable('x-powered-by');app.use(cookieParser());app.use(express.json({limit:'4kb'}));
  app.use((req,res,next)=>{res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"});if(now()>=deadline)return res.status(503).json({errorClass:'p3_binding_window_expired'});if(req.get('host')!==new URL(config.site).host)return res.status(403).end();next();});
  const binding=createP3Binding({config,query,transaction,loginSecret,fetchImpl,now,deadline,onConfirmed});
  const auth=req=>{try{return jwt.verify(req.cookies[cookie],key,{algorithms:['HS256'],issuer:'p3-binding',audience:config.configDigest});}catch{throw Error('p3_member_login_required');}};
  app.get('/',(req,res)=>res.type('html').send(`<!doctype html><meta charset="utf-8"><title>P3 LINE 綁定</title><p>限核准的 P3 測試會員；此入口 30 分鐘內關閉。</p><input id="email" type="email" placeholder="合成測試 email"><input id="password" type="password" placeholder="會員密碼"><button id="login">登入</button><p><label><input id="consent" type="checkbox">同意接收本次出貨通知，並確認已加入公司官方帳號好友</label></p><button id="bind">前往 LINE 授權</button><p id="message"></p><script>async function post(p,b){const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});if(!r.ok)throw Error('操作未通過，請停止並檢查');return r.json()}login.onclick=async()=>{try{await post('/session',{email:email.value,password:password.value});password.value='';message.textContent='會員登入成功'}catch(e){message.textContent=e.message}};bind.onclick=async()=>{try{const r=await post('/api/line/start',{consent:consent.checked});location.assign(r.authorization_url)}catch(e){message.textContent=e.message}};</script>`));
  app.use((req,res,next)=>{if(req.method!=='GET'&&(req.get('origin')!==new URL(config.site).origin||!req.is('application/json')))return res.status(403).end();next();});
  app.post('/session',async(req,res)=>{
    if(++failures>10)return res.status(429).end();
    const member=await checkP3Member(query,config);
    if(req.body.email!==member.email||typeof req.body.password!=='string'||req.body.password.length>256||!await bcrypt.compare(req.body.password,member.password))return res.status(401).json({errorClass:'p3_member_login_required'});
    const session=crypto.randomBytes(32).toString('hex');
    res.cookie(cookie,jwt.sign({id:config.memberId,scope:'p3-binding',session},key,{algorithm:'HS256',issuer:'p3-binding',audience:config.configDigest,expiresIn:Math.max(1,Math.floor((deadline-now())/1000))}),{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:deadline-now()});res.json({authenticated:true});
  });
  app.post('/api/line/start',async(req,res)=>{const a=auth(req);res.json(await binding.start(a,a.session,req.body.consent));});
  app.get('/api/line/callback',async(req,res)=>{const a=auth(req);await binding.complete(a,a.session,req.query.state,req.query.code);res.type('html').send('<meta charset="utf-8"><p>綁定與好友查核成功。請關閉此頁並停止綁定服務，再進行 Preview。</p>');});
  app.get('/api/line/status',async(req,res)=>res.json(await binding.status(auth(req))));
  app.use((e,req,res,next)=>{res.status(400).json(safeError(e));});
  return app;
}
async function main(args){
  const i=args.indexOf('--config'),file=i<0?null:args[i+1];
  if(!file||!args.includes('--approve-local-binding-service'))throw Error('explicit_binding_service_approval_required');
  const context=await openContext(file,{role:'service',requireBinding:true}),{db,config,guard}=context;
  try{
    await checkP3Member(db.query.bind(db),config);
    await guard(config.memberId);
    if(!process.env.P3_LOGIN_CHANNEL_SECRET)throw Error('process_scoped_login_credentials_required');
    // Single connection serialized transactions; never shares a transaction across OAuth HTTP calls.
    let queue=Promise.resolve();
    const locked=fn=>{const r=queue.then(fn);queue=r.catch(()=>{});return r;};
    const transaction=fn=>locked(async()=>{await guard(config.memberId);await db.beginTransaction();try{await checkP3Identity(db.query.bind(db),config);const r=await fn(db);await db.commit();return r;}catch(e){await db.rollback();throw e;}});
    const query=(...a)=>locked(()=>db.query(...a));
    const deadline=Date.now()+1800000;
    const app=createApp({config,query,transaction,loginSecret:process.env.P3_LOGIN_CHANNEL_SECRET,deadline,onConfirmed:async evidence=>{
      fs.writeFileSync(path.join(config.privateStateDirectory,`p3-friendship-${config.memberId}.json`),JSON.stringify({...evidence,configDigest:config.configDigest}),{flag:'wx',mode:0o600});
    }});
    const server=app.listen(config.apiPort,'127.0.0.1',()=>console.log(JSON.stringify({bindingService:'listening_loopback',deadlineMs:deadline})));let stopping=false;
    const stop=()=>{if(stopping)return;stopping=true;clearTimeout(timer);server.close(async()=>{delete process.env.P3_LOGIN_CHANNEL_SECRET;await db.end();});server.closeAllConnections();};
    const timer=setTimeout(stop,Math.max(0,deadline-Date.now()));process.once('SIGINT',stop);process.once('SIGTERM',stop);
  }catch(e){await db.end();throw e;}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.log(JSON.stringify(safeError(e)));process.exitCode=1;});
module.exports={createApp};
