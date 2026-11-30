'use strict';
// In-memory request/response streams only. No TCP listener, MySQL or browser.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const S=require('./server.cjs'),A=require('./angular.cjs'),{createMailbox}=require('./mailbox.cjs');
const tag='WEB-0123456789abcdef';
function fakeRaw(change={}){
 const queries=[];let ro=false,released=0,destroyed=0;
 const c={async query(sql){queries.push(sql);
  if(sql.startsWith('SELECT @@server_uuid'))return [[{uuid:S.TARGET.uuid,port:33386,bindAddress:'127.0.0.1',db:S.TARGET.database,account:S.TARGET.user+'@127.0.0.1',fk:1,mode:'STRICT_TRANS_TABLES',version:'8.4.13',...change}]];
  // The shared simple identity helper has its own query projection.
  if(sql.startsWith('SELECT VERSION()'))assert.fail('Unexpected identity query');
  if(sql==='SELECT CURRENT_ROLE() AS activeRole')return [[{activeRole:'NONE'}]];
  if(sql==='SHOW GRANTS')return [[{g:'GRANT USAGE ON *.* TO `cosmetic_phase4_app`@`127.0.0.1`'},{g:'GRANT SELECT, INSERT, UPDATE, DELETE ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_app`@`127.0.0.1`'}]];
  if(sql.includes('@@GLOBAL.partial_revokes'))return [[{partialRevokes:0}]];
  if(sql.includes("CONSTRAINT_TYPE='CHECK'"))return [Array.from({length:48},(_,i)=>({CONSTRAINT_NAME:'chk_'+i,ENFORCED:'YES'}))];
  if(sql==='SET SESSION TRANSACTION READ ONLY'){ro=true;return [[]];}
  if(sql==='SELECT @@SESSION.transaction_read_only AS readOnly')return [[{readOnly:ro?1:0}]];
  return [[]];
 },async commit(){queries.push('COMMIT (read-only)');},async rollback(){queries.push('ROLLBACK (read-only)');},release(){released++;},destroy(){destroyed++;}};
 return {raw:{getConnection:async()=>c},queries,get released(){return released;},get destroyed(){return destroyed;}};
}
test('environment discards inherited DB/LINE/SMTP/proxy/production flags and generates local-only keys',()=>{
 const c=S.config(tag,{PATH:'inert-path',DB_HOST:'production.invalid',DB_PASSWORD:'inert-not-a-secret',LINE_OFFICIAL_ENABLED:'true',SMTP_HOST:'external.invalid',COSMETIC_ENV_FILE:'do-not-read.env',SKU_PROD_APPROVAL_FILE:'do-not-read.json',HTTPS_PROXY:'http://external.invalid'});
 assert.equal(c.env.DB_HOST,'127.0.0.1');assert.equal(c.env.DB_PORT,'33386');assert.equal(c.env.DB_USER,'cosmetic_phase4_app');assert.equal(c.env.DB_PASSWORD,undefined);assert.equal(c.env.COSMETIC_ENV_FILE,undefined);assert.equal(c.env.SMTP_HOST,undefined);assert.equal(c.env.HTTPS_PROXY,undefined);assert.equal(c.env.SKU_PROD_APPROVAL_FILE,undefined);assert.equal(c.env.LINE_OFFICIAL_ENABLED,'false');assert.equal(c.env.POINTS_ENABLED,'false');assert.equal(c.env.MAIL_DISABLED,'true');assert.equal(Buffer.from(c.env.SKU_TEST_QUOTE_KEY_B64,'base64').length,32);assert.notEqual(c.env.JWT_SECRET,S.config(tag).env.JWT_SECRET);assert.ok(c.uploads.startsWith(path.join(__dirname,'uploads')));
});
test('preflight validates the same target, grants, 48 CHECKs and read-only session before listening',async()=>{
 const m=fakeRaw(),p=await S.preflight(m.raw);assert.equal(p.readOnly,true);assert.equal(p.checks.enforced,48);assert.equal(m.released,1);
 await assert.rejects(S.preflight(fakeRaw({uuid:'wrong'}).raw),{code:'WRONG_TARGET'});
});
test('every facade connection is target-checked and read-only; DML/DDL/locking SQL is rejected',async()=>{
 const m=fakeRaw(),pool=S.readPool(m.raw),c=await pool.getConnection();
 for(const sql of ['INSERT INTO users(name) VALUES(?)','UPDATE users SET role=?','DELETE FROM users','CREATE TABLE x(id INT)','SET foreign_key_checks=0','SELECT * FROM users FOR UPDATE',"SELECT * INTO OUTFILE 'x' FROM users"]){await assert.rejects(c.query(sql),{code:'READ_ONLY_SQL_ONLY'});assert.ok(!m.queries.includes(sql));}
 await c.query('SELECT 1');c.release();await pool.query('SELECT 2');assert.equal(m.released,2);assert.equal(m.queries.filter(x=>x==='SET SESSION TRANSACTION READ ONLY').length,2);
 const bad=fakeRaw({account:'root@localhost'});await assert.rejects(S.readPool(bad.raw).getConnection(),{code:'WRONG_TARGET'});assert.equal(bad.destroyed,1);
});
function request(app,url,{method='GET',headers={}}={}){
 const http=require('node:http'),{Duplex}=require('node:stream'),chunks=[];
 const socket=new Duplex({read(){},write(chunk,_enc,cb){chunks.push(Buffer.from(chunk));cb();}});socket.remoteAddress='127.0.0.1';
 const req=new http.IncomingMessage(socket);req.method=method;req.url=url;req.headers={host:'127.0.0.1:4200',...headers};req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;
 const res=new http.ServerResponse(req);res.assignSocket(socket);
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('In-memory response timeout'));},3000);res.once('finish',()=>{clearTimeout(timer);const raw=Buffer.concat(chunks).toString('utf8'),body=raw.slice(raw.indexOf('\r\n\r\n')+4);let json;try{json=JSON.parse(body);}catch{}resolve({status:res.statusCode,headers:res.getHeaders(),body,json});socket.destroy();});res.once('error',reject);app.handle(req,res);req.push(null);});
}
test('existing middleware handles anonymous /me/admin/member and CSRF without any listener or DB writes',async()=>{
 const m=fakeRaw(),cfg=S.config(tag),proof=await S.preflight(m.raw),pool=S.readPool(m.raw);
 const original=fs.readFileSync;let envReads=0,app;
 fs.readFileSync=function(file,...args){if(typeof file==='string'&&/^\.env(?:\.|$)/.test(path.basename(file))){envReads++;throw Error('Forbidden env read');}return original.call(this,file,...args);};
 try{app=S.createApp(pool,cfg,proof);}finally{fs.readFileSync=original;}
 assert.equal(envReads,0);assert.equal(require.cache[path.join(S.ROOT,'backend/server.js')],undefined);assert.equal(require.cache[path.join(S.ROOT,'backend/middleware/mailer.js')],undefined);
 const health=await request(app,'/api/health');assert.equal(health.status,200);A.checkHealth(health.json);
 for(const url of ['/api/me','/api/member/profile','/api/admin/orders'])assert.equal((await request(app,url)).status,401);
 const csrf=await request(app,'/api/csrf-token');assert.equal(csrf.status,200);assert.match(csrf.json.token,/^[a-f0-9]{64}$/);assert.ok([].concat(csrf.headers['set-cookie']).some(c=>c.includes('HttpOnly')&&c.includes('SameSite=Lax')&&!c.includes('Secure')));
 for(const url of ['/api/register','/api/login','/api/admin/orders','/api/v2/orders','/api/line/bind'])assert.equal((await request(app,url,{method:'POST'})).status,405);
 for(const url of ['/api/products','/api/news','/api/home-banners'])assert.equal((await request(app,url)).status,200);
 assert.equal((await request(app,'/api/health',{headers:{host:'external.invalid'}})).status,421);assert.equal((await request(app,'/api/health',{headers:{origin:'https://external.invalid'}})).status,403);
 assert.ok(!m.queries.some(q=>/^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE)\b/i.test(q)));
 assert.ok(!Object.keys(require.cache).some(p=>/[\\/]node_modules[\\/](dotenv|nodemailer)[\\/]/.test(p)));
});
test('listen is impossible without validated proof; fixed bind is 127.0.0.1:3000',async()=>{
 let calls=0;const app={listen(port,host,done){calls++;assert.equal(port,3000);assert.equal(host,'127.0.0.1');const server={once(){}};queueMicrotask(done);return server;}};
 assert.throws(()=>S.listenVerified(app,{readOnly:false}),{code:'PREFLIGHT_REQUIRED'});assert.equal(calls,0);
 await S.listenVerified(app,await S.preflight(fakeRaw().raw));assert.equal(calls,1);
});
test('in-memory mailbox accepts only this run synthetic recipients and never imports SMTP',async()=>{
 const box=createMailbox(tag);await box.sendMail({to:tag.toLowerCase()+'-signup@example.invalid',html:'<h1>123456</h1>'});assert.equal(box.read()[0].code,'123456');
 await assert.rejects(box.sendMail({to:'someone@example.com',html:'<h1>123456</h1>'}));assert.equal(box.read().length,1);
});
test('existing registration code verification requires the actual delivered code; registration remains unmounted for writes',async()=>{
 const box=createMailbox(tag),createAuthRouter=require(path.join(S.ROOT,'backend/routes/auth')).createAuthRouter;
 const router=createAuthRouter({database:{query(){assert.fail('No registration/database write in this phase');}},mailer:box,env:{NODE_ENV:'test'},verifyToken:(_req,_res,next)=>next()});
 const invoke=async(route,body)=>{const layer=router.stack.find(x=>x.route?.path===route);const res={statusCode:200,status(n){this.statusCode=n;return this;},json(value){this.body=value;return this;}};await layer.route.stack[0].handle({body},res);return res;};
 const email=tag.toLowerCase()+'-signup@example.invalid';assert.equal((await invoke('/send-verification-code',{email})).body.success,true);
 assert.equal((await invoke('/verify-email',{email,code:'000000'})).statusCode,400);
 assert.equal((await invoke('/verify-email',{email,code:box.read()[0].code})).body.success,true);
});
test('Angular reuses feature-local/proxy with CSP, loopback bind and browser auto-open disabled',()=>{
 const opts=A.options();assert.equal(opts.host,'127.0.0.1');assert.equal(opts.port,4200);assert.equal(opts.open,false);assert.match(opts.headers['Content-Security-Policy'],/frame-src 'none'/);assert.match(opts.headers['Content-Security-Policy'],/connect-src 'self' ws:\/\/127\.0\.0\.1:4200/);
 assert.throws(()=>A.checkHealth({mode:'other'}),{code:'LOCAL_BACKEND_REQUIRED'});
 const rootRequire=require('node:module').createRequire(path.join(S.ROOT,'package.json'));assert.equal(typeof rootRequire('@angular-devkit/architect').Architect,'function');assert.equal(typeof rootRequire('@angular-devkit/architect/node').WorkspaceNodeModulesArchitectHost,'function');
});
test('verified signup explicitly grants member while schema defaults and checkout role rules stay unchanged',()=>{
 const schema=fs.readFileSync(path.join(S.ROOT,'backend/schema/fresh-install-001.sql'),'utf8'),auth=fs.readFileSync(path.join(S.ROOT,'backend/routes/auth.js'),'utf8'),cart=fs.readFileSync(path.join(S.ROOT,'backend/services/sku-cart.js'),'utf8');
 assert.match(schema,/role VARCHAR\(20\) NOT NULL DEFAULT 'user'/);assert.ok(auth.includes("INSERT INTO users(name,birthday,password,phone,email,status,role)VALUES(?,?,?,?,?,?,'member')"));assert.match(auth,/role: user\.role/);assert.match(cart,/u\.role !== 'member'/);
});

test('Angular remains running after successful build and stops once on Ctrl+C',async()=>{
 const signals=new (require('node:events').EventEmitter)();let observer,stops=0,unsubscribed=0,finished=false;
 const run={output:{subscribe(o){observer=o;return {unsubscribe(){unsubscribed++;}};}},async stop(){stops++;}};
 const pending=A.keepServing(run,signals).then(()=>{finished=true;});
 observer.next({success:true});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(finished,false);assert.equal(stops,0);
 observer.next({success:true});assert.equal(stops,0);signals.emit('SIGINT');await pending;
 assert.equal(stops,1);assert.equal(unsubscribed,1);assert.equal(signals.listenerCount('SIGINT'),0);assert.equal(signals.listenerCount('SIGTERM'),0);
});

test('Angular stops on failed build or stream error without retry',async()=>{
 for(const kind of ['build','error']){
  const signals=new (require('node:events').EventEmitter)();let observer,stops=0;
  const pending=A.keepServing({output:{subscribe(o){observer=o;return {unsubscribe(){}};}},async stop(){stops++;}},signals);
  if(kind==='build')observer.next({success:false});else observer.error(Object.assign(Error('mock'),{code:'MOCK_ERROR'}));
  await assert.rejects(pending,{code:kind==='build'?'LOCAL_BUILD_FAILED':'MOCK_ERROR'});assert.equal(stops,1);assert.equal(signals.listenerCount('SIGINT'),0);
 }
});

test('verified signup/login grants member and the existing cart actor accepts that role',async()=>{
 const localRequire=require('node:module').createRequire(path.join(S.ROOT,'backend/package.json'));
 const box=createMailbox(tag),email=tag.toLowerCase()+'-contract@example.invalid',secret='offline-only-not-a-server-key';
 let user,inserts=0;
 const database={query(sql,args,cb){
  if(sql==="INSERT INTO users(name,birthday,password,phone,email,status,role)VALUES(?,?,?,?,?,?,'member')"){
   inserts++;user={id:987654,name:args[0],password:args[2],email:args[4],status:args[5],role:'member',auth_version:0,is_deleted:0};return cb(null,{insertId:user.id});
  }
  assert.equal(sql,'SELECT * FROM users WHERE email_canonical=?');assert.equal(args[0],email);cb(null,user?[user]:[]);
 }};
 const router=localRequire('./routes/auth').createAuthRouter({database,mailer:box,env:{NODE_ENV:'test',MEMBER_SECURITY_ENABLED:'true',JWT_SECRET:secret},verifyToken:(_q,_s,n)=>n()});
 function invoke(route,body){return new Promise((resolve,reject)=>{
  const handler=router.stack.find(x=>x.route?.path===route).route.stack[0].handle;
  const response={statusCode:200,cookies:{},status(n){this.statusCode=n;return this;},cookie(k,v,options){this.cookies[k]={value:v,options};return this;},json(value){this.body=value;resolve(this);return this;}};
  try{Promise.resolve(handler({body},response)).catch(reject);}catch(e){reject(e);}
 });}
 const data={name:tag+'-contract',birthday:'1990-01-01',password:'offline-synthetic-password-only',phone:'0900000000',email,role:'admin'};
 assert.equal((await invoke('/register',data)).statusCode,400);assert.equal(inserts,0);
 assert.equal((await invoke('/send-verification-code',{email})).body.success,true);
 const delivered=box.read()[0].code,wrong=delivered==='100000'?'100001':'100000';
 assert.equal((await invoke('/verify-email',{email,code:wrong})).statusCode,400);
 assert.equal((await invoke('/verify-email',{email,code:delivered})).body.success,true);
 assert.equal((await invoke('/register',data)).body.success,true);assert.equal(inserts,1);
 assert.notEqual(user.password,data.password);assert.equal(await localRequire('bcrypt').compare(data.password,user.password),true);
 assert.equal((await invoke('/login',{email,password:'wrong'})).statusCode,401);
 const login=await invoke('/login',{email,password:data.password});assert.equal(login.statusCode,200);assert.equal(login.body.user.role,'member');
 const claims=localRequire('jsonwebtoken').verify(login.cookies.token.value,secret);assert.equal(claims.role,'member');assert.equal(claims.auth_version,0);assert.equal(login.cookies.token.options.httpOnly,true);
 const actor=await localRequire('./services/sku-cart').actor({async query(sql,args){assert.equal(sql,'SELECT id,role,status,is_deleted FROM users WHERE id=?');assert.equal(args[0],String(user.id));return [[user]];}},user.id);assert.equal(actor.role,'member');
 assert.equal((await invoke('/register',data)).statusCode,400);assert.equal(inserts,1);
});
