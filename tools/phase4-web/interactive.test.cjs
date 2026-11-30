'use strict';
// Fake driver and in-memory HTTP only. No real MySQL or listener.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const S=require('./server.cjs'),I=require('./interactive.cjs'),P=require('./interactive-pool.cjs'),A=require('./angular.cjs');
const tag='WEB-1123456789abcdef',clone=v=>JSON.parse(JSON.stringify(v));
test('actual CLI resolves interactive imports before safely stopping at the non-TTY password gate',()=>{
 const {spawnSync}=require('node:child_process');
 for(const extra of [[],['--fixtures']]){
  // Pipes force isTTY=false: password() rejects before mysql2.createPool().
  const child=spawnSync(process.execPath,[path.join(__dirname,'server.cjs'),'--start','--run-tag',tag,'--interactive',...extra],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:S.cleanEnvironment(process.env),timeout:5000});
  assert.ifError(child.error);assert.equal(child.status,1);assert.equal(child.stdout,'');
  assert.deepEqual(JSON.parse(child.stderr.trim()),{status:'BLOCKED',code:'LOCAL_TTY_REQUIRED'});
  assert.doesNotMatch(child.stderr,/circular dependency|ERR_INVALID_ARG_TYPE/);
 }
});
const empty=()=>Object.fromEntries(P.tables.map(t=>[t,[]]));
test('booking snapshots include all five new tables and protect composite qualifications and row caps',async()=>{
 const original=Object.fromEntries(P.BOOKING_TABLES.map(name=>[name,[]]));original.service_resource_qualifications=[{resource_id:'1',product_id:'2',is_active:1}];
 const captured=await P.capture({query:async sql=>{const name=/`([a-z_]+)`/.exec(sql)[1];return [clone(original[name])];}},P.BOOKING_TABLES);assert.deepEqual(captured,original);
 const current=clone(original);current.service_schedule_slots=Array.from({length:4},(_,i)=>({id:i+1}));P.verifySnapshot(original,current,P.BOOKING_LIMITS);
 current.service_schedule_slots.push({id:5});assert.throws(()=>P.verifySnapshot(original,current,P.BOOKING_LIMITS),{code:'LOCAL_ROW_LIMIT'});
 current.service_schedule_slots=[];current.service_resource_qualifications[0].is_active=0;assert.throws(()=>P.verifySnapshot(original,current,P.BOOKING_LIMITS),{code:'EXISTING_DATA_PROTECTED'});
});
function driver(fail={}){
 let state=empty(),backup,commits=0,rollbacks=0,destroys=0;state.users=[{id:1,name:'S4-existing',email:'s4@example.invalid',role:'member'}];state.products=[{id:1,name:'S4-existing-sku',stock:3}];
 const c={async query(sql,args=[]){
  if(sql.startsWith('SELECT @@server_uuid'))return [[{uuid:S.TARGET.uuid,port:33386,bindAddress:'127.0.0.1',db:S.TARGET.database,account:'cosmetic_phase4_app@127.0.0.1',fk:1,mode:'STRICT_TRANS_TABLES',version:'8.4.13',...fail.identity}]];
  if(sql==='SELECT CURRENT_ROLE() AS activeRole')return [[{activeRole:'NONE'}]];
  if(sql==='SHOW GRANTS')return [[{g:'GRANT USAGE ON *.* TO `cosmetic_phase4_app`@`127.0.0.1`'},{g:'GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_app`@`127.0.0.1`'}]];
  if(sql.includes('@@GLOBAL.partial_revokes'))return [[{partialRevokes:0}]];
  if(sql.includes("CONSTRAINT_TYPE='CHECK'"))return [Array.from({length:48},(_,i)=>({CONSTRAINT_NAME:'c'+i,ENFORCED:'YES'}))];
  const scan=/^SELECT \* FROM `([a-z_]+)`$/.exec(sql);if(scan)return [clone(state[scan[1]])];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM users'))return [[{n:state.users.filter(r=>r.email===args[0]).length}]];
  if(sql.startsWith('INSERT INTO users')){const signup=sql.includes('birthday');const row={id:state.users.length+1,name:args[0],email:args[signup?4:1],password:args[2],role:signup?'member':'admin',status:'active',is_deleted:0,auth_version:0};state.users.push(row);return [{insertId:row.id}];}
  if(sql==='SELECT * FROM users WHERE email_canonical=?')return [clone(state.users.filter(r=>r.email===args[0]))];
  if(sql==='SELECT status, is_deleted, role, auth_version FROM users WHERE id = ?')return [clone(state.users.filter(r=>String(r.id)===String(args[0])))];
  if(sql.includes('SELECT id, name, email, phone, role'))return [clone(state.users.filter(r=>String(r.id)===String(args[0])))];
  if(sql==='UPDATE users SET name=? WHERE id=?'){state.users.find(r=>r.id===args[1]).name=args[0];return [{affectedRows:1}];}
  if(sql==='INSERT INTO news(title) VALUES(?)'){state.news.push({id:state.news.length+1,title:args[0]});return [{insertId:state.news.length}];}
  if(/^SET /.test(sql))return [[]];
  if(sql==='SELECT 1')return [[{value:1}]];
  assert.fail('Unexpected fake-driver SQL: '+sql);
 },async beginTransaction(){backup=clone(state);},async commit(){commits++;if(fail.commit&&commits>1)throw Object.assign(Error('mock lost ACK'),{code:'MOCK_COMMIT_LOST'});backup=undefined;},async rollback(){rollbacks++;if(fail.rollback)throw Error('mock rollback lost');if(backup)state=backup;backup=undefined;},release(){},destroy(){destroys++;}};
 return {raw:{async getConnection(){return c;}},get state(){return state;},get commits(){return commits;},get rollbacks(){return rollbacks;},get destroys(){return destroys;}};
}
test('snapshot protects every existing row and enforces bounded writes including composite-key tables',()=>{
 const before=empty();before.users=[{id:1,name:'S4'}];before.order_requests=[{scope:'old',request_key:'old',result_json:'original'}];const after=clone(before);after.users.push({id:2,name:tag});P.verifySnapshot(before,after);
 for(const mutate of [s=>s.users[0].name='changed',s=>s.users.shift(),s=>s.order_requests[0].result_json='changed',s=>s.points_lots.push({id:1})]){const changed=clone(after);mutate(changed);assert.throws(()=>P.verifySnapshot(before,changed));}
 after.users.push({id:3},{id:4});assert.throws(()=>P.verifySnapshot(before,after),{code:'LOCAL_ROW_LIMIT'});
});
test('existing S4 update is rolled back before COMMIT and permanently halts the session',async()=>{
 const d=driver(),pool=await P.createInteractivePool(d.raw);assert.equal(pool.isExisting('users',1),true);
 await assert.rejects(pool.query('UPDATE users SET name=? WHERE id=?',['changed',1]),{code:'EXISTING_DATA_PROTECTED'});
 assert.equal(d.state.users[0].name,'S4-existing');assert.equal(pool.halted,true);assert.equal(d.commits,1);await assert.rejects(pool.query('SELECT 1'),{code:'LOCAL_SESSION_HALTED'});
});
test('new admin insert commits with fixed admin role; no password is returned',async()=>{
 const d=driver(),pool=await P.createInteractivePool(d.raw),cfg=I.configureEnvironment(S.config(tag));
 const email=await I.bootstrapAdmin(pool,cfg,'synthetic-admin-password');assert.equal(email,tag.toLowerCase()+'-admin@example.invalid');assert.equal(d.state.users.length,2);assert.notEqual(d.state.users[1].password,'synthetic-admin-password');assert.equal(d.commits,2);assert.equal(pool.halted,false);
 await assert.rejects(I.bootstrapAdmin(pool,cfg,'synthetic-admin-password'),{code:'RUN_TAG_ALREADY_USED'});
});
test('lost commit ACK or rollback ACK halts without retries',async()=>{
 const d=driver({commit:true}),pool=await P.createInteractivePool(d.raw);
 await assert.rejects(pool.query('INSERT INTO news(title) VALUES(?)',['Synthetic']),{code:'LOCAL_TRANSACTION_UNKNOWN',outcome:'unknown'});assert.equal(pool.halted,true);assert.equal(d.commits,2);assert.equal(d.rollbacks,0);assert.equal(d.destroys,1);
 const d2=driver({rollback:true}),p2=await P.createInteractivePool(d2.raw),c=await p2.getConnection();await c.beginTransaction();await assert.rejects(c.rollback(),{code:'LOCAL_TRANSACTION_UNKNOWN'});assert.equal(p2.halted,true);c.release();assert.ok(d2.destroys>0);
});
test('DDL, cross-schema SQL, points writes and unscoped mutations are rejected',async()=>{
 const d=driver(),pool=await P.createInteractivePool(d.raw),c=await pool.getConnection();await c.beginTransaction();
 for(const sql of ['DROP TABLE users','TRUNCATE users','SET foreign_key_checks=0','UPDATE users SET name=?','DELETE FROM users','INSERT INTO mysql.user(x) VALUES(?)','INSERT INTO points_lots(x) VALUES(?)','SELECT * FROM mysql.user',"SELECT * INTO OUTFILE 'x' FROM users"]){await assert.rejects(c.query(sql,[]));}
 await c.rollback();c.release();assert.equal(d.state.users.length,1);
 await assert.rejects(P.createInteractivePool(driver({identity:{uuid:'wrong'}}).raw),{code:'WRONG_TARGET'});
});
test('HTTP protection rejects nested existing SKU and order IDs before handlers',()=>{
 const guard=I.protectExisting({isExisting:(table,id)=>['products','orders'].includes(table)&&String(id)==='1'});
 for(const req of [{method:'PUT',path:'/api/v2/cart/items/1',body:{items:[{skuId:'1'}]}},{method:'POST',path:'/api/v2/orders/1/cancel',body:{}}]){
  let next=false;const res={status(n){assert.equal(n,403);return this;},json(b){assert.equal(b.code,'EXISTING_DATA_PROTECTED');}};guard(req,res,()=>{next=true;});assert.equal(next,false);
 }
});
test('interactive health accepts only local target with external services and points disabled',()=>{
 const health={mode:'PHASE4_LOCAL_INTERACTIVE',readOnly:false,target:S.TARGET,checks:{count:48,enforced:48},externalServices:false,pointsEnabled:false};A.checkHealth(health);assert.throws(()=>A.checkHealth({...health,pointsEnabled:true}));
});
function request(app,url,{method='GET',headers={},body}={}){
 const http=require('node:http'),{Duplex}=require('node:stream'),chunks=[],data=body===undefined?null:Buffer.from(JSON.stringify(body));
 const socket=new Duplex({read(){},write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});socket.remoteAddress='127.0.0.1';
 // Predecoded body: exercise middleware/handlers without simulating Node's TCP parser.
 const req=new http.IncomingMessage(socket);req.method=method;req.url=url;req.body=body;req.headers={host:'127.0.0.1:4200',...headers};req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;
 const res=new http.ServerResponse(req);res.assignSocket(socket);
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('In-memory request timeout: '+url)),5000);res.once('finish',()=>{clearTimeout(timer);const bytes=Buffer.concat(chunks).toString(),text=bytes.slice(bytes.indexOf('\r\n\r\n')+4);let json;try{json=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.getHeaders(),json});socket.destroy();});res.once('error',reject);app.handle(req,res);if(data)req.push(data);req.push(null);});
}
test('actual interactive handlers enforce CSRF, synthetic signup, cookies, role and mailbox with no live listener',async()=>{
 const cfg=I.configureEnvironment(S.config(tag));S.applyEnvironment(cfg.env);
 const d=driver(),pool=await P.createInteractivePool(d.raw),proof={checks:{count:48,enforced:48}};
 const original=fs.readFileSync;let reads=0,app;
 fs.readFileSync=function(file,...args){if(typeof file==='string'&&/^\.env(?:\.|$)/.test(path.basename(file))){reads++;throw Error('ENV_READ');}return original.call(this,file,...args);};
 try{app=S.createApp(pool,cfg,proof);}finally{fs.readFileSync=original;}
 assert.equal(typeof app.handle,'function');assert.equal(reads,0);assert.equal(d.commits,1);
 assert.ok(!Object.keys(require.cache).some(p=>/[\\/]node_modules[\\/](nodemailer|dotenv)[\\/]/.test(p)||p.endsWith(path.join('backend','server.js'))||p.includes(path.sep+'workers'+path.sep)));
 const csrf=await request(app,'/api/csrf-token'),token=csrf.json.token,headers={cookie:'csrf='+token,'x-csrf-token':token};
 const email=tag.toLowerCase()+'-member@example.invalid',password='synthetic-member-password';
 assert.equal((await request(app,'/api/send-verification-code',{method:'POST',body:{email}})).status,403);
 assert.equal((await request(app,'/api/send-verification-code',{method:'POST',headers,body:{email:'real@example.com'}})).status,403);
 assert.equal((await request(app,'/api/send-verification-code',{method:'POST',headers,body:{email}})).status,200);
 const inbox=await request(app,'/api/local-test/mailbox');assert.equal(inbox.json.messages[0].to,email);const code=inbox.json.messages[0].code;
 assert.equal((await request(app,'/api/verify-email',{method:'POST',headers,body:{email,code:'000000'}})).status,400);
 assert.equal((await request(app,'/api/verify-email',{method:'POST',headers,body:{email,code}})).status,200);
 assert.equal((await request(app,'/api/register',{method:'POST',headers,body:{email,password,name:tag,phone:'0900000000',birthday:'1990-01-01',role:'admin'}})).status,200);
 const login=await request(app,'/api/login',{method:'POST',headers,body:{email,password}});assert.equal(login.status,200);assert.equal(login.json.user.role,'member');
 const cookie=[].concat(login.headers['set-cookie']).find(c=>c.startsWith('token=')).split(';')[0],session={...headers,cookie:headers.cookie+'; '+cookie};
 assert.equal((await request(app,'/api/me',{headers:session})).status,200);
 assert.equal((await request(app,'/api/admin/users',{headers:session})).status,403);
 assert.equal((await request(app,'/api/v2/cart/items/1',{method:'PUT',headers:session,body:{quantity:1}})).status,403);
 assert.equal((await request(app,'/api/logout',{method:'POST',headers:session,body:{}})).status,200);
 assert.equal(d.state.users[0].name,'S4-existing');assert.equal(d.state.users.length,2);
});

test('optional fixtures are bounded new inserts with parameterized SQL and isolated exclusive file copies',async()=>{
 const cfg=S.config(tag),writes=[],sqls=[];let id=10,commits=0,rollbacks=0;
 const io={async readFile(file){assert.equal(file,path.join(S.ROOT,'public','2026海報(1).png'));return Buffer.from('synthetic-image-bytes');},async mkdir(){},async writeFile(file,_bytes,options){assert.equal(options.flag,'wx');assert.ok(file.startsWith(cfg.uploads+path.sep)||file.startsWith(cfg.uploads+'.sku-private'+path.sep));writes.push(file);}};
 const c={async beginTransaction(){},async query(sql,args=[]){sqls.push(sql);assert.equal((sql.match(/\?/g)||[]).length,args.length);if(sql.startsWith('SELECT id FROM users'))return [[{id:9}]];if(sql==='SELECT id,code,is_active,show_in_nav FROM business_divisions')return [[{id:1,code:'beauty',is_active:1,show_in_nav:1}]];assert.match(sql,/^INSERT INTO /);return [{insertId:++id}];},async commit(){commits++;},async rollback(){rollbacks++;},release(){}};
 const result=await require('./interactive-fixtures.cjs').seed({getConnection:async()=>c},cfg,tag.toLowerCase()+'-admin@example.invalid',io);
 assert.equal(result.commit,'ACK');assert.equal(commits,1);assert.equal(rollbacks,0);assert.equal(writes.length,3);assert.equal(sqls.filter(s=>s.startsWith('INSERT INTO products(')).length,2);assert.equal(sqls.filter(s=>s.startsWith('INSERT INTO home_banners')).length,1);assert.equal(sqls.filter(s=>s.startsWith('INSERT INTO news')).length,1);
});

test('fixture transaction failures stop without retrying an unknown outcome',async()=>{
 const cfg=S.config(tag),io={async readFile(){return Buffer.from('image');},async mkdir(){},async writeFile(){}};
 for(const fault of ['begin','commit','rollback','protected']){
  let commits=0,rollbacks=0,destroys=0;
  const c={
   async beginTransaction(){if(fault==='begin')throw Error('lost begin ACK');},
   async query(sql){
    if(fault==='rollback')throw Error('insert failed');
    if(sql.startsWith('SELECT id FROM users'))return [[{id:9}]];
    if(sql.startsWith('SELECT id,code'))return [[{id:1,code:'beauty',is_active:1,show_in_nav:1}]];
    return [{insertId:10}];
   },
   async commit(){commits++;if(fault==='protected')throw Object.assign(Error('protected'),{code:'EXISTING_DATA_PROTECTED',outcome:'rolled_back'});throw Error('lost commit ACK');},
   async rollback(){rollbacks++;if(fault==='rollback')throw Error('lost rollback ACK');},
   destroy(){destroys++;},release(){},
  };
  const expected=fault==='protected'?{code:'EXISTING_DATA_PROTECTED',outcome:'rolled_back'}:{code:`LOCAL_FIXTURE_${fault.toUpperCase()}_UNKNOWN`,outcome:'unknown',retryAllowed:false};
  await assert.rejects(require('./interactive-fixtures.cjs').seed({getConnection:async()=>c},cfg,'admin@example.invalid',io),expected);
  assert.equal(commits,Number(fault==='commit'||fault==='protected'));
  assert.equal(rollbacks,Number(fault==='rollback'));
  assert.equal(destroys,Number(fault!=='protected'));
 }
});
