'use strict';
// These are offline preparation checks, never G1 MySQL acceptance results.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const P=require('./sku-g1-schema.cjs'),M=require('./sku-g1-mysql.cjs');
// The SKU G1 operator tool (tmp/sku-g1-authorized-once.cjs) was a one-time, git-ignored file on the machine that ran it;
// without it these checks cannot run, so they say why instead of failing.
const NO_G1_TOOL=fs.existsSync(path.join(P.root,'tmp/sku-g1-authorized-once.cjs'))?false:'needs tmp/sku-g1-authorized-once.cjs (one-time operator tool, not in git)';

function manifest(){const p=P.loadPack(),id='12345678-1234-4123-8123-123456789abc',dir=`C:\\sku-r2-test\\runs\\${id}`,basedir='C:\\sku-r2-test\\mysql-8.4.11-winx64';return {
  status:'G1_EXECUTION_AUTHORIZED',authorization_reference:'UNIT_TEST_ONLY_NOT_AUTHORIZATION',authorized_operator:'unit',run_uuid:id,
  approved_host:'127.0.0.1',approved_port:33541,approved_schema:'cosmetic_test_sku_r2_12345678',approved_bootstrap_transport:'LOOPBACK_TCP_LOCALHOST',loopback_reverse_hostname:'localhost',approved_root:dir,new_datadir:path.win32.join(dir,'data'),new_log_dir:path.win32.join(dir,'logs'),new_backup_dir:path.win32.join(dir,'backup'),new_evidence_dir:path.win32.join(dir,'evidence'),new_upload_dir:path.win32.join(dir,'uploads'),approved_config_path:path.win32.join(dir,'my.ini'),approved_mysql_basedir:basedir,
  expected_mysql_version:'8.4.11',expected_server_uuid:'11111111-1111-4111-8111-111111111111',expected_server_id:33541,forbidden_server_uuids:[],
  test_only_design_approved:true,formal_category_id_type:'UNKNOWN_BLOCKED',approved_case_ids:P.ids,approved_actions:['APPLY_G1_SCHEMA','RUN_G1_CASES'],
  production_capabilities_enabled:false,external_senders_enabled:false,workers_enabled:false,public_redemption_post_unsealed:false,service_booking_enabled:false,
  approved_schema_artifact_sha256:p.sqlFileSha256,approved_statement_manifest_sha256:P.sha(fs.readFileSync(P.manifestPath)),approved_statement_ids:p.statements.map(s=>s.id),
  approved_test_bundle_sha256:M.bundleHash(),approved_process_id:1,approved_binary_path:path.win32.join(basedir,'bin','mysqld.exe'),approved_binary_sha256:'b83561f885785133b79cfe53f225dffbdbdec160ea54b5245cfb30cc7a440fa7',
  approved_mysql_inventory_sha256:'2d28f3b9b95f58e6de607735180236c56a3aa33a66304c390fef63ec69b27702',approved_mysql_file_count:296,approved_mysql_total_bytes:1262625088,
  approved_errmsg_sha256:'f115353d47fa8301b2dc46de5a6a570f32658e40a1f43c50176058d1d074bfea',approved_charset_index_sha256:'610942fc8428f982b4212b516d4127e7904261d43c9fd5f7c8ea0f2693f0f2e8'
};}
test('review artifact recompiles identically; statement hashes, dependencies and CP scope',()=>{
  const p=P.loadPack();assert.equal(p.statements.length,23);assert.equal(p.status,'REVIEW_ONLY_NOT_AUTHORIZED');
  const seen=new Set();for(const [i,s] of p.statements.entries()){
    assert.ok(!seen.has(s.id));seen.add(s.id);assert.match(s.id,/^CP0[0-4]-\d\d$/);assert.equal(P.sha(s.sql),s.sha256);
    assert.equal(P.sha(JSON.stringify(s.expectedFingerprint)),s.expectedFingerprintSha256);
    assert.deepEqual(s.dependsOn,i?[p.statements[i-1].id]:[]);assert.match(s.sql,/^(CREATE TABLE|ALTER TABLE) /);
    assert.doesNotMatch(s.sql,/\b(INSERT|UPDATE|DELETE|PROCEDURE|SIGNAL)\s+(?:INTO|FROM|products|SQLSTATE)|\{\{|IF NOT EXISTS/i);
  }
  for(const [file,hash] of Object.entries(p.sources))assert.equal(P.sha(fs.readFileSync(path.join(P.root,file))),hash);
  assert.ok(fs.readFileSync(P.sqlPath,'utf8').includes(P.guard));assert.equal(p.formalCategoryIdType,'UNKNOWN_BLOCKED');
});
test('baseline preserves R1 parent IDs, old prices/category/stock; unknown taxonomy is TEST_ONLY',()=>{
  const p=P.loadPack(),end=p.statements.at(-1).expectedFingerprint;
  for(const t of ['users','products','order_items'])assert.equal(end[t].columns.id.type,'int');
  assert.equal(end.products.columns.price.type,'int');assert.equal(end.products.columns.stock.type,'int');
  assert.equal(end.products.columns.category.type,'varchar(50)');assert.equal(end.products.columns.image.type,'varchar(255)');
  assert.equal(end.products.columns.updated_at.onUpdate,false);assert.equal(end.product_categories.columns.id.type,'bigint unsigned');
  assert.ok(p.statements.filter(s=>s.checkpoint==='CP02').every(s=>s.provenance.includes('TEST_ONLY')));
  assert.ok(!end.payments&&!end.points_redemption_items&&!end.shipments);assert.ok(end.order_requests);
  assert.match(p.statements.find(s=>s.sql.startsWith('CREATE TABLE product_families')).sql,/ENGINE=InnoDB AUTO_INCREMENT=9007199254740993/);
  assert.ok(!end.cart_item.indexes.uq_cart_user_product);
});
test('CHECK grammar normalizes MySQL rendering while retaining AND/OR semantics',()=>{
  assert.deepEqual(P.checkAst("a IS NULL OR b IN ('x','y') AND c >= 0"),P.checkAst("((`a` is null) or ((`b` in (_utf8mb4'x',_utf8mb4'y')) and (`c` >= 0)))"));
  assert.notDeepEqual(P.checkAst('a = 1 OR b = 2 AND c = 3'),P.checkAst('(a = 1 OR b = 2) AND c = 3'));
  assert.throws(()=>P.checkAst('a REGEXP b'));assert.throws(()=>P.checkAst('a > 0; DROP TABLE x'));
});
function metadata(shape){const columns=[],tables=[],keys=[],fks=[],checks=[];
  for(const [name,t] of Object.entries(shape)){
    tables.push({TABLE_NAME:name,ENGINE:'InnoDB',TABLE_COLLATION:t.collation});
    for(const [n,c] of Object.entries(t.columns))columns.push({TABLE_NAME:name,COLUMN_NAME:n,COLUMN_TYPE:c.type,IS_NULLABLE:c.nullable?'YES':'NO',EXTRA:(c.autoIncrement?'auto_increment ':'')+(c.onUpdate?'on update CURRENT_TIMESTAMP':''),COLUMN_DEFAULT:c.defaultValue,COLLATION_NAME:c.collation});
    for(const [n,k] of Object.entries(t.indexes))for(const [i,c] of k.columns.entries())keys.push({TABLE_NAME:name,INDEX_NAME:n,COLUMN_NAME:c,SEQ_IN_INDEX:i+1,NON_UNIQUE:k.unique?0:1,SUB_PART:null,IS_VISIBLE:'YES'});
    for(const [n,k] of Object.entries(t.fks))for(const [i,c] of k.columns.entries())fks.push({TABLE_NAME:name,CONSTRAINT_NAME:n,COLUMN_NAME:c,REFERENCED_TABLE_NAME:k.parent,REFERENCED_COLUMN_NAME:k.parentColumns[i],ORDINAL_POSITION:i+1,DELETE_RULE:k.delete,UPDATE_RULE:k.update});
  }
  return {columns,tables,keys,fks,checks,async query(sql){return [sql.includes('information_schema.COLUMNS')?columns:sql.includes('information_schema.TABLES')?tables:sql.includes('information_schema.STATISTICS')?keys:sql.includes('information_schema.KEY_COLUMN_USAGE')?fks:checks];}};
}
test('fingerprint checker rejects type, nullable, default, index, FK, CHECK and unexpected table drift',async()=>{
  const expected=P.loadPack().statements.find(s=>s.id==='CP00-04').expectedFingerprint;
  await P.assertFingerprint(metadata(expected),expected);
  for(const mutate of [m=>m.columns[0].COLUMN_TYPE='bigint unsigned',m=>m.columns[0].IS_NULLABLE='YES',m=>m.columns[0].COLUMN_DEFAULT='1',m=>m.keys[0].NON_UNIQUE=1,m=>m.fks[0].DELETE_RULE='CASCADE',m=>m.tables.push({TABLE_NAME:'unknown'})]){
    const m=metadata(expected);mutate(m);await assert.rejects(P.assertFingerprint(m,expected));
  }
  const withCheck=structuredClone(expected);withCheck.products.checks.offline_check=P.checkAst('stock >= 0');
  const m=metadata(withCheck);m.checks.push({TABLE_NAME:'products',CONSTRAINT_NAME:'offline_check',CHECK_CLAUSE:'(`stock` >= 0)',ENFORCED:'YES'});
  await P.assertFingerprint(m,withCheck);m.checks[0].ENFORCED='NO';await assert.rejects(P.assertFingerprint(m,withCheck));
});
test('manifest gate accepts only exact future scope and rejects altered approvals offline',{skip:NO_G1_TOOL},()=>{
  assert.equal(M.validateManifest(manifest(),'RUN_G1_CASES').short,'12345678');
  for(const patch of [{status:'DRAFT_NOT_AUTHORIZED'},{approved_host:'localhost'},{approved_port:33306},{approved_schema:'cosmetic'},
    {formal_category_id_type:'BIGINT UNSIGNED'},{test_only_design_approved:false},{workers_enabled:true},{approved_case_ids:['S02']},
    {approved_bootstrap_transport:null},{approved_bootstrap_transport:'NAMED_PIPE_UNAPPROVED'},{loopback_reverse_hostname:'dev.chengyi-group.com.tw'},
    {approved_schema_artifact_sha256:'bad'},{approved_statement_manifest_sha256:'bad'},{approved_test_bundle_sha256:'bad'},{approved_actions:[]},
    {new_datadir:'C:\\sku-r2-test\\other'},{approved_mysql_basedir:'C:\\Users\\user\\Desktop\\網頁\\mysql'},{approved_root:path.join(P.root,'tmp/sku-r2/12345678-1234-4123-8123-123456789abc')},{approved_config_path:'C:\\sku-r2-test\\my.ini'},{approved_mysql_inventory_sha256:'bad'},{approved_mysql_file_count:1},{approved_charset_index_sha256:'bad'},{approved_process_id:0},{forbidden_server_uuids:[manifest().expected_server_uuid]}])
    assert.throws(()=>M.validateManifest({...manifest(),...patch},'RUN_G1_CASES'),{code:'G1_EXECUTION_BLOCKED'});
});
test('draft refusal happens before mysql2, db singleton, credential input or sockets',()=>{
  const script=`const Module=require('node:module'),original=Module._load;Module._load=function(n,...args){if(/mysql2|dotenv|(?:^|\\/)db$/.test(n))throw Error('FORBIDDEN_IMPORT');return original.call(this,n,...args)};require('./backend/test/sku-g1-run.cjs').main(['--run-g1','verification/SKU_DB_P0_RUN_MANIFEST.template.json']).then(()=>process.exit(3)).catch(e=>{if(e.code!=='G1_EXECUTION_BLOCKED')throw e;console.log('REFUSED_BEFORE_DRIVER')})`;
  const out=spawnSync(process.execPath,['-e',script],{cwd:P.root,encoding:'utf8',timeout:10000});assert.equal(out.status,0,out.stderr);assert.match(out.stdout,/REFUSED_BEFORE_DRIVER/);
});
test('offline describe imports no database or env and exposes precisely 15 wired / M11 blocked',{skip:NO_G1_TOOL},()=>{
  const script=`const Module=require('node:module'),original=Module._load;Module._load=function(n,...args){if(/mysql2|dotenv|(?:^|\\/)db$/.test(n))throw Error('FORBIDDEN_IMPORT');return original.call(this,n,...args)};console.log(JSON.stringify(require('./backend/test/sku-g1-run.cjs').describe()))`;
  const out=spawnSync(process.execPath,['-e',script],{cwd:P.root,encoding:'utf8',timeout:10000});assert.equal(out.status,0,out.stderr);
  const d=JSON.parse(out.stdout);assert.deepEqual(d.cases.map(c=>c.id),P.ids);assert.equal(d.cases.filter(c=>c.implementation==='WIRED_INNODB_NOT_RUN').length,15);assert.equal(d.cases.find(c=>c.id==='M11').implementation,'BLOCKED');
  for(const id of ['S10','M02','M03','M05','M06'])assert.equal(d.cases.find(c=>c.id===id).contract.concurrent,true);
});
test('trace wrapper redacts SQL/values and calls ACK-loss hook only after driver commit',async()=>{
  const order=[],events=[],raw={async query(){order.push('query');return [[{n:1}]];},async commit(){order.push('driver_commit');},release(){order.push('release');}};
  const c=M.wrapConnection(raw,{connectionId:'101',emit:e=>events.push(e),afterCommit:async()=>{order.push('ack_lost');throw Error('injected');}});
  await c.query('SELECT private_synthetic_value',['SECRET_SYNTHETIC']);await assert.rejects(c.commit());c.release();
  assert.deepEqual(order,['query','driver_commit','ack_lost','release']);assert.doesNotMatch(JSON.stringify(events),/private_synthetic_value|SECRET_SYNTHETIC/);assert.ok(events.every(e=>e.connectionId==='101'));
});
test('controlled barriers release both waiters without a fake database mutex',async()=>{
  const b=M.barrier(),observed=[];const a=b.wait().then(()=>observed.push('a')),c=b.wait().then(()=>observed.push('b'));assert.deepEqual(observed,[]);b.open();await Promise.all([a,c]);assert.deepEqual(observed,['a','b']);
  const cancelled=M.barrier();cancelled.cancel();await assert.rejects(cancelled.wait());
});
test('owned path guard refuses a path outside the unique run',()=>{const dir=path.join(P.root,'tmp/sku-r2/UNIT_ONLY');assert.equal(M.assertOwned(path.join(dir,'evidence'),dir),path.join(dir,'evidence'));assert.throws(()=>M.assertOwned(path.join(P.root,'tmp/mysql8'),dir));});
test('MySQL distribution inventory covers every file and rejects Unicode basedirs',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'g1-mysql-tree-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'bin'));fs.mkdirSync(path.join(root,'share','english'),{recursive:true});
  fs.writeFileSync(path.join(root,'bin','mysqld.exe'),'synthetic binary');fs.writeFileSync(path.join(root,'share','english','errmsg.sys'),'synthetic messages');
  const files=[['bin/mysqld.exe',Buffer.byteLength('synthetic binary'),P.sha(Buffer.from('synthetic binary'))],['share/english/errmsg.sys',Buffer.byteLength('synthetic messages'),P.sha(Buffer.from('synthetic messages'))]];
  const inventory=M.mysqlDistributionFingerprint(root);assert.equal(inventory.fileCount,2);assert.equal(inventory.totalBytes,files.reduce((sum,row)=>sum+row[1],0));assert.equal(inventory.sha256,P.sha(JSON.stringify(files)));
  assert.throws(()=>M.mysqlDistributionFingerprint('C:\\Users\\user\\Desktop\\網頁\\mysql'),{code:'G1_EXECUTION_BLOCKED'});
});
test('my.ini accepts exact approved ASCII paths and rejects Unicode paths or boundary changes',{skip:NO_G1_TOOL},()=>{
  const m=manifest(),ini=`[mysqld]\nbasedir=C:/sku-r2-test/mysql-8.4.11-winx64\ndatadir=C:/sku-r2-test/runs/12345678-1234-4123-8123-123456789abc/data\nport=33541\nbind-address=127.0.0.1\nmysqlx=OFF\nenable-named-pipe=OFF\nskip-name-resolve=OFF\nlocal-infile=OFF\npersisted-globals-load=OFF\nlog-error=C:/sku-r2-test/runs/12345678-1234-4123-8123-123456789abc/logs/mysql-error.log\n`;
  const entries=M.validateServerConfig(m,ini);assert.equal(entries.port,'33541');
  for(const bad of [ini.replace('C:/sku-r2-test/mysql-8.4.11-winx64','C:/Users/user/Desktop/網頁/mysql'),ini.replace('/data\n','/other/data\n'),ini.replace('port=33541','port=3306'),ini.replace('bind-address=127.0.0.1','bind-address=0.0.0.0'),ini.replace('skip-name-resolve=OFF','skip-name-resolve=ON')])assert.throws(()=>M.validateServerConfig(m,bad),{code:'G1_EXECUTION_BLOCKED'});
});
test('bootstrap transport requires explicit approval and exact localhost reverse resolution',()=>{
  const c={'bind-address':'127.0.0.1',port:'33541','skip-name-resolve':'OFF','enable-named-pipe':'OFF'};
  assert.deepEqual(M.validateBootstrapTransport('LOOPBACK_TCP_LOCALHOST',c,'localhost'),{transport:'LOOPBACK_TCP_LOCALHOST',clientHost:'127.0.0.1',matchedAccountHost:'localhost'});
  for(const [a,config,host]of [['UNAPPROVED',c,'localhost'],['LOOPBACK_TCP_LOCALHOST',{...c,'bind-address':'0.0.0.0'},'localhost'],['LOOPBACK_TCP_LOCALHOST',{...c,'skip-name-resolve':'ON'},'localhost'],['LOOPBACK_TCP_LOCALHOST',c,'dev.chengyi-group.com.tw']])assert.throws(()=>M.validateBootstrapTransport(a,config,host),{code:'G1_EXECUTION_BLOCKED'});
});
test('original 97 acceptance cases remain NOT RUN',()=>{
  const text=fs.readFileSync(path.join(P.root,'verification/SKU_DB_P0_ACCEPTANCE_MATRIX.json'),'utf8'),json=JSON.parse(text);
  const statuses=[];function walk(v){if(v&&typeof v==='object'){if(Object.hasOwn(v,'status'))statuses.push(v.status);for(const x of Object.values(v))walk(x);}}walk(json);
  assert.equal(statuses.filter(s=>s==='NOT RUN').length,97);assert.ok(!statuses.includes('PASS'));
});

// No process scan or MySQL invocation: only JSON/path transport and pure identity checks.
const success=stdout=>({status:0,signal:null,stdout,stderr:Buffer.alloc(0)});
test('UTF-8 decoder preserves Chinese JSON bytes and rejects corrupt or ambiguous transport',()=>{
  const text=JSON.stringify({Path:'C:\\Users\\user\\Desktop\\網頁\\cosmetic'}),bytes=Buffer.from(text,'utf8');
  const decoded=M.decodePowerShellJson(success(bytes));assert.equal(decoded.json,text);assert.deepEqual(decoded.stdout,bytes);assert.equal(decoded.value.Path,'C:\\Users\\user\\Desktop\\網頁\\cosmetic');
  const invalid=[Buffer.from([0xff]),Buffer.from([0xc3,0x28]),Buffer.concat([Buffer.from('{"Path":"'),Buffer.from([0xba,0xf4,0xad,0xb6]),Buffer.from('"}')]),Buffer.from('{"Path":"\ufffd"}'),Buffer.from('{"Path":"\\ufffd"}'),Buffer.alloc(0),Buffer.from('{}{}'),Buffer.from('log\n{}'),Buffer.from('null'),Buffer.from('[]'),Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from('{}')])];
  for(const stdout of invalid)assert.throws(()=>M.decodePowerShellJson(success(stdout)),{code:'G1_EXECUTION_BLOCKED'});
});
test('stderr, nonzero exit, signal and spawn error remain separate from JSON stdout',()=>{
  for(const patch of [{status:1},{signal:'SIGTERM'},{error:Error('spawn failure')},{stderr:Buffer.from('diagnostic')}])assert.throws(()=>M.decodePowerShellJson({...success(Buffer.from('{}')),...patch}),{code:'G1_EXECUTION_BLOCKED'});
});
test('Unicode process identity requires exact executable, command line, config and PID',()=>{
  const binary=path.join(P.root,'TEST_ONLY','mysqld.exe'),config=path.join(P.root,'TEST_ONLY','my.ini');
  const line=`"${binary}" --defaults-file="${config}"`;
  const m={approved_binary_path:binary,approved_process_command_line:line,approved_process_id:12345};
  const proof={ExecutablePath:binary,CommandLine:line,ProcessId:12345};
  M.assertProcessIdentity(proof,m,config);
  M.assertProcessIdentity({...proof,CommandLine:line+' '},m,config);
  for(const patch of [{ExecutablePath:''},{ExecutablePath:'   '},{ExecutablePath:null},{ExecutablePath:'\ufffd'},{ExecutablePath:path.join(P.root,'unexpected','mysqld.exe')},{ExecutablePath:'relative/mysqld.exe'},{CommandLine:''},{CommandLine:line+'  '},{CommandLine:line+'\t'},{CommandLine:line+' --port=33306'},{ProcessId:54321}])assert.throws(()=>M.assertProcessIdentity({...proof,...patch},m,config),{code:'G1_EXECUTION_BLOCKED'});
  assert.throws(()=>M.assertProcessIdentity(proof,m,path.join(P.root,'other.ini')),{code:'G1_EXECUTION_BLOCKED'});
  const asciiBinary='C:\\sku-r2-test\\mysql-8.4.11-winx64\\bin\\mysqld.exe',asciiConfig='C:\\sku-r2-test\\runs\\12345678-1234-4123-8123-123456789abc\\my.ini',asciiLine=`"${asciiBinary}" --defaults-file="${asciiConfig}"`,asciiManifest={approved_binary_path:asciiBinary,approved_process_command_line:asciiLine,approved_process_id:12345};
  M.assertProcessIdentity({ExecutablePath:asciiBinary,CommandLine:asciiLine,ProcessId:12345},asciiManifest,asciiConfig);
  assert.throws(()=>M.assertProcessIdentity({ExecutablePath:asciiBinary.toUpperCase(),CommandLine:asciiLine,ProcessId:12345},asciiManifest,asciiConfig),{code:'G1_EXECUTION_BLOCKED'});
});
const windows=process.platform==='win32';
const pwshProbe=windows?spawnSync('pwsh.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command','$PSVersionTable.PSVersion.Major'],{windowsHide:true,encoding:'utf8',timeout:10000}):null;
for(const host of [{name:'Windows PowerShell 5.1',exe:'powershell.exe',major:5,available:windows},{name:'PowerShell 7',exe:'pwsh.exe',major:7,available:windows&&!pwshProbe.error&&pwshProbe.status===0&&pwshProbe.stdout.trim()==='7'}]) {
  test(`${host.name}: actual BOM-free UTF-8 stdout / Chinese absolute path round trip`,{skip:host.available?false:`${host.name} is not installed on this test host`},()=>{
    const literal=P.root.replaceAll("'","''");
    const result=M.runPowerShellJson(`[pscustomobject]@{ Path = (Get-Item -LiteralPath '${literal}').FullName; Word = '網頁'; Version = $PSVersionTable.PSVersion.ToString() }`,host.exe);
    assert.equal(result.value.Path.toLowerCase(),P.root.toLowerCase()); // drive letter case varies (c:\ / C:\)assert.ok(path.win32.isAbsolute(result.value.Path));assert.equal(result.value.Word,'網頁');assert.equal(Number(result.value.Version.split('.')[0]),host.major);
    assert.ok(result.stdout.includes(Buffer.from('網頁','utf8')));assert.ok(!result.stdout.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf])));
    assert.deepEqual(Buffer.from(result.json,'utf8'),result.stdout);assert.deepEqual(JSON.parse(result.stdout.toString('utf8')),result.value);
    assert.equal(fs.realpathSync(result.value.Path).toLowerCase(),fs.realpathSync(P.root).toLowerCase());
    const binary=path.join(result.value.Path,'TEST_ONLY','mysqld.exe'),config=path.join(result.value.Path,'TEST_ONLY','my.ini'),line=`"${binary}" --defaults-file="${config}"`;
    M.assertProcessIdentity({ExecutablePath:binary,CommandLine:line,ProcessId:99},{approved_binary_path:binary,approved_process_command_line:line,approved_process_id:99},config);
  });
  test(`${host.name}: raw JSON output stays UTF-8 even with CP950 console encoding`,{skip:host.available?false:`${host.name} is not installed on this test host`},()=>{
    const result=M.runPowerShellJson("[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(950); $OutputEncoding = [System.Text.Encoding]::GetEncoding(950); [pscustomobject]@{ Word = '網頁'; Path = 'C:\\Users\\user\\Desktop\\網頁\\cosmetic' }",host.exe);
    assert.equal(result.value.Word,'網頁');assert.equal(result.value.Path,'C:\\Users\\user\\Desktop\\網頁\\cosmetic');assert.ok(result.stdout.includes(Buffer.from('網頁','utf8')));assert.deepEqual(result.stdout,Buffer.from(result.json,'utf8'));
  });
}
test('PowerShell errors emit no JSON stdout and a separate error exit', {skip:!windows},()=>{
  const encoded=Buffer.from(M.powerShellJsonCommand("throw 'synthetic failure'"),'utf16le').toString('base64');
  const r=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{windowsHide:true,timeout:10000});
  assert.equal(r.status,1);assert.equal(r.stdout.length,0);assert.equal(r.stderr.toString('utf8').trim(),'G1_POWERSHELL_JSON_FAILED');assert.throws(()=>M.decodePowerShellJson(r),{code:'G1_EXECUTION_BLOCKED'});
});
test('PowerShell multiple success objects cannot become multiple stdout JSON results', {skip:!windows},()=>{
  assert.throws(()=>M.runPowerShellJson("[pscustomobject]@{a=1}; [pscustomobject]@{a=2}"),{code:'G1_EXECUTION_BLOCKED'});
});
