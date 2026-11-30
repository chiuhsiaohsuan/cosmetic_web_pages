'use strict';
// OFFLINE MOCK ONLY. Reuses the repository's existing SQL-double fixture.
// None of these results is real MySQL, InnoDB, HTTP, or concurrency evidence.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./core.cjs'),{fixture}=require(path.join(C.ROOT,'backend/test/sku-orders-memory.cjs'));
function mock(){
 const f=fixture(),tag='S4-0123456789abcdef',calls=[];
 f.state.users=f.state.users.filter(x=>[1000,1].includes(Number(x.id)));
 const template=structuredClone(f.state.products[0]);
 f.state.products=[['regular',901,'29.99',3],['member',902,'19.99',2],['probe',903,'29.99',3]].map(([label,id,member,stock])=>({...structuredClone(template),id,price:'29.99',member_price:member,stock,stock_version:'0',product_code:tag+'-'+label,variant_label:label,options_json:{schemaVersion:1,label}}));
 f.state.families[0].fulfillment_profile={kind:'shipping',temperature:'ambient',policyVersion:'simple-phase4-v1'};
 const owned={tag,member:'1000',admin:'1',family:f.state.families[0].id,skus:{regular:'901',member:'902',probe:'903'}};
 const pool={async getConnection(){const c=await f.pool.getConnection();return {...c,
  query:async(sql,args=[])=>{calls.push(sql);
   if(sql==='SET TRANSACTION ISOLATION LEVEL READ COMMITTED')return [[]];
   if(sql==='UPDATE products SET stock=0,stock_version=stock_version+1 WHERE id=? AND family_id=?'){
    const p=f.state.products.find(p=>String(p.id)===args[0]&&p.family_id===args[1]);if(!p)return [{affectedRows:0}];p.stock=0;p.stock_version=String(BigInt(p.stock_version)+1n);return [{affectedRows:1}];
   }
   if(sql==="UPDATE orders SET order_status='已完成' WHERE id=? AND user_id=?"){
    const o=f.state.orders.find(o=>String(o.id)===args[0]&&String(o.user_id)===args[1]);if(!o)return [{affectedRows:0}];o.order_status='已完成';return [{affectedRows:1}];
   }return c.query(sql,args);
  },destroy(){c.release();},
 };}};
 const inspect=async()=>structuredClone({products:f.state.products,orders:f.state.orders,items:f.state.items,movements:f.state.movements,cart:f.state.cart,requests:f.state.requests});
 return {f,owned,calls,db:{tx:fn=>C.transaction(pool,async()=>{},fn),inspect}};
}
test('OFFLINE MOCK: seven sequential service scenarios, budgets and no forbidden SQL',async()=>{
 const m=mock(),results={};const counts=await C.exercise(m.db,m.owned,(id,status)=>{results[id]=status;});
 assert.equal(Object.keys(results).length,7);assert.ok(Object.values(results).every(s=>s==='PASS'));assert.deepEqual(counts,{orders:2,items:2,movements:3,requests:7,cart:1});
 assert.equal(m.f.state.users.length,2);assert.equal(m.f.state.products.length,3);assert.equal(m.f.state.notifications.length,0);
 assert.ok(!m.calls.some(s=>/\b(?:points_|payments\b|shipments\b|notification_outbox\b|member_notifications\b)/i.test(s)));
 assert.ok(!m.calls.some(s=>/^\s*(DROP|ALTER|CREATE|TRUNCATE)\b/i.test(s)));
 assert.equal(require.cache[path.join(C.ROOT,'backend/db.js')],undefined);assert.ok(!Object.keys(require.cache).some(x=>x.includes('phase4-p44c')));
});
function inert(options={}){
 const log=[];const c={async query(){log.push('set-isolation');return [[]];},async beginTransaction(){log.push('begin');if(options.begin)throw options.begin;},async commit(){log.push('commit');if(options.commit)throw options.commit;},async rollback(){log.push('rollback');if(options.rollback)throw options.rollback;},release(){log.push('release');if(options.release)throw options.release;},destroy(){log.push('destroy');}};
 return {log,pool:{async getConnection(){if(options.acquire)throw options.acquire;return c;}}};
}
test('missing COMMIT ACK => UNKNOWN, destroys connection, never rollback/retry',async()=>{
 const m=inert({commit:Error('ack lost')});await assert.rejects(C.transaction(m.pool,async()=>{},async()=>1),{code:'UNKNOWN',phase:'commit'});assert.deepEqual(m.log,['set-isolation','begin','commit','destroy']);
});
test('rollback failure preserves UNKNOWN and original failure code',async()=>{
 const m=inert({rollback:Object.assign(Error('ack lost'),{code:'ECONNRESET'})});await assert.rejects(C.transaction(m.pool,async()=>{},async()=>{throw Object.assign(Error('fault'),{code:'INJECTED_TEST_FAILURE'});}),{code:'UNKNOWN',phase:'rollback',originalCode:'INJECTED_TEST_FAILURE'});assert.deepEqual(m.log,['set-isolation','begin','rollback','destroy']);
});
test('lost connection during work never sends retry or another transaction',async()=>{
 const m=inert();await assert.rejects(C.transaction(m.pool,async()=>{},async()=>{throw Object.assign(Error('lost'),{code:'ECONNRESET'});}),{code:'UNKNOWN',phase:'work'});assert.deepEqual(m.log,['set-isolation','begin','destroy']);
});
test('lost BEGIN ACK and failed acquisition stop with UNKNOWN',async()=>{
 for(const phase of ['acquire','begin']){const m=inert({[phase]:Error('ack lost')});await assert.rejects(C.transaction(m.pool,async()=>{},async()=>assert.fail('must not work')),{code:'UNKNOWN',phase});assert.ok(!m.log.includes('commit')&&!m.log.includes('rollback'));}
});
test('expected-rejection assertions never hide UNKNOWN',async()=>{
 await assert.rejects(C.expectRejected(Promise.reject(Object.assign(Error('unknown'),{code:'UNKNOWN',phase:'commit'})),'SKU_PRICE_OR_POLICY_CHANGED'),{code:'UNKNOWN'});
});
test('fixed target verifier rejects root/wrong schema/UUID/port without running SQL work',async()=>{
 const {identity,TARGET}=require('./run.cjs');
 const identityRow={uuid:TARGET.uuid,port:TARGET.port,bindAddress:TARGET.host,db:TARGET.database,account:TARGET.user+'@127.0.0.1',fk:1,mode:'STRICT_TRANS_TABLES',version:'8.4.13'};
 for(const change of [{account:'root@localhost'},{db:'other'},{uuid:'other'},{port:3306},{fk:0}])await assert.rejects(identity({query:async()=>[[{...identityRow,...change}]]}),{code:'WRONG_TARGET'});
});
test('fixture SQL placeholder arity is consistent; only ten planned seed rows',()=>{
 const ts=require(path.join(C.ROOT,'node_modules/typescript')),fs=require('node:fs');const ast=ts.createSourceFile('run.cjs',fs.readFileSync(path.join(__dirname,'run.cjs'),'utf8'),ts.ScriptTarget.Latest,true);let sites=0;
 function walk(n){if(ts.isCallExpression(n)&&n.expression.getText(ast)==='insert'&&ts.isStringLiteral(n.arguments[0])&&ts.isArrayLiteralExpression(n.arguments[1])){assert.equal((n.arguments[0].text.match(/\?/g)||[]).length,n.arguments[1].elements.length,n.arguments[0].text);sites++;}ts.forEachChild(n,walk);}walk(ast);assert.equal(sites,7);
 assert.equal(Object.values(C.TABLE_LIMITS).reduce((n,x)=>n+x,0),29);
});
test('OFFLINE MOCK fixture allocation is two users, three SKUs and ten total rows',async()=>{
 const {seed}=require('./run.cjs'),rows=[];let next=100,saved=0;const f={tag:'S4-0123456789abcdef'};
 const db={tx:async fn=>fn({query:async(sql,args)=>{rows.push({table:/INSERT INTO (\w+)/.exec(sql)[1],args});return [{insertId:next++}];}})};
 await seed(db,f,()=>{saved++;});assert.equal(rows.length,10);assert.equal(saved,2);assert.equal(f.commit,'ACK');assert.equal(rows.filter(x=>x.table==='users').length,2);assert.equal(rows.filter(x=>x.table==='products').length,3);assert.equal(Object.keys(f.skus).length,3);assert.ok(f.member&&f.admin&&f.member!==f.admin);
 for(const table of ['business_divisions','product_category_groups','product_categories','product_media_assets','product_families'])assert.equal(rows.filter(x=>x.table===table).length,1);
 assert.ok(rows.every(x=>Object.hasOwn(C.TABLE_LIMITS,x.table)));
});
test('preflight privileges accept only the dedicated scoped account and reject global/other-schema/role grants',async()=>{
 const {privileges,TARGET}=require('./run.cjs'),to=' TO `cosmetic_phase4_app`@`127.0.0.1`';
 const scope='`'+TARGET.database.replaceAll('_','\\_')+'`.*',usage='GRANT USAGE ON *.*'+to,allowed='GRANT SELECT, INSERT, UPDATE, DELETE ON '+scope+to;
 const connection=(grants,role='NONE',partial='OFF')=>({query:async sql=>{
  if(sql==='SELECT CURRENT_ROLE() AS activeRole')return [[{activeRole:role}]];
  if(sql==='SHOW GRANTS')return [grants.map(grant=>({grant}))];
  if(sql==='SELECT @@GLOBAL.partial_revokes AS partialRevokes')return [[{partialRevokes:partial==='ON'?1:0}]];
  assert.fail('Unexpected preflight SQL');
 }});
 assert.equal((await privileges(connection([usage,allowed]))).requiredDml,true);
 await privileges(connection([usage,'GRANT ALL PRIVILEGES ON `'+TARGET.database+'`.*'+to],'NONE','ON'));
 const bad=[
  [usage,allowed,'GRANT SUPER ON *.*'+to],
  ['GRANT ALL PRIVILEGES ON *.*'+to,allowed],
  [usage,allowed,'GRANT SYSTEM_VARIABLES_ADMIN ON *.*'+to],
  [usage,allowed,'GRANT SELECT ON `other_schema`.*'+to],
  [usage,'GRANT ALL PRIVILEGES ON `'+TARGET.database+'`.*'+to],
  [usage,allowed+' WITH GRANT OPTION'],
  [usage,allowed,'GRANT `admin_role`@`%`'+to],
  ['GRANT USAGE ON *.* TO `root`@`localhost`',allowed],
  [usage,'GRANT SELECT ON '+scope+to],
  [usage,allowed,'GRANT SELECT ON `'+TARGET.database+'`.users'+to],
 ];
 for(const grants of bad)await assert.rejects(privileges(connection(grants)),{code:'UNEXPECTED_GRANTS'});
 await assert.rejects(privileges(connection([usage,allowed],'`admin_role`@`%`')),{code:'UNEXPECTED_GRANTS'});
});
test('preflight requires exactly 48 CHECK constraints, all ENFORCED=YES',async()=>{
 const {checks,TARGET}=require('./run.cjs');const rows=Array.from({length:48},(_,i)=>({CONSTRAINT_NAME:'chk_'+i,ENFORCED:'YES'}));
 const connection=r=>({query:async(sql,params)=>{assert.ok(sql.includes('information_schema.TABLE_CONSTRAINTS'));assert.deepEqual(params,[TARGET.database]);return [r];}});
 assert.deepEqual(await checks(connection(rows)),{count:48,enforced:48});
 for(const bad of [rows.slice(1),[...rows,rows[0]],rows.map((r,i)=>i===0?{...r,ENFORCED:'NO'}:r)])await assert.rejects(checks(connection(bad)),{code:'CHECKS_NOT_ENFORCED'});
});
test('fixture COMMIT ACK is independent from UNKNOWN commit/release outcomes',async()=>{
 const {seed}=require('./run.cjs');
 for(const mode of ['ack','unknown','release','begin']){
  const f={tag:'S4-0123456789abcdef'},saved=[];let next=100;
  const db={tx:async(fn,onAck)=>{if(mode==='begin')throw C.unknown(Error('begin ack lost'),'begin');await fn({query:async()=>[{insertId:next++}]});if(mode==='unknown')throw C.unknown(Error('ack lost'),'commit');onAck();if(mode==='release')throw C.unknown(Error('release failed'),'release');}};
  const op=seed(db,f,()=>saved.push(f.commit));
  if(mode==='ack'){await op;assert.deepEqual(saved,['UNKNOWN','ACK']);}
  else await assert.rejects(op,{code:'UNKNOWN',phase:mode==='unknown'?'commit':mode});
  assert.equal(f.commit,mode==='unknown'?'UNKNOWN':mode==='begin'?'NOT ATTEMPTED':'ACK');
 }
 const m=inert({release:Error('release failed')});let acknowledged=false;
 await assert.rejects(C.transaction(m.pool,async()=>{},async()=>1,()=>{acknowledged=true;}),{code:'UNKNOWN',phase:'release'});assert.equal(acknowledged,true);
});
test('report write failure is latched: no retry and no next case/transaction',async()=>{
 const {reportSaver}=require('./run.cjs');let writes=0,transactions=0;
 const save=reportSaver('inert.json',{},()=>{writes++;throw Object.assign(Error('full'),{code:'ENOSPC'});});
 await assert.rejects(C.exercise({tx:async()=>{transactions++;}}, {tag:'S4-0123456789abcdef'},save),{code:'REPORT_WRITE_FAILED'});
 assert.throws(save,{code:'REPORT_WRITE_FAILED'});assert.equal(writes,1);assert.equal(transactions,0);assert.equal(save.failed,true);
});
test('report failure before COMMIT stops and acknowledges rollback without committing',async()=>{
 const {reportSaver}=require('./run.cjs'),m=inert();let writes=0;
 const save=reportSaver('inert.json',{},()=>{writes++;throw Object.assign(Error('full'),{code:'ENOSPC'});});
 await assert.rejects(C.transaction(m.pool,async()=>{},async()=>{save();}),{code:'REPORT_WRITE_FAILED'});
 assert.deepEqual(m.log,['set-isolation','begin','rollback','release']);assert.equal(writes,1);
});
test('report failure after fixture COMMIT preserves ACK; never repeats COMMIT or report I/O',async()=>{
 const {seed,reportSaver}=require('./run.cjs'),f={tag:'S4-0123456789abcdef'};let inserts=0,commits=0,writes=0;
 const save=reportSaver('inert.json',{fixture:f},()=>{writes++;if(writes===2)throw Object.assign(Error('full'),{code:'ENOSPC'});});
 const db={tx:async(fn,onAck)=>{await fn({query:async()=>[{insertId:++inserts}]});commits++;onAck();}};
 await assert.rejects(seed(db,f,save),{code:'REPORT_WRITE_FAILED'});assert.equal(f.commit,'ACK');assert.equal(commits,1);assert.equal(inserts,10);assert.equal(writes,2);
 assert.throws(save,{code:'REPORT_WRITE_FAILED'});assert.equal(writes,2);
});
test('UNKNOWN database outcome survives a subsequent report-write failure',async()=>{
 let records=0,transactions=0;
 const record=()=>{records++;if(records===2)throw Object.assign(Error('full'),{code:'REPORT_WRITE_FAILED'});};
 const db={tx:async()=>{transactions++;throw C.unknown(Error('ack lost'),'commit');}};
 await assert.rejects(C.exercise(db,{tag:'S4-0123456789abcdef',skus:{regular:'901'}},record),{code:'UNKNOWN',phase:'commit',reportWriteCode:'REPORT_WRITE_FAILED'});assert.equal(transactions,1);
});
