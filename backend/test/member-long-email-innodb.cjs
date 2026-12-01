'use strict';
// Long-email tests require the already verified 254 schema. No DDL is executed.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const it=require('./member-innodb.cjs'),schemaTool=require('../../verification/initialize-member-synthetic.cjs');
const {createMemberRepository}=require('../services/member-repository');
const {createMemberService}=require('../services/member-profile');
const validation=require('../services/member-validation');
const UUID='0226672a-ce18-11f1-8815-bcfce7f2591c';
const root=path.dirname(it.DATADIR);
function safeError(code){return Object.assign(new Error(code),{code});}
function priorAttemptSafe(result){
 return result.status==='FAIL'&&result.alterAttempted===false&&result.alterConfirmed===false&&result.pass===0&&
  ['identity','result_path','management_connection','schema_permissions'].includes(result.failedStage)&&
  ['ER_ACCESS_DENIED_ERROR','ERR_ASSERTION','RUN_RESULT_CONFLICT','RUN_ALREADY_STARTED'].includes(result.errorClass);
}
function expectedColumn(type){return {type,charset:'utf8mb4',collation:'utf8mb4_0900_ai_ci',nullable:'YES',default_value:null,comment:'',extra:''};}
function verifiedAlterOnlyAttempt(prior,diagnosis,journal){
 try{
  assert.equal(prior.runId,'74815cff-d542-4958-85ec-189e14fafb2b');
  assert.equal(prior.status,'FAIL');assert.equal(prior.failedStage,'alter_009');assert.equal(prior.errorClass,'ERR_ASSERTION');
  assert.equal(prior.alterAttempted,true);assert.equal(prior.alterConfirmed,false);
  assert.equal(prior.pass,0);assert.equal(prior.fail,0);assert.equal(prior.notRun,8);assert.deepEqual(prior.results,[]);
  assert.deepEqual(prior.beforeColumn,expectedColumn('varchar(200)'));assert.deepEqual(prior.afterColumn,expectedColumn('varchar(254)'));
  assert.equal(diagnosis.runId,'acbebcbf-992a-4dd5-b1b9-bad0dfdfcac8');
  assert.equal(diagnosis.status,'PASS');assert.equal(diagnosis.mode,'READONLY_DIAGNOSIS');assert.equal(diagnosis.identity.port,33308);
  assert.equal(diagnosis.column.column_type,'varchar(254)');assert.deepEqual(diagnosis.schemaErrors,[]);
  assert.equal(diagnosis.longEmailOrderRequests,0);assert.equal(diagnosis.sqlWrites,0);assert.equal(diagnosis.testsRun,0);
  assert.equal(diagnosis.prior27RunId,'3988efd8-3ccc-4ae8-ae6a-b6fe62b71555');assert.equal(diagnosis.prior27Pass,27);
  assert.deepEqual(diagnosis.assertionCandidates[1].metadataComparisons,{tables:true,columns:true,indexes:true,foreignKeys:true,checks:true,line:true});
  assert.equal(journal[0].runId,prior.runId);
  assert.deepEqual(journal.map(e=>e.stage),['opened','identity_verified','no_prior_effects_verified','alter_will_start']);
  return true;
 }catch{return false;}
}
function assertReceiverEmailDDL(beforeDDL,afterDDL,beforeColumn,afterColumn){
 assert.ok(['varchar(200)','varchar(254)'].includes(beforeColumn.type));
 assert.deepEqual(beforeColumn,expectedColumn(beforeColumn.type));
 assert.deepEqual(afterColumn,expectedColumn('varchar(254)'));
 // MySQL can spell out inherited attributes after MODIFY. Normalize only the
 // verified receiver column's exact charset/collation; preserve all other text,
 // including AUTO_INCREMENT, indexes, constraints, defaults and other columns.
 const normalize=ddl=>ddl.replace(/^(\s*`receiver_email` varchar\((?:200|254)\)) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci(?= )/m,'$1');
 const expected=normalize(beforeDDL).replace('`receiver_email` varchar(200)','`receiver_email` varchar(254)');
 assert.equal(normalize(afterDDL),expected,'orders DDL differs beyond receiver_email widening and equivalent charset/collation spelling');
}
async function diagnoseLongEmail(input,mysql){
 let connection,stage='input';const runId=input.runId||crypto.randomUUID();
 try{
  it.assertTarget(input);assert.equal(input.serverUuid,UUID);
  assert.match(runId,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
  if(!['root','mem_ro_64c9ab31'].includes(input.seedUser))throw safeError('DIAGNOSTIC_ACCOUNT_NOT_ALLOWED');
  if(typeof input.seedPassword!=='string')throw safeError('CREDENTIAL_INPUT_INVALID');
  stage='authentication';
  connection=await mysql.createConnection({host:'127.0.0.1',port:33308,database:it.DB,user:input.seedUser,password:input.seedPassword,connectTimeout:5000,multipleStatements:false,dateStrings:true,timezone:'Z'});
  stage='identity';
  const q=(sql,args)=>{assert.match(sql,/^(SELECT|SHOW)\b/);assert.ok(!sql.includes(';'));return connection.query({sql,timeout:10000},args);};
  const [[identity]]=await q('SELECT VERSION() AS version,CURRENT_USER() AS account,@@port AS port,@@server_uuid AS uuid,@@datadir AS datadir');
  assert.equal(identity.version,'8.4.11');assert.equal(Number(identity.port),33308);assert.equal(identity.uuid,UUID);
  assert.equal(fs.realpathSync(identity.datadir).replace(/[\\/]+$/,''),fs.realpathSync(it.DATADIR));
  stage='schema_read';
  const [[column]]=await q("SELECT data_type AS data_type,column_type AS column_type,character_maximum_length AS maximum_length,character_set_name AS charset,collation_name AS collation,is_nullable AS nullable,column_default AS default_value,extra AS extra FROM information_schema.columns WHERE table_schema=? AND table_name='orders' AND column_name='receiver_email'",[it.DB]);
  const [[row]]=await q('SHOW CREATE TABLE orders');const currentDDL=row['Create Table'];
  const current=await schemaTool.readAccountSchema(q,{countTables:it.DATA_TABLES});
  // This is archived evidence only; no connection to 33309 is opened.
  const archived=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../tmp/mysql8-p3-recovery-work/schema-export-before.json'),'utf8'));
  const expected=structuredClone(archived.schema);delete expected.counts;
  expected.columns.find(c=>c.t==='orders'&&c.n==='receiver_email').type='varchar(254)';
  const actual=structuredClone(current);delete actual.counts;
  const equal=require('node:util').isDeepStrictEqual;
  const metadata={};for(const key of Object.keys(expected))metadata[key]=equal(actual[key],expected[key]);
  const oldDDL=archived.createTables.orders;
  const clause=ddl=>ddl.split('\n').find(l=>/^\s*`receiver_email` /.test(l));
  const expectedClause=clause(oldDDL).replace('varchar(200)','varchar(254)'),actualClause=clause(currentDDL);
  const [[integrity]]=await q('SELECT COUNT(*) AS rows_count,SUM(receiver_email IS NULL) AS null_emails,SUM(CHAR_LENGTH(receiver_email)>254) AS overlong_emails,MAX(CHAR_LENGTH(receiver_email)) AS maximum_email_length FROM orders');
  const counts=current.counts;
  const history=JSON.parse(fs.readFileSync(path.join(root,'member-session-result.json'),'utf8'));
  const [[requests]]=await q("SELECT COUNT(*) AS n FROM order_requests WHERE request_key LIKE 'long-email-%'");
  const result={status:'PASS',mode:'READONLY_DIAGNOSIS',runId,identity:{version:identity.version,account:identity.account,port:33308,uuidMasked:identity.uuid.slice(0,8)+'...'+identity.uuid.slice(-4),datadir:fs.realpathSync(identity.datadir)},column,
   assertionCandidates:[{file:'backend/test/member-long-email-innodb.cjs',check:'assert.equal(afterDDL,beforeDDL.replace(...))',operator:'strictEqual',expectedReceiverClause:expectedClause,actualReceiverClause:actualClause,receiverClauseMatches:expectedClause===actualClause},{check:'assert.deepEqual(after,expected)',metadataComparisons:metadata}],
   counts,orderIntegrity:integrity,longEmailOrderRequests:Number(requests.n),prior27RunId:history.runId,prior27Pass:history.pass,
   evidenceLimitations:['Original failure did not save assertion stack/expected/actual or immediate pre-ALTER full DDL and row digests.','Archived schema predates the 27-case fixtures; its zero-row counts and AUTO_INCREMENT counters are not a pre-ALTER data baseline.'],
   archivedCreateTable:oldDDL,currentCreateTable:currentDDL,schemaErrors:schemaTool.validateAccountSchema(current,{validateCounts:false}),sqlWrites:0,testsRun:0,automaticRetry:false};
  fs.writeFileSync(path.join(root,'long-email-diagnosis-'+runId+'.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});return result;
 }catch(e){return {status:'FAIL',mode:'READONLY_DIAGNOSIS',runId,failedStage:stage,errorClass:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:'DIAGNOSIS_ASSERTION_FAILED',connection:{host:'127.0.0.1',port:33308,protocol:'TCP',database:it.DB,providedUser:['root','mem_ro_64c9ab31'].includes(input.seedUser)?input.seedUser:undefined,connected:!!connection},authenticationRejected:stage==='authentication'&&e.code==='ER_ACCESS_DENIED_ERROR',mysqlErrno:Number.isInteger(e.errno)?e.errno:undefined,sqlState:/^[A-Z0-9]{5}$/.test(e.sqlState||'')?e.sqlState:undefined,sqlWrites:0,testsRun:0,automaticRetry:false};}
 finally{if(connection)connection.destroy();input.seedPassword=null;}
}
const cases=['email_100','email_101','email_200','email_201','email_254','email_255_rejected','address_snapshot_independent','checkout_full_rollback'];
function boundary(n,runId,index){
 const local=(runId.replaceAll('-','')+'-'+index+'-').padEnd(64,'a');let left=n-65;const labels=[];
 while(left>67){labels.push('b'.repeat(63));left-=64;}labels.push('c'.repeat(left-5),'test');
 const email=local+'@'+labels.join('.');assert.equal(email.length,n);return email;
}
async function runLongEmail(input,mysql){
 const raw=[],state={writeEnabled:false},runId=input.runId||crypto.randomUUID(),results=[];
 let stage='result_path',alterAttempted=false,alterConfirmed=false,beforeColumn,afterColumn,beforeDDL,afterDDL,output,journal,claimed=false,managementConnection;
 const archive=path.join(root,'member-session-result.json');let archiveHash;
 const resultBase=()=>({runId,resultFile:output,managementConnection,alterAttempted,alterConfirmed,beforeColumn,afterColumn,automaticRetry:false,automaticCleanup:false,realMailSent:false,lineApiCalled:false});
 const checkpoint=name=>fs.appendFileSync(journal,JSON.stringify({stage:name,atUtc:new Date().toISOString()})+'\n');
 try{
  it.assertTarget(input);assert.equal(input.serverUuid,UUID);assert.equal(input.approved,true);
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(runId))throw safeError('INVALID_RUN_ID');
  output=path.join(root,'long-email-'+runId+'.json');journal=path.join(root,'long-email-'+runId+'.journal');
  if(fs.existsSync(output))throw safeError('RUN_RESULT_CONFLICT');
  if(fs.existsSync(journal))throw safeError('RUN_ALREADY_STARTED');
  // Each explicit invocation has a create-only identity. Old results are never replaced.
  fs.writeFileSync(journal,JSON.stringify({runId,stage:'opened',atUtc:new Date().toISOString()})+'\n',{flag:'wx'});claimed=true;
  archiveHash=crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  const history=JSON.parse(fs.readFileSync(archive,'utf8'));assert.equal(history.runId,'3988efd8-3ccc-4ae8-ae6a-b6fe62b71555');assert.equal(history.pass,27);
  const base={host:'127.0.0.1',port:33308,database:it.DB,connectTimeout:5000,connectionLimit:1,multipleStatements:false,timezone:'Z',dateStrings:true};
  const make=(user,password)=>{const p=mysql.createPool({...base,user,password});raw.push(p);return p;};
  const admin=make(input.seedUser,input.seedPassword),appRaw=make('mem_app_64c9ab31',input.appPassword),roRaw=make('mem_ro_64c9ab31',input.roPassword);
  const aq=async(sql,args)=>{assert.match(sql,/^(SELECT|SHOW)\b/);return admin.query({sql,timeout:10000},args);};
  stage='management_connection';
  const [[server]]=await aq('SELECT VERSION() AS version,CURRENT_USER() AS account,@@server_uuid AS uuid,@@port AS port,@@datadir AS datadir,@@bind_address AS bind_address,@@read_only AS ro,@@super_read_only AS sro,@@sql_mode AS sql_mode');
  managementConnection={connected:true,providedUser:input.seedUser,mysqlAccount:server.account};stage='identity';
  assert.equal(server.version,'8.4.11');assert.equal(server.uuid,UUID);assert.equal(Number(server.port),33308);assert.equal(server.bind_address,'127.0.0.1');
  assert.equal(Number(server.ro),0);assert.equal(Number(server.sro),0);assert.match(server.sql_mode,/STRICT/);
  assert.equal(fs.realpathSync(server.datadir).replace(/[\\/]+$/,''),fs.realpathSync(it.DATADIR));
  checkpoint('identity_verified');
  const columnSql="SELECT column_type AS type,character_set_name AS charset,collation_name AS collation,is_nullable AS nullable,column_default AS default_value,column_comment AS comment,extra AS extra FROM information_schema.columns WHERE table_schema=? AND table_name='orders' AND column_name='receiver_email'";
  [[beforeColumn]]=await aq(columnSql,[it.DB]);
  if(beforeColumn?.type!=='varchar(254)')throw safeError('RECEIVER_EMAIL_SCHEMA_MISMATCH');
  assert.deepEqual(beforeColumn,expectedColumn(beforeColumn.type));
  stage='schema_permissions';
  const before=await schemaTool.readAccountSchema(aq,{countTables:it.DATA_TABLES});assert.deepEqual(schemaTool.validateAccountSchema(before,{validateCounts:false}),[]);
  for(const [user,pool] of [['mem_app_64c9ab31',appRaw],['mem_ro_64c9ab31',roRaw]]){
   const [[who]]=await pool.query('SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS roles');assert.equal(who.account,user+'@127.0.0.1');assert.equal(who.roles,'NONE');
   const diff=schemaTool.privilegeDifferences(await schemaTool.accountPrivileges(aq,{user,host:'127.0.0.1'}),schemaTool.accountPlan());assert.equal(diff.forbidden,false);assert.deepEqual(diff.missing,[]);assert.deepEqual(diff.extra,[]);
  }
  [[{ 'Create Table':beforeDDL }]]=await aq('SHOW CREATE TABLE `orders`');
  stage='prior_effects_check';
  const priorFiles=fs.readdirSync(root).filter(n=>n==='long-email-result.json'||/^long-email-[a-f0-9-]{36}\.json$/i.test(n));
  for(const name of priorFiles){
   const prior=JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
   if(!priorAttemptSafe(prior)){
    const diagnosis=JSON.parse(fs.readFileSync(path.join(root,'long-email-diagnosis-acbebcbf-992a-4dd5-b1b9-bad0dfdfcac8.json'),'utf8'));
    const journalRows=fs.readFileSync(path.join(root,'long-email-'+prior.runId+'.journal'),'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
    if(!verifiedAlterOnlyAttempt(prior,diagnosis,journalRows))throw safeError('PRIOR_MUTATION_OR_RESULT_UNCERTAIN');
    // The reviewed partial run performed only widening. Require its subsequent
    // read-only evidence to still match live DDL and every safe table count.
    assert.equal(beforeDDL,diagnosis.currentCreateTable);assert.deepEqual(before.counts,diagnosis.counts);
   }
  }
  for(const name of fs.readdirSync(root).filter(n=>/^long-email-[a-f0-9-]{36}\.journal$/i.test(n))){
   if(path.join(root,name)===journal)continue;
   if(!fs.existsSync(path.join(root,name.replace(/\.journal$/,'.json'))))throw safeError('PRIOR_RUN_INCOMPLETE');
  }
  const [[active]]=await aq('SELECT COUNT(*) AS n FROM information_schema.innodb_trx WHERE trx_mysql_thread_id<>CONNECTION_ID()');
  if(Number(active.n)!==0)throw safeError('OTHER_TRANSACTION_ACTIVE');
  const [[ddlActive]]=await aq("SELECT COUNT(*) AS n FROM information_schema.processlist WHERE id<>CONNECTION_ID() AND db=? AND command<>'Sleep' AND info REGEXP '^[[:space:]]*(ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|REPLACE)'",[it.DB]);
  if(Number(ddlActive.n)!==0)throw safeError('OTHER_MUTATION_ACTIVE');
  for(const table of ['users','products']){
   const [[unexpected]]=await aq('SELECT COUNT(*) AS n FROM `'+table+'` WHERE name<>?',['Synthetic '+history.runId]);
   if(Number(unexpected.n)!==0)throw safeError('PRIOR_TEST_DATA_OR_UNEXPECTED_ROWS');
  }
  for(const table of ['order_requests','member_address_requests']){
   const [[oldRequests]]=await aq("SELECT COUNT(*) AS n FROM "+table+" WHERE request_key LIKE 'long-email-%'");
   if(Number(oldRequests.n)!==0)throw safeError('PRIOR_LONG_EMAIL_DML_PRESENT');
  }
  checkpoint('no_prior_effects_verified');
  const keys={};for(const table of it.DATA_TABLES)keys[table]=before.indexes.filter(i=>i.t===table&&i.name==='PRIMARY').sort((a,b)=>a.position-b.position).map(i=>i.n);
  async function rows(table){assert.ok(it.DATA_TABLES.includes(table));return (await aq('SELECT * FROM `'+table+'` ORDER BY '+keys[table].map(k=>'`'+k+'`').join(',')))[0];}
  const old={};for(const table of it.DATA_TABLES)old[table]=new Map((await rows(table)).map(row=>[JSON.stringify(keys[table].map(k=>row[k])),crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex')]));
  stage='existing_254_check';
  [[afterColumn]]=await aq(columnSql,[it.DB]);assert.deepEqual(afterColumn,{...beforeColumn,type:'varchar(254)'});
  [[{ 'Create Table':afterDDL }]]=await aq('SHOW CREATE TABLE `orders`');assertReceiverEmailDDL(beforeDDL,afterDDL,beforeColumn,afterColumn);
  const after=await schemaTool.readAccountSchema(aq,{countTables:it.DATA_TABLES});
  const expected=structuredClone(before);expected.columns.find(c=>c.t==='orders'&&c.n==='receiver_email').type='varchar(254)';assert.deepEqual(after,expected);
  alterConfirmed=alterAttempted;checkpoint(alterAttempted?'alter_verified':'existing_254_verified');state.writeEnabled=true;
  const app=it.guardedPool(appRaw,state),seed=it.guardedPool(admin,state,{seed:true}),fault={};
  const servicePool=it.guardedPool(appRaw,state,{fault});
  const orders=it.loadSource('../services/orders.js',{pool:servicePool});
  const member=createMemberService({repository:createMemberRepository(app),mailer:{sendMail(){throw Error('Mail forbidden');}}});
  const address={recipientName:'Synthetic',phone:'0912345678',county:'臺北市',district:'中正區',postalCode:'100',detail:'合成驗收路一號',dataVersion:validation.DATA_VERSION};
  const key=suffix=>'long-email-'+runId+'-'+suffix;
  const passwordHash=await require('bcrypt').hash(crypto.randomBytes(24).toString('base64url'),4);
  let fixtureIndex=0,snapshotCase;
  async function fixture(n){
   const index=fixtureIndex++,email=n<=254?boundary(n,runId,index):runId+'-'+index+'@example.test';
   const [u]=await app.query("INSERT INTO users(name,email,password,phone,role,status,is_deleted) VALUES(?,?,?,?,'member','active',0)",['Synthetic '+runId,email,passwordHash,address.phone]);
   const userId=u.insertId;
   const [p]=await seed.query("INSERT INTO products(name,price,stock,status) VALUES(?,100,10,'active')",['Synthetic '+runId]);
   const productId=p.insertId;await seed.query('INSERT INTO cart_item(user_id,product_id,quantity) VALUES(?,?,2)',[userId,productId]);
   const requestKey=key(index);
   const body={receiver_name:address.recipientName,receiver_phone:address.phone,receiver_email:'  '+(n<=254?email:boundary(255,runId,index)).toUpperCase()+'  ',county:address.county,district:address.district,postalCode:address.postalCode,addressDetail:address.detail,dataVersion:address.dataVersion,payment_method:index%2?'cash_on_delivery':'bank_transfer'};
   return {index,email,userId,productId,requestKey,body};
  }
  const one=async(sql,args)=>(await seed.query(sql,args))[0][0];
  for(const n of [100,101,200,201,254,255]){
   stage=n===255?'email_255_rejected':'email_'+n;const x=await fixture(n);
   if(n===255){
    await assert.rejects(orders.create(x.body,x.userId,false,x.requestKey),e=>e.status===400);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM orders WHERE user_id=?',[x.userId])).n),0);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM order_requests WHERE scope=? AND request_key=?',['member:'+x.userId,x.requestKey])).n),0);
    assert.equal(Number((await one('SELECT stock FROM products WHERE id=?',[x.productId])).stock),10);
   }else{
    const savedAddress=n===254?await member.createAddress({userId:x.userId,authVersion:0,ip:'127.0.0.1'},address,key('address')):null;
    const made=await orders.create(x.body,x.userId,false,x.requestKey);
    const saved=await one('SELECT receiver_email,CHAR_LENGTH(receiver_email) AS len,receiver_county,receiver_district,receiver_postal_code,receiver_address_detail,receiver_address_data_version,payment_method,order_status FROM orders WHERE id=? AND user_id=?',[made.order_id,x.userId]);
    assert.equal(saved.receiver_email,x.email);assert.equal(Number(saved.len),n);assert.equal(saved.receiver_address_detail,address.detail);assert.equal(saved.receiver_county,address.county);assert.equal(saved.receiver_district,address.district);assert.equal(saved.receiver_postal_code,address.postalCode);assert.equal(saved.receiver_address_data_version,address.dataVersion);
    assert.equal(saved.payment_method,x.body.payment_method);assert.equal(saved.order_status,x.body.payment_method==='bank_transfer'?'待付款':'已成立');
    assert.equal((await one('SELECT email FROM users WHERE id=?',[x.userId])).email,x.email);
    const replay=await orders.create({...x.body,receiver_email:x.email},x.userId,false,x.requestKey);assert.equal(replay.order_id,made.order_id);
    await assert.rejects(orders.create({...x.body,receiver_email:'other@example.test'},x.userId,false,x.requestKey),e=>e.status===409);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM orders WHERE user_id=?',[x.userId])).n),1);
    assert.equal(Number((await one('SELECT stock FROM products WHERE id=?',[x.productId])).stock),8);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM cart_item WHERE user_id=?',[x.userId])).n),0);
    if(n===254)snapshotCase={...x,orderId:made.order_id,saved,savedAddress};
   }
   results.push({name:stage,status:'PASS'});
  }
  stage='address_snapshot_independent';
  const ctx={userId:snapshotCase.userId,authVersion:0,ip:'127.0.0.1'};
  const savedAddress=snapshotCase.savedAddress;
  await member.updateAddress(ctx,savedAddress.id,{...address,detail:'合成新地址二號',expectedVersion:savedAddress.version});
  const current=(await member.listAddresses(ctx))[0];await member.deleteAddress(ctx,current.id,{expectedVersion:current.version});
  assert.equal((await one('SELECT receiver_address_detail FROM orders WHERE id=? AND user_id=?',[snapshotCase.orderId,snapshotCase.userId])).receiver_address_detail,address.detail);
  results.push({name:stage,status:'PASS'});
  stage='checkout_full_rollback';
  const x=await fixture(254);fault.query=sql=>sql.startsWith('UPDATE order_requests SET result_json');
  await assert.rejects(orders.create(x.body,x.userId,false,x.requestKey),e=>e.code==='SYNTHETIC_QUERY_FAILURE');fault.query=null;
  for(const table of ['orders','cart_item'])assert.equal(Number((await one('SELECT COUNT(*) AS n FROM '+table+' WHERE user_id=?',[x.userId])).n),table==='orders'?0:1);
  assert.equal(Number((await one('SELECT stock FROM products WHERE id=?',[x.productId])).stock),10);
  assert.equal(Number((await one('SELECT COUNT(*) AS n FROM order_items WHERE product_id=?',[x.productId])).n),0);
  assert.equal(Number((await one('SELECT COUNT(*) AS n FROM order_requests WHERE scope=? AND request_key=?',['member:'+x.userId,x.requestKey])).n),0);
  results.push({name:stage,status:'PASS'});
  stage='preserve_history';
  for(const table of it.DATA_TABLES){const now=new Map((await rows(table)).map(row=>[JSON.stringify(keys[table].map(k=>row[k])),crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex')]));for(const [key,hash] of old[table])assert.equal(now.get(key),hash);}
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),archiveHash);
  const result={status:'PASS',...resultBase(),alterExitCode:alterAttempted?0:null,alterStatus:alterAttempted?'APPLIED':'ALREADY_254_NO_ALTER',tests:cases.length,pass:results.length,fail:0,notRun:0,results,priorRowsPreserved:true,prior27ResultUnchanged:true,createdUsers:fixtureIndex,createdProducts:fixtureIndex,createdOrders:5,beforeCreateTable:beforeDDL,afterCreateTable:afterDDL,officialSchema:'NOT VERIFIED'};
  fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});return result;
 }catch(e){
  const result={status:'FAIL',...resultBase(),failedStage:stage,errorClass:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:'ASSERTION_OR_DATABASE_FAILURE',loginError:e.code==='ER_ACCESS_DENIED_ERROR'?{code:e.code,errno:e.errno,sqlState:e.sqlState,providedUser:input.seedUser}:undefined,alterExitCode:alterConfirmed?0:alterAttempted?1:null,pass:results.length,fail:cases.includes(stage)?1:0,notRun:cases.length-results.length-(cases.includes(stage)?1:0),results,artifactsPreserved:true};
  try{if(claimed)fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});}catch{}return result;
 }finally{for(const p of raw)try{await p.end();}catch{}for(const k of ['seedPassword','appPassword','roPassword'])input[k]=null;}
}
module.exports={runLongEmail,diagnoseLongEmail,boundary,cases,priorAttemptSafe,expectedColumn,assertReceiverEmailDDL,verifiedAlterOnlyAttempt};
