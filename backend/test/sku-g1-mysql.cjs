'use strict';
// G1-specific connection boundary. Importing this file never imports mysql2/db/.env.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Pack=require('./sku-g1-schema.cjs');
const Lifecycle=require('./sku-g1-lifecycle.cjs');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const approvedMysqlPackage={sha256:'2d28f3b9b95f58e6de607735180236c56a3aa33a66304c390fef63ec69b27702',fileCount:296,totalBytes:1262625088,binarySha256:'b83561f885785133b79cfe53f225dffbdbdec160ea54b5245cfb30cc7a440fa7',errmsgSha256:'f115353d47fa8301b2dc46de5a6a570f32658e40a1f43c50176058d1d074bfea',charsetIndexSha256:'610942fc8428f982b4212b516d4127e7904261d43c9fd5f7c8ea0f2693f0f2e8'};
function need(ok,message){if(!ok)throw Object.assign(Error(message),{code:'G1_EXECUTION_BLOCKED'});}
// Windows PowerShell 5.1 and PowerShell 7: encode the actual stdout bytes ourselves.
// EncodedCommand is UTF-16LE in both hosts; JSON stdout is strictly UTF-8 without BOM.
function powerShellJsonCommand(body) {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'Stop'
try {
  $g1Utf8 = New-Object System.Text.UTF8Encoding($false, $true)
  [Console]::OutputEncoding = $g1Utf8
  $OutputEncoding = $g1Utf8
  $g1Result = & {
${body}
  }
  if ($null -eq $g1Result -or $g1Result -is [array]) { throw 'Expected one JSON object' }
  $g1Json = ConvertTo-Json -InputObject $g1Result -Compress -Depth 8
  $g1Bytes = $g1Utf8.GetBytes($g1Json)
  $g1Stdout = [Console]::OpenStandardOutput()
  $g1Stdout.Write($g1Bytes, 0, $g1Bytes.Length)
  $g1Stdout.Flush()
  exit 0
} catch {
  [Console]::Error.WriteLine('G1_POWERSHELL_JSON_FAILED')
  exit 1
}`;
}
function decodePowerShellJson(result) {
  need(!result.error&&result.status===0&&!result.signal,'PowerShell subprocess failed');
  need(Buffer.isBuffer(result.stderr)&&result.stderr.length===0,'Unexpected PowerShell stderr');
  const bytes=result.stdout;
  need(Buffer.isBuffer(bytes)&&bytes.length>0&&!bytes.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf])),'Expected nonempty BOM-free UTF-8 stdout');
  let json,value;
  try {json=new (require('node:util').TextDecoder)('utf-8',{fatal:true}).decode(bytes);value=JSON.parse(json);}
  catch {need(false,'Invalid UTF-8 or single JSON result');}
  need(!json.includes('\ufffd')&&value!==null&&typeof value==='object'&&!Array.isArray(value),'Invalid PowerShell JSON object');
  // Also reject escaped U+FFFD after JSON parsing, including nested values/keys.
  need(!JSON.stringify(value).includes('\ufffd'),'Replacement character in PowerShell JSON');
  return {value,stdout:bytes,json};
}
function runPowerShellJson(body,shell='powershell.exe') {
  const encoded=Buffer.from(powerShellJsonCommand(body),'utf16le').toString('base64');
  const result=require('node:child_process').spawnSync(shell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{windowsHide:true,timeout:10000,maxBuffer:1024*1024});
  return decodePowerShellJson(result);
}
function assertProcessIdentity(proof,m,config) {
  const clean=value=>typeof value==='string'&&value.trim().length>0&&!value.includes('\ufffd');
  need(proof&&clean(proof.ExecutablePath)&&clean(proof.CommandLine)&&clean(m.approved_binary_path)&&clean(m.approved_process_command_line)&&clean(config),'Missing or corrupt process identity path');
  need(path.isAbsolute(proof.ExecutablePath)&&path.isAbsolute(m.approved_binary_path)&&path.isAbsolute(config),'Absolute identity paths required');
  need(Number.isInteger(proof.ProcessId)&&proof.ProcessId===m.approved_process_id,'Exact process ID mismatch');
  need(path.resolve(proof.ExecutablePath)===path.resolve(m.approved_binary_path),'Exact process executable mismatch');
  const expected=[`"${m.approved_binary_path}" --defaults-file="${config}"`,`"${m.approved_binary_path}" --defaults-file="${config}" --console`];
  need(expected.includes(m.approved_process_command_line),'Approved process command line is not canonical');
  need(proof.CommandLine===m.approved_process_command_line||proof.CommandLine===m.approved_process_command_line+' ','Exact process command line mismatch');
  need(proof.CommandLine.includes('--defaults-file="'+config+'"')||proof.CommandLine.includes('--defaults-file='+config),'Process does not use approved config');
  need(!/--(?:initialize|datadir|port|bind-address|init-file|defaults-extra-file|defaults-group-suffix)\b/i.test(proof.CommandLine),'Unexpected command line overrides');
}
function validateManifest(m, action) {
  need(m?.status==='G1_EXECUTION_AUTHORIZED'&&typeof m.authorization_reference==='string'&&m.authorization_reference.length>0&&m.authorized_operator,'Explicit G1 execution authorization missing');
  need(uuid.test(m.run_uuid||''),'New Run UUID required');
  const short=m.run_uuid.replaceAll('-','').slice(0,8);
  need(m.approved_host==='127.0.0.1'&&m.approved_port===33541&&m.approved_schema==='cosmetic_test_sku_r2_'+short,'Exact G1 loopback target required');
  need(m.approved_bootstrap_transport==='LOOPBACK_TCP_LOCALHOST'&&m.loopback_reverse_hostname==='localhost','Approved local bootstrap identity missing');
  let paths;try{paths=Lifecycle.validateRunPaths(m,m.run_uuid);}catch(e){need(false,e.message);}
  const runRoot=path.resolve(paths.approved_root);
  need(m.approved_mysql_inventory_sha256===approvedMysqlPackage.sha256&&m.approved_mysql_file_count===approvedMysqlPackage.fileCount&&m.approved_mysql_total_bytes===approvedMysqlPackage.totalBytes,'Approved complete MySQL distribution inventory required');
  need(m.approved_binary_sha256===approvedMysqlPackage.binarySha256&&m.approved_errmsg_sha256===approvedMysqlPackage.errmsgSha256&&m.approved_charset_index_sha256===approvedMysqlPackage.charsetIndexSha256,'Approved MySQL runtime file hashes required');
  need(m.expected_mysql_version==='8.4.11'&&/^[a-f0-9-]{36}$/.test(m.expected_server_uuid||'')&&m.expected_server_id>0,'Expected new server identity missing');
  need(Array.isArray(m.forbidden_server_uuids)&&!m.forbidden_server_uuids.includes(m.expected_server_uuid),'Forbidden identity list required');
  need(m.test_only_design_approved===true&&m.formal_category_id_type==='UNKNOWN_BLOCKED','TEST_ONLY design approval required; formal category must stay unknown');
  need(JSON.stringify(m.approved_case_ids)===JSON.stringify(Pack.ids),'Only the fixed sixteen G1 IDs are permitted');
  need(m.approved_actions?.includes(action),'Action not approved');
  for(const key of ['production_capabilities_enabled','external_senders_enabled','workers_enabled','public_redemption_post_unsealed','service_booking_enabled'])need(m[key]===false,'Production/external flag must remain false');
  const pack=Pack.loadPack();
  need(m.approved_schema_artifact_sha256===pack.sqlFileSha256&&JSON.stringify(m.approved_statement_ids)===JSON.stringify(pack.statements.map(s=>s.id)),'Reviewed G1 artifact/statement approval missing');
  need(m.approved_statement_manifest_sha256===Pack.sha(fs.readFileSync(Pack.manifestPath)),'Reviewed statement/fingerprint/role manifest hash required');
  need(m.approved_test_bundle_sha256===bundleHash(),'G1 test bundle approval/hash mismatch');
  need(Number.isInteger(m.approved_process_id)&&m.approved_process_id>0&&m.approved_binary_path&&/^[a-f0-9]{64}$/.test(m.approved_binary_sha256||''),'Binary/process identity missing');
  return {runRoot,short,pack};
}
function assertOwned(file,root) {
  const resolved=path.resolve(file); need(resolved===root||resolved.startsWith(root+path.sep),'Path escapes G1 Run');
  let part=resolved;
  while(true){if(fs.existsSync(part))need(!fs.lstatSync(part).isSymbolicLink(),'Symlink/junction in G1 path');const parent=path.dirname(part);if(parent===part)break;part=parent;}
  return resolved;
}
function mysqlDistributionFingerprint(basedir) {
  need(typeof basedir==='string'&&path.isAbsolute(basedir)&&/^[\x20-\x7e]+$/.test(basedir),'MySQL basedir must be an ASCII absolute path');
  const root=path.resolve(basedir),files=[];
  function walk(directory){
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      const full=path.join(directory,entry.name),stat=fs.lstatSync(full),relative=path.relative(root,full).replaceAll('\\','/');
      need(!stat.isSymbolicLink()&&/^[\x20-\x7e]+$/.test(relative),'MySQL package contains a reparse point or non-ASCII path');
      if(stat.isDirectory())walk(full);
      else if(stat.isFile())files.push([relative,stat.size,Pack.sha(fs.readFileSync(full))]);
      else need(false,'Unsupported entry in MySQL package');
    }
  }
  need(fs.statSync(root).isDirectory(),'MySQL basedir missing');walk(root);files.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  return {sha256:Pack.sha(JSON.stringify(files)),fileCount:files.length,totalBytes:files.reduce((sum,row)=>sum+row[1],0),files};
}
function verifyMysqlDistribution(m) {
  assertOwned(m.approved_mysql_basedir,m.approved_mysql_basedir);
  const inventory=mysqlDistributionFingerprint(m.approved_mysql_basedir);
  need(inventory.sha256===approvedMysqlPackage.sha256&&inventory.fileCount===approvedMysqlPackage.fileCount&&inventory.totalBytes===approvedMysqlPackage.totalBytes,'MySQL basedir is not the approved complete 8.4.11 distribution');
  need(m.approved_mysql_inventory_sha256===inventory.sha256&&m.approved_mysql_file_count===inventory.fileCount&&m.approved_mysql_total_bytes===inventory.totalBytes,'MySQL package inventory differs from authorization');
  const required=[['bin/mysqld.exe',approvedMysqlPackage.binarySha256],['share/english/errmsg.sys',approvedMysqlPackage.errmsgSha256],['share/charsets/Index.xml',approvedMysqlPackage.charsetIndexSha256]];
  for(const [relative,hash]of required){const full=path.join(m.approved_mysql_basedir,...relative.split('/'));assertOwned(full,m.approved_mysql_basedir);need(fs.statSync(full).isFile()&&Pack.sha(fs.readFileSync(full))===hash,'Required MySQL distribution file mismatch: '+relative);}
  need(m.approved_binary_path===path.join(m.approved_mysql_basedir,'bin','mysqld.exe'),'Binary path does not match MySQL basedir');
  return {sha256:inventory.sha256,fileCount:inventory.fileCount,totalBytes:inventory.totalBytes};
}
function validateServerConfig(m,ini) {
  need(typeof ini==='string'&&!/!include|\{\{|\}\}/i.test(ini),'Unresolved or included configuration');
  const entries={};let section='';
  for(const raw of ini.split(/\r?\n/)){const line=raw.trim();if(!line||/^[#;]/.test(line))continue;if(/^\[/.test(line)){section=line;continue;}need(section==='[mysqld]','Only mysqld configuration allowed');const match=/^([a-z_-]+)\s*=\s*(.+)$/i.exec(line);need(match,'Explicit my.ini key/value required');const key=match[1].replaceAll('_','-').toLowerCase();need(!Object.hasOwn(entries,key),'Duplicate server config');entries[key]=match[2].replace(/^"|"$/g,'');}
  const tcpBootstrap=m.approved_bootstrap_transport==='LOOPBACK_TCP_LOCALHOST';
  need(entries.port==='33541'&&entries['bind-address']==='127.0.0.1'&&entries.mysqlx==='OFF'&&entries['enable-named-pipe']==='OFF'&&entries['skip-name-resolve']===(tcpBootstrap?'OFF':'ON')&&entries['local-infile']==='OFF'&&entries['persisted-globals-load']==='OFF','G1 network/file boundary mismatch');
  need(path.resolve((entries.basedir||'').replaceAll('/','\\'))===path.resolve(m.approved_mysql_basedir),'Config basedir mismatch');
  need(path.resolve((entries.datadir||'').replaceAll('/','\\'))===path.resolve(m.new_datadir),'Config datadir mismatch');
  need(path.resolve((entries['log-error']||'').replaceAll('/','\\'))===path.resolve(path.join(m.new_log_dir,'mysql-error.log')),'Config log path mismatch');
  return entries;
}
function validateBootstrapTransport(approval,config,loopbackHostname) {
  need(approval==='LOOPBACK_TCP_LOCALHOST','No supported, explicitly approved local bootstrap transport');
  need(config['bind-address']==='127.0.0.1'&&config['port']==='33541'&&config['skip-name-resolve']==='OFF'&&config['enable-named-pipe']==='OFF','Loopback TCP bootstrap boundary mismatch');
  need(typeof loopbackHostname==='string'&&loopbackHostname.toLowerCase()==='localhost','127.0.0.1 does not resolve exactly to localhost');
  return {transport:approval,clientHost:'127.0.0.1',matchedAccountHost:'localhost'};
}
function verifyPreconnect(m, action) {
  const checked=validateManifest(m,action), {runRoot}=checked;
  assertOwned(runRoot,runRoot);assertOwned(m.new_datadir,runRoot);assertOwned(m.new_log_dir,runRoot);assertOwned(m.new_backup_dir,runRoot);assertOwned(m.new_evidence_dir,runRoot);assertOwned(m.new_upload_dir,runRoot);assertOwned(m.approved_config_path,runRoot);assertOwned(m.approved_mysql_basedir,m.approved_mysql_basedir);
  need(fs.statSync(m.approved_binary_path).isFile()&&Pack.sha(fs.readFileSync(m.approved_binary_path))===m.approved_binary_sha256,'MySQL binary hash drift');
  for(const [file,hash]of [['share/english/errmsg.sys',approvedMysqlPackage.errmsgSha256],['share/charsets/Index.xml',approvedMysqlPackage.charsetIndexSha256]]){const required=path.join(m.approved_mysql_basedir,...file.split('/'));assertOwned(required,m.approved_mysql_basedir);need(fs.statSync(required).isFile()&&Pack.sha(fs.readFileSync(required))===hash,'MySQL basedir required file mismatch: '+file);}
  const config=m.approved_config_path;
  need(Pack.sha(fs.readFileSync(config))===m.approved_config_sha256,'Approved private my.ini required');
  const ini=fs.readFileSync(config,'utf8'),entries=validateServerConfig(m,ini);
  validateBootstrapTransport(m.approved_bootstrap_transport,entries,m.loopback_reverse_hostname);
  need(m.approved_server_config===JSON.stringify(entries),'Exact server configuration not approved');
  const auto=fs.readFileSync(path.join(m.new_datadir,'auto.cnf'),'utf8');need(auto.includes('server-uuid='+m.expected_server_uuid),'Datadir UUID mismatch');
  // One explicit PID only; no scan, port probe or database connection before this proof.
  need(process.platform==='win32','This prepared local process attestation targets Windows only');
  const command=`$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${m.approved_process_id}'; if ($null -eq $p) { throw 'Process not found' }; $p | Select-Object ExecutablePath,CommandLine,ProcessId`;
  const {value:proof}=runPowerShellJson(command);
  assertProcessIdentity(proof,m,config);
  return checked;
}
const bundleFiles=['backend/test/sku-g1-schema.cjs','backend/test/sku-g1-mysql.cjs','backend/test/sku-g1-fixture.cjs','backend/test/sku-g1-cases.cjs','backend/test/sku-g1-run.cjs','backend/test/sku-g1-lifecycle.cjs','tmp/sku-g1-authorized-once.cjs','backend/services/sku-repository.js','backend/services/sku-validation.js','backend/services/sku-schema-contract.js','backend/services/sku-assets.js','backend/services/sku-transaction-outcome.js','backend/services/sku-legacy-guard.js','backend/services/sku-capabilities.js','backend/services/uploads.js','backend/routes/sku-catalog.js','backend/middleware/verifyToken.js','backend/middleware/verifyAdmin.js','backend/middleware/csrf.js'];
function bundleHash(){return Pack.sha(JSON.stringify(bundleFiles.map(file=>[file,Pack.sha(fs.readFileSync(path.join(Pack.root,file)))])));}
function barrier(timeoutMs=8000) {
  let resolve, reject; const promise=new Promise((a,b)=>{resolve=a;reject=b;});
  const timer=setTimeout(()=>reject(Object.assign(Error('G1 barrier timed out'),{code:'G1_BARRIER_TIMEOUT'})),timeoutMs);timer.unref?.();
  promise.catch(()=>{});
  return {wait:()=>promise,open:()=>{clearTimeout(timer);resolve();},cancel:()=>{clearTimeout(timer);reject(Error('G1 barrier cancelled'));}};
}
function wrapConnection(raw,{connectionId,emit=()=>{},beforeQuery,afterQuery,afterCommit}={}) {
  let seq=0;
  const log=(kind,extra={})=>emit({at:new Date().toISOString(),connectionId,kind,...extra});
  return {
    connectionId,
    async query(sql,args=[]) {
      const event={seq:++seq,sqlSha256:Pack.sha(sql),parametersSha256:Pack.sha(JSON.stringify(args)),sql};log('query_start',{seq,eventSqlSha256:event.sqlSha256,parametersSha256:event.parametersSha256});
      try{await beforeQuery?.(event);const result=await raw.query(sql,args);await afterQuery?.(event,result);log('query_ok',{seq});return result;}
      catch(e){log('query_error',{seq,code:e.code||'TEST_ERROR',sqlState:e.sqlState||null});throw e;}
    },
    async beginTransaction(){await raw.beginTransaction();log('begin');},
    async commit(){await raw.commit();log('commit_ack');await afterCommit?.();},
    async rollback(){await raw.rollback();log('rollback_ack');},
    release(){raw.release();log('release');}
  };
}
async function openPool(m,credentials,role,emit=()=>{}) {
  const action=role==='schema'?'APPLY_G1_SCHEMA':'RUN_G1_CASES';
  const proof=verifyPreconnect(m,action); // no driver/socket before all explicit gates
  need(['schema','fixture','catalog','observer'].includes(role),'Unknown G1 SQL role');
  need(credentials&&credentials.user===`g1_${role}_${proof.short}`&&typeof credentials.password==='string'&&credentials.password.length>=20,'Explicit run-scoped credentials required');
  const mysql=require('mysql2/promise');
  const rawPool=mysql.createPool({host:'127.0.0.1',port:33541,database:m.approved_schema,user:credentials.user,password:credentials.password,connectionLimit:4,waitForConnections:true,queueLimit:8,connectTimeout:5000,multipleStatements:false,supportBigNumbers:true,bigNumberStrings:true,decimalNumbers:false,timezone:'Z',enableKeepAlive:false});
  const ownedConnections=new Set();rawPool.on('connection',c=>ownedConnections.add(c));
  let stopped=false; const hooks=new Map(), pending=new Set();
  return {
    async getConnection() {
      need(!stopped,'G1 pool stopped');verifyPreconnect(m,action);
      const raw=await rawPool.getConnection();
      try {
        const [[id]]=await raw.query('SELECT DATABASE() AS db,VERSION() AS version,@@server_uuid AS uuid,@@server_id AS serverId,@@port AS port,@@datadir AS datadir,CURRENT_USER() AS principal,CONNECTION_ID() AS connectionId,@@foreign_key_checks AS fk');
        need(id.db===m.approved_schema&&id.version===m.expected_mysql_version&&id.uuid===m.expected_server_uuid&&Number(id.serverId)===m.expected_server_id&&Number(id.port)===33541&&path.resolve(id.datadir)===path.resolve(m.new_datadir)&&id.principal===credentials.user+'@127.0.0.1'&&Number(id.fk)===1,'Connected G1 identity differs; STOP');
        await raw.query("SET SESSION time_zone='+00:00'");await raw.query('SET SESSION innodb_lock_wait_timeout=10');
        const [[profile]]=await raw.query('SELECT @@session.sql_mode AS mode');need(/STRICT_TRANS_TABLES|STRICT_ALL_TABLES/.test(profile.mode),'G1 strict mode missing');
        const idValue=String(id.connectionId), hook=hooks.get(idValue)||{};
        const wrapped=wrapConnection(raw,{connectionId:idValue,emit,...hook});
        const checkedQuery=wrapped.query.bind(wrapped);
        wrapped.query=async(sql,args)=>{
          need(!stopped,'G1 Run stopped');
          need(!/;\s*\S|\b(?:LOAD\s+DATA|OUTFILE|DUMPFILE|TRUNCATE|DROP|GRANT|CREATE\s+USER)\b/i.test(sql),'Out-of-scope G1 SQL');
          for(const match of sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO|TABLE)\s+`?(\w+)`?\./gi))need(match[1].toLowerCase()==='information_schema'||(role==='observer'&&m.approved_lock_observation===true&&sql===lockWaitSql),'Cross-schema SQL forbidden');
          need(role!=='observer'||/^SELECT\b/i.test(sql),'Observer is read-only');
          if(/^(?:CREATE|ALTER)\b/i.test(sql))need(role==='schema'&&proof.pack.statements.some(s=>s.sql===sql),'DDL is not a reviewed G1 statement');
          need(!/\b(?:points_|payments|shipments|line_|member_addresses|notification_)\w*/i.test(sql),'G2/G3/external tables forbidden');
          need(role!=='catalog'||!/^DELETE\b/i.test(sql),'G1 catalog DELETE forbidden');
          try{return await checkedQuery(sql,args);}catch(e){if([1205,1213].includes(e.errno)){stopped=true;emit({kind:'STOP',code:e.code,sqlState:e.sqlState});}throw e;}
        };
        return wrapped;
      } catch(e){raw.release();stopped=true;throw e;}
    },
    hooks,
    async transaction(work, hook={}) {
      const c=await this.getConnection();
      // Hooks belong to this exclusive checkout, never a global mutex.
      const original=c.query.bind(c);c.query=async(sql,args)=>{await hook.beforeQuery?.({sql,args,connectionId:c.connectionId});const result=await original(sql,args);await hook.afterQuery?.({sql,args,connectionId:c.connectionId},result);return result;};
      const commit=c.commit.bind(c);c.commit=async()=>{await commit();await hook.afterCommit?.();};
      const promise=require('../services/sku-transaction-outcome').run({getConnection:async()=>c},work);pending.add(promise);try{return await promise;}finally{pending.delete(promise);}
    },
    stop(){stopped=true;},
    async end(){stopped=true;await Promise.allSettled([...pending]);try{await rawPool.end();}finally{require('./sku-g1-lifecycle.cjs').clearConnectionCredentials([...ownedConnections,{config:rawPool.pool.config.connectionConfig}]);ownedConnections.clear();}}
  };
}
const lockWaitSql='SELECT COUNT(*) AS n FROM performance_schema.data_lock_waits w JOIN performance_schema.threads r ON r.THREAD_ID=w.REQUESTING_THREAD_ID JOIN performance_schema.threads b ON b.THREAD_ID=w.BLOCKING_THREAD_ID WHERE r.PROCESSLIST_ID=? AND b.PROCESSLIST_ID=?';
async function lockWait(observer,requester,blocker) {
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){const [[r]]=await observer.query(lockWaitSql,[requester,blocker]);if(Number(r.n)>0)return;await new Promise(r=>setTimeout(r,25));}
  throw Object.assign(Error('Actual G1 lock wait not observed'),{code:'G1_LOCK_WAIT_NOT_OBSERVED'});
}
module.exports={validateManifest,validateServerConfig,validateBootstrapTransport,verifyPreconnect,assertOwned,mysqlDistributionFingerprint,verifyMysqlDistribution,approvedMysqlPackage,barrier,wrapConnection,openPool,bundleHash,bundleFiles,lockWaitSql,lockWait,powerShellJsonCommand,decodePowerShellJson,runPowerShellJson,assertProcessIdentity};
