'use strict';
// Explicit future local execution only; default plan is disconnected.
const path=require('node:path'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const S=require('./server.cjs'),B=createRequire(path.join(S.ROOT,'backend/package.json'));
function plan(){return {mode:'PLAN_ONLY',target:S.TARGET,listen:'127.0.0.1:3000',
 fixtures:{users:2,skus:1,stock:6,points:1000,lots:1,initialOrders:0,maxOrders:3},
 externalServices:false,worker:false,cleanup:false,requiresSeparateExecutionApproval:true,
 startAllowed:false,blockedReason:'POINTS_MALL_RESERVATION_NOT_READY'};}
function writeGate(req,res,next){
 if(['GET','HEAD','OPTIONS'].includes(req.method))return next();
 const allowed=req.method==='POST'&&(req.path==='/api/login'||req.path==='/api/logout'||
  /^\/api\/member\/points\/mall\/(?:quote|redemptions|orders\/[1-9]\d*\/cancel)$/.test(req.path)||
  /^\/api\/admin\/points\/mall\/orders\/[1-9]\d*\/(?:confirm-payment|ship)$/.test(req.path));
 return allowed?next():res.status(403).json({code:'MALL_ONLY_LOCAL_MODE'});
}
async function main(args){
 if(!args.length||args.length===1&&args[0]==='--plan')return plan();
 S.need(args.length===4&&args[0]==='--start'&&args[1]==='--run-tag'&&args[3]==='--fixtures','ARGUMENTS');
 // Stop before credentials, fixture writes or listener startup while this launcher uses the legacy adapter.
 S.need(false,'POINTS_MALL_RESERVATION_NOT_READY');
 S.need(!process.env.NODE_OPTIONS&&process.execArgv.length===0,'PRELOAD_FORBIDDEN');
 const cfg=S.config(args[2]);require('./interactive.cjs').configureRelease(cfg);
 Object.assign(cfg.env,{POINTS_MALL_ENABLED:'true'});S.applyEnvironment(cfg.env);
 const password=require('../../backend/services/terminal-password'),Audit=require('../../backend/services/commerce-local-audit-review');
 let raw,review,fixtures;
 try{
  let dbPassword=await password('Dedicated local APP password (hidden): ');
  raw=B('mysql2/promise').createPool({host:S.TARGET.host,port:S.TARGET.port,database:S.TARGET.database,user:S.TARGET.user,password:dbPassword,
   connectionLimit:1,waitForConnections:true,queueLimit:20,multipleStatements:false,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,timezone:'Z',charset:'utf8mb4',connectTimeout:5000});dbPassword=null;
  review=await Audit.promptReview();const checked=Audit.wrapPool(raw,review);
  const proof=await S.preflight(checked,{release:true,booking:true,mall:true});proof.auditReview=review;
  const pool=await require('./interactive-pool.cjs').createInteractivePool(checked,{release:true,mall:true});
  let adminPassword=await password('New synthetic admin password, 12+ characters / max 72 UTF-8 bytes (hidden): ');
  let memberPassword=await password('New synthetic member password, 12+ characters / max 72 UTF-8 bytes (hidden): ');
  fixtures=await require('./points-mall-fixtures.cjs').seed(pool,cfg,{approved:true,adminPassword,memberPassword});adminPassword=null;memberPassword=null;
  // Write the independent fixture ACK before any HTTP composition/listener starts.
  console.log(JSON.stringify({status:'MALL_FIXTURE_ACK',fixtures}));
  const express=B('express');cfg.mallRouter=express.Router();cfg.mallRouter.use((req,res,next)=>writeGate({method:req.method,path:'/api'+req.path},res,next));
  const app=S.createApp(pool,cfg,proof),database=require.cache[path.join(S.ROOT,'backend/db.js')].exports;
  const verifyToken=B('./middleware/verifyToken').createVerifyToken({database,enabled:()=>true,secret:()=>cfg.env.JWT_SECRET});
  const verifyAdmin=B('./middleware/verifyAdmin'),csrf=B('./middleware/csrf');
  const mall=await require('./points-mall-local.cjs').create({pool,review,fixture:fixtures,secret:crypto.randomBytes(32),verifyToken,verifyAdmin,csrf,approved:true});
  cfg.mallRouter.use(mall.router);
  const points=B('./routes/points').createPointsRouters({pool,verifyToken,verifyAdmin,env:cfg.env});cfg.mallRouter.use('/points-mall',points.mall);
  const server=await S.listenVerified(app,proof);S.armAuditExpiry(server,raw,review,Audit);
  process.once('SIGINT',()=>{server.close(()=>raw.end().finally(()=>process.exit()));server.closeIdleConnections();});
  return {status:'LOCAL_POINTS_MALL_STARTED',url:'http://127.0.0.1:3000',tag:cfg.tag,
   adminEmail:cfg.tag.toLowerCase()+'-admin@example.invalid',memberEmail:cfg.tag.toLowerCase()+'-member@example.invalid',
   fixtures,externalServices:false,workerStarted:false,expiresInMs:Audit.remaining(review)};
 }catch(e){
  if(review)Audit.revoke(review);if(raw)await raw.end().catch(()=>{});
  throw Object.assign(e,{fixtureCommit:fixtures?.commit==='ACK'?'ACK':e.outcome==='unknown'?'UNKNOWN':'NOT_ACKNOWLEDGED'});
 }
}
module.exports={main,plan,writeGate};
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:e.code||'MALL_LOCAL_START_FAILED',fixtureCommit:e.fixtureCommit,outcome:e.outcome,retryAllowed:false,cleanup:false}));process.exitCode=1;
});
