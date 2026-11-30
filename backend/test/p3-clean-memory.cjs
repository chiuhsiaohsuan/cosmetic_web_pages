'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const sec=require('../services/line-p3-isolation'),adminTool=require('../tools/line-p3-admin.cjs');
const {memory}=require('./line-p3-memory.cjs'),{metadata}=require('./line-schema-fixture.cjs');
function harness(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'p3-clean-mock-'));const suffix=crypto.randomBytes(8).toString('hex');
 const p={version:2,database:'cosmetic_test_line_acceptance_'+suffix,databaseId:crypto.randomUUID(),server:{host:'127.0.0.1',port:33307,uuid:crypto.randomUUID(),version:'8.4.11',dataDirectory:'C:\\synthetic-mysql\\data'},schemaProfile:'p3-clean-005-v1',ddlDigest:adminTool.ddlDigest(),accounts:{readonly:{user:'p3_ro_'+suffix.slice(0,8),host:'127.0.0.1'},service:{user:'p3_svc_'+suffix.slice(0,8),host:'127.0.0.1'}},paths:Object.fromEntries(['root','state','journal','approval','once','baseline'].map(n=>[n,n==='root'?root:path.join(root,n)])),acl:{executorSids:['S-1-5-21-111-222-333-1001']},approval:{approved:true,reference:'P3-CLEAN-APPROVAL-MOCK',approvedAt:new Date(Date.now()-1000).toISOString()}};
 p.privilegeDigest=sec.hash({readonly:sec.rights('readonly'),service:sec.rights('service')});
 p.creationPolicy={mustNotExist:true,copyRows:false,initialMemberCount:0,seedProducts:false,automaticRollback:false};p.historicalVerification='not_claimed';
 for(const n of ['state','journal','approval','once','baseline'])fs.mkdirSync(p.paths[n]);
 const db=memory(),s={db,tables:new Set(),grants:{readonly:[],service:[]},identity:null,members:new Map(),databaseExists:false,accounts:new Set(),trace:[],aclValid:true,overrides:{},failure:null};
 const meta=metadata();for(const t of sec.TABLES)if(!meta.tables.some(x=>x.table_name===t))meta.tables.push({table_name:t,engine:'InnoDB'});
 const assertAcl=()=>{if(!s.aclValid)throw Error('p3_acl_verification_failed');return {valid:true};};
 function connection(role='admin',database=p.database){return {escape:v=>"'"+v.replace(/'/g,"''")+"'",beginTransaction:()=>db.beginTransaction(),commit:()=>db.commit(),rollback:()=>db.rollback(),end:async()=>{},async query(sql,v=[]){
  s.trace.push(sql.startsWith('CREATE USER ')?'CREATE USER [REDACTED]':sql);
  if(s.failure?.(sql,v))throw Error('synthetic_database_fault');
  if(sql.startsWith('SELECT VERSION() AS version'))return [[{version:p.server.version,uuid:p.server.uuid,port:33307,bind_address:'127.0.0.1',data_directory:p.server.dataDirectory,db:database,event_scheduler:'OFF',...s.overrides}]];
  if(sql.startsWith('SELECT @@general_log'))return [[{general_log:0,slow_query_log:0,read_only:0,super_read_only:0}]];
  if(sql.includes('FROM information_schema.plugins'))return [[{n:0}]];
  if(sql.includes('FROM information_schema.schemata'))return [[{n:s.databaseExists?1:0}]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM mysql.user'))return [[{n:s.accounts.has(v[0])?1:0}]];
  if(sql.startsWith('CREATE DATABASE ')){if(s.databaseExists)throw Error('collision');s.databaseExists=true;return [{}];}
  if(sql.startsWith('CREATE TABLE ')){const t=/\.\`([^`]+)\`/.exec(sql)[1];if(s.tables.has(t))throw Error('collision');s.tables.add(t);return [{}];}
  if(sql.startsWith('CREATE USER ')){s.accounts.add(/CREATE USER '([^']+)'/.exec(sql)[1]);return [{}];}
  if(sql.startsWith('ALTER USER '))return [{}];
  if(sql.startsWith('GRANT ')){const r=sql.includes(p.accounts.readonly.user)?'readonly':'service';s.grants[r].push(sql);return [{}];}
  if(sql==='SELECT CURRENT_USER() AS account,CURRENT_ROLE() AS active_roles')return [[{account:p.accounts[role].user+'@127.0.0.1',active_roles:s.activeRoles||'NONE'}]];
  if(sql==='SHOW GRANTS FOR CURRENT_USER')return [s.grants[role].map(x=>({grant:x.replace(/ TO '([^']+)'@'([^']+)'$/,(_,u,h)=>' TO `'+u+'`@`'+h+'`')}))];
  for(const [key,statement]of Object.entries(sec.ALL_SQL))if(sql===statement)return [key==='tables'?meta.tables.filter(x=>s.tables.has(x.table_name)).sort((a,b)=>a.table_name.localeCompare(b.table_name)):meta[key]||[]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM `')){const t=/FROM `([^`]+)`/.exec(sql)[1],map={users:'users',orders:'orders',shipments:'shipments',line_bindings:'bindings',line_link_requests:'challenges',line_binding_audit:'bindingAudit',notification_outbox:'outboxes',notification_attempts:'attempts',notification_send_reservations:'reservations'};return [[{n:t==='p3_acceptance_members'?s.members.size:db.state[map[t]].length}]];}
  if(sql.startsWith('INSERT INTO p3_acceptance_identity')){if(s.identity)throw Error('duplicate');s.identity={database_id:v[0],plan_digest:v[1],schema_digest:v[2]};return [{}];}
  if(sql.startsWith('SELECT database_id,plan_digest,schema_digest'))return [[s.identity].filter(Boolean)];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM users u LEFT JOIN'))return [[{n:db.state.users.filter(x=>!s.members.has(x.id)).length}]];
  if(sql.startsWith('SELECT u.id,u.name')){const u=db.state.users.find(x=>x.id===v[0]);return [[u&&{...u,fixture_digest:s.members.get(u.id)}].filter(Boolean)];}
  if(sql.startsWith('INSERT INTO p3_acceptance_members')){if(s.members.has(v[0]))throw Error('duplicate');s.members.set(v[0],v[1]);return [{}];}
  if(sql.startsWith('INSERT INTO users')&&sql.includes('VALUES(?,?,?,?')){if(db.state.users.some(x=>x.id===v[0]))throw Error('duplicate');db.state.users.push({id:v[0],name:v[1],email:v[2],password:v[3],role:'user',status:'active',is_deleted:0});return [{}];}
  return db.query(sql,v);
 }};}
 return {root,p,s,db,assertAcl,connection,planDigest:sec.hash(p),realpath:x=>x,dispose:()=>fs.rmSync(root,{recursive:true,force:true})};
}
async function initialized(h){const credentials={readonly:crypto.randomBytes(32).toString('base64url'),service:crypto.randomBytes(32).toString('base64url')};const r=await adminTool.initialize({admin:h.connection('admin',null),connect:async o=>h.connection(o.user===h.p.accounts.readonly.user?'readonly':o.user===h.p.accounts.service.user?'service':'admin',o.database),plan:h.p,planDigest:h.planDigest,confirm:'CREATE-NEW-P3:'+h.planDigest,credentials,checkAcl:h.assertAcl,realpath:h.realpath,baselineFile:path.join(h.p.paths.baseline,'initial-baseline.json')});return {result:r,baseline:sec.read(path.join(h.p.paths.baseline,'initial-baseline.json')),baselineDigest:r.baselineDigest};}
module.exports={harness,initialized};
