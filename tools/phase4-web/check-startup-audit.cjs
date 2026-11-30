'use strict';
// Explicit read-only acceptance of the LOCAL startup-review alternative.
// No fixtures, migration, website, Worker, .env or credential file.
const path=require('node:path'),ROOT=path.resolve(__dirname,'../..');
const B=require('node:module').createRequire(path.join(ROOT,'backend/package.json'));
async function main(args){
 if(!args.length||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({status:'PLAN_ONLY',accounts:['cosmetic_phase4_app','cosmetic_phase4_migrator'],readOnly:true,databaseConnected:false}));return;}
 const booking=args.length===2&&args[1]==='--booking';if((args.length!==1&&!booking)||args[0]!=='--check'||process.env.NODE_OPTIONS||process.execArgv.length)throw Object.assign(Error('Explicit local read-only mode required'),{code:'ARGUMENTS'});
 const A=B('./services/commerce-local-audit-review'),{TARGET,verify}=B('./services/local-commerce-target');let c,review,password;
 try{
  password=await B('./services/terminal-password')('Local APP database password (hidden): ');
  c=await B('mysql2/promise').createConnection({host:TARGET.host,port:TARGET.port,database:TARGET.database,user:TARGET.user,password,multipleStatements:false,dateStrings:true,charset:'utf8mb4',connectTimeout:5000});
  await verify(c);await c.query('SET SESSION TRANSACTION READ ONLY');
  const [warnings]=await c.query('SHOW WARNINGS');if(warnings.length)throw Object.assign(Error('Read-only setup warning'),{code:'LOCAL_AUDIT_REVIEW_WARNING'});
  const [[mode]]=await c.query('SELECT @@SESSION.transaction_read_only AS readOnly');if(Number(mode.readOnly)!==1)throw Object.assign(Error('Read-only required'),{code:'LOCAL_AUDIT_READ_ONLY'});
  review=await A.promptReview(); // Admin metadata connection is closed before returning.
  const readonly={async query(sql,args=[]){
   if(!/^(SELECT|SHOW)\b/.test(sql))throw Object.assign(Error('Read-only SQL required'),{code:'LOCAL_AUDIT_READ_ONLY'});
   const result=await c.query(sql,args),[warnings]=await c.query('SHOW WARNINGS');if(warnings.length)throw Object.assign(Error('Read-only review warning'),{code:'LOCAL_AUDIT_REVIEW_WARNING'});return result;
  }};
  A.bind(readonly,review);const checks=await require('./release-checks.cjs').checks(readonly,{booking});
  console.log(JSON.stringify({status:'LOCAL_ADMIN_STARTUP_REVIEW_READ_ONLY_PASS',target:TARGET,checks,adminConnectionClosed:true,review,businessWrites:false,websiteStarted:false,workerStarted:false}));
 }finally{if(review)A.revoke(review);if(c)c.destroy();password=null;}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'BLOCKED',code:e.code||'LOCAL_AUDIT_CHECK_FAILED',retryAllowed:false}));process.exitCode=1;});
module.exports={main};
