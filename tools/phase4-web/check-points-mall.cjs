'use strict';
// Read-only runtime schema review. No migration, fixture or transaction submission.
const Local=require('../../backend/services/local-commerce-target'),A=require('../../backend/services/commerce-local-audit-review');
async function main(args){
 if(!args.length||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({status:'PLAN_ONLY',databaseConnected:false}));return;}
 if(args.length!==1||args[0]!=='--check'||process.env.NODE_OPTIONS||process.execArgv.length)throw Object.assign(Error('Explicit read-only mode required'),{code:'ARGUMENTS'});
 let password=await require('../../backend/services/terminal-password')('Local APP password for schema review (hidden): '),c,review;
 try{c=await require('node:module').createRequire(require('node:path').resolve(__dirname,'../../backend/package.json'))('mysql2/promise').createConnection({host:Local.TARGET.host,port:Local.TARGET.port,database:Local.TARGET.database,user:Local.TARGET.user,password,multipleStatements:false,charset:'utf8mb4',dateStrings:true,connectTimeout:5000});password=null;
  await Local.verify(c);await c.query('SET SESSION TRANSACTION READ ONLY');const [warnings]=await c.query('SHOW WARNINGS');if(warnings.length)throw Error('Read-only setup warning');
  const [[session]]=await c.query('SELECT @@SESSION.transaction_read_only AS readOnly');if(Number(session?.readOnly)!==1)throw Error('Read-only session required');
  review=await A.promptReview();
  const readonly={async query(sql,args=[]){if(!/^(SELECT|SHOW)\b/.test(sql)||/\bFOR (UPDATE|SHARE)\b/i.test(sql))throw Error('Read-only SQL required');return c.query(sql,args);}};
  A.bind(readonly,review);const schema=await require('../../backend/services/points-mall-schema').verify(readonly);
  console.log(JSON.stringify({status:'POINTS_MALL_SCHEMA_READ_ONLY_PASS',target:Local.TARGET,schema,review,adminConnectionClosed:true,businessWrites:false,redemptionEnabled:false,workerStarted:false}));
 }finally{password=null;if(review)A.revoke(review);if(c)c.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'BLOCKED',code:e.code||'POINTS_SCHEMA_REVIEW_FAILED',schemaStage:e.schemaStage,schemaReason:e.schemaReason,differences:e.differences,retryAllowed:false}));process.exitCode=1;});
module.exports={main};
