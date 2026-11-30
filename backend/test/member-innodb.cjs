'use strict';
// Opt-in test runner only. No .env, SMTP, application server or worker imports.
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const {createMemberRepository}=require('../services/member-repository');
const {createMemberService}=require('../services/member-profile');
const {createEmailCrypto}=require('../services/member-email-crypto');
const validation=require('../services/member-validation');
const schemaTool=require('../../verification/initialize-member-synthetic.cjs');
const DB='cosmetic_test_member_20261022_64c9ab31',PORT=33308;
const SHARED_UUID='ec5a8106-cc6d-11f1-9085-bcfce7f2591c';
const DATADIR=path.resolve(__dirname,'../../tmp/mysql8-member-innodb/data');
const DATA_TABLES=schemaTool.tables.filter(t=>!/^line_|^notification_/.test(t));
const SPEC=[
 ['address_crud','CRUD、第一筆預設、版本遞增'],['address_defaults','切換預設，刪除後不擅自指定'],
 ['address_ownership','不同會員讀取隔離，修改／刪除／設預設均拒絕'],
 ['address_limit_race','兩個獨立連線並發新增，總數不得超過十'],['address_version_race','同一預期版本只有一個成功，另一個 409'],
 ['idempotency_race','相同 key／payload 並發只有一筆'],['idempotency_conflict','相同 key 不同 payload 為 409'],
 ['commit_ack_lost','真正 COMMIT 後注入回應遺失，依原 key 查回且不重送'],['address_rollback','地址／預設／冪等紀錄同一交易回滾'],
 ['snapshot_bank','匯款訂單保留地址快照，不受地址簿修改／刪除影響'],['snapshot_cod','貨到付款保留原付款及成立規則'],
 ['checkout_rollback','最後 SQL 失敗，庫存／訂單／明細／購物車／冪等紀錄一致回滾'],
 ['email_collations','大小寫／空白／重音邊界及 canonical UNIQUE'],['email_race','兩會員競爭相同 canonical Email 只有一個成功'],
 ['email_wrong_code','五次錯誤持久化，之後正確碼也不可使用'],['email_expiry','十分鐘過期拒絕'],
 ['email_resend','六十秒限制、重送換 challenge、舊碼失效'],['email_account_rate','帳號每小時五次限制'],
 ['email_target_rate','不同會員共用目標信箱頻率限制'],['email_ip_rate','不同會員／信箱仍受 IP 限流'],
 ['email_security','Email 成功後 auth_version+1、實際 middleware 拒絕舊 Session、實際 reset route 拒絕舊連結'],
 ['email_rollback','舊信箱 Mail Job 寫入失敗，Email／challenge／audit 回滾'],['mock_mail_failure','Mock 寄信失敗保留 uncertain，Email 不提前變更'],
 ['privileges','readonly DML、app 非授權表與敏感欄位操作被真正 MySQL 拒絕'],
 ['lock_timeout','實際兩連線鎖等待逾時，回滾且不重試'],['deadlock','實際兩連線死鎖，一方 1213、另一方完成，不自動重試'],
 ['utc_roundtrip','DATETIME(3) UTC 寫入／讀回一致'],
];
function codeError(code){return Object.assign(new Error(code),{code});}
function assertTarget(input){
  if(!input||input.host!=='127.0.0.1'||Number(input.port)!==PORT||input.database!==DB||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.serverUuid||'')||input.serverUuid.toLowerCase()===SHARED_UUID||
    path.resolve(input.datadir||'')!==DATADIR)throw codeError('DEDICATED_INSTANCE_REQUIRED');
}
function guardSQL(sql,{seed=false,writeEnabled=false}={}){
  if(typeof sql!=='string'||sql.includes(';')||/\b(?:GLOBAL|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|CALL|REPLACE)\b/i.test(sql))throw codeError('TEST_SQL_FORBIDDEN');
  if(/^SET SESSION (?:time_zone|innodb_lock_wait_timeout)\s*=/i.test(sql))return;
  const verb=sql.trim().match(/^\w+/)?.[0].toUpperCase();
  if(!['SELECT','INSERT','UPDATE','DELETE'].includes(verb))throw codeError('TEST_SQL_FORBIDDEN');
  const targets=verb==='SELECT'?[...sql.matchAll(/\b(?:FROM|JOIN)\s+([`\w.]+)/gi)].map(m=>m[1]):
    [sql.match(verb==='INSERT'?/^INSERT\s+INTO\s+([`\w.]+)/i:verb==='UPDATE'?/^UPDATE\s+([`\w.]+)/i:/^DELETE\s+FROM\s+([`\w.]+)/i)?.[1]];
  for(let target of targets){
    if(!target)throw codeError('TEST_SQL_FORBIDDEN');
    const parts=target.replace(/`/g,'').split('.'),table=parts.pop(),database=parts.pop();
    if(parts.length||database&&!['information_schema','mysql',DB].includes(database))throw codeError('CROSS_DATABASE_FORBIDDEN');
    if(verb==='SELECT'&&['information_schema','mysql'].includes(database))continue;
    if(!DATA_TABLES.includes(table))throw codeError('NON_MEMBER_TABLE_FORBIDDEN');
    if(verb!=='SELECT'&&(!writeEnabled||seed&&!(verb==='INSERT'&&['products','cart_item'].includes(table))))throw codeError('FIXTURE_WRITE_FORBIDDEN');
  }
}
function guardedPool(pool,state,{seed=false,fault}={}){
  function wrap(c){return {
    async query(sql,args){guardSQL(typeof sql==='string'?sql:sql.sql,{seed,writeEnabled:state.writeEnabled});
      if(fault?.query?.(typeof sql==='string'?sql:sql.sql,args))throw codeError('SYNTHETIC_QUERY_FAILURE');return c.query(typeof sql==='string'?{sql,timeout:10000}:sql,args);},
    beginTransaction:()=>c.beginTransaction(),rollback:()=>c.rollback(),
    async commit(){await c.commit();if(fault?.commitLost){fault.commitLost=false;throw codeError('SYNTHETIC_COMMIT_ACK_LOST');}},
    release:()=>c.release(),destroy:()=>c.destroy(),
  };}
  return {async getConnection(){const c=await pool.getConnection();const w=wrap(c);try{
    await w.query("SET SESSION time_zone='+00:00'");await w.query('SET SESSION innodb_lock_wait_timeout=2');return w;
  }catch(e){c.release();throw e;}},async query(sql,args){const c=await this.getConnection();try{return await c.query(sql,args);}finally{c.release();}}};
}
function loadSource(relative,{pool,extraRequire={}}){
  const filename=path.resolve(__dirname,relative),requireLocal=createRequire(filename),module={exports:{}};
  const database={promise:()=>pool,query(sql,args,callback){pool.query(sql,args).then(([rows])=>callback(null,rows),e=>callback(e));}};
  const localProcess={env:{...process.env,MEMBER_ADDRESS_SNAPSHOTS_ENABLED:'true',MEMBER_SECURITY_ENABLED:'true'}};
  const localRequire=name=>{
    if(name==='../db')return database;
    if(Object.hasOwn(extraRequire,name))return extraRequire[name];
    if(/mailer|line-push|line-official-worker/.test(name))throw codeError('EXTERNAL_SERVICE_IMPORT_FORBIDDEN');
    return requireLocal(name);
  };
  vm.runInNewContext('(function(require,module,exports,process,console){'+fs.readFileSync(filename,'utf8')+'\n})',{}, {filename})
    (localRequire,module,module.exports,localProcess,{log(){},error(){}});
  return module.exports;
}
async function preflight(input,pools){
  assertTarget(input);
  const q=pools.seed.query.bind(pools.seed);
  const [[s]]=await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@datadir AS datadir,@@port AS port,@@bind_address AS bind_address,@@read_only AS ro,@@super_read_only AS sro,@@event_scheduler AS scheduler,@@general_log AS general_log,@@slow_query_log AS slow_log,@@sql_mode AS sql_mode,@@transaction_isolation AS isolation,@@innodb_deadlock_detect AS deadlock_detect');
  assert.equal(s.version,'8.4.11');assert.equal(s.uuid.toLowerCase(),input.serverUuid.toLowerCase());assert.notEqual(s.uuid.toLowerCase(),SHARED_UUID);
  assert.equal(Number(s.port),PORT);assert.equal(s.bind_address,'127.0.0.1');assert.equal(Number(s.ro),0);assert.equal(Number(s.sro),0);
  assert.equal(s.scheduler,'OFF');assert.equal(Number(s.general_log),0);assert.equal(Number(s.slow_log),0);
  assert.match(s.sql_mode,/(?:STRICT_TRANS_TABLES|STRICT_ALL_TABLES)/);
  assert.equal(s.isolation,'REPEATABLE-READ');assert.equal(Number(s.deadlock_detect),1);
  assert.equal(fs.realpathSync(s.datadir).replace(/[\\/]+$/,''),fs.realpathSync(DATADIR));
  const [others]=await q("SELECT SCHEMA_NAME AS name FROM information_schema.schemata WHERE SCHEMA_NAME NOT IN ('information_schema','mysql','performance_schema','sys',?)",[DB]);
  assert.equal(others.length,0,'dedicated instance must not host other business databases');
  const schema=await schemaTool.readAccountSchema(q,{countTables:DATA_TABLES});
  assert.deepEqual(schemaTool.validateAccountSchema(schema,{validateCounts:false}),[]);
  assert.deepEqual(Object.keys(schema.counts).sort(),[...DATA_TABLES].sort());assert.ok(Object.values(schema.counts).every(n=>n===0));
  const email=schema.columns.find(c=>c.t==='users'&&c.n==='email');assert.equal(email.collation,'utf8mb4_0900_ai_ci');
  for(const [user,pool] of [['mem_ro_64c9ab31',pools.ro],['mem_app_64c9ab31',pools.a],['mem_app_64c9ab31',pools.b]]){
    const [[who]]=await pool.query('SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS roles');assert.equal(who.account,user+'@127.0.0.1');assert.equal(who.roles,'NONE');
    const actual=await schemaTool.accountPrivileges(q,{user,host:'127.0.0.1'}),diff=schemaTool.privilegeDifferences(actual,schemaTool.accountPlan());
    assert.equal(diff.forbidden,false);assert.deepEqual(diff.missing,[]);assert.deepEqual(diff.extra,[]);
  }
  const [[[idA]],[[idB]]]=await Promise.all([pools.a.query('SELECT CONNECTION_ID() AS id'),pools.b.query('SELECT CONNECTION_ID() AS id')]);
  assert.notEqual(Number(idA.id),Number(idB.id));
  return {schema,collations:{email:email.collation,email_canonical:'utf8mb4_bin'}};
}
const address={recipientName:'合成收件人',phone:'0912345678',county:'臺北市',district:'中正區',detail:'合成測試路一號',postalCode:'100',dataVersion:validation.DATA_VERSION};
function settledCounts(results){assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.status===409).length,1);}
async function run(input,mysql){
  assertTarget(input);if(input.approved!==true)throw codeError('EXECUTION_NOT_APPROVED');
  for(const name of ['seedUser','seedPassword','appPassword','roPassword'])if(typeof input[name]!=='string')throw codeError('CREDENTIALS_REQUIRED');
  const raw=[],state={writeEnabled:false},results=[],runId=crypto.randomUUID();let stage='preflight',createdUsers=0,products=0,clock=Date.now();
  const base={host:input.host,port:PORT,database:DB,connectTimeout:5000,connectionLimit:1,multipleStatements:false,timezone:'Z',dateStrings:true};
  try{
    const make=(user,password)=>{const p=mysql.createPool({...base,user,password});raw.push(p);return p;};
    const pools={seed:guardedPool(make(input.seedUser,input.seedPassword),state,{seed:true}),
      a:guardedPool(make('mem_app_64c9ab31',input.appPassword),state),b:guardedPool(make('mem_app_64c9ab31',input.appPassword),state),
      ro:guardedPool(make('mem_ro_64c9ab31',input.roPassword),state)};
    const verified=await preflight(input,pools);state.writeEnabled=true;
    const bcrypt=require('bcrypt'),password=crypto.randomBytes(24).toString('base64url'),hash=await bcrypt.hash(password,4);
    const get=async(sql,args)=>(await pools.seed.query(sql,args))[0];
    for(let caseNumber=0;caseNumber<SPEC.length;caseNumber++){
      const [name]=SPEC[caseNumber];stage=name;
      const first=1000000+caseNumber*10,emailCrypto=createEmailCrypto(crypto.randomBytes(32),crypto.randomBytes(32)),mails=[];
      let mailFailure=false,localClock=clock;
      const mailer={async sendMail(message){mails.push({...message});if(mailFailure)throw codeError('MOCK_MAIL_FAILURE');return {accepted:[message.to]};}};
      const fault={},faultPool=guardedPool(raw[1],state,{fault}),repoA=createMemberRepository(faultPool),repoB=createMemberRepository(pools.b);
      const service=repository=>createMemberService({repository,comparePassword:bcrypt.compare,emailCrypto,mailer,now:()=>localClock});
      const a=service(repoA),b=service(repoB),key=suffix=>`member-it-${runId}-${caseNumber}-${suffix}`;
      const ctx=(offset=0,version=0)=>({userId:first+offset,authVersion:version,ip:'127.0.0.1'});
      const email=offset=>`${runId}-${caseNumber}-${offset}@example.test`;
      async function seedUser(offset){
        await pools.a.query("INSERT INTO users(id,name,email,password,phone,role,status,is_deleted,reset_token,reset_token_expiry) VALUES(?,?,?,?,?,'member','active',0,?,?)",
          [first+offset,'Synthetic '+runId,email(offset),hash,'0912345678',crypto.randomBytes(32).toString('hex'),new Date(Date.now()+3600000)]);createdUsers++;
      }
      await seedUser(0);await seedUser(1);
      const count=async(table,user=first)=>(await get(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id=?`,[user]))[0].n;
      const row=async(user=first)=>(await get('SELECT * FROM users WHERE id=?',[user]))[0];
      const change=(newEmail)=>({newEmail,password});
      const target=suffix=>`${runId}-${caseNumber}-${suffix}@example.test`;
      async function codeFor(challenge,user=first){
        const c=(await get('SELECT * FROM member_email_change_requests WHERE id=? AND user_id=?',[challenge.challengeId,user]))[0];
        const codes=mails.map(m=>m.text.match(/\b\d{8}\b/)?.[0]).filter(Boolean);
        const code=codes.find(code=>emailCrypto.mac('email_change',c.id,user,c.new_email_canonical,Number(c.auth_version),code)===c.code_hmac);
        assert.ok(code,'Mock code must match the persisted challenge');return code;
      }
      async function snapshot(payment='bank_transfer',rollback=false){
        const saved=await a.createAddress(ctx(),address,key('address'));
        const product=2000000+caseNumber;
        await pools.seed.query("INSERT INTO products(id,name,price,stock,status) VALUES(?,?,100,10,'active')",[product,'Synthetic '+runId]);products++;
        await pools.seed.query('INSERT INTO cart_item(user_id,product_id,quantity) VALUES(?,?,2)',[first,product]);
        const orders=loadSource('../services/orders.js',{pool:faultPool});
        if(rollback)fault.query=sql=>sql.startsWith('UPDATE order_requests SET result_json');
        const body={receiver_name:saved.recipientName,receiver_phone:saved.phone,receiver_email:email(0),county:saved.county,district:saved.district,postalCode:saved.postalCode,addressDetail:saved.detail,dataVersion:saved.dataVersion,payment_method:payment};
        if(rollback){
          await assert.rejects(orders.create(body,first,false,key('order')),e=>e.code==='SYNTHETIC_QUERY_FAILURE');
          assert.equal(Number(await count('orders')),0);assert.equal(Number(await count('cart_item')),1);
          assert.equal(Number((await get('SELECT stock FROM products WHERE id=?',[product]))[0].stock),10);
          assert.equal(Number((await get('SELECT COUNT(*) AS n FROM order_requests WHERE scope=? AND request_key=?',['member:'+first,key('order')]))[0].n),0);
        }else{
          const made=await orders.create(body,first,false,key('order'));
          const before=(await get('SELECT receiver_address,receiver_county,receiver_district,receiver_postal_code,receiver_address_detail,receiver_address_data_version,payment_method,order_status FROM orders WHERE id=? AND user_id=?',[made.order_id,first]))[0];
          await a.updateAddress(ctx(),saved.id,{...address,detail:'合成變更路二號',expectedVersion:saved.version});
          const current=(await a.listAddresses(ctx()))[0];await a.deleteAddress(ctx(),current.id,{expectedVersion:current.version});
          const after=(await get('SELECT receiver_address,receiver_county,receiver_district,receiver_postal_code,receiver_address_detail,receiver_address_data_version,payment_method,order_status FROM orders WHERE id=? AND user_id=?',[made.order_id,first]))[0];
          assert.deepEqual(after,before);assert.equal(after.receiver_address_detail,address.detail);
          assert.equal(after.order_status,payment==='bank_transfer'?'待付款':'已成立');
        }
      }
      switch(name){
        case 'address_crud':{const v=await a.createAddress(ctx(),address,key('a'));assert.equal(v.isDefault,true);const edited=await a.updateAddress(ctx(),v.id,{...address,detail:'合成更正路二號',expectedVersion:v.version});assert.equal(edited.version,v.version+1);await a.deleteAddress(ctx(),v.id,{expectedVersion:edited.version});assert.equal((await a.listAddresses(ctx())).length,0);break;}
        case 'address_defaults':{const x=await a.createAddress(ctx(),address,key('a')),y=await a.createAddress(ctx(),address,key('b'));await a.setDefault(ctx(),y.id,{expectedVersion:y.version});let list=await a.listAddresses(ctx());assert.equal(list.filter(x=>x.isDefault).length,1);assert.equal(list.find(x=>x.isDefault).id,y.id);await a.deleteAddress(ctx(),y.id,{expectedVersion:list.find(x=>x.id===y.id).version});list=await a.listAddresses(ctx());assert.equal(list[0].id,x.id);assert.equal(list[0].isDefault,false);break;}
        case 'address_ownership':{const x=await a.createAddress(ctx(),address,key('a'));assert.deepEqual(await b.listAddresses(ctx(1)),[]);for(const fn of [()=>b.updateAddress(ctx(1),x.id,{...address,expectedVersion:x.version}),()=>b.deleteAddress(ctx(1),x.id,{expectedVersion:x.version}),()=>b.setDefault(ctx(1),x.id,{expectedVersion:x.version})])await assert.rejects(fn,e=>e.status===404);break;}
        case 'address_limit_race':{for(let i=0;i<9;i++)await a.createAddress(ctx(),address,key('a'+i));settledCounts(await Promise.allSettled([a.createAddress(ctx(),address,key('last-a')),b.createAddress(ctx(),address,key('last-b'))]));assert.equal(Number(await count('member_addresses')),10);break;}
        case 'address_version_race':{const x=await a.createAddress(ctx(),address,key('a'));settledCounts(await Promise.allSettled([a.updateAddress(ctx(),x.id,{...address,detail:'合成A地址',expectedVersion:x.version}),b.updateAddress(ctx(),x.id,{...address,detail:'合成B地址',expectedVersion:x.version})]));break;}
        case 'idempotency_race':{const out=await Promise.all([a.createAddress(ctx(),address,key('same')),b.createAddress(ctx(),address,key('same'))]);assert.equal(out[0].id,out[1].id);assert.equal(Number(await count('member_addresses')),1);break;}
        case 'idempotency_conflict':await a.createAddress(ctx(),address,key('same'));await assert.rejects(a.createAddress(ctx(),{...address,detail:'另一個合成地址'},key('same')),e=>e.status===409);break;
        case 'commit_ack_lost':fault.commitLost=true;await assert.rejects(a.createAddress(ctx(),address,key('lost')),e=>e.code==='COMMIT_UNKNOWN');assert.equal((await b.addressRequest(ctx(),key('lost'))).status,'committed');assert.equal(Number(await count('member_addresses')),1);break;
        case 'address_rollback':fault.query=sql=>sql.startsWith('INSERT INTO member_address_requests');await assert.rejects(a.createAddress(ctx(),address,key('bad')),e=>e.code==='SYNTHETIC_QUERY_FAILURE');assert.equal(Number(await count('member_addresses')),0);assert.equal(Number(await count('member_address_defaults')),0);assert.equal(Number(await count('member_address_requests')),0);break;
        case 'snapshot_bank':await snapshot();break;case 'snapshot_cod':await snapshot('cash_on_delivery');break;case 'checkout_rollback':await snapshot('bank_transfer',true);break;
        case 'email_collations':{
          assert.equal(validation.email('  A@example.test  '),'a@example.test');assert.throws(()=>validation.email('á@example.test'));
          await assert.rejects(pools.b.query("INSERT INTO users(name,email,password,status) VALUES('Synthetic',?,?,'active')",[email(0).toUpperCase(),hash]),e=>e.code==='ER_DUP_ENTRY');
          await assert.rejects(pools.b.query("INSERT INTO users(name,email,password,status) VALUES('Synthetic',?,?,'active')",[email(0)+' ',hash]),e=>e.code==='ER_DUP_ENTRY');
          const [[r]]=await pools.a.query("SELECT CONVERT('e' USING utf8mb4) COLLATE utf8mb4_0900_ai_ci=CONVERT('é' USING utf8mb4) COLLATE utf8mb4_0900_ai_ci AS legacy_equal,CONVERT('e' USING utf8mb4) COLLATE utf8mb4_bin=CONVERT('é' USING utf8mb4) COLLATE utf8mb4_bin AS canonical_equal");
          assert.equal(Number(r.legacy_equal),1);assert.equal(Number(r.canonical_equal),0);assert.equal((await createMemberRepository(pools.a).read.emailOwner(email(0))).id,first);
          const longEmail=runId.replace(/-/g,'')+'x'.repeat(32)+'@'+'d'.repeat(63)+'.'+'e'.repeat(63)+'.'+'f'.repeat(48)+'.example.test';
          assert.equal(longEmail.length,254);assert.throws(()=>validation.email('a'+longEmail));
          const challenge=await a.startEmail(ctx(),change(longEmail));await a.verifyEmail(ctx(),challenge.challengeId,{code:await codeFor(challenge)});assert.equal((await row()).email,longEmail);break;
        }
        case 'email_race':{const c=await Promise.all([a.startEmail(ctx(),change(target('shared'))),b.startEmail(ctx(1),change(target('shared')))]),codes=await Promise.all(c.map((x,i)=>codeFor(x,first+i)));settledCounts(await Promise.allSettled([a.verifyEmail(ctx(),c[0].challengeId,{code:codes[0]}),b.verifyEmail(ctx(1),c[1].challengeId,{code:codes[1]})]));break;}
        case 'email_wrong_code':{const c=await a.startEmail(ctx(),change(target('new'))),code=await codeFor(c);for(let i=0;i<5;i++)await assert.rejects(a.verifyEmail(ctx(),c.challengeId,{code:code==='00000000'?'11111111':'00000000'}));await assert.rejects(a.verifyEmail(ctx(),c.challengeId,{code}),e=>e.status===410);assert.equal(Number((await get('SELECT failed_attempts FROM member_email_change_requests WHERE id=?',[c.challengeId]))[0].failed_attempts),5);break;}
        case 'email_expiry':{const c=await a.startEmail(ctx(),change(target('new'))),code=await codeFor(c);localClock+=600001;await assert.rejects(a.verifyEmail(ctx(),c.challengeId,{code}),e=>e.status===410);break;}
        case 'email_resend':{const c=await a.startEmail(ctx(),change(target('new')));await assert.rejects(a.resendEmail(ctx(),c.challengeId),e=>e.status===429);localClock+=60001;const next=await a.resendEmail(ctx(),c.challengeId);assert.notEqual(next.challengeId,c.challengeId);await assert.rejects(a.verifyEmail(ctx(),c.challengeId,{code:await codeFor(c)}),e=>e.status===410);break;}
        case 'email_account_rate':for(let i=0;i<5;i++)await assert.rejects(a.startEmail(ctx(),{newEmail:target('x'+i),password:'invalid'}),e=>e.status===400);await assert.rejects(a.startEmail(ctx(),change(target('last'))),e=>e.status===429);break;
        case 'email_target_rate':for(let i=0;i<5;i++)await assert.rejects((i%2?b:a).startEmail(ctx(i%2),{newEmail:target('shared'),password:'invalid'}),e=>e.status===400);await assert.rejects(b.startEmail(ctx(1),change(target('shared'))),e=>e.status===429);break;
        case 'email_ip_rate':for(let i=2;i<5;i++)await seedUser(i);for(let i=0;i<20;i++)await assert.rejects(a.startEmail(ctx(Math.floor(i/5)),{newEmail:target('x'+i),password:'invalid'}),e=>e.status===400);await assert.rejects(b.startEmail(ctx(4),change(target('limit'))),e=>e.status===429);break;
        case 'email_security':{
          const old=await row(),c=await a.startEmail(ctx(),change(target('new')));await a.verifyEmail(ctx(),c.challengeId,{code:await codeFor(c)});const user=await row();assert.equal(Number(user.auth_version),1);assert.equal(user.reset_token,null);await assert.rejects(a.listAddresses(ctx()),e=>e.status===401);
          const database={query(sql,args,cb){pools.a.query(sql,args).then(([rows])=>cb(null,rows),e=>cb(e));}};
          const tokenModule=loadSource('../middleware/verifyToken.js',{pool:pools.a});
          const jwt=require('jsonwebtoken'),secret=crypto.randomBytes(32).toString('hex'),token=jwt.sign({id:first,auth_version:0},secret);
          const middleware=tokenModule.createVerifyToken({database,enabled:()=>true,secret:()=>secret});
          const status=await new Promise(resolve=>{const res={status(n){this.n=n;return this;},json(){resolve(this.n);},set(){return this;}};middleware({cookies:{token}},res,()=>resolve(200));});assert.equal(status,401);
          const router=loadSource('../routes/forgotPass.js',{pool:pools.a,extraRequire:{'../middleware/mailer':{sendMail(){throw codeError('REAL_MAIL_FORBIDDEN');}},'../middleware/verifyToken':{securityEnabled:()=>true}}});
          const handler=router.stack.find(x=>x.route?.path==='/reset-password').route.stack[0].handle;
          const resetStatus=await new Promise(resolve=>handler({body:{token:old.reset_token,newPassword:password}},{status(n){this.n=n;return this;},json(){resolve(this.n||200);}}));assert.equal(resetStatus,400);break;
        }
        case 'email_rollback':{const c=await a.startEmail(ctx(),change(target('new'))),code=await codeFor(c),old=await row();fault.query=(sql,args)=>sql.startsWith('INSERT INTO member_mail_jobs')&&args[3]==='email_changed_notice';await assert.rejects(a.verifyEmail(ctx(),c.challengeId,{code}),e=>e.code==='SYNTHETIC_QUERY_FAILURE');assert.deepEqual(await row(),old);assert.equal(Number(await count('member_security_audit')),1);assert.equal(Number(await count('member_mail_jobs')),1);break;}
        case 'mock_mail_failure':mailFailure=true;assert.equal((await a.startEmail(ctx(),change(target('new')))).deliveryStatus,'uncertain');assert.equal((await row()).email,email(0));assert.equal(mails.length,1);break;
        case 'privileges':{
          for(const [pool,sql,args] of [[pools.ro,'UPDATE users SET phone=phone WHERE id=?',[first]],[pools.a,'SELECT COUNT(*) AS n FROM payments',[]],[pools.a,'UPDATE users SET role=role WHERE id=?',[first]]]){
            const c=await pool.getConnection();try{await c.beginTransaction();await assert.rejects(c.query(sql,args),e=>['ER_TABLEACCESS_DENIED_ERROR','ER_COLUMNACCESS_DENIED_ERROR'].includes(e.code));}finally{await c.rollback();c.release();}
          }break;
        }
        case 'lock_timeout':{let ready,release;const locked=new Promise(r=>ready=r),gate=new Promise(r=>release=r);const holding=repoA.transaction(async r=>{await r.lockUser(first);ready();await gate;});await locked;try{await assert.rejects(repoB.transaction(r=>r.lockUser(first)),e=>e.code==='ER_LOCK_WAIT_TIMEOUT');}finally{release();await holding;}break;}
        case 'deadlock':{let count=0,release;const gate=new Promise(r=>release=r),lock=async(r,firstId,lastId)=>{await r.lockUser(firstId);if(++count===2)release();let timer;try{await Promise.race([gate,new Promise((_,reject)=>timer=setTimeout(()=>reject(codeError('TEST_BARRIER_TIMEOUT')),5000))]);}finally{clearTimeout(timer);}await r.lockUser(lastId);};const results=await Promise.allSettled([repoA.transaction(r=>lock(r,first,first+1)),repoB.transaction(r=>lock(r,first+1,first))]);assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.code==='ER_LOCK_DEADLOCK').length,1);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);break;}
        case 'utc_roundtrip':{const time=new Date('2026-10-22T01:02:03.456Z'),id=crypto.randomUUID();await repoA.transaction(async r=>{await r.lockUser(first);await r.insertChallenge({id,user_id:first,previous_email:email(0),new_email_canonical:target('new'),code_hmac:emailCrypto.mac('test'),auth_version:0,expires_at:time,resend_after:time,reauthenticated_at:time,created_at:time});});const c=await repoB.transaction(r=>r.challenge(first,id));assert.equal(new Date(c.expires_at).toISOString(),time.toISOString());break;}
      }
      results.push({name,status:'PASS'});
    }
    return {status:'PASS',runId,tests:SPEC.length,pass:results.length,fail:0,skip:0,todo:0,createdUsers,createdProducts:products,results,collations:verified.collations,automaticRetry:false,automaticCleanup:false,realMailSent:false,lineApiCalled:false};
  }catch(e){return {status:'FAIL',runId,failedStage:stage,errorClass:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:e.status?'HTTP_'+e.status:'ASSERTION_OR_DATABASE_FAILURE',pass:results.length,fail:1,notRun:stage==='preflight'?SPEC.length:SPEC.length-results.length-1,createdUsers,createdProducts:products,completedCases:results.map(r=>r.name),partialArtifactsMayExist:state.writeEnabled,automaticRetry:false,automaticCleanup:false,realMailSent:false,lineApiCalled:false};}
  finally{for(const p of raw)try{await p.end();}catch{}for(const k of ['seedPassword','appPassword','roPassword'])input[k]=null;}
}
function plan(){return {mode:'PLAN_ONLY',host:'127.0.0.1',port:PORT,database:DB,datadir:DATADIR,serverUuid:'requires separately approved NEW instance UUID',shared33307Allowed:false,ddlExecuted:false,globalReadonlyChanged:false,testCases:SPEC.map(([name,expected])=>({name,expected})),tests:SPEC.length,maxSyntheticUsers:SPEC.length*2+3,maxSyntheticProducts:3,retainsOwnArtifacts:true,automaticCleanup:false,realMailSent:false,lineApiCalled:false};}
if(require.main===module){
  if(['--run','--bootstrap-run','--long-email','--long-email-diagnose'].includes(process.argv[2])){let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>text+=s);process.stdin.on('end',async()=>{try{const input=JSON.parse(text);text='';const driver=require('../node_modules/mysql2/promise');const result=process.argv[2]==='--bootstrap-run'?await require('./member-innodb-bootstrap.cjs').bootstrap(input):process.argv[2]==='--long-email-diagnose'?await require('./member-long-email-innodb.cjs').diagnoseLongEmail(input,driver):process.argv[2]==='--long-email'?await require('./member-long-email-innodb.cjs').runLongEmail(input,driver):await run(input,driver);console.log(JSON.stringify(result));if(result.status!=='PASS')process.exitCode=1;}catch{console.log('{"status":"FAIL","errorClass":"INPUT_OR_TARGET_REJECTED","automaticRetry":false}');process.exitCode=1;}});}
  else console.log(JSON.stringify(plan(),null,2));
}
module.exports={SPEC,DATA_TABLES,DB,PORT,DATADIR,assertTarget,guardSQL,guardedPool,loadSource,preflight,run,plan};
