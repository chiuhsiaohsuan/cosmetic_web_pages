'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {priorAttemptSafe,boundary,expectedColumn,runLongEmail,diagnoseLongEmail,assertReceiverEmailDDL}=require('./member-long-email-innodb.cjs');
const {normalizeEmail}=require('../services/email-policy');
const failed={status:'FAIL',failedStage:'identity',errorClass:'ER_ACCESS_DENIED_ERROR',alterAttempted:false,alterConfirmed:false,pass:0};
test('continuation accepts only the specifically reviewed ALTER-only run with complete readonly evidence',()=>{
 const {verifiedAlterOnlyAttempt}=require('./member-long-email-innodb.cjs');
 const prior={runId:'74815cff-d542-4958-85ec-189e14fafb2b',status:'FAIL',failedStage:'alter_009',errorClass:'ERR_ASSERTION',alterAttempted:true,alterConfirmed:false,pass:0,fail:0,notRun:8,results:[],beforeColumn:expectedColumn('varchar(200)'),afterColumn:expectedColumn('varchar(254)')};
 const diagnosis={runId:'acbebcbf-992a-4dd5-b1b9-bad0dfdfcac8',status:'PASS',mode:'READONLY_DIAGNOSIS',identity:{port:33308},column:{column_type:'varchar(254)'},schemaErrors:[],longEmailOrderRequests:0,sqlWrites:0,testsRun:0,prior27RunId:'3988efd8-3ccc-4ae8-ae6a-b6fe62b71555',prior27Pass:27,assertionCandidates:[{}, {metadataComparisons:{tables:true,columns:true,indexes:true,foreignKeys:true,checks:true,line:true}}]};
 const journal=['opened','identity_verified','no_prior_effects_verified','alter_will_start'].map(stage=>({stage}));journal[0].runId=prior.runId;
 assert.equal(verifiedAlterOnlyAttempt(prior,diagnosis,journal),true);
 for(const delta of [{runId:crypto.randomUUID()},{pass:1},{fail:1},{notRun:7},{failedStage:'email_100'},{results:[{status:'PASS'}]}])assert.equal(verifiedAlterOnlyAttempt({...prior,...delta},diagnosis,journal),false);
 for(const delta of [{status:'FAIL'},{schemaErrors:['bad']},{longEmailOrderRequests:1},{testsRun:1},{prior27Pass:26}])assert.equal(verifiedAlterOnlyAttempt(prior,{...diagnosis,...delta},journal),false);
 assert.equal(verifiedAlterOnlyAttempt(prior,diagnosis,[...journal,{stage:'existing_254_verified'}]),false);
});
test('long-email runner has no ALTER execution or migration loading path',()=>{
 const source=require('node:fs').readFileSync(__dirname+'/member-long-email-innodb.cjs','utf8');
 assert.doesNotMatch(source,/admin\.query\(\{sql:ddl|009_order_receiver_email\.proposed\.sql/);
 assert.match(source,/beforeColumn\?\.type!=='varchar\(254\)'/);
 assert.match(source,/assert\.equal\(beforeDDL,diagnosis\.currentCreateTable\)/);
 assert.match(source,/assert\.deepEqual\(before\.counts,diagnosis\.counts\)/);
});
test('explicit new Run may follow proven pre-write failures, never incomplete or mutating results',()=>{
 assert.equal(priorAttemptSafe(failed),true);
 assert.equal(priorAttemptSafe({...failed,errorClass:'ERR_ASSERTION'}),true);
 for(const change of [{status:'PASS'},{alterAttempted:true},{alterConfirmed:true},{pass:1},{failedStage:'alter_009'},{failedStage:'email_100'},{errorClass:'PROTOCOL_CONNECTION_LOST'}])assert.equal(priorAttemptSafe({...failed,...change}),false);
});
test('254-column policy preserves charset, collation, NULL and default attributes',()=>{
 const before=expectedColumn('varchar(200)'),after=expectedColumn('varchar(254)');
 assert.deepEqual({...before,type:'varchar(254)'},after);
 assert.equal(after.collation,'utf8mb4_0900_ai_ci');assert.equal(after.nullable,'YES');assert.equal(after.default_value,null);
});
const beforeDDL='CREATE TABLE `orders` (\n  `receiver_email` varchar(200) DEFAULT NULL,\n  `receiver_phone` varchar(200) DEFAULT NULL,\n  KEY `idx_user` (`user_id`),\n  CONSTRAINT `fk_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)\n) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci';
const afterDDL=beforeDDL.replace('`receiver_email` varchar(200)','`receiver_email` varchar(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');
test('DDL assertion accepts only the observed equivalent receiver charset/collation spelling and 254 length',()=>{
 assertReceiverEmailDDL(beforeDDL,afterDDL,expectedColumn('varchar(200)'),expectedColumn('varchar(254)'));
 assertReceiverEmailDDL(afterDDL,afterDDL,expectedColumn('varchar(254)'),expectedColumn('varchar(254)'));
});
test('DDL assertion still rejects changes to other columns, index, FK, table options and AUTO_INCREMENT',()=>{
 for(const altered of [
  afterDDL.replace('`receiver_phone` varchar(200)','`receiver_phone` varchar(254)'),
  afterDDL.replace('KEY `idx_user`','UNIQUE KEY `idx_user`'),
  afterDDL.replace('REFERENCES `users`','REFERENCES `other_users`'),
  afterDDL.replace('AUTO_INCREMENT=4','AUTO_INCREMENT=5'),
  afterDDL.replace('ENGINE=InnoDB','ENGINE=MyISAM'),
 ])assert.throws(()=>assertReceiverEmailDDL(beforeDDL,altered,expectedColumn('varchar(200)'),expectedColumn('varchar(254)')));
});
test('DDL assertion does not hide receiver length, collation, nullability or default mismatches',()=>{
 for(const altered of [afterDDL.replace('varchar(254)','varchar(200)'),afterDDL.replace('COLLATE utf8mb4_0900_ai_ci DEFAULT NULL','COLLATE utf8mb4_bin DEFAULT NULL'),afterDDL.replace('DEFAULT NULL,','NOT NULL,'),afterDDL.replace('DEFAULT NULL,',"DEFAULT 'x',")]){
  assert.throws(()=>assertReceiverEmailDDL(beforeDDL,altered,expectedColumn('varchar(200)'),expectedColumn('varchar(254)')));
 }
 for(const changed of [{type:'varchar(200)'},{charset:'latin1'},{collation:'utf8mb4_bin'},{nullable:'NO'},{default_value:'x'},{extra:'unexpected'}]){
  assert.throws(()=>assertReceiverEmailDDL(beforeDDL,afterDDL,expectedColumn('varchar(200)'),{...expectedColumn('varchar(254)'),...changed}));
 }
});
test('new Run boundary fixtures normalize without accepting 255 characters',()=>{
 for(const n of [100,101,200,201,254,255]){
  const email=boundary(n,crypto.randomUUID(),n);assert.equal(email.length,n);
  assert.equal(normalizeEmail(' '+email.toUpperCase()+' '),n<=254?email:null);
 }
});
test('wrong instance is rejected before driver access and does not disclose credentials',async()=>{
 let connected=0;const secret=crypto.randomBytes(24).toString('base64url');
 const result=await runLongEmail({host:'127.0.0.1',port:33307,seedPassword:secret},{createPool(){connected++;throw Error('must not connect');}});
 assert.equal(connected,0);assert.equal(result.alterAttempted,false);assert.equal(JSON.stringify(result).includes(secret),false);
});
test('readonly diagnosis forwards the exact synthetic credential once and safely classifies MySQL rejection',async()=>{
 const it=require('./member-innodb.cjs');
 const secret='Synthetic-only '+String.fromCharCode(0x6e2c,0x8a66)+' $`"\\!';let calls=0;
 const input={host:'127.0.0.1',port:33308,database:it.DB,datadir:it.DATADIR,serverUuid:'0226672a-ce18-11f1-8815-bcfce7f2591c',seedUser:'root',seedPassword:secret,runId:crypto.randomUUID()};
 const result=await diagnoseLongEmail(input,{async createConnection(config){
  calls++;assert.equal(config.host,'127.0.0.1');assert.equal(config.port,33308);assert.equal(config.user,'root');assert.equal(config.password,secret);assert.equal(config.database,it.DB);assert.equal(config.socketPath,undefined);
  throw Object.assign(Error(secret),{code:'ER_ACCESS_DENIED_ERROR',errno:1045,sqlState:'28000'});
 }});
 assert.equal(calls,1);assert.equal(result.authenticationRejected,true);assert.equal(result.failedStage,'authentication');assert.equal(result.mysqlErrno,1045);assert.equal(result.sqlState,'28000');assert.equal(result.runId,input.runId);assert.equal(result.sqlWrites,0);assert.equal(input.seedPassword,null);assert.equal(JSON.stringify(result).includes(secret),false);
});
test('readonly diagnosis rejects missing credentials and unapproved account without connecting',async()=>{
 const it=require('./member-innodb.cjs');let calls=0;
 const base={host:'127.0.0.1',port:33308,database:it.DB,datadir:it.DATADIR,serverUuid:'0226672a-ce18-11f1-8815-bcfce7f2591c'};
 for(const fields of [{seedUser:'root'},{seedUser:'other',seedPassword:'synthetic'}]){
  const r=await diagnoseLongEmail({...base,...fields},{createConnection(){calls++;}});assert.equal(r.failedStage,'input');assert.equal(r.authenticationRejected,false);
 }
 assert.equal(calls,0);
});
test('Windows PowerShell SecureString and the existing UTF-8 stdin path preserve synthetic credentials exactly',{skip:process.platform!=='win32'},()=>{
 const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
 const source=fs.readFileSync(path.resolve(__dirname,'../../verification/test-member-innodb.ps1'),'utf8');
 const plain=source.match(/function PlainText\([\s\S]*?\r?\n\}/)[0];
 const transport=source.slice(source.indexOf('  $bytes=[Text.Encoding]::UTF8.GetBytes($payload)'),source.indexOf('  $child.WaitForExit()'));
 const values=['','synthetic-only ASCII','synthetic $`"\\! '+String.fromCharCode(0x6e2c,0x8a66)];
 const verifier="let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{const ok=JSON.stringify(JSON.parse(s))===JSON.stringify("+JSON.stringify(values)+");process.stdout.write(ok?'PASS':'FAIL');process.exitCode=ok?0:1;});";
 const ps=plain+`\n$values=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(values)).toString('base64')}')))
 $roundtrip=@(foreach($value in $values){$secure=New-Object Security.SecureString;foreach($letter in $value.ToCharArray()){$secure.AppendChar($letter)};try{PlainText $secure}finally{$secure.Dispose()}})
 $payload=ConvertTo-Json -InputObject $roundtrip -Compress
 $start=New-Object Diagnostics.ProcessStartInfo
 $start.FileName='${process.execPath.replaceAll("'","''")}'
 $start.Arguments='-e "eval(Buffer.from(''${Buffer.from(verifier).toString('base64')}'',''base64'').toString(''utf8''))"'
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true
 $child=New-Object Diagnostics.Process;$child.StartInfo=$start;[void]$child.Start()
 `+transport+`\n$child.WaitForExit();$child.StandardOutput.ReadToEnd();exit $child.ExitCode`;
 assert.equal(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',timeout:15000}).trim(),'PASS');
});
