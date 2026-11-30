'use strict';
const path=require('node:path'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const ROOT=path.resolve(__dirname,'../..'),backend=createRequire(path.join(ROOT,'backend/package.json'));
const TARGET=Object.freeze({host:'127.0.0.1',port:33386,database:'cosmetic_e2e_phase4_20261108',user:'cosmetic_phase4_app',uuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c'});
const CSP="default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws://127.0.0.1:4200; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function cleanEnvironment(inherited,extra={}){
 const env={};for(const k of ['SystemRoot','SYSTEMROOT','WINDIR','PATH','Path','PATHEXT','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','TERM','COLORTERM'])if(typeof inherited[k]==='string')env[k]=inherited[k];
 return {...env,...extra};
}
function config(tag,inherited=process.env){
 need(/^WEB-[a-f0-9]{16}$/.test(tag),'LOCAL_TAG_REQUIRED');
 const uploads=path.join(__dirname,'uploads',tag);
 const env=cleanEnvironment(inherited,{NODE_ENV:'test',PORT:'3000',DB_HOST:TARGET.host,DB_PORT:String(TARGET.port),DB_NAME:TARGET.database,DB_USER:TARGET.user,
  JWT_SECRET:crypto.randomBytes(32).toString('hex'),SKU_TEST_QUOTE_KEY_B64:crypto.randomBytes(32).toString('base64'),UPLOAD_ROOT:uploads,
  MAIL_DISABLED:'true',LINE_BINDING_ENABLED:'false',LINE_OFFICIAL_ENABLED:'false',POINTS_ENABLED:'false',POINTS_MALL_ENABLED:'false',
  SKU_POINTS_READ_ENABLED:'false',SKU_POINTS_OFFER_WRITE_ENABLED:'false',SKU_CASH_CHECKOUT_ENABLED:'false',SKU_ADMIN_WRITE_ENABLED:'false',SKU_INVENTORY_ADJUST_ENABLED:'false',
  MEMBER_SECURITY_ENABLED:'true',MEMBER_PROFILE_ENABLED:'false',MEMBER_ADDRESSES_ENABLED:'false',MEMBER_EMAIL_CHANGE_ENABLED:'false',IN_APP_NOTIFICATIONS_ENABLED:'false',NG_CLI_ANALYTICS:'false'});
 return {tag,uploads,env};
}
function applyEnvironment(env){for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);}
function validators(){
 // Import only the already-reviewed read-only helpers; never main(), seed() or exercise().
 const {identity,privileges,checks}=require('../phase4-simple/run.cjs');return {identity,privileges,checks};
}
async function preflight(raw,{release=false,booking=false,mall=false}={}){
 const c=await raw.getConnection();try{
  const v=validators(),identity=await v.identity(c),privileges=await v.privileges(c),checks=await (release?require('./release-checks.cjs').checks:v.checks)(c,{booking,mall});
  await c.query('SET SESSION TRANSACTION READ ONLY');
  const [[r]]=await c.query('SELECT @@SESSION.transaction_read_only AS readOnly');need(Number(r.readOnly)===1,'READ_ONLY_SESSION_REQUIRED');
  return {identity,privileges,checks,readOnly:true,...(release?{releaseVersion:require('../../backend/services/commerce-policy').VERSION}:{})};
 }finally{c.release();}
}
function readPool(raw){
 async function acquire(){
  const c=await raw.getConnection();try{await validators().identity(c);await c.query('SET SESSION TRANSACTION READ ONLY');const [[r]]=await c.query('SELECT @@SESSION.transaction_read_only AS readOnly');need(Number(r.readOnly)===1,'READ_ONLY_SESSION_REQUIRED');}catch(e){c.destroy();throw e;}
  return {
   async query(sql,params=[]){
    const read=/^\s*(SELECT|SHOW)\b/i.test(sql)&&!(/\bINTO\b|\bFOR\s+(UPDATE|SHARE)\b|\b(LOAD_FILE|GET_LOCK|SLEEP)\s*\(|;|\/\*|--/i.test(sql));
    need(read||sql==='SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY','READ_ONLY_SQL_ONLY');return c.query(sql,params);
   },
   beginTransaction:()=>c.query('START TRANSACTION READ ONLY'),commit:()=>c.commit(),rollback:()=>c.rollback(),release:()=>c.release(),
  };
 }
 return Object.freeze({getConnection:acquire,async query(sql,params){const c=await acquire();try{return await c.query(sql,params);}finally{c.release();}}});
}
function callbackDatabase(pool){
 return Object.freeze({promise:()=>pool,query(sql,params,cb){if(typeof params==='function'){cb=params;params=[];}need(typeof cb==='function','CALLBACK_REQUIRED');pool.query(sql,params||[]).then(([rows])=>cb(null,rows),e=>cb(e));}});
}
function requestGate(req,res,next,interactive=false){
 const host=req.get('host'),origin=req.get('origin');
 if(!['127.0.0.1:3000','127.0.0.1:4200'].includes(host))return res.sendStatus(421);
 if(origin&&origin!=='http://127.0.0.1:4200')return res.sendStatus(403);
 if(!interactive&&!['GET','HEAD','OPTIONS'].includes(req.method))return res.status(405).json({code:'READ_ONLY_SMOKE',message:'第一輪禁止資料寫入、登入及註冊'});
 if(req.method==='OPTIONS')return res.status(204).end();next();
}
function createApp(pool,cfg,proof){
 need(cfg.env.NODE_ENV==='test'&&cfg.env.UPLOAD_ROOT===cfg.uploads,'LOCAL_CONFIG_REQUIRED');
 // One explicit module injection prevents verifyToken's default db import from
 // evaluating backend/db.js. The actual factory also receives this same adapter.
 const dbFile=path.join(ROOT,'backend/db.js');need(!require.cache[dbFile],'DB_ALREADY_LOADED');
 const database=callbackDatabase(pool);require.cache[dbFile]={id:dbFile,filename:dbFile,loaded:true,exports:database};
 process.env.NODE_ENV='test';process.env.UPLOAD_ROOT=cfg.uploads;
 const express=backend('express'),app=express();app.disable('x-powered-by');
 app.use((req,res,next)=>{res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':CSP});next();});
 app.use((req,res,next)=>requestGate(req,res,next,cfg.interactive===true));
 if(cfg.resumeOrder)app.use(require(cfg.resumeShipment?'./resume-shipment.cjs':'./resume-payment.cjs').gate(cfg.resumeOrder));
 if(cfg.utcSmoke)app.use(require('./utc-smoke.cjs').gate);
 app.use((_req,res,next)=>proof.auditReview&&backend('./services/commerce-local-audit-review').remaining(proof.auditReview)<=0?res.status(503).json({code:'LOCAL_AUDIT_REVIEW_EXPIRED',retryAllowed:false}):next());
 app.use((req,res,next)=>pool.halted?res.status(503).json({code:'LOCAL_SESSION_HALTED',retryAllowed:false}):next());
 app.use(backend('express').json({limit:'256kb',verify:backend('./services/payment-money').verifyPaymentMoney}));app.use(backend('cookie-parser')());
 app.use((req,res,next)=>req.commerceMoneyLexicalValid===false?res.status(400).json({code:'INTEGER_AMOUNT_REQUIRED'}):next());
 app.use('/api',backend('./middleware/csrf'));
 app.use(backend('./middleware/commerce-legacy-boundary')(cfg.env));
 const verifyToken=backend('./middleware/verifyToken').createVerifyToken({database,enabled:()=>true,secret:()=>cfg.env.JWT_SECRET});
 const verifyAdmin=backend('./middleware/verifyAdmin');
 if(cfg.mallRouter)app.use('/api',cfg.mallRouter);
 app.get('/api/health',(_req,res)=>res.json({mode:cfg.release?'PHASE4_LOCAL_RELEASE_INTERACTIVE':cfg.interactive?'PHASE4_LOCAL_INTERACTIVE':'PHASE4_LOCAL_READ_ONLY',readOnly:!cfg.interactive,target:TARGET,checks:proof.checks,releaseVersion:proof.releaseVersion,registration:cfg.interactive?'LOCAL_ONLY':'BLOCKED',checkout:cfg.interactive?'LOCAL_ONLY':'BLOCKED',pointsEnabled:!!cfg.release,externalServices:false,auditRemainingMs:proof.auditReview?backend('./services/commerce-local-audit-review').remaining(proof.auditReview):undefined}));
 const mailbox=require('./mailbox.cjs').createMailbox(cfg.tag);
 if(cfg.interactive)require('./interactive.cjs').mount(app,{pool,cfg,database,verifyToken,verifyAdmin,mailbox});
 app.use('/api/admin',verifyToken,verifyAdmin,(_req,res)=>res.sendStatus(404));
 app.use('/api/member',verifyToken,(_req,res)=>res.sendStatus(404));
 app.use('/api',backend('./routes/auth').createAuthRouter({database,mailer:mailbox,env:cfg.env,verifyToken}));
 app.use('/api/home-banners',backend('./routes/homeBanners').createHomeBannerRouters({pool,verifyToken,verifyAdmin}).publicRouter);
 app.use('/api/news',backend('./routes/adminNews'));
 // Same public SELECT as server.js; no checkout, mutation, or background work.
 app.get('/api/products',async(_req,res)=>{try{const [rows]=await pool.query("SELECT * FROM products WHERE status='active' AND catalog_visibility='public' AND fulfillment_type='physical'");res.json(rows);}catch{res.status(503).json({code:'PUBLIC_READ_FAILED'});}});
 const files=backend('./services/uploads');need(files.root===cfg.uploads,'UPLOAD_ROOT_MISMATCH');
 app.use('/api/v2',backend('./routes/sku-public').createPublicCatalogRouter({pool,env:{SKU_CATALOG_READ_ENABLED:'true'},readApproved:true,quantityPreviewLimit:cfg.interactive?10:0}));
 app.get('/api/v2/cart/capabilities',(_req,res)=>res.json({cartEnabled:false,quoteEnabled:false,checkoutAllowed:false}));
 app.get('/api/v2/orders/capabilities',(_req,res)=>res.json({checkoutEnabled:false,lookupEnabled:false,cancelEnabled:false,serviceCheckoutEnabled:false,paymentMethods:[]}));
 app.use('/uploads',express.static(cfg.uploads,{dotfiles:'deny',index:false,redirect:false}));
 app.use((_req,res)=>res.sendStatus(404));
 need(require.cache[dbFile].exports===database&&!Object.keys(require.cache).some(p=>/[\\/]node_modules[\\/](dotenv|nodemailer)[\\/]/.test(p)||p===path.join(ROOT,'backend/server.js')||p.includes(path.sep+'workers'+path.sep)),'UNSAFE_MODULE_LOADED');
 return app;
}
function listenVerified(app,proof){
 const release=proof.releaseVersion===require('../../backend/services/commerce-policy').VERSION;
 const expected=release?require('./release-checks.cjs').expectedReleaseCount(proof.checks):48;
 need((!proof.releaseVersion||release)&&expected!==null&&proof.readOnly===true&&proof.identity.uuid===TARGET.uuid&&Number(proof.identity.port)===TARGET.port&&proof.identity.db===TARGET.database&&proof.identity.account===TARGET.user+'@127.0.0.1'&&proof.checks.count===expected&&proof.checks.enforced===proof.checks.count&&(!release||proof.checks.shipmentTimeBasis==='UTC_MARKED_V1'),'PREFLIGHT_REQUIRED');
 return new Promise((resolve,reject)=>{const server=app.listen(3000,'127.0.0.1',()=>resolve(server));server.once('error',reject);});
}
async function password(label='Local test MySQL password (hidden): '){
 need(process.stdin.isTTY&&process.stdout.isTTY,'LOCAL_TTY_REQUIRED');
 const {Writable}=require('node:stream'),rl=require('node:readline').createInterface({input:process.stdin,output:new Writable({write(_d,_e,cb){cb();}}),terminal:true,historySize:0});
 process.stdout.write(label);
 return new Promise((resolve,reject)=>{let done=false;const cancel=()=>reject(Object.assign(Error('INPUT_CANCELLED'),{code:'INPUT_CANCELLED'}));rl.once('line',s=>{done=true;rl.close();process.stdout.write('\n');s?resolve(s):cancel();});rl.once('SIGINT',()=>{rl.close();cancel();});rl.once('close',()=>{if(!done)cancel();});});
}
function armAuditExpiry(server,raw,reviewed,audit,{schedule=setTimeout,cancel=clearTimeout,exit=code=>process.exit(code),log=entry=>console.error(JSON.stringify(entry))}={}){
 const timer=schedule(()=>{
  audit.revoke(reviewed);log({status:'STOPPED',code:'LOCAL_AUDIT_REVIEW_EXPIRED',inFlightOutcome:'UNKNOWN_IF_REQUEST_WAS_IN_PROGRESS',retryAllowed:false,cleanup:false});
  server.close(()=>Promise.resolve(raw.end()).then(()=>exit(0),()=>exit(1)));
  server.closeAllConnections();
  const force=schedule(()=>exit(1),5000);force.unref?.();
 },audit.remaining(reviewed));
 server.once('close',()=>cancel(timer));return timer;
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({mode:'PLAN_ONLY',listen:'127.0.0.1:3000',target:TARGET,readOnly:true,registration:'BLOCKED'},null,2));return;}
 let resumeOrder=null,resumeShipment=false;
 need(!(args.includes('--resume-order')&&args.includes('--resume-shipment')),'ARGUMENTS');
 const resumeFlag=args.includes('--resume-shipment')?'--resume-shipment':'--resume-order';
 if(args.includes(resumeFlag)){need(args.indexOf(resumeFlag)===args.length-2&&/^[1-9]\d{0,9}$/.test(args.at(-1)),'ARGUMENTS');resumeOrder=args.at(-1);resumeShipment=resumeFlag==='--resume-shipment';args=args.slice(0,-2);}
 const flags=args.slice(3),booking=flags.includes('--booking'),release=flags.includes('--release'),adminReview=flags.includes('--admin-audit-review'),utcSmoke=flags.includes('--utc-smoke'),interactive=args[3]==='--interactive'&&flags.every(f=>['--interactive','--fixtures','--release','--admin-audit-review','--utc-smoke','--booking'].includes(f))&&new Set(flags).size===flags.length;
 need(!utcSmoke||release&&adminReview&&interactive&&flags.includes('--fixtures')&&!resumeOrder,'ARGUMENTS');
 need(!resumeOrder||release&&adminReview&&interactive&&!flags.includes('--fixtures'),'ARGUMENTS');
 need(!adminReview||release&&interactive,'ARGUMENTS');
 need((args.length===3||interactive)&&args[0]==='--start'&&args[1]==='--run-tag','ARGUMENTS');need(!process.env.NODE_OPTIONS&&process.execArgv.length===0,'PRELOAD_FORBIDDEN');
 need(!booking||release&&adminReview&&interactive&&!resumeOrder&&!utcSmoke,'ARGUMENTS');const cfg=config(args[2]);cfg.booking=booking;cfg.resumeOrder=resumeOrder;cfg.resumeShipment=resumeShipment;cfg.utcSmoke=utcSmoke;if(interactive)(release?require('./interactive.cjs').configureRelease:require('./interactive.cjs').configureEnvironment)(cfg);applyEnvironment(cfg.env);let raw;
 try{
  const secret=await password();raw=backend('mysql2/promise').createPool({host:TARGET.host,port:TARGET.port,database:TARGET.database,user:TARGET.user,password:secret,connectionLimit:1,waitForConnections:true,queueLimit:20,multipleStatements:false,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,timezone:'Z',charset:'utf8mb4',connectTimeout:5000});
  // Explicit alternative, never an automatic fallback after an empty metadata view.
  const audit=adminReview?backend('./services/commerce-local-audit-review'):null,reviewed=adminReview?await audit.promptReview():null;
  const appRaw=adminReview?audit.wrapPool(raw,reviewed):raw;
  const proof=await preflight(appRaw,{release,booking});let pool=readPool(appRaw),adminEmail,fixtures;
  if(interactive)pool=await require('./interactive-pool.cjs').createInteractivePool(appRaw,{release,booking,utcSmoke,resume:resumeOrder?{tag:cfg.tag,orderId:resumeOrder,shipment:resumeShipment}:null});
  if(adminReview)proof.auditReview=reviewed;
  const app=createApp(pool,cfg,proof);
  if(resumeOrder)adminEmail=pool.resumeInfo.adminEmail;
  else if(interactive){const adminPassword=await password('New synthetic admin password, 12-200 characters (hidden): ');adminEmail=await require('./interactive.cjs').bootstrapAdmin(pool,cfg,adminPassword);if(args.includes('--fixtures'))fixtures=await require('./interactive-fixtures.cjs').seed(pool,cfg,adminEmail);}
  const server=await listenVerified(app,proof);
  if(adminReview)armAuditExpiry(server,raw,reviewed,audit);
  console.log(JSON.stringify({mode:release?'PHASE4_LOCAL_RELEASE_INTERACTIVE':interactive?'PHASE4_LOCAL_INTERACTIVE':'PHASE4_LOCAL_READ_ONLY',url:'http://127.0.0.1:3000',tag:cfg.tag,adminEmail,memberEmail:interactive?cfg.tag.toLowerCase()+'-member@example.invalid':undefined,mailbox:interactive?'http://127.0.0.1:4200/api/local-test/mailbox':undefined,fixtures,resume:pool.resumeInfo,checks:proof.checks}));
  process.once('SIGINT',()=>{server.close(()=>raw.end().finally(()=>process.exit()));server.closeIdleConnections();});
 }catch(e){if(raw)await raw.end().catch(()=>{});throw e;}
}
module.exports={ROOT,TARGET,CSP,need,cleanEnvironment,config,applyEnvironment,preflight,readPool,requestGate,createApp,listenVerified,armAuditExpiry};
// Publish shared helpers before main() imports the interactive composition.
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'BLOCKED',code:e.code||'LOCAL_START_FAILED'}));process.exitCode=1;});
