'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),M=require('./apply-booking.cjs');
function fake({warnAt=0,failAt=0,lostAt=0,existing=false}={}){const state={ddl:[],events:[],warn:false};return {state,emit:e=>state.events.push(e),c:{async query(input){const sql=typeof input==='string'?input:input.sql;
 if(sql==='SHOW WARNINGS'){const w=state.warn?[{Code:1265}]:[];state.warn=false;return [w];}
 if(sql.startsWith('SELECT VERSION()'))return [[{version:'8.4.13',uuid:'8264d309-dad9-11f1-8f2b-bcfce7f2591c',port:33386,bindAddress:'127.0.0.1',db:'cosmetic_e2e_phase4_20261108',account:'cosmetic_phase4_migrator@127.0.0.1',activeRole:'NONE',mode:'STRICT_TRANS_TABLES',fk:1,partialRevokes:0,logBin:0}]];
 if(sql==='SHOW GRANTS')return [[{g:'GRANT USAGE ON *.* TO `cosmetic_phase4_migrator`@`127.0.0.1`'},{g:'GRANT SELECT, CREATE, REFERENCES, ALTER, CREATE VIEW, SHOW VIEW, TRIGGER ON `cosmetic\\_e2e\\_phase4\\_20261108`.* TO `cosmetic_phase4_migrator`@`127.0.0.1`'}]];
 if(sql.startsWith('SELECT (SELECT COUNT(*)'))return [[{tables_count:54,views_count:1,triggers_count:9,pk:54,fk:82,checks_count:61,enforced:61}]];
 if(sql.startsWith('SELECT TABLE_NAME'))return [existing?[{TABLE_NAME:'service_schedule_rules'}]:[]];
 if(sql.startsWith('SELECT COLUMN_NAME'))return [[]];
 if(/^(CREATE|ALTER)/.test(sql)){const n=state.ddl.length+1;if(n===failAt)throw Object.assign(Error('Synthetic'),{code:'ER_CANT_CREATE_TABLE'});state.ddl.push(sql);if(n===lostAt)throw Object.assign(Error('Synthetic'),{code:'PROTOCOL_CONNECTION_LOST'});state.warn=n===warnAt;return [{warningStatus:state.warn?1:0}];}
 throw Error('Unexpected SQL');
 }}};}
test('only the six pinned 029-031 statements are planned',()=>{const p=M.plan();assert.deepEqual(p.map(f=>f.statements.length),[4,1,1]);assert.equal(p.flatMap(f=>f.statements).filter(s=>s.startsWith('CREATE TABLE')).length,5);});
test('preflight is read-only and rejects preexisting booking objects',async()=>{const f=fake();await M.preflight(f.c);assert.equal(f.state.ddl.length,0);const e=fake({existing:true});await assert.rejects(M.apply(e.c,M.plan(),e.emit),{code:'BOOKING_OBJECT_ALREADY_EXISTS'});assert.equal(e.state.ddl.length,0);});
for(const [option,value,outcome,ack]of [['warnAt',1,'ACK_WITH_WARNING',1],['failAt',2,'SERVER_ERROR',1],['lostAt',2,'UNKNOWN',1]])test(option+' stops immediately without retries or cleanup',async()=>{const f=fake({[option]:value});await assert.rejects(M.apply(f.c,M.plan(),f.emit));const e=f.state.events.at(-1);assert.equal(e.ddlOutcome,outcome);assert.equal(e.acknowledged.length,ack);assert.equal(e.retryAllowed,false);assert.equal(e.cleanup,false);assert.equal(f.state.ddl.length,option==='lostAt'?2:1);});
test('hidden-password gate refuses non-interactive execution before MySQL connection',()=>{const r=require('node:child_process').spawnSync(process.execPath,[require.resolve('./apply-booking.cjs'),'--apply'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',timeout:5000,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}});assert.ifError(r.error);assert.equal(r.status,1);assert.equal(JSON.parse(r.stderr).code,'LOCAL_TTY_REQUIRED');});
