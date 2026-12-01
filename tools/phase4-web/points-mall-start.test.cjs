'use strict';
// No database, filesystem mutation or HTTP listener: fake driver/IO only.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const Start=require('./points-mall-start.cjs'),Seed=require('./points-mall-fixtures.cjs'),S=require('./server.cjs');
const tag='WEB-0123456789abcdef';
test('default startup plan is disconnected and requires separate execution approval',async()=>{
 const p=await Start.main([]);assert.equal(p.mode,'PLAN_ONLY');assert.equal(p.worker,false);assert.equal(p.fixtures.maxOrders,3);
 assert.equal(p.startAllowed,false);assert.equal(p.blockedReason,'POINTS_MALL_RESERVATION_NOT_READY');
 for(const args of [['--start'],['--start','--run-tag',tag],['--start','--run-tag',tag,'--fixtures','--force']])await assert.rejects(Start.main(args),{code:'ARGUMENTS'});
});
test('actual CLI blocks legacy startup before credentials or database connection',()=>{
 const r=require('node:child_process').spawnSync(process.execPath,[path.join(__dirname,'points-mall-start.cjs'),'--start','--run-tag',tag,'--fixtures'],{
  env:S.cleanEnvironment(process.env),encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:5000,
 });
 assert.ifError(r.error);assert.equal(r.status,1);assert.equal(r.stdout,'');
 assert.equal(JSON.parse(r.stderr).code,'POINTS_MALL_RESERVATION_NOT_READY');
});
test('only mall commands and login/logout are allowed; unrelated mutations stay closed',()=>{
 for(const url of ['/api/login','/api/logout','/api/member/points/mall/quote','/api/member/points/mall/redemptions','/api/member/points/mall/orders/1/cancel','/api/admin/points/mall/orders/1/confirm-payment','/api/admin/points/mall/orders/1/ship']){
  let next=false;Start.writeGate({method:'POST',path:url},{status(){assert.fail(url);}},()=>next=true);assert.equal(next,true);
 }
 for(const [method,url]of [['POST','/api/register'],['POST','/api/commerce/payments'],['DELETE','/api/admin/products/1'],['POST','/api/member/points/mall/orders/1/cancel/anything'],['POST','/api/line/webhook']]){
  let status;Start.writeGate({method,path:url},{status(s){status=s;return this;},json(r){assert.equal(r.code,'MALL_ONLY_LOCAL_MODE');}},()=>assert.fail(url));assert.equal(status,403);
 }
});
function fake({commitError=false,rollbackError=false,insertError=false,ledgerError=false}={}){
 const calls=[],counts={},state={commits:0,rollbacks:0,releases:0,files:0};let id=0;
 const c={async query(sql,args=[]){
  calls.push(sql);assert.equal((sql.match(/\?/g)||[]).length,args.length,sql);
  assert.doesNotMatch(sql,/\b(?:DROP|TRUNCATE|DELETE|ALTER|UPDATE)\s/i);
  if(sql.startsWith('SET SESSION'))return [[]];
  if(sql.startsWith('SELECT COUNT(*)'))return [[{n:0}]];
  if(sql.startsWith('SELECT id FROM business_divisions'))return [[{id:1}]];
  if(sql.startsWith('INSERT')){if(insertError)throw Object.assign(Error('mock'),{code:'INJECTED'});const table=/INSERT INTO ([a-z_]+)/.exec(sql)[1];counts[table]=(counts[table]||0)+1;return [{insertId:++id,affectedRows:1}];}
  if(sql.startsWith('SELECT pending_points'))return [[{pending:0,available:ledgerError?999:1000,debt:0}]];
  if(sql.startsWith('SELECT CAST(t.id'))return [[{id:'1',type:'adjust',pendingDelta:0,availableDelta:1000,debtDelta:0}]];
  if(sql.startsWith('SELECT CAST(l.id'))return [[{lotId:'1',sourceType:'admin_grant',lotPoints:1000,allocated:0,maturesAt:'2026-01-01T00:00:00Z',effectiveAt:'2026-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z',voidedAt:null}]];
  if(sql.startsWith('SELECT CAST(al.txn_id'))return [[]];
  assert.fail(sql);
 },async beginTransaction(){},async commit(){state.commits++;if(commitError)throw Error('lost ACK');},async rollback(){state.rollbacks++;if(rollbackError)throw Error('lost rollback ACK');},release(){state.releases++;}};
 const pool={profile:'points-mall-local-v1',getConnection:async()=>c};
 const io={readFile:async()=>Buffer.from('fake image'),mkdir:async()=>{},writeFile:async(_p,_b,options)=>{assert.equal(options.flag,'wx');state.files++;}};
 return {pool,io,state,counts,calls};
}
const cfg=S.config(tag),options={approved:true,adminPassword:'synthetic-admin-pass',memberPassword:'synthetic-member-pass'};
test('fixture is one atomic bounded insert-only set; ledger is reconciled before ACK',async()=>{
 const d=fake(),r=await Seed.seed(d.pool,cfg,options,d.io);
 assert.equal(r.commit,'ACK');assert.equal(r.points,1000);assert.equal(d.state.commits,1);assert.equal(d.state.rollbacks,0);
 assert.equal(d.counts.users,2);for(const table of ['products','points_lots','points_transactions','points_accounts','points_redemption_items'])assert.equal(d.counts[table],1);
 assert.equal(d.counts.orders,undefined);assert.equal(d.counts.payments,undefined);assert.equal(d.counts.shipments,undefined);
 assert.equal(d.state.files,2);assert.equal(d.state.releases,1);assert.equal(JSON.stringify(r).includes('password'),false);
});
test('fixture fails closed before IO without approval or with unsafe passwords/target paths',async()=>{
 const d=fake();for(const [config,opts]of [[cfg,{}],[cfg,{...options,memberPassword:'short'}],[{...cfg,uploads:path.parse(cfg.uploads).root},options]])await assert.rejects(Seed.seed(d.pool,config,opts,d.io));
 assert.equal(d.state.files,0);assert.equal(d.calls.length,0);
});
test('ledger mismatch or DML failure rolls back once; commit/rollback uncertainty never retries or cleans up',async()=>{
 for(const faults of [{insertError:true},{ledgerError:true}]){const d=fake(faults);await assert.rejects(Seed.seed(d.pool,cfg,options,d.io));assert.equal(d.state.commits,0);assert.equal(d.state.rollbacks,1);}
 const d=fake({commitError:true});await assert.rejects(Seed.seed(d.pool,cfg,options,d.io),{code:'MALL_FIXTURE_COMMIT_UNKNOWN',outcome:'unknown'});assert.equal(d.state.commits,1);assert.equal(d.state.rollbacks,0);
 const r=fake({insertError:true,rollbackError:true});await assert.rejects(Seed.seed(r.pool,cfg,options,r.io),{code:'MALL_FIXTURE_ROLLBACK_UNKNOWN',outcome:'unknown'});assert.equal(r.state.rollbacks,1);
});
