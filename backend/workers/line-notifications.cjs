// Phase-one LOCAL mock worker. No production .env fallback and no real sender.
const fs=require('node:fs');const path=require('node:path');
const args=process.argv.slice(2), index=args.indexOf('--env');
if(index<0||!args[index+1]) throw Error('Usage: node workers/line-notifications.cjs --env <local settings> [--once]');
const file=path.resolve(args[index+1]);const e=require('dotenv').parse(fs.readFileSync(file));
if(!['127.0.0.1','localhost','::1'].includes(e.TEST_DB_HOST)||!/^cosmetic_(copy|test)_[a-z0-9_]+$/.test(e.TEST_DB_NAME||'')||e.LINE_SENDER_MODE&&e.LINE_SENDER_MODE!=='mock') throw Error('Only isolated local DB and mock sender are allowed');
Object.assign(process.env,{COSMETIC_ENV_FILE:file,DB_HOST:e.TEST_DB_HOST,DB_PORT:e.TEST_DB_PORT||'33306',DB_NAME:e.TEST_DB_NAME,DB_USER:e.TEST_DB_USER,DB_PASSWORD:e.TEST_DB_PASSWORD,NODE_ENV:'test'});
const {pool,transaction}=require('../services/orders');
const {worker,mockSender}=require('../services/notification-outbox');
const runner=worker({pool,transaction,sender:mockSender(pool,{scenario:e.LINE_MOCK_SCENARIO||'success'})});
let stopping=false;process.on('SIGINT',()=>{stopping=true;});process.on('SIGTERM',()=>{stopping=true;});
(async()=>{
  console.log('MOCK ONLY worker: '+e.TEST_DB_HOST+':'+process.env.DB_PORT+'/'+e.TEST_DB_NAME);
  try {
    do {
      try {const r=await runner.tick();if(r) console.log(JSON.stringify({event_id:r.id,status:r.status||'skipped',mode:'mock'}));}
      catch {console.error('Mock worker database operation failed; lease recovery will retry safely.');if(args.includes('--once'))process.exitCode=1;}
      if(args.includes('--once')||stopping)break;
      await new Promise(r=>setTimeout(r,2000));
    }while(!stopping);
  }finally{await pool.end();}
})();
