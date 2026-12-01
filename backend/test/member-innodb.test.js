'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const it=require('./member-innodb.cjs');
const config=()=>({host:'127.0.0.1',port:33308,database:it.DB,datadir:it.DATADIR,serverUuid:'11111111-2222-4333-8444-555555555555'});
test('InnoDB plan is connection-free, has 27 implemented cases, and excludes shared instances and cleanup',()=>{
  const p=it.plan();assert.equal(p.tests,27);assert.equal(p.maxSyntheticUsers,57);assert.equal(p.maxSyntheticProducts,3);
  assert.equal(p.shared33307Allowed,false);assert.equal(p.ddlExecuted,false);assert.equal(p.globalReadonlyChanged,false);
  assert.equal(p.automaticCleanup,false);assert.ok(it.DATA_TABLES.every(t=>!/^line_|^notification_/.test(t)));
  const source=fs.readFileSync(path.join(__dirname,'member-innodb.cjs'),'utf8');
  for(const [name] of it.SPEC)assert.ok(source.includes("case '"+name+"':"),name);
});
test('target guard rejects 33307/33306, shared UUID, non-loopback, old DB, and shared datadir before connecting',()=>{
  for(const patch of [{port:33307},{port:33306},{host:'localhost'},{serverUuid:'ec5a8106-cc6d-11f1-9085-bcfce7f2591c'},{database:'cosmetic_test_line_p3_1ab2076ee776d555'},{datadir:path.resolve(__dirname,'../../tmp/mysql8-p3/data')}])
    assert.throws(()=>it.assertTarget({...config(),...patch}),e=>e.code==='DEDICATED_INSTANCE_REQUIRED');
  assert.doesNotThrow(()=>it.assertTarget(config()));
});
test('execution requires explicit approval without any pool or credential lookup',async()=>{
  let connections=0;
  await assert.rejects(it.run(config(),{createPool(){connections++;throw Error('must not connect');}}),e=>e.code==='EXECUTION_NOT_APPROVED');
  assert.equal(connections,0);
});
test('SQL guard excludes globals, DDL, LINE records, cross-db access, and unarmed fixture writes',()=>{
  for(const sql of ['SET GLOBAL read_only=OFF','CREATE DATABASE another','DROP TABLE users','TRUNCATE users','GRANT SELECT ON users TO x',
    'SELECT * FROM notification_outbox','SELECT * FROM line_bindings','DELETE FROM notification_attempts','SELECT * FROM cosmetic_copy_categories_010.users','SELECT * FROM users; SELECT 1'])
    assert.throws(()=>it.guardSQL(sql,{writeEnabled:true}));
  assert.throws(()=>it.guardSQL('INSERT INTO users(id) VALUES(?)'));
  assert.throws(()=>it.guardSQL('UPDATE users SET phone=? WHERE id=?',{seed:true,writeEnabled:true}));
  assert.doesNotThrow(()=>it.guardSQL('INSERT INTO products(id) VALUES(?)',{seed:true,writeEnabled:true}));
  assert.doesNotThrow(()=>it.guardSQL("SET SESSION time_zone='+00:00'"));
  assert.doesNotThrow(()=>it.guardSQL('SELECT table_name FROM information_schema.tables WHERE table_schema=?'));
});
test('actual repository SQL passes the scoped adapter and UTC serialization; no real connection used',async()=>{
  const {createMemberRepository}=require('../services/member-repository'),calls=[];
  const c={async query(q,args){calls.push({sql:q.sql,args});return q.sql.startsWith('INSERT')?[{insertId:1,affectedRows:1}]:[[{id:1000000,auth_version:0}]];},async beginTransaction(){},async commit(){},async rollback(){},release(){}};
  const pool=it.guardedPool({async getConnection(){return c;}},{writeEnabled:true});
  const repo=createMemberRepository(pool),time=new Date('2026-10-22T01:02:03.456Z');
  await repo.transaction(async r=>{await r.lockUser(1000000);await r.updateProfile(1000000,{name:'Synthetic',phone:'0912345678'});await r.consumeChallenge(1000000,crypto.randomUUID(),time);});
  assert.ok(calls.some(c=>/users WHERE id=\? FOR UPDATE/.test(c.sql)));
  assert.ok(calls.some(c=>c.args?.includes('2026-10-22 01:02:03.456')));
});
test('COMMIT response loss happens after exactly one real adapter commit; repository does not replay work',async()=>{
  const {createMemberRepository}=require('../services/member-repository');let commits=0,rollbacks=0,work=0,releases=0;
  const c={async query(){return [[]];},async beginTransaction(){},async commit(){commits++;},async rollback(){rollbacks++;},release(){releases++;}};
  const pool=it.guardedPool({async getConnection(){return c;}},{writeEnabled:true},{fault:{commitLost:true}});
  await assert.rejects(createMemberRepository(pool).transaction(async()=>{work++;return {made:true};}),e=>e.code==='COMMIT_UNKNOWN');
  assert.equal(commits,1);assert.equal(rollbacks,1);assert.equal(work,1);assert.equal(releases,1);
});
test('actual checkout module uses injected pool and isolated flags without loading .env or changing process flags',async()=>{
  const before={security:process.env.MEMBER_SECURITY_ENABLED,snapshot:process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED};
  const orders=it.loadSource('../services/orders.js',{pool:{async getConnection(){throw Object.assign(Error('mock entry'),{code:'MOCK_TRANSACTION_ENTRY'});}}});
  await assert.rejects(orders.create({receiver_name:'合成會員',receiver_phone:'0912345678',receiver_email:'synthetic@example.test',county:'臺北市',district:'中正區',postalCode:'100',addressDetail:'合成地址一號',dataVersion:require('../services/member-validation').DATA_VERSION},1000000,false,'synthetic-request-key'),e=>e.code==='MOCK_TRANSACTION_ENTRY');
  assert.deepEqual({security:process.env.MEMBER_SECURITY_ENABLED,snapshot:process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED},before);
});
test('read-only schema helper counts only requested commerce/member tables, never LINE record tables',async()=>{
  const schema=require('../../verification/initialize-member-synthetic.cjs'),queries=[];
  const q=async(sql)=>{queries.push(sql);if(sql.startsWith('SELECT table_name AS name'))return [schema.tables.map(name=>({name,engine:'InnoDB'}))];if(sql.startsWith('SELECT COUNT'))return [[{n:0}]];return [[]];};
  const result=await schema.readAccountSchema(q,{countTables:it.DATA_TABLES});
  assert.equal(Object.keys(result.counts).length,15);
  assert.equal(queries.filter(s=>s.startsWith('SELECT COUNT')).length,15);
  assert.ok(!queries.some(s=>/FROM cosmetic_test_member_\w+\.(?:line_|notification_)/.test(s)));
});
test('failed live identity preflight never arms writes, never emits credentials, and closes all mock pools',async()=>{
  let ended=0,mutations=0;
  const driver={createPool(){return {async getConnection(){return {async query(q){if(!/^SELECT|^SET SESSION/.test(q.sql))mutations++;return [[{version:'wrong'}]];},release(){}};},async end(){ended++;}};}};
  const secret=crypto.randomBytes(24).toString('base64url');
  const result=await it.run({...config(),approved:true,seedUser:'synthetic-admin',seedPassword:secret,appPassword:secret,roPassword:secret},driver);
  assert.equal(result.status,'FAIL');assert.equal(result.failedStage,'preflight');assert.equal(result.partialArtifactsMayExist,false);
  assert.equal(mutations,0);assert.equal(ended,4);assert.equal(JSON.stringify(result).includes(secret),false);
});
test('test launcher defaults to plan, uses UTF8 anonymous stdin, and never puts credentials in argv/env/files',()=>{
  const ps=fs.readFileSync(path.join(__dirname,'../../verification/test-member-innodb.ps1'),'utf8');
  assert.match(ps,/if \(-not \$Run\) \{ return \}/);assert.match(ps,/BaseStream\.Write/);assert.match(ps,/-AsSecureString/);
  assert.doesNotMatch(ps,/\$env:|SetEnvironmentVariable|WriteAllText|Set-Content|Start-Transcript/);
  assert.doesNotMatch(ps.match(/\$start.Arguments=[^\r\n]+/)[0],/password|payload|ServerUuid/);
});
test('actual PowerShell test launcher without -Run only prints plan and prompts for no credentials', {skip:process.platform!=='win32'},()=>{
  const {spawnSync}=require('node:child_process');
  const child=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.resolve(__dirname,'../../verification/test-member-innodb.ps1')],{encoding:'utf8',input:'',timeout:15000,windowsHide:true});
  assert.equal(child.status,0,child.stderr);
  const p=JSON.parse(child.stdout.replace(/^\uFEFF/,'').trim());assert.equal(p.mode,'PLAN_ONLY');assert.equal(p.tests,27);assert.equal(p.port,33308);
});
