'use strict';
// Standalone only. No dotenv, no server import, no service/scheduler installation.
const {officialPolicy}=require('../services/line-official-policy');
const {createOfficialWorker}=require('../services/line-official-worker');
async function main(){
  const policy=officialPolicy();
  if(!policy.enabled){console.log(JSON.stringify({status:'disabled',tokenRead:false,lineApiCalled:false}));return;}
  const mode=process.argv[2];
  if(!['--check','--once','--run'].includes(mode)||process.argv.length!==3)throw Error('explicit_worker_mode_required');
  if(!process.env.DB_HOST||!/^\d+$/.test(process.env.DB_PORT||''))throw Error('explicit_database_connection_required');
  // Remote DB connections must use a trusted TLS CA supplied by the operator.
  let ssl;
  if(!['127.0.0.1','localhost','::1'].includes(process.env.DB_HOST)){
    if(!process.env.LINE_DB_TLS_CA_FILE)throw Error('database_tls_required');
    ssl={rejectUnauthorized:true,ca:require('node:fs').readFileSync(process.env.LINE_DB_TLS_CA_FILE)};
  }
  const pool=require('mysql2/promise').createPool({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),database:policy.database,
    user:process.env.DB_USER,password:process.env.DB_PASSWORD,ssl,connectionLimit:2,connectTimeout:5000,timezone:'Z',
    ...(ssl?{}:require('../services/mysql-loopback-auth').loopbackAuthOptions(process.env.DB_HOST))});
  let stopping=false;process.on('SIGINT',()=>{stopping=true;});process.on('SIGTERM',()=>{stopping=true;});
  const transaction=async fn=>{const c=await pool.getConnection();try{await c.beginTransaction();const r=await fn(c);await c.commit();return r;}catch(e){await c.rollback();throw e;}finally{c.release();}};
  const worker=createOfficialWorker({env:process.env,query:pool.query.bind(pool),transaction,
    journal:entry=>{process.stderr.write(JSON.stringify({kind:'line_finalize_result',...entry})+'\n');},
    tokenProvider:async()=>process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN});
  try{
    if(mode==='--check'){console.log(JSON.stringify(await worker.check()));return;}
    do{
      const result=await worker.tick();
      console.log(JSON.stringify({status:result.status,httpStatus:result.httpStatus??null,automaticRetry:false}));
      if(!['idle','accepted','dead','cancelled'].includes(result.status)){process.exitCode=2;break;}
      if(mode==='--once'||stopping)break;
      await new Promise(resolve=>setTimeout(resolve,2000));
    }while(!stopping);
  }finally{await pool.end();}
}
if(require.main===module)main().catch(()=>{console.error(JSON.stringify({status:'stopped',errorClass:'worker_precheck_or_execution_failed',automaticRetry:false}));process.exitCode=1;});
module.exports={main};
