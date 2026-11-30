'use strict';
// Verify the committed synthetic foundation in a read-only consistent snapshot.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const Ready=require('./p4d-readiness.cjs'),App=require('./p4d-app-readonly.cjs');
const LOCK=path.join(__dirname,'..','..','.tmp','phase4-p4d','foundation.lock');
const TAG='WEB-8908cddd894df5e6';
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function validateRecord(r){
 const ids=r?.ids;
 need(r?.status==='ACK'&&r.tag===TAG&&ids&&['admin','member','division','pointsRule'].every(k=>typeof ids[k]==='string'&&/^[1-9]\d*$/.test(ids[k]))&&ids.admin!==ids.member,'P4D_FOUNDATION_ACK_REQUIRED');
 return r;
}
function record(){return validateRecord(JSON.parse(fs.readFileSync(LOCK,'utf8')));}
async function inspect(connection,owner,ack,validators={app:App.inspect,owner:Ready.inspect,report:Ready.migrationReport}){
 validateRecord(ack);
 const ownerResult=await validators.owner(owner,validators.report());
 need(Number(ownerResult.beautyDivisions)===1&&Number(ownerResult.activePointsRules)===1,'P4D_FOUNDATION_OWNER_STATE_MISMATCH');
 await validators.app(connection,{profile:'existing-readonly',auditOwner:owner});
 const c=Ready.readOnly(connection);
 for(const table of App.TABLES){
  need(/^[a-z_]+$/.test(table),'P4D_FOUNDATION_TABLE_INVALID');
  const [[r]]=await c.query('SELECT COUNT(*) AS n FROM `'+table+'`');
  const expected=table==='users'?2:['business_divisions','points_rules'].includes(table)?1:0;
  need(r&&String(r.n)===String(expected),'P4D_FOUNDATION_TABLE_COUNTS_MISMATCH');
 }
 const [users]=await c.query('SELECT CAST(id AS CHAR) AS id,name,email,role,status,is_deleted,auth_version FROM users ORDER BY id');
 need(users.length===2&&['admin','member'].every(role=>users.some(r=>String(r.id)===ack.ids[role]&&r.name===TAG+'-'+role&&r.email===TAG.toLowerCase()+'-'+role+'@example.invalid'&&r.role===role&&r.status==='active'&&Number(r.is_deleted)===0&&Number(r.auth_version)===0)),'P4D_FOUNDATION_USERS_MISMATCH');
 const [divisions]=await c.query('SELECT CAST(id AS CHAR) AS id,code,name,is_active,show_in_nav,CAST(updated_by AS CHAR) AS updated_by FROM business_divisions');
 need(divisions.length===1&&String(divisions[0].id)===ack.ids.division&&divisions[0].code==='beauty'&&divisions[0].name===TAG+'-beauty'&&Number(divisions[0].is_active)===1&&Number(divisions[0].show_in_nav)===1&&String(divisions[0].updated_by)===ack.ids.admin,'P4D_FOUNDATION_DIVISION_MISMATCH');
 const [rules]=await c.query('SELECT CAST(id AS CHAR) AS id,name,status,earn_points,per_amount,min_order_amount,grant_event,maturity_days,CAST(created_by AS CHAR) AS created_by,activated_at FROM points_rules');
 need(rules.length===1&&String(rules[0].id)===ack.ids.pointsRule&&rules[0].name===TAG+'-points'&&rules[0].status==='active'&&Number(rules[0].earn_points)===1&&Number(rules[0].per_amount)===1&&Number(rules[0].min_order_amount)===0&&rules[0].grant_event==='order_completed'&&Number(rules[0].maturity_days)===8&&String(rules[0].created_by)===ack.ids.admin&&rules[0].activated_at!=null,'P4D_FOUNDATION_RULE_MISMATCH');
 return {status:'P4D_FOUNDATION_ROWS_VERIFIED',tag:TAG,tables:App.TABLES.length,users:2,divisions:1,activeRules:1,otherRows:0,databaseWrites:false,websiteStarted:false};
}
async function main(args){
 if(args.length===0||args.length===1&&args[0]==='--plan')return {status:'PLAN_ONLY',target:Ready.TARGET.schema,databaseConnected:false,databaseWrites:false};
 need(args.length===1&&args[0]==='--check','P4D_FOUNDATION_VERIFY_ARGUMENTS');
 need(!process.env.NODE_OPTIONS&&process.execArgv.length===0&&process.stdin.isTTY&&process.stdout.isTTY,'P4D_FOUNDATION_VERIFY_TTY_REQUIRED');
 const ack=record(),prompt=require('../../backend/services/terminal-password'),mysql=createRequire(path.join(__dirname,'..','..','backend','package.json'))('mysql2/promise'),t=Ready.TARGET;
 let ownerPassword=await prompt('P4-4D schema owner password (hidden): ');
 let appPassword=await prompt('Existing local APP password (hidden): '),owner,app;
 try{
  const options={host:t.host,port:t.port,database:t.schema,multipleStatements:false,connectTimeout:5000,charset:'utf8mb4',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true};
  owner=await mysql.createConnection({...options,user:'cosmetic_p4d_schema_owner',password:ownerPassword});ownerPassword=null;
  await owner.query('SET SESSION TRANSACTION READ ONLY');
  app=await mysql.createConnection({...options,user:'cosmetic_phase4_app',password:appPassword});appPassword=null;
  await app.query('SET SESSION TRANSACTION READ ONLY');
  await app.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await app.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  return await inspect(app,owner,ack);
 }finally{ownerPassword=null;appPassword=null;if(owner)owner.destroy();if(app)app.destroy();}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.error(JSON.stringify({status:'STOPPED',code:/^[A-Za-z0-9_-]{1,100}$/.test(e?.code||'')?e.code:'P4D_FOUNDATION_VERIFY_FAILED',databaseWrites:false,retryAllowed:false}));process.exitCode=1;
});
module.exports={record,validateRecord,inspect,main};
