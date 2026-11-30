'use strict';
// Default invocation prints a plan. Only --run-real connects, after local password input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const C=require('./core.cjs');
const TARGET=Object.freeze({host:'127.0.0.1',port:33386,database:'cosmetic_e2e_phase4_20261108',user:'cosmetic_phase4_app',uuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c'});
async function identity(c){
 const [[r]]=await c.query('SELECT @@server_uuid AS uuid,@@port AS port,@@bind_address AS bindAddress,DATABASE() AS db,CURRENT_USER() AS account,@@SESSION.foreign_key_checks AS fk,@@SESSION.sql_mode AS mode,VERSION() AS version');
 if(r.uuid!==TARGET.uuid||Number(r.port)!==TARGET.port||r.bindAddress!==TARGET.host||r.db!==TARGET.database||r.account!==TARGET.user+'@127.0.0.1'||Number(r.fk)!==1||!r.mode.split(',').includes('STRICT_TRANS_TABLES')||r.version!=='8.4.13')throw Object.assign(Error('Wrong target or verification settings'),{code:'WRONG_TARGET'});
 return r;
}
async function privileges(c){
 const reject=()=>{throw Object.assign(Error('Unexpected test account privileges'),{code:'UNEXPECTED_GRANTS'});};
 const [[role]]=await c.query('SELECT CURRENT_ROLE() AS activeRole');if(role.activeRole!=='NONE')reject();
 const [rows]=await c.query('SHOW GRANTS');
 const [[partial]]=await c.query('SELECT @@GLOBAL.partial_revokes AS partialRevokes');
 if(![0,1,'0','1'].includes(partial?.partialRevokes))reject();
 const literalNames=Number(partial.partialRevokes)===1;
 const granted=new Set();let scoped=false;
 for(const row of rows){
  const m=/^GRANT (.+) ON (.+) TO `cosmetic_phase4_app`@`127\.0\.0\.1`$/.exec(String(Object.values(row)[0]));if(!m)reject();
  if(m[2]==='*.*'){if(m[1]!=='USAGE')reject();continue;}
  if(m[2].replace(/\\_/g,'_')!=='`'+TARGET.database+'`.*'||!literalNames&&/(?<!\\)_/.test(m[2]))reject();
  const rights=m[1].split(',').map(x=>x.trim());
  if(rights.length===1&&rights[0]==='ALL PRIVILEGES')for(const right of ['SELECT','INSERT','UPDATE','DELETE'])granted.add(right);
  else for(const right of rights){if(!['SELECT','INSERT','UPDATE','DELETE'].includes(right))reject();granted.add(right);}
  scoped=true;
 }
 if(!scoped||!['SELECT','INSERT','UPDATE','DELETE'].every(x=>granted.has(x)))reject();
 return {account:TARGET.user+'@127.0.0.1',schema:TARGET.database,global:'USAGE only',activeRole:'NONE',requiredDml:true};
}
async function checks(c){
 const [rows]=await c.query("SELECT CONSTRAINT_NAME,ENFORCED FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=? AND CONSTRAINT_TYPE='CHECK'",[TARGET.database]);
 if(rows.length!==48||!rows.every(r=>r.ENFORCED==='YES'))throw Object.assign(Error('Expected 48 enforced CHECK constraints'),{code:'CHECKS_NOT_ENFORCED'});
 return {count:48,enforced:48};
}
function reportSaver(file,report,write=fs.writeFileSync){
 let failure;
 const save=()=>{if(failure)throw failure;try{write(file,JSON.stringify(report,null,2)+'\n');}catch(e){failure=Object.assign(Error('Report write failed; stop without retry'),{code:'REPORT_WRITE_FAILED',causeCode:e.code||e.name});save.failed=true;throw failure;}};
 save.failed=false;return save;
}
async function hiddenPassword(){
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Object.assign(Error('Interactive terminal required'),{code:'TTY_REQUIRED'});
 const {Writable}=require('node:stream'),readline=require('node:readline');
 const sink=new Writable({write(_data,_encoding,done){done();}});
 process.stdout.write('Dedicated local test account password (hidden): ');
 const rl=readline.createInterface({input:process.stdin,output:sink,terminal:true,historySize:0});
 return new Promise((resolve,reject)=>{let answered=false;const fail=()=>reject(Object.assign(Error('Password input cancelled'),{code:'INPUT_CANCELLED'}));
  rl.once('line',s=>{answered=true;rl.close();process.stdout.write('\n');s.length?resolve(s):fail();});
  rl.once('SIGINT',()=>{rl.close();process.stdout.write('\n');fail();});rl.once('close',()=>{if(!answered)fail();});
 });
}
async function seed(db,f,save){
 f.commit='NOT ATTEMPTED';
 try{await db.tx(async c=>{
  const insert=async(sql,args)=>{const [r]=await c.query(sql,args);return String(r.insertId);};
  for(const role of ['member','admin'])f[role]=await insert("INSERT INTO users(name,email,password,role,status,is_deleted,auth_version) VALUES(?,?,?,?,'active',0,0)",[f.tag+'-'+role,(f.tag+'-'+role+'@example.invalid').toLowerCase(),'!disabled-synthetic-no-login',role]);
  f.division=await insert("INSERT INTO business_divisions(code,name,is_active,show_in_nav,updated_by,created_at,updated_at) VALUES('beauty',?,1,1,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",[f.tag,f.admin]);
  f.group=await insert('INSERT INTO product_category_groups(division_id,name,slug) VALUES(?,?,?)',[f.division,f.tag,f.tag.toLowerCase()]);
  f.category=await insert('INSERT INTO product_categories(division_id,group_id,name,slug) VALUES(?,?,?,?)',[f.division,f.group,f.tag,f.tag.toLowerCase()]);
  f.asset=await insert("INSERT INTO product_media_assets(stored_path,mime,byte_size,sha256,status,created_by,upload_request_key,created_at,attached_at) VALUES(?,'image/png',1,?,'attached',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",['simple/'+f.tag+'/metadata-only.png',crypto.createHash('sha256').update(f.tag).digest('hex'),f.admin,f.tag+'-asset']);
  f.family=await insert("INSERT INTO product_families(division_id,category_id,name,description,slug,main_asset_id,product_kind,fulfillment_profile,status,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'fixed_physical',?,'active',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",[f.division,f.category,f.tag,'Synthetic only',f.tag.toLowerCase(),f.asset,JSON.stringify({kind:'shipping',temperature:'ambient',policyVersion:'simple-phase4-v1'}),f.admin,f.admin]);
  f.skus={};
  for(const [label,member,stock] of [['regular','29.99',3],['member','19.99',2],['probe','29.99',3]]){
   const spec=C.V.spec({schemaVersion:1,label});
   f.skus[label]=await insert("INSERT INTO products(name,price,member_price,stock,category,category_id,product_code,variant_group,variant_label,family_id,options_json,spec_key,sku_version,stock_version,sku_updated_at,status,catalog_visibility,fulfillment_type) VALUES(?,'29.99',?,?,?,?,?,?,?,?,?,?,1,0,UTC_TIMESTAMP(3),'active','public','physical')",[f.tag+'-'+label,member,stock,f.tag,f.category,f.tag+'-'+label,f.tag,label,f.family,JSON.stringify(spec.options),spec.key]);
  }
  f.commit='UNKNOWN';save(); // IDs saved before COMMIT; no ACK is claimed yet.
 },()=>{f.commit='ACK';});}catch(e){if(f.commit!=='ACK')f.commit=e.code==='UNKNOWN'?(e.phase==='commit'?'UNKNOWN':'NOT ATTEMPTED'):'NOT COMMITTED';throw e;}
 f.commit='ACK';save(); // This save is outside the transaction; failure never retries COMMIT.
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan'){
  console.log(JSON.stringify({kind:'PLAN_ONLY',target:TARGET,cases:C.CASES,tableLimits:C.TABLE_LIMITS,normalCommittedOrders:2,allowedSuccessfulOrders:3},null,2));return;
 }
 if(args.length!==3||args[0]!=='--run-real'||args[1]!=='--run-tag'||!/^S4-[a-f0-9]{16}$/.test(args[2]))throw Object.assign(Error('Use --plan or --run-real --run-tag S4-<16 lowercase hex>'),{code:'ARGUMENTS'});
 if(process.env.NODE_OPTIONS||process.execArgv.length)throw Object.assign(Error('Use plain node without preload/env flags'),{code:'PRELOAD_FORBIDDEN'});
 C.environment();assert.equal(require.cache[path.join(C.ROOT,'backend/db.js')],undefined);
 const tag=args[2],file=path.join(__dirname,tag+'.json');
 if(fs.existsSync(file))throw Object.assign(Error('Fresh Run Tag required; never overwrite/retry'),{code:'RUN_TAG_USED'});
 const report={kind:'REAL_MYSQL',status:'NOT TESTED',target:TARGET,fixture:{tag,commit:'NOT ATTEMPTED'},cases:C.CASES.map(id=>({id,status:'NOT TESTED'}))};
 const save=reportSaver(file,report);
 const saveFinal=()=>{if(save.failed)return;try{save();}catch(e){report.reportWriteError={code:e.code,causeCode:e.causeCode};}};
 let pool,db;
 try{
  const password=await hiddenPassword();const mysql=require(path.join(C.ROOT,'backend/node_modules/mysql2/promise'));
  pool=mysql.createPool({host:TARGET.host,port:TARGET.port,user:TARGET.user,database:TARGET.database,password,connectionLimit:1,waitForConnections:true,queueLimit:1,multipleStatements:false,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,dateStrings:true,timezone:'Z',charset:'utf8mb4',connectTimeout:5000});
  db={tx:(fn,onAck)=>C.transaction(pool,identity,fn,onAck),query:async(sql,params=[])=>{let c;try{c=await pool.getConnection();await identity(c);return await c.query(sql,params);}catch(e){if(e.code==='WRONG_TARGET')throw e;throw C.unknown(e,'read');}finally{c?.release();}}};
  db.inspect=f=>C.inspect(db,f);
  // Read-only checks before any fixture DML.
  const c=await pool.getConnection();try{report.identity=await identity(c);report.privileges=await privileges(c);report.checks=await checks(c);await C.Orders.schema(c);
   const [tables]=await c.query("SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('users','business_divisions','product_category_groups','product_categories','product_media_assets','product_families','products','cart_item','orders','order_items','order_requests','sku_inventory_movements')");
   assert.equal(tables.length,12);assert.ok(tables.every(x=>x.ENGINE==='InnoDB'));
   for(const [sql,p] of [
    ['SELECT COUNT(*) AS n FROM business_divisions WHERE code=?',['beauty']],
    ['SELECT COUNT(*) AS n FROM users WHERE email LIKE ?',[tag.toLowerCase()+'-%@example.invalid']],
    ['SELECT COUNT(*) AS n FROM products WHERE product_code LIKE ?',[tag+'-%']],
    ['SELECT COUNT(*) AS n FROM product_category_groups WHERE slug=?',[tag.toLowerCase()]],
    ['SELECT COUNT(*) AS n FROM product_categories WHERE slug=?',[tag.toLowerCase()]],
    ['SELECT COUNT(*) AS n FROM product_families WHERE slug=?',[tag.toLowerCase()]],
    ['SELECT COUNT(*) AS n FROM product_media_assets WHERE stored_path LIKE ?',['simple/'+tag+'/%']],
    ['SELECT COUNT(*) AS n FROM order_requests WHERE request_key LIKE ?',[tag.toLowerCase()+'-%']],
   ]){const [[r]]=await c.query(sql,p);assert.equal(Number(r.n),0,'Fixture collision; stop without changing existing rows');}
  }finally{c.release();}
  report.status='UNKNOWN';save();await seed(db,report.fixture,save);
  const record=(id,status,error)=>{Object.assign(report.cases.find(x=>x.id===id),{status,...(error?{error}:{})});save();};
  report.counts=await C.exercise(db,report.fixture,record);report.status='PASS';save();
 }catch(e){report.status=e.code==='UNKNOWN'?'UNKNOWN':'FAIL';report.error={code:e.code||e.name,phase:e.phase,causeCode:e.causeCode,originalCode:e.originalCode,reportWriteCode:e.reportWriteCode};saveFinal();console.error(JSON.stringify({kind:'REAL_MYSQL',status:report.status,error:report.error,reportWriteError:report.reportWriteError,reportWritten:!save.failed,fixture:report.fixture,report:file}));process.exitCode=1;}
 finally{if(pool)try{await pool.end();}catch(e){report.closeError=e.code||e.name;if(report.status!=='UNKNOWN'){report.status='UNKNOWN';report.error={code:'UNKNOWN',phase:'pool-close'};}saveFinal();console.error(JSON.stringify({status:'UNKNOWN',reportWritten:!save.failed,fixture:report.fixture,report:file}));process.exitCode=1;}}
 if(report.status==='PASS')console.log(JSON.stringify({kind:report.kind,status:report.status,report:file}));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:e.code==='UNKNOWN'?'UNKNOWN':'FAIL',code:e.code||e.name}));process.exitCode=1;});
module.exports={TARGET,identity,privileges,checks,reportSaver,seed,main};
