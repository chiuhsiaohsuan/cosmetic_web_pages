'use strict';
// One-time fixture preparation for the already-created, TCP-disabled 33308 instance.
// Reuses the approved schema, exact grants and existing 27-case runner. No retry.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const mysql=require('../node_modules/mysql2/promise');
const schema=require('../../verification/initialize-member-synthetic.cjs');
const it=require('./member-innodb.cjs');
const root=path.resolve(__dirname,'../../tmp/mysql8-member-innodb');
const source=path.resolve(__dirname,'../../tmp/mysql8-p3-recovery-work');
const digest='d36b7c102702626511c96836a2cdf469fc62fb9959c768b47b87a3df189fb548';
async function bootstrap(input){
 let connection,stage='bootstrap_identity',partial=false;
 try{
  it.assertTarget(input);assert.equal(input.approved,true);assert.equal(input.seedUser,'root');
  assert.ok(typeof input.seedPassword==='string'&&input.seedPassword.length>=16);
  assert.ok([input.roPassword,input.appPassword].every(p=>typeof p==='string'&&p.length>=24));
  assert.equal(new Set([input.seedPassword,input.roPassword,input.appPassword]).size,3);
  const sql=fs.readFileSync(path.join(source,'member-schema.sql'),'utf8');
  assert.equal(crypto.createHash('sha256').update(sql).digest('hex'),digest);
  const original=JSON.parse(fs.readFileSync(path.join(source,'schema-export-before.json'),'utf8'));
  const approved=JSON.parse(fs.readFileSync(path.join(source,'schema-export-result.json'),'utf8'));
  assert.equal(approved.status,'SCHEMA_EXPORT_PASS');assert.equal(approved.sha256,digest);
  assert.ok(!fs.existsSync(path.join(root,'member-session-result.json')));
  connection=await mysql.createConnection({socketPath:'\\\\.\\pipe\\CosmeticMember33308Bootstrap',user:'root',password:'',connectTimeout:5000,multipleStatements:false});
  const q=(sql,args)=>connection.query({sql,timeout:10000},args);
  const [[s]]=await q('SELECT VERSION() AS version,@@server_uuid AS uuid,@@datadir AS datadir,@@skip_networking AS skip_networking,CURRENT_USER() AS account');
  assert.equal(s.version,'8.4.11');assert.equal(s.uuid,input.serverUuid);assert.notEqual(s.uuid,'ec5a8106-cc6d-11f1-9085-bcfce7f2591c');
  assert.equal(Number(s.skip_networking),1);assert.equal(s.account,'root@localhost');
  assert.equal(fs.realpathSync(s.datadir).replace(/[\\/]+$/,''),fs.realpathSync(it.DATADIR));
  const [others]=await q("SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('mysql','information_schema','performance_schema','sys')");assert.equal(others.length,0);
  const [accounts]=await q("SELECT User FROM mysql.user WHERE User IN ('mem_ro_64c9ab31','mem_app_64c9ab31')");assert.equal(accounts.length,0);
  stage='new_credentials';partial=true;
  await q("ALTER USER 'root'@'localhost' IDENTIFIED BY ?",[input.seedPassword]);
  stage='schema_import';
  const statements=schema.splitSQL(sql);assert.equal(statements.length,28);assert.equal(statements.filter(s=>s.startsWith('CREATE TABLE ')).length,23);
  for(const statement of statements){assert.match(statement,/^(SET NAMES utf8mb4|SET FOREIGN_KEY_CHECKS=[01]|CREATE DATABASE |USE |CREATE TABLE )/);await q(statement);}
  stage='schema_validation';
  const actual=await schema.readAccountSchema(q);assert.deepEqual(schema.validateAccountSchema(actual),[]);assert.deepEqual(actual,original.schema);
  stage='accounts';
  const plan=schema.accountPlan();assert.equal(plan.creates.length,2);assert.equal(plan.grants.length,38);
  for(const create of plan.creates)await q(create,[create===schema.SQL.createReadonly?input.roPassword:input.appPassword]);
  for(const grant of plan.grants)await q(grant);
  for(const user of [schema.RO,schema.APP]){const rights=await schema.accountPrivileges(q,{user,host:'127.0.0.1'});const diff=schema.privilegeDifferences(rights,plan);assert.equal(diff.forbidden,false);assert.deepEqual(diff.missing,[]);assert.deepEqual(diff.extra,[]);}
  stage='bootstrap_shutdown';await q('SHUTDOWN');connection.destroy();connection=null;
  const deadline=Date.now()+25000;
  while(fs.existsSync(path.join(root,'member-33308.pid'))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,200));
  assert.ok(!fs.existsSync(path.join(root,'member-33308.pid')));
  const log=path.join(root,'member-33308.err.log');assert.ok(fs.readFileSync(log,'utf8').includes('Shutdown complete'));
  const offset=fs.statSync(log).size;
  stage='tcp_start';
  const alias='C:/Users/user/AppData/Local/Temp/cosmetic-p3-readonly-link';
  assert.equal(fs.realpathSync(alias+'/mysql8-member-innodb/data'),fs.realpathSync(it.DATADIR));
  // Exactly one TCP start after the planned, verified bootstrap shutdown.
  const child=spawn(alias+'/mysql8/mysql-8.4.11-winx64/bin/mysqld.exe',['--defaults-file='+alias+'/mysql8-member-innodb/my.ini','--skip-networking=OFF'],{windowsHide:true,stdio:'ignore',detached:true});
  let startError=false;child.on('error',()=>{startError=true;});child.unref();
  let ready=false;
  for(let n=0;n<125;n++){if(startError)break;const text=fs.readFileSync(log,'utf8').slice(offset);if(/ready for connections.*port: 33308/.test(text)){ready=true;break;}if(/\[ERROR\]/.test(text))break;await new Promise(r=>setTimeout(r,200));}
  assert.equal(ready,true);
  stage='existing_27_tests';
  const result=await it.run(input,mysql);
  result.environment={port:33308,uuidMasked:s.uuid.slice(0,8)+'...'+s.uuid.slice(-4),schemaImported:true,tableCount:23,zeroBaselineVerified:true,exactGrantsVerified:true,schemaSha256:digest};
  fs.writeFileSync(path.join(root,'member-session-result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  return result;
 }catch(e){
  const result={status:'FAIL',failedStage:stage,errorClass:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:'BOOTSTRAP_ASSERTION_FAILED',partialArtifactsMayExist:partial,pass:0,fail:0,notRun:27,automaticRetry:false,automaticCleanup:false,lineApiCalled:false,realMailSent:false};
  try{fs.writeFileSync(path.join(root,'member-session-result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});}catch{}
  return result;
 }finally{if(connection)connection.destroy();for(const k of ['seedPassword','roPassword','appPassword'])input[k]=null;}
}
module.exports={bootstrap};
