'use strict';
// No mysql2, listener, browser or external mail. Only injected fake metadata.
const test=require('node:test'),assert=require('node:assert/strict');
const S=require('./server.cjs'),I=require('./interactive.cjs'),A=require('./angular.cjs'),Store=require('../../backend/services/commerce-store');
const {createMailbox}=require('./mailbox.cjs'),{checks,TIME_CHECKS,assertTimeChecks}=require('./release-checks.cjs');
const tag='WEB-1123456789abcdef';
test('explicit release profile clears inherited secrets and uses distinct ephemeral email keys',()=>{
 const cfg=I.configureRelease(S.config(tag,{DB_HOST:'production.invalid',DB_PASSWORD:'DO-NOT-USE',SMTP_PASSWORD:'DO-NOT-USE',LINE_TOKEN:'DO-NOT-USE'}));
 assert.equal(cfg.env.DB_HOST,'127.0.0.1');assert.equal(cfg.env.DB_PORT,'33386');assert.equal(cfg.env.COMMERCE_RELEASE_ENABLED,'true');assert.equal(cfg.env.MAIL_DISABLED,'true');assert.equal(cfg.env.LINE_OFFICIAL_ENABLED,'false');
 for(const name of ['DB_PASSWORD','SMTP_PASSWORD','LINE_TOKEN'])assert.equal(cfg.env[name],undefined);
 require('../../backend/services/commerce-policy').assertConfiguration(cfg.env,Buffer.from(cfg.env.SKU_TEST_QUOTE_KEY_B64,'base64'));
 assert.notEqual(cfg.env.MEMBER_EMAIL_HMAC_KEY,cfg.env.MEMBER_MAIL_ENCRYPTION_KEY);
});
test('release devserver rejects old or inconsistent health proof instead of falling back',()=>{
 const health={mode:'PHASE4_LOCAL_RELEASE_INTERACTIVE',readOnly:false,externalServices:false,pointsEnabled:true,releaseVersion:'commerce-completion-8d-v2',target:S.TARGET,checks:{count:63,enforced:63,baselineCount:48,shipmentTimeBasis:'UTC_MARKED_V1'},auditRemainingMs:3600000};
 A.checkReleaseHealth(health);
 for(const patch of [{checks:{count:48,enforced:48}},{checks:{count:61,enforced:61,baselineCount:48}},{checks:{...health.checks,shipmentTimeBasis:undefined}},{checks:{...health.checks,enforced:62}},{externalServices:true},{target:{...S.TARGET,host:'localhost'}},{releaseVersion:'commerce-completion-7d-v1'},{auditRemainingMs:0},{auditRemainingMs:undefined},{auditRemainingMs:3600001}])assert.throws(()=>A.checkReleaseHealth({...health,...patch}),{code:'LOCAL_RELEASE_BACKEND_REQUIRED'});
});
test('mall devserver accepts only the post-033 enforced CHECK profile',()=>{
 const health={mode:'PHASE4_LOCAL_RELEASE_INTERACTIVE',readOnly:false,externalServices:false,pointsEnabled:true,releaseVersion:'commerce-completion-8d-v2',target:S.TARGET,
  checks:{count:75,enforced:75,baselineCount:48,shipmentTimeBasis:'UTC_MARKED_V1',bookingSchema:'BOOKING_029_031_V1',mallSchema:'POINTS_MALL_032_V1'},auditRemainingMs:3600000};
 A.checkReleaseHealth(health);
 for(const checks of [{...health.checks,enforced:74},{...health.checks,mallSchema:undefined},{...health.checks,count:73,enforced:73},{...health.checks,bookingSchema:undefined},{...health.checks,mallSchema:'unknown'},{...health.checks,count:null,enforced:null,mallSchema:'unknown'}])assert.throws(()=>A.checkReleaseHealth({...health,checks}),{code:'LOCAL_RELEASE_BACKEND_REQUIRED'});
});
test('Express release bind requires post-033 enforced checks and verified UTC basis before listen',async()=>{
 const proof={readOnly:true,releaseVersion:'commerce-completion-8d-v2',identity:{uuid:S.TARGET.uuid,port:33386,db:S.TARGET.database,account:S.TARGET.user+'@127.0.0.1'},checks:{count:63,enforced:63,shipmentTimeBasis:'UTC_MARKED_V1'}};
 let listens=0;const server=new(require('node:events').EventEmitter)(),app={listen(port,host,cb){listens++;assert.equal(port,3000);assert.equal(host,'127.0.0.1');queueMicrotask(cb);return server;}};
 for(const checks of [{count:61,enforced:61,shipmentTimeBasis:'UTC_MARKED_V1'},{count:63,enforced:62,shipmentTimeBasis:'UTC_MARKED_V1'},{count:63,enforced:63},{count:null,enforced:null,bookingSchema:'unknown',shipmentTimeBasis:'UTC_MARKED_V1'}])assert.throws(()=>S.listenVerified(app,{...proof,checks}),{code:'PREFLIGHT_REQUIRED'});
 assert.throws(()=>S.listenVerified(app,{...proof,releaseVersion:'commerce-completion-7d-v1',checks:{count:48,enforced:48}}),{code:'PREFLIGHT_REQUIRED'});
 assert.equal(listens,0);assert.equal(await S.listenVerified(app,proof),server);assert.equal(listens,1);
});
test('all post-033 named checks, time basis columns, NULL guards and both audit triggers must be present',async()=>{
 const baseline=require('../../verification/mysql/phase4-schema-static.json').tables.flatMap(t=>t.checks),names=[...baseline,...Store.CHECKS,...TIME_CHECKS.map(x=>x[1])];
 const c={async query(sql){
  if(sql.startsWith('SELECT CONSTRAINT_NAME,ENFORCED'))return [names.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'}))];
  if(sql.startsWith('SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE'))return [[
   ...[['orders','shipped_at','datetime(3)'],['shipments','source','varchar(32)'],['shipments','status_updated_at','datetime(3)']].map(([TABLE_NAME,COLUMN_NAME,COLUMN_TYPE])=>({TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE:'YES',COLUMN_DEFAULT:null,...(COLUMN_NAME==='source'?{CHARACTER_SET_NAME:'ascii',COLLATION_NAME:'ascii_bin'}:{})})),
   ...TIME_CHECKS.map(([TABLE_NAME,,field])=>({TABLE_NAME,COLUMN_NAME:field+'_basis',COLUMN_TYPE:"enum('UTC')",IS_NULLABLE:'YES',COLUMN_DEFAULT:null}))
  ]];
  if(sql.startsWith('SELECT t.TABLE_NAME,t.CONSTRAINT_NAME'))return [timeDefinitions()];
  if(sql.includes('FROM information_schema.COLUMNS'))return [Object.entries(Store.CONTRACT).flatMap(([TABLE_NAME,names])=>names.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})))];
  if(sql.includes('k.CHECK_CLAUSE'))return [[...Store.CHECKS.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'})),{CONSTRAINT_NAME:'chk_points_lot_values',ENFORCED:'YES',CHECK_CLAUSE:'expires_at IS NOT NULL'}]];
  if(sql.includes('FROM commerce_audit_trigger_metadata'))return [[...['UPDATE','DELETE'].map(event=>({TRIGGER_NAME:'commerce_audit_no_'+event.toLowerCase(),ACTION_TIMING:'BEFORE',EVENT_MANIPULATION:event,EVENT_OBJECT_TABLE:'commerce_admin_audit',ACTION_ORIENTATION:'ROW',ACTION_STATEMENT:"BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END"}))]];
  throw Error('Unexpected metadata SQL');
 }};
 assert.deepEqual(await checks(c),{count:63,enforced:63,baselineCount:48,shipmentTimeBasis:'UTC_MARKED_V1'});
 // Composition-only mock: full booking metadata validators have separate backend tests.
 const booking=require('../../backend/services/service-booking-requests'),originalSchema=booking.schema;let bookingChecks=0;
 names.push(...require('./release-checks.cjs').BOOKING_CHECKS);
 try{booking.schema=async connection=>{assert.equal(connection,c);bookingChecks++;};
  assert.equal((await checks(c,{booking:true})).bookingSchema,'BOOKING_029_031_V1');assert.equal(bookingChecks,1);
  await assert.rejects(checks(c),{code:'RELEASE_CHECKS_NOT_VERIFIED'});
 }finally{booking.schema=originalSchema;names.splice(-5);}
 await assert.rejects(checks(c,{booking:true}),{code:'RELEASE_CHECKS_NOT_VERIFIED'});
 await assert.rejects(checks({query:async()=>[names.slice(1).map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'}))]}),{code:'RELEASE_CHECKS_NOT_VERIFIED'});
 for(const mutate of [rows=>rows.pop(),rows=>rows[0].ENFORCED='NO',rows=>rows.push({...rows[0],CONSTRAINT_NAME:'unexpected'})]){
  const rows=names.map(CONSTRAINT_NAME=>({CONSTRAINT_NAME,ENFORCED:'YES'}));mutate(rows);
  await assert.rejects(checks({query:async()=>[rows]}),{code:'RELEASE_CHECKS_NOT_VERIFIED'});
 }
});
test('booking is explicitly enabled only on the reviewed local release profile',()=>{
 const cfg=S.config(tag,{SERVICE_SLOTS_ENABLED:'true',LINE_LIFF_BOOKING_APPROVED:'true'});assert.equal(cfg.env.SERVICE_SLOTS_ENABLED,undefined);
 cfg.booking=true;I.configureRelease(cfg);assert.equal(cfg.env.SERVICE_SLOTS_ENABLED,'true');assert.equal(cfg.env.SERVICE_BOOKING_REQUESTS_ENABLED,'true');assert.equal(cfg.env.LINE_LIFF_BOOKING_APPROVED,'false');
 const child=require('node:child_process').spawnSync(process.execPath,[require.resolve('./server.cjs'),'--start','--run-tag',tag,'--interactive','--release','--admin-audit-review','--booking'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:S.cleanEnvironment(process.env),timeout:5000});
 assert.ifError(child.error);assert.equal(child.status,1);assert.equal(JSON.parse(child.stderr).code,'LOCAL_TTY_REQUIRED');
});
test('booking Angular health requires post-033 checks and schema marker',()=>{
 const health={mode:'PHASE4_LOCAL_RELEASE_INTERACTIVE',readOnly:false,externalServices:false,pointsEnabled:true,releaseVersion:'commerce-completion-8d-v2',target:S.TARGET,checks:{count:68,enforced:68,baselineCount:48,shipmentTimeBasis:'UTC_MARKED_V1',bookingSchema:'BOOKING_029_031_V1'},auditRemainingMs:3600000};
 A.checkReleaseHealth(health);
 for(const patch of [{count:66,enforced:66},{count:68,enforced:67},{bookingSchema:undefined}])assert.throws(()=>A.checkReleaseHealth({...health,checks:{...health.checks,...patch}}),{code:'LOCAL_RELEASE_BACKEND_REQUIRED'});
});
function timeDefinitions(){return TIME_CHECKS.map(([TABLE_NAME,CONSTRAINT_NAME,field])=>({TABLE_NAME,CONSTRAINT_NAME,ENFORCED:'YES',CHECK_CLAUSE:`((\`${field}_basis\` is null) or ((\`${field}_basis\` = _utf8mb4'UTC') and (\`${field}\` is not null)))`}));}
test('same constraint count cannot conceal wrong table, disabled or weakened time CHECK',()=>{
 assertTimeChecks(timeDefinitions());
 for(const mutate of [r=>r.pop(),r=>r.push({...r[0]}),r=>r[0].TABLE_NAME='other',r=>r[0].ENFORCED='NO',r=>r[0].CHECK_CLAUSE+=' OR 1=1',r=>r[0].CHECK_CLAUSE=r[0].CHECK_CLAUSE.replace('is not null','is null')]){const rows=timeDefinitions();mutate(rows);assert.throws(()=>assertTimeChecks(rows),{code:'SHIPMENT_TIME_CHECKS_NOT_VERIFIED'});}
});
test('observed Big5 UTC literal spelling matches only the same complete CHECK logic',()=>{
 for(const literal of ["_big5'UTC'","_big5\\'UTC\\'"]){
  const rows=timeDefinitions().map(r=>({...r,CHECK_CLAUSE:r.CHECK_CLAUSE.replace("_utf8mb4'UTC'",literal)}));
  assertTimeChecks(rows);
  const weakened=structuredClone(rows);weakened[0].CHECK_CLAUSE+=' OR 1=1';
  assert.throws(()=>assertTimeChecks(weakened),{code:'SHIPMENT_TIME_CHECKS_NOT_VERIFIED'});
  const wrongLiteral=structuredClone(rows);wrongLiteral[0].CHECK_CLAUSE=wrongLiteral[0].CHECK_CLAUSE.replace('UTC','LOCAL');
  assert.throws(()=>assertTimeChecks(wrongLiteral),{code:'SHIPMENT_TIME_CHECKS_NOT_VERIFIED'});
 }
});
test('local mailbox keeps full eight-digit email verification and never accepts real recipients',async()=>{
 const mailbox=createMailbox(tag),to=tag.toLowerCase()+'-changed@example.invalid';
 await mailbox.sendMail({to,text:'您的驗證碼為 00123456'});assert.equal(mailbox.read()[0].code,'00123456');
 await mailbox.sendMail({to,subject:'會員 Email 已變更通知'});
 await assert.rejects(mailbox.sendMail({to:'real@example.com',text:'您的驗證碼為 00123456'}));
 assert.equal(mailbox.read().length,2);
});
test('release CLI cannot reach MySQL in a non-interactive terminal',()=>{
 const child=require('node:child_process').spawnSync(process.execPath,[require.resolve('./server.cjs'),'--start','--run-tag',tag,'--interactive','--release','--fixtures'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:S.cleanEnvironment(process.env),timeout:5000});
 assert.ifError(child.error);assert.equal(child.status,1);assert.equal(child.stdout,'');assert.deepEqual(JSON.parse(child.stderr),{status:'BLOCKED',code:'LOCAL_TTY_REQUIRED'});
});
test('admin startup-review profile remains explicit and cannot connect without a local TTY',()=>{
 for(const args of [['--start','--run-tag',tag,'--interactive','--release','--admin-audit-review'],['--start','--run-tag',tag,'--interactive','--admin-audit-review']]){
  const child=require('node:child_process').spawnSync(process.execPath,[require.resolve('./server.cjs'),...args],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:S.cleanEnvironment(process.env),timeout:5000});
  assert.ifError(child.error);assert.equal(child.status,1);assert.equal(child.stdout,'');assert.equal(JSON.parse(child.stderr).code,args.includes('--release')?'LOCAL_TTY_REQUIRED':'ARGUMENTS');
 }
});
test('new read-only check has a connection-free plan and cannot accept credentials from pipes',()=>{
 const spawn=args=>require('node:child_process').spawnSync(process.execPath,[require.resolve('./check-startup-audit.cjs'),...args],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:S.cleanEnvironment(process.env),timeout:5000});
 const plan=spawn(['--plan']);assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const check=spawn(['--check']);assert.equal(check.status,1);assert.equal(check.stdout,'');assert.equal(JSON.parse(check.stderr).code,'LOCAL_TTY_REQUIRED');
});
test('Express expiration revokes review, closes listeners/connections and never cleans up data',async()=>{
 const server=new(require('node:events').EventEmitter)(),scheduled=[],logs=[];let revoked=0,closed=0,allClosed=0,ended=0,exitCode;
 server.close=cb=>{closed++;server.emit('close');cb();};server.closeAllConnections=()=>{allClosed++;};
 S.armAuditExpiry(server,{end:async()=>{ended++;}}, {},{remaining:()=>1234,revoke(){revoked++;}},{schedule(fn,ms){const timer={fn,ms,unref(){}};scheduled.push(timer);return timer;},cancel(){},exit:code=>exitCode=code,log:entry=>logs.push(entry)});
 assert.equal(scheduled[0].ms,1234);scheduled[0].fn();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(revoked,1);assert.equal(closed,1);assert.equal(allClosed,1);assert.equal(ended,1);assert.equal(exitCode,0);assert.equal(logs[0].cleanup,false);assert.equal(logs[0].code,'LOCAL_AUDIT_REVIEW_EXPIRED');assert.equal(scheduled[1].ms,5000);
});
test('Angular expiry stops Architect instead of keeping the devserver alive after successful builds',async()=>{
 const signals=new(require('node:events').EventEmitter)();let observer,expire,stops=0,cleared=0;
 const run={output:{subscribe(o){observer=o;return {unsubscribe(){}};}},async stop(){stops++;}};
 const pending=A.keepServing(run,signals,{timeoutMs:1234,schedule(fn,ms){assert.equal(ms,1234);expire=fn;return 1;},cancel(){cleared++;}});
 observer.next({success:true});expire();await assert.rejects(pending,{code:'LOCAL_AUDIT_REVIEW_EXPIRED'});assert.equal(stops,1);assert.equal(cleared,1);assert.equal(signals.listenerCount('SIGINT'),0);
});
