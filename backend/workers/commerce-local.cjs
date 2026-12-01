'use strict';
// Local acceptance only. No dotenv, production sender, service installation or DDL.
const {TARGET,verify}=require('../services/local-commerce-target');
function parse(args){
 if(!args.length||args.length===1&&args[0]==='--plan')return {mode:'plan'};
 if(args[0]==='--notify-once'){
  if(args.length!==6||args[1]!=='--run-tag'||!/^WEB-[a-f0-9]{16}$/.test(args[2]||'')||args[3]!=='--admin-audit-review'||args[4]!=='--notification-id'||! /^[1-9]\d{0,19}$/.test(args[5]||''))throw Object.assign(Error('Explicit notification scope required'),{code:'ARGUMENTS'});
  return {mode:'notify-once',tag:args[2],notificationId:args[5]};
 }
 if(!['--preflight','--once','--run'].includes(args[0])||args[1]!=='--run-tag'||!/^WEB-[a-f0-9]{16}$/.test(args[2]||'')||args[3]!=='--admin-audit-review'||args.length!==4)throw Object.assign(Error('Explicit local worker arguments required'),{code:'ARGUMENTS'});
 return {mode:args[0].slice(2),tag:args[2]};
}
async function main(args){
 const config=parse(args);
 if(config.mode==='plan'){console.log(JSON.stringify({mode:'PLAN_ONLY',target:TARGET,realLine:false,defaultWrites:false}));return;}
 if(process.env.NODE_OPTIONS||process.execArgv.length||process.env.NODE_ENV==='production')throw Object.assign(Error('Unsafe inherited runtime'),{code:'ARGUMENTS'});
 if(config.mode!=='preflight'&&process.env.COMMERCE_WORKER_APPROVED!=='true')throw Object.assign(Error('Explicit worker approval required'),{code:'WORKER_NOT_APPROVED'});
 const A=require('../services/commerce-local-audit-review'),S=require('../services/commerce-store');
 let password,raw,review,c,timer;let stopping=false;const stop=()=>{stopping=true;};
 try{
  password=await require('../services/terminal-password')('Dedicated local test MySQL password (hidden): ');
  raw=require('mysql2/promise').createPool({host:TARGET.host,port:TARGET.port,database:TARGET.database,user:TARGET.user,password,connectionLimit:1,multipleStatements:false,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,charset:'utf8mb4',timezone:'Z',connectTimeout:5000});password=null;
  review=await A.promptReview();
  const pool=A.wrapPool(raw,review);c=await pool.getConnection();await c.query('SET SESSION TRANSACTION READ ONLY');
  const readonly={async query(sql,args=[]){if(!/^(SELECT|SHOW)\b/.test(sql))throw Error('Read-only preflight required');const result=await c.query(sql,args);const [warnings]=await c.query('SHOW WARNINGS');if(warnings.length)throw Error('Preflight warning');return result;}};
  A.inherit(c,readonly);await S.assertSchema(readonly);await require('../services/service-booking-requests').schema(readonly);
  const [members]=await readonly.query("SELECT CAST(id AS CHAR) AS id,role FROM users WHERE email LIKE ? AND status='active' AND is_deleted=0 ORDER BY id",[config.tag.toLowerCase()+'-%@example.invalid']);
  const userIds=members.filter(u=>u.role==='member').map(u=>u.id);
  if(userIds.length!==1)throw Object.assign(Error('Exactly one synthetic member required'),{code:'WORKER_SCOPE_REQUIRED'});
  if(config.notificationId){const [notices]=await readonly.query("SELECT CAST(id AS CHAR) AS id,status,kind FROM commerce_notifications WHERE id=? AND user_id=? AND status='pending' AND not_before<=UTC_TIMESTAMP(3)",[config.notificationId,userIds[0]]);if(notices.length!==1)throw Object.assign(Error('Notification not pending or not in scope'),{code:'NOTIFICATION_NOT_READY'});}
  await c.query('SET SESSION TRANSACTION READ WRITE');c.release();c=null;
  console.log(JSON.stringify({status:'PREFLIGHT_PASS_READ_ONLY',tag:config.tag,userIds,review,realLine:false,workersStarted:false}));
  if(config.mode==='preflight')return;
  const active=()=>{if(stopping||!A.remaining(review))throw Object.assign(Error('Local worker expired or stopped'),{code:'LOCAL_WORKER_STOPPED'});};
  const worker=require('../services/commerce-worker').createWorker({pool,verifyTarget:async connection=>{active();await verify(connection);},userIds,notificationIds:config.notificationId?[config.notificationId]:null,env:{COMMERCE_RELEASE_ENABLED:'true',POINTS_ENABLED:config.mode==='notify-once'?'false':'true'},sender:{mode:'mock',async send(){active();}}});
  timer=setTimeout(()=>{stopping=true;A.revoke(review);},Math.min(A.remaining(review),3600000));timer.unref();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  do{
   active();const {maintenance,delivery}=await cycle(worker,config.mode,active);
   console.log(JSON.stringify({kind:'LOCAL_MYSQL_WORKER',tag:config.tag,maintenance,delivery,realLine:false}));
   if(['unknown','halted','failed'].includes(delivery.status)||maintenance.status==='halted')throw Object.assign(Error('Worker stopped; do not retry'),{code:'WORKER_STOPPED'});
   if(['once','notify-once'].includes(config.mode)||stopping)break;await new Promise(resolve=>setTimeout(resolve,30000));
  }while(!stopping);
 }finally{clearTimeout(timer);process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);if(review)A.revoke(review);if(c)c.destroy();if(raw)await raw.end();password=null;}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'BLOCKED',code:e.code||'WORKER_STOPPED',retryAllowed:false}));process.exitCode=1;});
async function cycle(worker,mode,active=()=>{}){active();const maintenance=mode==='notify-once'?{status:'not_requested'}:await worker.maintenance();active();const delivery=await worker.dispatchOne();return {maintenance,delivery};}
module.exports={main,parse,cycle};
