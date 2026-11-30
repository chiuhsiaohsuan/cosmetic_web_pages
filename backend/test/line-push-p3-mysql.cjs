'use strict';
// MySQL 8 / InnoDB isolated integration test for Claim -> Send -> Finalize.
// Run manually:  node --test test/line-push-p3-mysql.cjs
// Safety: explicit pinned loopback test instance; only NEW random cosmetic_test_line_p3_* databases,
// only a loopback Mock LINE server, only synthetic data and a synthetic token. Never api.line.me, never SecretStore.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),http=require('node:http'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
const b=p=>require(path.join(__dirname,'../node_modules',p));
const mysql=b('mysql2/promise');
const {createLinePushSender}=require('../services/line-push-sender');
const {createLinePushWorker,createFileJournal}=require('../services/line-push-worker');
const {createLineReconciler}=require('../services/line-push-reconciler');
if(process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN)throw Error('real_token_forbidden_in_p3_tests');

const HOST='127.0.0.1',PORT=Number(process.env.P3_PORT);
const suffix=crypto.randomBytes(8).toString('hex');
const DB=process.env.P3_TEST_DB||`cosmetic_test_line_p3_${suffix}`,RB=process.env.P3_RB_DB||`cosmetic_test_line_p3_${suffix}_rb`;
const USER=process.env.P3_TEST_USER||`p3_${suffix}`,PASS=process.env.P3_TEST_PASSWORD||crypto.randomBytes(32).toString('base64url'),TOKEN='SYNTH-p3-token_abc',recipient='U'+'d'.repeat(32);
Object.assign(process.env,{P3_TEST_DB:DB,P3_RB_DB:RB,P3_TEST_USER:USER,P3_TEST_PASSWORD:PASS});
const isolatedRun=Number.isInteger(PORT)&&PORT>=1024&&PORT<=65535&&(PORT<33300||PORT>33399)&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(process.env.P3_EXPECTED_SERVER_UUID||'')&&path.isAbsolute(process.env.P3_EXPECTED_DATADIR||'');
if(HOST!=='127.0.0.1'||!isolatedRun)throw Error('Refusing: explicit isolated MySQL identity required');
const allowedDb=n=>/^cosmetic_test_line_p3_[a-f0-9]{16}(?:_rb)?$/.test(n);
const MIG=f=>path.join(__dirname,'../migrations',f);

async function sqlFile(c,file){
  let delimiter=';',buffer='';
  for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
    if(line.startsWith('--'))continue;
    if(line.startsWith('DELIMITER ')){delimiter=line.slice(10).trim();continue;}
    buffer+=line+'\n';
    if(buffer.trimEnd().endsWith(delimiter)){const sql=buffer.trimEnd().slice(0,-delimiter.length).trim();if(sql)await c.query(sql);buffer='';}
  }
}
const admin=()=>mysql.createConnection({host:HOST,port:PORT,user:process.env.P3_ADMIN_USER||'root',password:process.env.P3_ADMIN_PASSWORD});
const dbConn=name=>{if(!allowedDb(name))throw Error('database not whitelisted');return mysql.createConnection({host:HOST,port:PORT,user:process.env.P3_ADMIN_USER||'root',password:process.env.P3_ADMIN_PASSWORD,database:name});};
const newPool=(name=DB,limit=16)=>{
  if(!allowedDb(name))throw Error('database not whitelisted');
  const p=mysql.createPool({host:HOST,port:PORT,user:USER,password:PASS,database:name,connectionLimit:limit,dateStrings:true});
  p.pool.on('connection',c=>c.query('SET SESSION innodb_lock_wait_timeout=3'));
  return p;
};

// ---- transaction factory with fault injection ----
function makeTx(pool){
  const ctl={open:0,crashed:false,inject:null,commitFail:null,commitUnknown:null,txCount:0};
  const transaction=async fn=>{
    if(ctl.crashed)throw Error('process dead');
    const conn=await pool.getConnection();ctl.open++;ctl.txCount++;
    const stmts=[];
    const wrapped={async query(sql,v){
      if(ctl.crashed)throw Error('process dead');
      stmts.push(sql);
      const hook=ctl.inject?.(sql,v);
      if(hook==='crash'){ctl.crashed=true;throw Error('process killed');}
      if(hook)throw hook;
      return conn.query(sql,v);
    }};
    try{
      await conn.beginTransaction();
      const r=await fn(wrapped);
      if(ctl.commitFail?.(stmts)){throw Object.assign(Error('commit failed'),{code:'ER_INJECTED_COMMIT'});}
      await conn.commit();
      if(ctl.commitUnknown?.(stmts))throw Object.assign(Error('commit ack lost'),{code:'ER_INJECTED_ACK'});
      return r;
    }catch(e){try{await conn.rollback();}catch{}throw e;}
    finally{ctl.open--;conn.release();}
  };
  return {transaction,ctl,query:(sql,v)=>pool.query(sql,v)};
}

// ---- loopback Mock LINE ----
async function mockLine(handler=(req,res)=>{res.writeHead(200,{'x-line-request-id':'req-1234567890'});res.end('{}');}){
  const srv={hits:0,keys:[],auth:[],bodies:[]};
  const server=http.createServer(async(req,res)=>{
    srv.hits++;srv.keys.push(req.headers['x-line-retry-key']);srv.auth.push(req.headers.authorization);
    let body='';for await(const ch of req)body+=ch;srv.bodies.push(body);
    await handler(req,res,srv);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  srv.url=`http://127.0.0.1:${server.address().port}/`;
  srv.close=async()=>{server.closeAllConnections?.();await new Promise(r=>server.close(r));};
  return srv;
}
const senderFor=(srv,{token=TOKEN,timeoutMs=3000,fetchWrap=null}={})=>createLinePushSender({accessToken:token,fetchImpl:fetchWrap?fetchWrap(srv):(_u,o)=>fetch(srv.url,o),timeoutMs});

// ---- seed ----
const uuid=()=>crypto.randomUUID();
async function wipe(c){
  await c.query('SET FOREIGN_KEY_CHECKS=0');
  for(const t of ['notification_send_reservations','notification_attempts','notification_outbox','line_bindings','shipments','order_items','orders','users'])await c.query(`DELETE FROM \`${t}\``).catch(e=>{if(e.code!=='ER_NO_SUCH_TABLE')throw e;});
  await c.query('SET FOREIGN_KEY_CHECKS=1');
}
async function seed(c,{status='pending',retryKey=uuid(),outboxId=41,mode='line'}={}){
  await wipe(c);
  await c.query("INSERT INTO users(id,name,email,password,role,status,is_deleted) VALUES(1,'Synthetic','p3@example.test','x','user','active',0)");
  await c.query("INSERT INTO orders(id,user_id,receiver_name,order_status,payment_status,shipped_at) VALUES(51,1,'Synthetic','已出貨','paid',NOW())");
  await c.query("INSERT INTO shipments(id,order_id,carrier_name,tracking_number,shipped_at) VALUES(61,51,'Synthetic','TEST-51',NOW())");
  const bv=uuid();
  await c.query('INSERT INTO line_bindings(user_id,line_user_id,binding_version,notifications_enabled,consent_at,bound_at) VALUES(1,?,?,1,NOW(3),NOW(3))',[recipient,bv]);
  await c.query("INSERT INTO notification_outbox(id,event_key,order_id,user_id,recipient_id,binding_version,payload,sender_mode,status,retry_key) VALUES(?,?,?,?,?,?,?,?,?,?)",[outboxId,'shipment:61:dispatched:v1',51,1,recipient,bv,JSON.stringify({type:'text',text:'Synthetic order shipped'}),mode,status,retryKey]);
  return {retryKey,bindingVersion:bv,outboxId};
}
async function state(c,id=41){
  const [[ob]]=await c.query('SELECT status,last_result,lease_token,attempts,retry_key,lease_until FROM notification_outbox WHERE id=?',[id]);
  const [attempts]=await c.query('SELECT lease_token,phase,outcome,http_status,request_id,retry_key,error_class,finished_at FROM notification_attempts WHERE outbox_id=? ORDER BY id',[id]);
  const [[res]]=await c.query('SELECT COUNT(*) n FROM notification_send_reservations');
  const [[trx]]=await c.query('SELECT COUNT(*) n   FROM information_schema.innodb_trx WHERE trx_mysql_thread_id<>CONNECTION_ID()');
  return {ob,attempts,reservations:res.n,openTrx:Number(trx.n)};
}
const sha=async(c,tables)=>{const out={};for(const t of tables){const [rows]=await c.query(`SELECT * FROM \`${t}\` ORDER BY 1`);out[t]=crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');}return out;};
const ALL=['users','orders','shipments','line_bindings','notification_outbox','notification_attempts','notification_send_reservations'];
const counters=async c=>{const [r]=await c.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Com_insert','Com_update','Com_delete','Com_replace')");return JSON.stringify(r.map(x=>[x.Variable_name,x.Value]).sort());};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const confirm=(id,a)=>`REPAIR-OUTBOX:${id}:${a}`;

// ---- child process entry (race test) ----
if(process.env.P3_CHILD){
  (async()=>{
    const p=newPool(DB,4),t=makeTx(p);
    const w=createLinePushWorker({transaction:t.transaction,sender:createLinePushSender({accessToken:TOKEN,fetchImpl:(_u,o)=>fetch(process.env.P3_URL,o),timeoutMs:3000}),dbReservation:true});
    const r=await w.dispatchOne(41).catch(e=>({status:'error',code:e.code||null}));
    console.log(JSON.stringify({status:r.status}));await p.end();process.exit(0);
  })();
  return;
}

let adm,main,pool,tx,accountCreated=false;
test.before(async()=>{
  adm=await admin();
  if(isolatedRun){
    const [[identity]]=await adm.query('SELECT @@server_uuid uuid, @@port port, @@bind_address bind_address, @@datadir datadir');
    if(identity.uuid!==process.env.P3_EXPECTED_SERVER_UUID||Number(identity.port)!==PORT||identity.bind_address!=='127.0.0.1'||fs.realpathSync(identity.datadir).toLowerCase()!==fs.realpathSync(process.env.P3_EXPECTED_DATADIR).toLowerCase())throw Error('isolated_server_identity_mismatch');
    const [existing]=await adm.query('SHOW DATABASES');
    if(existing.some(r=>!['mysql','information_schema','performance_schema','sys'].includes(r.Database)))throw Error('isolated_server_not_empty');
  }
  const [[v]]=await adm.query('SELECT VERSION() v');assert.match(v.v,/^8\./);
  const [dbs]=await adm.query('SHOW DATABASES');
  const names=dbs.map(r=>r.Database);
  assert.equal(names.some(n=>/^cosmetic_copy_/.test(n)),false,'historical audit database must not exist on this instance');
  assert.ok(!names.includes(DB)&&!names.includes(RB),'only brand-new databases may be initialized');
  try{await adm.query("CREATE USER ?@'127.0.0.1' IDENTIFIED BY ?",[USER,PASS]);}catch{throw Error('ephemeral_test_account_creation_failed');}
  accountCreated=true;
  for(const n of [DB,RB]){await adm.query(`CREATE DATABASE \`${n}\` CHARACTER SET utf8mb4`);await adm.query(`GRANT ALL ON \`${n}\`.* TO ?@'127.0.0.1'`,[USER]);}
  main=await dbConn(DB);
  await sqlFile(main,path.join(__dirname,'fixture.sql'));
  for(const f of ['001_shipments.sql','002_product_categories.sql','003_payment_method.sql','004_line_outbox.sql'])await sqlFile(main,MIG(f));
});
test.after(async()=>{try{await pool?.end();}catch{}try{await main?.end();}catch{}try{if(accountCreated)await adm.query("DROP USER ?@'127.0.0.1'",[USER]);}finally{await adm?.end();delete process.env.P3_TEST_PASSWORD;}});

// =============== Migration / Rollback ===============
test('schema guard: worker built before migration 005 refuses to claim and changes nothing',async()=>{
  await seed(main);
  const legacyAttemptLease=uuid();
  await main.query("INSERT INTO notification_outbox(id,event_key,order_id,user_id,recipient_id,binding_version,payload,sender_mode,status,retry_key,attempts) VALUES(42,'shipment:62:dispatched:v1',51,1,?,?,?, 'line','uncertain',?,1)",[recipient,uuid(),JSON.stringify({type:'text',text:'legacy'}),uuid()]);
  await main.query("INSERT INTO notification_attempts(outbox_id,lease_token,sender_mode,outcome,http_status) VALUES(42,?,'line','uncertain_network',NULL)",[legacyAttemptLease]);
  const p=newPool();const t=makeTx(p);const srv=await mockLine();
  try{
    const before=await sha(main,ALL.filter(x=>x!=='notification_send_reservations'));
    const w=createLinePushWorker({transaction:t.transaction,sender:senderFor(srv)});
    await assert.rejects(w.dispatchOne(41),/line_schema_not_ready/);
    assert.equal(srv.hits,0);assert.deepEqual(await sha(main,ALL.filter(x=>x!=='notification_send_reservations')),before);assert.equal(t.ctl.open,0);
  }finally{await srv.close();await p.end();}
});
const schemaSnapshot=async c=>{
  const [cols]=await c.query("SELECT table_name AS table_name,column_name AS column_name,column_type AS column_type,is_nullable AS is_nullable,column_default AS column_default,character_set_name AS character_set_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ('notification_attempts','notification_send_reservations') ORDER BY table_name,ordinal_position");
  const [idx]=await c.query("SELECT table_name AS table_name,index_name AS index_name,non_unique AS non_unique,GROUP_CONCAT(column_name ORDER BY seq_in_index) cols FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name IN ('notification_attempts','notification_send_reservations') GROUP BY table_name,index_name,non_unique ORDER BY 1,2");
  const [fk]=await c.query("SELECT table_name AS table_name,constraint_name AS constraint_name,referenced_table_name AS referenced_table_name FROM information_schema.referential_constraints WHERE constraint_schema=DATABASE() AND table_name='notification_send_reservations'");
  const [[eng]]=await c.query("SELECT engine AS engine FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='notification_send_reservations'");
  return {cols,idx,fk,engine:eng?.engine};
};
test('migration 005 applies on MySQL 8, is rerunnable, keeps legacy rows, and constraints are correct',async()=>{
  const legacyHash=await sha(main,['notification_outbox']);
  const legacyAttempt=(await main.query("SELECT lease_token,sender_mode,outcome,http_status,request_id FROM notification_attempts WHERE outbox_id=42"))[0];
  await sqlFile(main,MIG('005_line_claim_send_finalize.sql'));
  const first=await schemaSnapshot(main);
  await sqlFile(main,MIG('005_line_claim_send_finalize.sql'));await sqlFile(main,MIG('005_line_claim_send_finalize.sql'));
  assert.deepEqual(await schemaSnapshot(main),first,'re-applying must not change the schema');
  const col=(t,n)=>first.cols.find(c=>c.table_name===t&&c.column_name===n);
  assert.deepEqual([col('notification_attempts','phase').column_type,col('notification_attempts','phase').is_nullable,col('notification_attempts','phase').column_default],['varchar(24)','NO','claimed']);
  assert.deepEqual([col('notification_attempts','retry_key').column_type,col('notification_attempts','retry_key').is_nullable,col('notification_attempts','retry_key').character_set_name],['char(36)','YES','ascii']);
  assert.deepEqual([col('notification_attempts','error_class').column_type,col('notification_attempts','error_class').is_nullable],['varchar(40)','YES']);
  assert.equal(first.cols.filter(c=>c.table_name==='notification_attempts'&&['phase','retry_key','error_class'].includes(c.column_name)).length,3);
  const idx=n=>first.idx.filter(i=>i.table_name==='notification_send_reservations'&&i.index_name===n);
  assert.deepEqual(idx('PRIMARY').map(i=>i.cols),['retry_key']);
  const uniques=first.idx.filter(i=>i.table_name==='notification_send_reservations'&&Number(i.non_unique)===0).map(i=>i.cols).sort();
  assert.deepEqual(uniques,['lease_token','outbox_id','retry_key'].sort());
  assert.equal(first.engine,'InnoDB');assert.deepEqual(first.fk.map(f=>f.referenced_table_name),['notification_outbox']);
  assert.deepEqual(await sha(main,['notification_outbox']),legacyHash,'004 outbox rows unchanged');
  const [rows]=await main.query("SELECT lease_token,sender_mode,outcome,http_status,request_id,phase,retry_key,error_class FROM notification_attempts WHERE outbox_id=42");
  assert.deepEqual([rows[0].lease_token,rows[0].sender_mode,rows[0].outcome,rows[0].http_status,rows[0].request_id],Object.values(legacyAttempt[0]));
  assert.deepEqual([rows[0].phase,rows[0].retry_key,rows[0].error_class],['claimed',null,null]);
  // uniqueness is enforced by the engine
  const u=uuid();
  await main.query("INSERT INTO notification_send_reservations(retry_key,outbox_id,lease_token) VALUES(?,42,?)",[u,uuid()]);
  for(const [k,o,l] of [[u,41,uuid()],[uuid(),42,uuid()]])await assert.rejects(main.query("INSERT INTO notification_send_reservations(retry_key,outbox_id,lease_token) VALUES(?,?,?)",[k,o,l]),/Duplicate entry/);
  await main.query('DELETE FROM notification_send_reservations');
});
test('legacy-format rows are never touched or re-sent by the new worker; reconciler reports without actions',async()=>{
  await main.query("UPDATE notification_outbox SET status='processing',lease_token=(SELECT lease_token FROM notification_attempts WHERE outbox_id=42),lease_until=DATE_SUB(NOW(3),INTERVAL 5 MINUTE) WHERE id=42");
  const p=newPool();const t=makeTx(p);const srv=await mockLine();
  try{
    const w=createLinePushWorker({transaction:t.transaction,sender:senderFor(srv),dbReservation:true});
    assert.equal((await w.dispatchOne(42)).status,'outbox_not_sendable');assert.equal(srv.hits,0);
    const d=await createLineReconciler({enableRepair:true,query:t.query,transaction:t.transaction}).diagnose();
    assert.deepEqual(d.findings.map(f=>[f.outboxId,f.finding,f.repairActions.length]),[[42,'crash_before_reservation_unverified',0]]);
  }finally{await srv.close();await p.end();}
});

test('isolated real shipment transaction commits outbox once and rolls both back on enqueue failure',{skip:!isolatedRun},async()=>{
  if(!isolatedRun)throw Error('isolated_run_required');
  Object.assign(process.env,{DB_HOST:HOST,DB_PORT:String(PORT),DB_USER:USER,DB_PASSWORD:PASS,DB_NAME:DB,NODE_ENV:'test',LINE_OFFICIAL_ENABLED:'false',LINE_BINDING_ENABLED:'true',LINE_SITE_URL:'https://synthetic.example.test/',LINE_CALLBACK_URL:'https://synthetic.example.test/api/line/callback',LINE_LOGIN_CHANNEL_ID:'123',LINE_LOGIN_CHANNEL_SECRET:'synthetic',LINE_MESSAGING_CHANNEL_SECRET:'synthetic',LINE_BOT_USER_ID:'U'+'b'.repeat(32),IN_APP_NOTIFICATIONS_ENABLED:'false'});
  const svc=require('../services/orders'),{dispatchVersion}=require('../services/dispatch-version');
  try{
    await seed(main,{mode:'mock'});await main.query('DELETE FROM notification_outbox');
    await main.query("UPDATE orders SET order_status='已成立',payment_status='已付款',shipped_at=NULL WHERE id=51");
    await main.query("UPDATE shipments SET shipped_at=NULL,logistics_status='待交寄' WHERE id=61");
    const [[s]]=await main.query('SELECT * FROM shipments WHERE id=61');const expected=dispatchVersion(51,s);
    process.env.IN_APP_NOTIFICATIONS_ENABLED='true';
    await assert.rejects(svc.shipment(51,{expected_dispatch_version:expected},true,{senderMode:'mock'}),e=>e.code==='ER_NO_SUCH_TABLE');
    let [[row]]=await main.query('SELECT o.order_status,o.shipped_at,s.shipped_at shipment_at,(SELECT COUNT(*) FROM notification_outbox WHERE order_id=51) events FROM orders o JOIN shipments s ON s.order_id=o.id WHERE o.id=51');
    assert.deepEqual([row.order_status,row.shipped_at,row.shipment_at,Number(row.events)],['已成立',null,null,0]);
    process.env.IN_APP_NOTIFICATIONS_ENABLED='false';
    await svc.shipment(51,{expected_dispatch_version:expected},true,{senderMode:'mock'});
    await svc.shipment(51,{expected_dispatch_version:expected},true,{senderMode:'mock'});
    [[row]]=await main.query('SELECT o.order_status,o.shipped_at,s.shipped_at shipment_at,(SELECT COUNT(*) FROM notification_outbox WHERE order_id=51) events FROM orders o JOIN shipments s ON s.order_id=o.id WHERE o.id=51');
    assert.equal(row.order_status,'已出貨');assert.ok(row.shipped_at&&row.shipment_at);assert.equal(Number(row.events),1);
    await assert.rejects(main.query("INSERT INTO notification_outbox(event_key,order_id,user_id,recipient_id,binding_version,payload,sender_mode,status,retry_key) SELECT event_key,order_id,user_id,recipient_id,binding_version,payload,sender_mode,status,UUID() FROM notification_outbox WHERE order_id=51"),e=>e.code==='ER_DUP_ENTRY');
  }finally{process.env.IN_APP_NOTIFICATIONS_ENABLED='false';await svc.pool.end();}
});

test('isolated SKIP LOCKED and mock worker lease takeover use independent MySQL connections',{skip:!isolatedRun},async()=>{
  if(!isolatedRun)throw Error('isolated_run_required');await seed(main,{mode:'mock'});
  const c1=await dbConn(DB),c2=await dbConn(DB),p=newPool(),tx=makeTx(p);
  try{
    await c1.beginTransaction();await c2.beginTransaction();
    await c1.query('SELECT id FROM notification_outbox WHERE id=41 FOR UPDATE');
    assert.equal((await c2.query('SELECT id FROM notification_outbox WHERE id=41 FOR UPDATE SKIP LOCKED'))[0].length,0);
    await c1.rollback();assert.equal((await c2.query('SELECT id FROM notification_outbox WHERE id=41 FOR UPDATE SKIP LOCKED'))[0].length,1);await c2.rollback();
    const {worker,mockSender}=require('../services/notification-outbox');const w=()=>worker({pool:p,transaction:tx.transaction,sender:mockSender(p)});
    const [a,b]=await Promise.all([w().claim(),w().claim()]);const old=a||b;assert.ok(old);assert.equal(Number(!!a)+Number(!!b),1);
    await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 SECOND) WHERE id=41');
    const fresh=await w().claim();assert.ok(fresh&&fresh.lease_token!==old.lease_token);
    assert.equal((await w().deliver(old)).stale,true);assert.equal((await w().deliver(fresh)).status,'simulated');assert.equal(await w().claim(),null);
    const [[counts]]=await main.query("SELECT (SELECT COUNT(*) FROM notification_attempts WHERE outbox_id=41) attempts,(SELECT COUNT(*) FROM notification_mock_receipts) receipts");assert.equal(Number(counts.attempts),2);assert.equal(Number(counts.receipts),1);
  }finally{await c1.rollback().catch(()=>{});await c2.rollback().catch(()=>{});await c1.end();await c2.end();await p.end();}
});

test('isolated minimum worker grants are scoped and deny order mutation',{skip:!isolatedRun},async()=>{
  if(!isolatedRun)throw Error('isolated_run_required');
  const {RIGHTS,assertGrants}=require('../services/line-official-worker');const least=`l${crypto.randomBytes(7).toString('hex')}`,pass=crypto.randomBytes(24).toString('hex');let conn;
  await adm.query("CREATE USER ?@'127.0.0.1' IDENTIFIED BY ?",[least,pass]);
  try{
    for(const [table,rights] of Object.entries(RIGHTS))await adm.query(`GRANT ${rights.join(', ')} ON \`${DB}\`.\`${table}\` TO ?@'127.0.0.1'`,[least]);
    conn=await mysql.createConnection({host:HOST,port:PORT,user:least,password:pass,database:DB});
    const [grants]=await conn.query('SHOW GRANTS FOR CURRENT_USER');const [[who]]=await conn.query('SELECT CURRENT_USER() account');assertGrants(grants,DB,who.account);
    await assert.rejects(conn.query("UPDATE orders SET receiver_name='not permitted' WHERE id=51"),e=>e.code==='ER_TABLEACCESS_DENIED_ERROR');
    await assert.rejects(conn.query('DELETE FROM notification_send_reservations'),e=>e.code==='ER_TABLEACCESS_DENIED_ERROR');
  }finally{await conn?.end();await adm.query("DROP USER ?@'127.0.0.1'",[least]);}
});
test('rollback only on EMPTY new test DB; any attempt/reservation blocks destructive rollback',async()=>{
  const c=await dbConn(RB);
  try{
    await sqlFile(c,path.join(__dirname,'fixture.sql'));
    for(const f of ['001_shipments.sql','002_product_categories.sql','003_payment_method.sql','004_line_outbox.sql','005_line_claim_send_finalize.sql'])await sqlFile(c,MIG(f));
    await sqlFile(c,MIG('005_line_claim_send_finalize.rollback.sql'));
    await sqlFile(c,MIG('005_line_claim_send_finalize.rollback.sql'));
    assert.equal((await schemaSnapshot(c)).cols.filter(x=>['phase','retry_key','error_class'].includes(x.column_name)).length,0);
    await sqlFile(c,MIG('005_line_claim_send_finalize.sql'));
    await seed(c);
    const lease=uuid();
    await c.query("INSERT INTO notification_attempts(outbox_id,lease_token,sender_mode,outcome,phase,retry_key) SELECT id,?,'line','accepted_by_line','accepted',retry_key FROM notification_outbox WHERE id=41",[lease]);
    await c.query("INSERT INTO notification_send_reservations(retry_key,outbox_id,lease_token) SELECT retry_key,id,? FROM notification_outbox WHERE id=41",[lease]);
    const before=await sha(c,ALL),schemaBefore=await schemaSnapshot(c);
    await assert.rejects(sqlFile(c,MIG('005_line_claim_send_finalize.rollback.sql')),/Audit exists/);
    assert.deepEqual(await sha(c,ALL),before);assert.deepEqual(await schemaSnapshot(c),schemaBefore);
  }finally{await c.end();}
});

// =============== InnoDB behaviour ===============
const mk=async(opts={})=>{
  await seed(main,opts.seed);
  const p=newPool(DB,opts.poolSize||16),t=makeTx(p),srv=await mockLine(opts.handler);
  const worker=(wopts={},sopts={})=>createLinePushWorker({transaction:t.transaction,sender:senderFor(srv,sopts),dbReservation:true,...wopts});
  return {p,t,srv,worker,done:async()=>{await srv.close();await p.end();}};
};
const run=(opts,fn)=>async()=>{const h=await mk(opts);try{await fn(h);const s=await state(main);assert.equal(h.t.ctl.open,0,'no JS transaction left open');assert.equal(s.openTrx,0,'no InnoDB transaction left open');}finally{await h.done();}};

test('Claim -> HTTP 200 -> Finalize; no row locks held during HTTP',run({handler:async(req,res)=>{
  const c=await dbConn(DB);try{await c.query('SET SESSION innodb_lock_wait_timeout=1');await c.beginTransaction();
    for(const t of ['orders WHERE id=51','users WHERE id=1','line_bindings WHERE user_id=1','shipments WHERE id=61','notification_outbox WHERE id=41'])await c.query(`SELECT 1 FROM ${t} FOR UPDATE NOWAIT`);
    const [[trx]]=await c.query("SELECT COUNT(*) n FROM information_schema.innodb_trx WHERE trx_mysql_thread_id<>CONNECTION_ID() AND trx_rows_locked>0");assert.equal(Number(trx.n),0);
    await c.rollback();}finally{await c.end();}
  res.writeHead(200,{'x-line-request-id':'req-1234567890'});res.end('{}');}},async h=>{
  const s0=await state(main);const rk=s0.ob.retry_key;
  const r=await h.worker().dispatchOne(41);
  const s=await state(main);
  assert.deepEqual([r.status,r.httpStatus,r.requestIdMasked],['accepted',200,'req-****7890']);
  assert.equal(h.srv.hits,1);assert.deepEqual(h.srv.keys,[rk]);assert.equal(h.srv.auth[0],'Bearer '+TOKEN);
  assert.deepEqual([s.ob.status,s.ob.last_result,s.ob.lease_token,s.ob.attempts],['accepted','accepted_by_line',null,1]);
  assert.deepEqual([s.attempts.length,s.attempts[0].phase,s.attempts[0].retry_key,s.attempts[0].http_status,s.attempts[0].error_class],[1,'accepted',rk,200,null]);
  assert.equal(s.reservations,1);
}));
for(const [code,status,phase,extra] of [[400,'dead','rejected',{}],[401,'dead','rejected',{}],[429,'dead','rejected',{'retry-after':'30'}],[500,'uncertain','uncertain',{}]]){
  test(`HTTP ${code} -> ${status}/${phase}; exactly one request; later dispatch cannot resend`,run({handler:(req,res)=>{res.writeHead(code,extra);res.end('{}');}},async h=>{
    const w=h.worker();const r=await w.dispatchOne(41);
    assert.deepEqual([r.status,r.httpStatus],[status,code]);
    assert.equal((await w.dispatchOne(41)).status,'outbox_not_sendable');assert.equal((await h.worker().dispatchOne(41)).status,'outbox_not_sendable');
    const s=await state(main);assert.equal(h.srv.hits,1);assert.deepEqual([s.ob.status,s.attempts.length,s.attempts[0].phase,s.reservations],[status,1,phase,1]);
  }));
}
test('timeout -> uncertain (classified), one request, never auto re-sent',run({handler:()=>new Promise(()=>{})},async h=>{
  const w=h.worker({},{timeoutMs:200});const r=await w.dispatchOne(41);
  const s=await state(main);assert.equal(r.status,'uncertain');assert.deepEqual([s.attempts[0].phase,s.attempts[0].error_class],['uncertain','timeout']);
  await w.dispatchOne(41);assert.equal(h.srv.hits,1);assert.equal(s.attempts.length,1);
}));
test('connection reset after request_started -> uncertain, one request, never re-sent',run({handler:(req)=>{req.socket.destroy();}},async h=>{
  const w=h.worker();const r=await w.dispatchOne(41);const s=await state(main);
  assert.equal(r.status,'uncertain');assert.equal(s.attempts[0].phase,'uncertain');assert.ok(s.attempts[0].error_class);
  await w.dispatchOne(41);assert.equal(h.srv.hits,1);assert.equal((await state(main)).attempts.length,1);
}));
test('preflight failure never reaches HTTP, file hook or DB reservation',run({},async h=>{
  let fileHook=0;const r=await h.worker({},{token:'BAD\ntoken'}).dispatchOne(41,{beforeRequest:()=>{fileHook++;}});
  const s=await state(main);
  assert.equal(r.status,'dead');assert.deepEqual([h.srv.hits,fileHook,s.reservations,s.attempts[0].phase,s.ob.status],[0,0,0,'preflight_failed','dead']);
}));
test('6 workers on 6 MySQL connections: one claim, one HTTP request, one attempt',run({handler:async(req,res)=>{await sleep(300);res.writeHead(200);res.end('{}');}},async h=>{
  const results=await Promise.all(Array.from({length:6},()=>h.worker().dispatchOne(41)));
  const s=await state(main);
  assert.equal(results.filter(r=>r.status==='accepted').length,1);assert.equal(results.filter(r=>r.status==='outbox_not_sendable').length,5);
  assert.equal(h.srv.hits,1);assert.deepEqual([s.attempts.length,s.reservations,s.ob.status],[1,1,'accepted']);assert.equal(new Set(h.srv.keys).size,1);
}));
test('3 separate OS processes race for the same outbox: one HTTP request in total',async()=>{
  await seed(main);const srv=await mockLine(async(req,res)=>{await sleep(300);res.writeHead(200);res.end('{}');});
  try{
    const env={...process.env,P3_CHILD:'1',P3_URL:srv.url,P3_PORT:String(PORT)};
    const runChild=()=>new Promise(resolve=>{let out='';const ch=spawn(process.execPath,[__filename],{env});ch.stdout.on('data',d=>out+=d);ch.on('close',()=>resolve(out.trim().split(/\r?\n/).pop()));});
    const outs=(await Promise.all([runChild(),runChild(),runChild()])).map(x=>JSON.parse(x));
    const s=await state(main);
    assert.equal(outs.filter(o=>o.status==='accepted').length,1);assert.equal(outs.filter(o=>o.status==='outbox_not_sendable').length,2);
    assert.equal(srv.hits,1);assert.deepEqual([s.attempts.length,s.reservations,s.ob.status,s.openTrx],[1,1,'accepted',0]);
  }finally{await srv.close();}
});
test('lock wait: blocked Claim waits for the other transaction and then sends exactly once',run({},async h=>{
  const c=await dbConn(DB);await c.beginTransaction();await c.query('SELECT id FROM users WHERE id=1 FOR UPDATE');
  const started=Date.now();const pr=h.worker().dispatchOne(41);await sleep(700);assert.equal(h.srv.hits,0);await c.commit();await c.end();
  const r=await pr;assert.equal(r.status,'accepted');assert.ok(Date.now()-started>=600);assert.equal(h.srv.hits,1);
}));
test('lock wait timeout: Claim rolls back, nothing sent, later dispatch sends once',run({},async h=>{
  const c=await dbConn(DB);await c.beginTransaction();await c.query('SELECT id FROM users WHERE id=1 FOR UPDATE');
  try{await assert.rejects(h.worker().dispatchOne(41),e=>/Lock wait timeout/i.test(e.message)||e.code==='ER_LOCK_WAIT_TIMEOUT');}finally{await c.rollback();await c.end();}
  let s=await state(main);assert.deepEqual([s.ob.status,s.attempts.length,h.srv.hits,s.reservations],['pending',0,0,0]);
  assert.equal((await h.worker().dispatchOne(41)).status,'accepted');s=await state(main);assert.deepEqual([h.srv.hits,s.attempts.length],[1,1]);
}));
test('deadlock between a worker Claim and another transaction: at most one request, consistent state, recoverable',run({},async h=>{
  const c=await dbConn(DB);await c.beginTransaction();await c.query('SELECT id FROM users WHERE id=1 FOR UPDATE');
  const pr=h.worker().dispatchOne(41).then(r=>({r}),e=>({e}));
  await sleep(500);let other='ok';
  try{await c.query('SELECT id FROM orders WHERE id=51 FOR UPDATE');}catch(e){other=e.code;}
  try{await c.commit();}catch{}await c.end();
  const res=await pr;
  assert.ok(other==='ER_LOCK_DEADLOCK'||res.e?.code==='ER_LOCK_DEADLOCK'||res.r?.status==='accepted'||/Lock wait/i.test(res.e?.message||''),'a deadlock/timeout/progress outcome is expected');
  if(res.e){let s=await state(main);assert.deepEqual([s.ob.status,s.attempts.length,h.srv.hits],['pending',0,0]);await h.worker().dispatchOne(41);}
  const s=await state(main);assert.equal(h.srv.hits,1);assert.deepEqual([s.ob.status,s.attempts.length],['accepted',1]);
}));
test('transaction rollback inside Claim leaves no partial state',run({},async h=>{
  h.t.ctl.inject=sql=>sql.startsWith('INSERT INTO notification_attempts')?Object.assign(Error('boom'),{code:'ER_INJECTED'}):null;
  await assert.rejects(h.worker().dispatchOne(41),/boom/);
  const s=await state(main);assert.deepEqual([s.ob.status,s.ob.lease_token,s.ob.attempts,s.attempts.length,h.srv.hits],['pending',null,0,0,0]);
  h.t.ctl.inject=null;assert.equal((await h.worker().dispatchOne(41)).status,'accepted');assert.equal(h.srv.hits,1);
}));
test('commit result unknown on Claim: dispatch fails before HTTP; row is claimed, never re-sent, reconciler offers no repair',run({},async h=>{
  h.t.ctl.commitUnknown=st=>st.some(x=>x.startsWith('INSERT INTO notification_attempts'));
  await assert.rejects(h.worker().dispatchOne(41),/ack lost/);h.t.ctl.commitUnknown=null;
  let s=await state(main);assert.deepEqual([s.ob.status,s.attempts[0].phase,h.srv.hits,s.reservations],['processing','claimed',0,0]);
  assert.equal((await h.worker().dispatchOne(41)).status,'outbox_not_sendable');assert.equal(h.srv.hits,0);
  await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
  const d=await createLineReconciler({enableRepair:true,query:h.t.query,transaction:h.t.transaction}).diagnose();
  assert.deepEqual(d.findings.map(f=>[f.finding,f.repairActions.length]),[['crash_before_reservation_unverified',0]]);
}));
test('crash after Claim commit, before Reservation: no HTTP, no reservation, stays claimed; restart cannot resend',run({},async h=>{
  const w=h.worker({},{});
  const r=await w.dispatchOne(41,{onDiagnostic:e=>{if(e.phase==='claim_committed')h.t.ctl.crashed=true;}}).catch(e=>e);void r;
  let s=await state(main);assert.deepEqual([s.ob.status,s.attempts[0].phase,h.srv.hits,s.reservations],['processing','claimed',0,0]);
  const p2=newPool();const t2=makeTx(p2);
  try{
    const w2=createLinePushWorker({transaction:t2.transaction,sender:senderFor(h.srv),dbReservation:true});
    assert.equal((await w2.dispatchOne(41)).status,'outbox_not_sendable');assert.equal(h.srv.hits,0);
    await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
    const d=await createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction}).diagnose();
    assert.deepEqual(d.findings.map(f=>[f.finding,f.repairActions.length]),[['crash_before_reservation_unverified',0]]);
    await assert.rejects(createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction}).repair({outboxId:41,action:'mark_not_sent_dead',confirm:confirm(41,'mark_not_sent_dead'),evidence:'mock_log_no_request'}).then(x=>{if(x.repaired)return;throw Error('not repaired');}),/not repaired/);
  }finally{await p2.end();}
}));
test('crash after Reservation, before request_started: reserved; repair needs confirmation + operator evidence; never resends',run({},async h=>{
  h.t.ctl.inject=(sql,v)=>sql.startsWith('UPDATE notification_attempts SET phase=')&&v[0]==='request_started'?'crash':null;
  await h.worker().dispatchOne(41).catch(()=>{});
  let s=await state(main);assert.deepEqual([s.ob.status,s.attempts[0].phase,h.srv.hits,s.reservations],['processing','reserved',0,1]);
  await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
  const p2=newPool();const t2=makeTx(p2);const rec=createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction});
  try{
    const d=await rec.diagnose();assert.deepEqual(d.findings.map(f=>[f.finding,f.repairActions]),[['crash_after_reservation_before_http',['mark_not_sent_dead']]]);
    await assert.rejects(rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:'yes'}),/confirmation/);
    assert.equal((await rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:confirm(41,'mark_not_sent_dead')})).reason,'operator_evidence_required');
    assert.equal((await rec.repair({outboxId:41,action:'mark_uncertain',confirm:confirm(41,'mark_uncertain')})).repaired,false);
    s=await state(main);assert.equal(s.ob.status,'processing');
    const fixed=await rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:confirm(41,'mark_not_sent_dead'),evidence:'mock_log_no_request'});
    assert.deepEqual([fixed.repaired,fixed.status],[true,'dead']);
    const w2=createLinePushWorker({transaction:t2.transaction,sender:senderFor(h.srv),dbReservation:true});
    assert.equal((await w2.dispatchOne(41)).status,'outbox_not_sendable');s=await state(main);
    assert.deepEqual([h.srv.hits,s.reservations,s.attempts.length],[0,1,1]);
  }finally{await p2.end();}
}));
test('legacy attempt without retry_key + phase=reserved is NOT accepted as proof of no-send',run({},async h=>{
  h.t.ctl.inject=(sql,v)=>sql.startsWith('UPDATE notification_attempts SET phase=')&&v[0]==='request_started'?'crash':null;
  await h.worker().dispatchOne(41).catch(()=>{});
  await main.query('UPDATE notification_attempts SET retry_key=NULL WHERE outbox_id=41');
  await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
  const p2=newPool(),t2=makeTx(p2),rec=createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction});
  try{
    assert.deepEqual((await rec.diagnose()).findings.map(f=>f.repairActions.length),[0]);
    assert.equal((await rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:confirm(41,'mark_not_sent_dead'),evidence:'mock_log_no_request'})).reason,'insufficient_durable_evidence');
    assert.equal((await state(main)).ob.status,'processing');
  }finally{await p2.end();}
}));
for(const [label,afterHttp] of [['request_started persisted, crash before fetch',false],['HTTP delivered to LINE mock, crash before the response is handled',true]]){
  test(`${label}: uncertain_in_flight; repair only -> uncertain; no second HTTP`,run({},async h=>{
    const fetchWrap=srv=>async(_u,o)=>{if(afterHttp){await fetch(srv.url,o);}h.t.ctl.crashed=true;throw Error('process killed');};
    await h.worker({},{fetchWrap}).dispatchOne(41).catch(()=>{});
    let s=await state(main);assert.deepEqual([s.ob.status,s.attempts[0].phase,h.srv.hits,s.reservations],['processing','request_started',afterHttp?1:0,1]);
    await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
    const p2=newPool(),t2=makeTx(p2),rec=createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction});
    try{
      assert.deepEqual((await rec.diagnose()).findings.map(f=>[f.finding,f.repairActions]),[['uncertain_in_flight',['mark_uncertain']]]);
      for(const a of ['mark_not_sent_dead','finalize_from_attempt'])assert.equal((await rec.repair({outboxId:41,action:a,confirm:confirm(41,a),evidence:'mock_log_no_request'})).repaired,false);
      await assert.rejects(rec.repair({outboxId:41,action:'mark_accepted',confirm:confirm(41,'mark_accepted')}),/unsupported/);
      const fixed=await rec.repair({outboxId:41,action:'mark_uncertain',confirm:confirm(41,'mark_uncertain')});assert.deepEqual([fixed.repaired,fixed.status],[true,'uncertain']);
      const w2=createLinePushWorker({transaction:t2.transaction,sender:senderFor(h.srv),dbReservation:true});
      assert.equal((await w2.dispatchOne(41)).status,'outbox_not_sendable');
      s=await state(main);assert.equal(h.srv.hits,afterHttp?1:0);assert.deepEqual([s.ob.status,s.attempts.length,s.reservations],['uncertain',1,1]);
    }finally{await p2.end();}
  }));
}
test('HTTP 200 but Finalize commit fails every time: journal has the known result; outbox stays processing; no resend',run({},async h=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-j-')),file=path.join(dir,'journal.jsonl');
  try{
    h.t.ctl.commitFail=st=>st.some(x=>x.startsWith('UPDATE notification_outbox SET status=?,last_result='));
    const r=await h.worker({journal:createFileJournal(file)}).dispatchOne(41);h.t.ctl.commitFail=null;
    assert.deepEqual([r.status,r.knownStatus,r.journaled],['finalize_failed','accepted',true]);
    let s=await state(main);assert.deepEqual([s.ob.status,s.attempts[0].phase,h.srv.hits],['processing','request_started',1]);
    const raw=fs.readFileSync(file,'utf8'),lines=raw.trim().split('\n').map(JSON.parse);
    assert.equal(lines.length,1);assert.deepEqual([lines[0].outcome,lines[0].finalize,lines[0].httpStatus,lines[0].requestIdMasked],['accepted_by_line','finalize_failed',200,'req-****7890']);
    for(const secret of [recipient,TOKEN,'Synthetic order shipped','Bearer','TEST-51'])assert.equal(raw.includes(secret),false);
    if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o077,0);
    // restart
    const p2=newPool(),t2=makeTx(p2);
    try{
      assert.equal((await createLinePushWorker({transaction:t2.transaction,sender:senderFor(h.srv),dbReservation:true}).dispatchOne(41)).status,'outbox_not_sendable');
      await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
      assert.deepEqual((await createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction}).diagnose()).findings.map(f=>f.finding),['uncertain_in_flight']);
    }finally{await p2.end();}
    assert.equal(h.srv.hits,1);
  }finally{if(!isolatedRun)fs.rmSync(dir,{recursive:true,force:true});}
}));
test('Finalize AND journal both fail: result is still never lost silently (journaled=false) and nothing is resent',run({},async h=>{
  h.t.ctl.commitFail=st=>st.some(x=>x.startsWith('UPDATE notification_outbox SET status=?,last_result='));
  const bad=path.join(os.tmpdir(),'p3-does-not-exist',uuid(),'j.jsonl');
  const r=await h.worker({journal:createFileJournal(bad)}).dispatchOne(41);h.t.ctl.commitFail=null;
  assert.deepEqual([r.status,r.knownStatus,r.journaled],['finalize_failed','accepted',false]);
  const s=await state(main);assert.deepEqual([s.ob.status,s.attempts[0].phase,h.srv.hits],['processing','request_started',1]);
  assert.equal((await h.worker().dispatchOne(41)).status,'outbox_not_sendable');assert.equal(h.srv.hits,1);
}));
test('transient Finalize failure is retried and recorded once',run({},async h=>{
  let n=0;h.t.ctl.commitFail=st=>st.some(x=>x.startsWith('UPDATE notification_outbox SET status=?,last_result='))&&n++<1;
  const r=await h.worker().dispatchOne(41);h.t.ctl.commitFail=null;
  const s=await state(main);assert.deepEqual([r.status,h.srv.hits,s.attempts.length,s.ob.status,s.attempts[0].phase],['accepted',1,1,'accepted','accepted']);
}));
test('Finalize commit ACK lost (committed but error): retry detects the stored result; no false lease_lost, no duplicate',run({},async h=>{
  let n=0;h.t.ctl.commitUnknown=st=>st.some(x=>x.startsWith('UPDATE notification_outbox SET status=?,last_result='))&&n++<1;
  const journal=[];const r=await h.worker({journal:e=>journal.push(e)}).dispatchOne(41);h.t.ctl.commitUnknown=null;
  const s=await state(main);assert.deepEqual([r.status,journal.length,h.srv.hits,s.attempts.length,s.ob.status],['accepted',0,1,1,'accepted']);
}));
test('DB briefly unavailable before Claim: nothing sent; row untouched; next dispatch sends once',run({},async h=>{
  h.t.ctl.inject=()=>Object.assign(new Error('connection lost'),{code:'PROTOCOL_CONNECTION_LOST'});
  await assert.rejects(h.worker().dispatchOne(41),/connection lost/);h.t.ctl.inject=null;
  let s=await state(main);assert.deepEqual([s.ob.status,s.attempts.length,h.srv.hits],['pending',0,0]);
  assert.equal((await h.worker().dispatchOne(41)).status,'accepted');assert.equal(h.srv.hits,1);
}));
test('stale worker (lease taken over while HTTP in flight) cannot overwrite; lease expiry alone never resends',run({handler:async(req,res)=>{
  await main.query("UPDATE notification_outbox SET lease_token='11111111-1111-4111-8111-111111111111' WHERE id=41");res.writeHead(200);res.end('{}');}},async h=>{
  const journal=[];const r=await h.worker({journal:e=>journal.push(e)}).dispatchOne(41);
  let s=await state(main);
  assert.deepEqual([r.status,r.knownStatus,s.ob.status,s.ob.lease_token],['lease_lost','accepted','processing','11111111-1111-4111-8111-111111111111']);
  assert.equal(journal[0].finalize,'lease_lost');assert.equal(s.attempts[0].phase,'accepted');
  await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 10 MINUTE) WHERE id=41');
  assert.equal((await h.worker().dispatchOne(41)).status,'outbox_not_sendable');assert.equal(h.srv.hits,1);
}));
test('DB reservation row from another process blocks send and is left untouched; retry key unique',run({},async h=>{
  const other=uuid();const {ob}=await state(main);
  await main.query('INSERT INTO notification_send_reservations(retry_key,outbox_id,lease_token) VALUES(?,?,?)',[ob.retry_key,999999,other]).catch(async()=>{
    await main.query('SET FOREIGN_KEY_CHECKS=0');await main.query('INSERT INTO notification_send_reservations(retry_key,outbox_id,lease_token) VALUES(?,?,?)',[ob.retry_key,999999,other]);await main.query('SET FOREIGN_KEY_CHECKS=1');});
  const r=await h.worker().dispatchOne(41);
  const [[row]]=await main.query('SELECT outbox_id,lease_token FROM notification_send_reservations WHERE retry_key=?',[ob.retry_key]);
  const s=await state(main);
  assert.deepEqual([r.status,h.srv.hits,s.attempts[0].phase,Number(row.outbox_id),row.lease_token,s.reservations],['dead',0,'reserve_failed',999999,other,1]);
}));
test('reconciler diagnose is strictly read-only (no INSERT/UPDATE/DELETE, identical row hashes); repair is fenced',run({},async h=>{
  h.t.ctl.inject=(sql,v)=>sql.startsWith('UPDATE notification_attempts SET phase=')&&v[0]==='request_started'?'crash':null;
  await h.worker().dispatchOne(41).catch(()=>{});
  await main.query('UPDATE notification_outbox SET lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41');
  const p2=newPool(),t2=makeTx(p2),rec=createLineReconciler({enableRepair:true,query:t2.query,transaction:t2.transaction});
  try{
    const beforeHash=await sha(main,ALL),beforeCount=await counters(adm);
    const d=await rec.diagnose();assert.equal(d.readOnly,true);assert.equal(d.findings.length,1);
    assert.deepEqual(await sha(main,ALL),beforeHash);assert.equal(await counters(adm),beforeCount);
    // fencing: lease changes between diagnose and repair
    await main.query("UPDATE notification_outbox SET lease_token='22222222-2222-4222-8222-222222222222',lease_until=DATE_ADD(NOW(3),INTERVAL 5 MINUTE) WHERE id=41");
    assert.equal((await rec.repair({outboxId:41,action:'mark_not_sent_dead',confirm:confirm(41,'mark_not_sent_dead'),evidence:'mock_log_no_request'})).repaired,false);
    assert.equal((await state(main)).ob.status,'processing');assert.equal(h.srv.hits,0);
  }finally{await p2.end();}
}));
test('same retry key is used for every request ever made for an event (no duplicates from DB retries)',run({handler:async(req,res)=>{res.writeHead(200);res.end('{}');}},async h=>{
  let n=0;h.t.ctl.commitFail=st=>st.some(x=>x.startsWith('UPDATE notification_outbox SET status=?,last_result='))&&n++<2;
  await h.worker().dispatchOne(41);h.t.ctl.commitFail=null;
  await h.worker().dispatchOne(41);await h.worker().dispatchOne(41);
  const s=await state(main);assert.equal(h.srv.hits,1);assert.deepEqual(h.srv.keys,[s.ob.retry_key]);assert.equal(s.attempts.length,1);
}));


// New deployment/acceptance integration checks; all changes stay in THIS new DB.
test('strict 005 guard rejects a missing unique constraint before any Claim; DB policy is mandatory',async()=>{
  const p=newPool(),t=makeTx(p),srv=await mockLine();
  try{
    const before=await sha(main,ALL);
    await main.query('ALTER TABLE notification_send_reservations DROP INDEX lease_token');
    await assert.rejects(createLinePushWorker({transaction:t.transaction,sender:senderFor(srv)}).dispatchOne(41),/line_schema_not_ready/);
    assert.deepEqual(await sha(main,ALL),before);assert.equal(srv.hits,0);
    await main.query('ALTER TABLE notification_send_reservations ADD UNIQUE KEY lease_token(lease_token)');
    assert.throws(()=>createLinePushWorker({transaction:t.transaction,sender:senderFor(srv),dbReservation:false}),/reservation_policy/);
  }finally{await srv.close();await p.end();}
});
test('extended read-only diagnostics find timeout/finalize/reservation/attempt/uncertain inconsistencies without writes',async()=>{
  await seed(main);const lease=uuid();
  await main.query("UPDATE notification_outbox SET status='processing',attempts=1,lease_token=?,lease_until=DATE_SUB(NOW(3),INTERVAL 1 MINUTE) WHERE id=41",[lease]);
  await main.query("INSERT INTO notification_attempts(outbox_id,lease_token,sender_mode,outcome,phase,retry_key,finished_at) SELECT id,?,'line','accepted_by_line','accepted',retry_key,NOW(3) FROM notification_outbox WHERE id=41",[lease]);
  const {diagnoseLinePush}=require('../services/line-push-diagnostics');const before=await sha(main,ALL);
  const d=await diagnoseLinePush(main.query.bind(main));
  for(const name of ['processing_timeout','finalize_failed_recorded_attempt','missing_or_mismatched_reservation'])assert.ok(d.findings.some(f=>f.finding===name));
  assert.deepEqual(await sha(main,ALL),before);assert.equal(d.readOnly,true);
  await main.query("UPDATE notification_outbox SET status='uncertain',lease_token=NULL WHERE id=41");
  const second=await diagnoseLinePush(main.query.bind(main));assert.ok(second.findings.some(f=>f.finding==='uncertain_manual_investigation'));assert.ok(second.findings.some(f=>f.finding==='attempt_outbox_status_mismatch'));
});
test('new acceptance complete mock lifecycle, immutable audit/reservations, finalize failures, ACK loss, and read-only CLIs',async()=>{
  const [[server]]=await main.query('SELECT @@server_uuid server_uuid');
  const summary=await require('./line-push-acceptance-mock-check.cjs').runAcceptanceMock({db:main,database:DB,user:USER,password:PASS,serverUuid:server.server_uuid});
  assert.equal(summary.scenarios,3);assert.equal(summary.sends,5);assert.equal(summary.auditRetained,true);
  console.log('Acceptance private synthetic state retained: '+summary.privateStateDir);
});
