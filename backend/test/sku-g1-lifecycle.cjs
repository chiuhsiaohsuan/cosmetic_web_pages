'use strict';
// G1-only memory credentials and Run-bound evidence. No DPAPI, driver or child process.
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
function need(ok,message){if(!ok)throw Object.assign(Error(message),{code:'G1_LIFECYCLE_BLOCKED'});}
function validateRunPaths(paths,runId) {
  need(paths&&typeof paths==='object','Explicit Run path configuration required');
  const keys=['approved_mysql_basedir','approved_binary_path','approved_root','new_datadir','new_log_dir','new_backup_dir','new_evidence_dir','new_upload_dir','approved_config_path'];
  const normalized={};
  for(const key of keys){
    const value=paths[key];need(typeof value==='string'&&value.length>0&&/^[\x20-\x7e]+$/.test(value),`${key} must be a nonempty ASCII path`);
    need(path.win32.isAbsolute(value)&&path.win32.normalize(value)===value,`${key} must be a canonical absolute Windows path`);
    normalized[key]=value;
  }
  need(path.win32.basename(normalized.approved_root)===runId,'Run root must end in the current Run UUID');
  for(const [key,child]of Object.entries({new_datadir:'data',new_log_dir:'logs',new_backup_dir:'backup',new_evidence_dir:'evidence',new_upload_dir:'uploads',approved_config_path:'my.ini'}))
    need(normalized[key]===path.win32.join(normalized.approved_root,child),`${key} is not bound to the approved Run root`);
  need(normalized.approved_binary_path===path.win32.join(normalized.approved_mysql_basedir,'bin','mysqld.exe'),'Binary path does not match approved MySQL basedir');
  const relativeBase=path.win32.relative(normalized.approved_mysql_basedir,normalized.approved_root),relativeRun=path.win32.relative(normalized.approved_root,normalized.approved_mysql_basedir);
  need(relativeBase.startsWith('..\\')||path.win32.isAbsolute(relativeBase),'MySQL basedir overlaps Run root');
  need(relativeRun.startsWith('..\\')||path.win32.isAbsolute(relativeRun),'Run root overlaps MySQL basedir');
  return normalized;
}
function createMemoryCredentials(short,options={}) {
  need(/^[a-f0-9]{8}$/.test(short),'Invalid Run account suffix');
  need(Object.keys(options).every(k=>k==='randomBytes'),'Credential persistence/fallback is not supported');
  const random=options.randomBytes||crypto.randomBytes,buffers=[],records=[],credentials={};let disposed=false;
  function dispose(){for(const b of buffers)b.fill(0);for(const c of records)c.password='';disposed=true;}
  function assertDisposed(){need(disposed&&buffers.every(b=>b.every(v=>v===0))&&records.every(c=>c.password===''),'Credential cleanup failed');}
  try {
    for(const role of ['root','shutdown','schema','fixture','catalog','observer']){
      const b=random(32);need(Buffer.isBuffer(b),'Credential RNG did not return bytes');buffers.push(b);need(b.length===32,'Credential entropy size mismatch');
      const c={user:role==='root'?'root':`g1_${role}_${short}`,password:b.toString('base64url')};records.push(c);
      need(new Set(records.map(r=>r.password)).size===records.length,'Credential RNG repeated a secret');
      if(role!=='root')credentials[role]=c;
    }
  }catch(e){dispose();assertDisposed();throw e;}
  const root=records[0];
  return {
    get credentials(){need(!disposed,'Credentials already cleared');return credentials;},
    get rootPassword(){need(!disposed,'Credentials already cleared');return root.password;},
    dispose,assertDisposed,
    // Evidence never serializes this object or credentials, even before cleanup.
    toJSON(){return {mode:'MEMORY_ONLY',disposed};}
  };
}
function safeError(e) {
  // Driver errors can contain SQL/passwords. Do not serialize message, stack, sql or cause.
  const code=typeof e?.code==='string'&&/^(?:G1_|ER_|E)[A-Z0-9_]+$/.test(e.code)?e.code:'G1_OPERATOR_STOP';
  return {code,errno:Number.isInteger(e?.errno)?e.errno:null,sqlState:typeof e?.sqlState==='string'&&/^[0-9A-Z]{5}$/.test(e.sqlState)?e.sqlState:null};
}
function isExpectedShutdownDisconnect(error){return ['PROTOCOL_CONNECTION_LOST','ECONNRESET','EPIPE','ER_SERVER_SHUTDOWN'].includes(error?.code);}
function clearConnectionCredentials(connections) {
  for(const c of connections){const config=c?.config||c?.connection?.config;if(config){config.password='';if(Buffer.isBuffer(config.passwordSha1))config.passwordSha1.fill(0);need(config.password===''&&(!Buffer.isBuffer(config.passwordSha1)||config.passwordSha1.every(v=>v===0)),'Driver credential cleanup failed');}}
}
async function finalizeCredentials(vault,shutdown,connections=[]) {
  try {await shutdown();}
  finally {
    // mysql2 may retain its own immutable string copies; clear reachable config references.
    // V8/driver/OS memory cannot be promised cryptographically erased by JavaScript.
    try{clearConnectionCredentials(connections);}finally{vault?.dispose();vault?.assertDisposed();}
  }
}
function installExitCleanup(vault,host=process) {
  const clear=()=>{try{vault.dispose();vault.assertDisposed();}catch{host.exitCode=1;host.stderr?.write('G1_CREDENTIAL_CLEANUP_FAILED\n');}};
  host.once('exit',clear);
  return ()=>host.removeListener('exit',clear);
}
function createRunEvidence(runId,paths) {
  need(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId),'Invalid Run UUID');
  const checked=validateRunPaths(paths,runId),runRoot=path.resolve(checked.approved_root),directory=path.resolve(checked.new_evidence_dir),schema='cosmetic_test_sku_r2_'+runId.replaceAll('-','').slice(0,8);
  function owned(file){const resolved=path.resolve(file);need(resolved===directory||resolved.startsWith(directory+path.sep),'Evidence outside current Run');let p=resolved;while(true){if(fs.existsSync(p))need(!fs.lstatSync(p).isSymbolicLink(),'Evidence symlink/junction forbidden');const parent=path.dirname(p);if(parent===p)break;p=parent;}return resolved;}
  function file(name){need(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name),'Invalid evidence filename');return owned(path.join(directory,name));}
  function validate(value){need(value&&typeof value==='object'&&!Array.isArray(value),'Evidence object required');for(const [k,v]of Object.entries({run_uuid:runId,schema,runRoot}))if(Object.hasOwn(value,k))need(value[k]===v,'Evidence identity mismatch');if(value.target?.schema)need(value.target.schema===schema,'Evidence target schema mismatch');if(value.target?.datadir)need(path.resolve(value.target.datadir)===path.join(runRoot,'data'),'Evidence target datadir mismatch');
    const scan=v=>{if(!v||typeof v!=='object')return;for(const [k,x]of Object.entries(v)){need(!/^(password|passwordSha1|credentials|rootPassword|secret|secrets)$/i.test(k),'Credential field forbidden in evidence');scan(x);}};scan(value);
  }
  return {runRoot,directory,schema,runId,
    write(name,value){validate(value);const output={...value,run_uuid:runId,schema,runRoot};fs.writeFileSync(file(name),JSON.stringify(output,null,2)+'\n',{flag:'wx'});},
    read(name){const value=JSON.parse(fs.readFileSync(file(name),'utf8'));validate(value);need(value.run_uuid===runId&&value.schema===schema&&value.runRoot===runRoot,'Evidence missing current Run identity');return value;},
    readCases(){const value=this.read('g1-cases-result.json');const ids=require('./sku-g1-schema.cjs').ids;need(Array.isArray(value.cases)&&JSON.stringify(value.cases.map(c=>c.id))===JSON.stringify(ids),'Current Run case registry mismatch');return value.cases.map(c=>{need(['PASS','FAIL','BLOCKED','NOT RUN'].includes(c.status),'Invalid case status');return {id:c.id,status:c.status,...(c.code?{code:c.code}:{}),...(c.sqlState?{sqlState:c.sqlState}:{})};});},
    append(name,value){validate(value);fs.appendFileSync(file(name),JSON.stringify({...value,run_uuid:runId,schema,runRoot})+'\n');},
    checksums(){owned(directory);const files={};for(const name of fs.readdirSync(directory).sort()){const p=file(name);need(fs.statSync(p).isFile(),'Unexpected evidence subdirectory');files[name]=crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');}return {run_uuid:runId,schema,runRoot,files};}
  };
}
module.exports={validateRunPaths,createMemoryCredentials,safeError,isExpectedShutdownDisconnect,clearConnectionCredentials,finalizeCredentials,installExitCleanup,createRunEvidence};
