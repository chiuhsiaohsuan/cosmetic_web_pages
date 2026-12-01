'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Verify=require('./p4d-foundation-verify.cjs');
const tag='WEB-8908cddd894df5e6',ack={status:'ACK',tag,ids:{admin:'1',member:'2',division:'1',pointsRule:'1'}};
const validators={app:async()=>{},owner:async()=>({beautyDivisions:1,activePointsRules:1}),report:()=>({})};
function fake({otherRows=false,badRule=false,badUser=false}={}){
 const calls=[];
 return {calls,async query(sql){
  calls.push(sql);
  if(sql.startsWith('SELECT COUNT(*)')){
   const table=/`([a-z_]+)`/.exec(sql)[1],n=table==='users'?2:['business_divisions','points_rules'].includes(table)?1:otherRows?1:0;
   return [[{n}]];
  }
  if(sql.includes(' FROM users '))return [['admin','member'].map((role,i)=>({id:String(i+1),name:tag+'-'+role,email:tag.toLowerCase()+'-'+role+'@example.invalid',role,status:badUser?'inactive':'active',is_deleted:0,auth_version:0}))];
  if(sql.includes(' FROM business_divisions'))return [[{id:'1',code:'beauty',name:tag+'-beauty',is_active:1,show_in_nav:1,updated_by:'1'}]];
  if(sql.includes(' FROM points_rules'))return [[{id:'1',name:tag+'-points',status:'active',earn_points:1,per_amount:1,min_order_amount:0,grant_event:'order_completed',maturity_days:badRule?7:8,created_by:'1',activated_at:'2026-11-15'}]];
  throw Error('unexpected query');
 }};
}
test('confirms exactly the intended rows without retrieving passwords',async()=>{
 const app=fake(),r=await Verify.inspect(app,{},ack,validators);
 assert.deepEqual(r,{status:'P4D_FOUNDATION_ROWS_VERIFIED',tag,tables:64,users:2,divisions:1,activeRules:1,otherRows:0,databaseWrites:false,websiteStarted:false});
 assert.ok(app.calls.every(sql=>/^(SELECT|SHOW) /i.test(sql)&&!/password/i.test(sql)));
});
test('fails for unexpected data, modified fixture or missing committed record',async()=>{
 for(const [fault,code]of [[{otherRows:true},'P4D_FOUNDATION_TABLE_COUNTS_MISMATCH'],[{badRule:true},'P4D_FOUNDATION_RULE_MISMATCH'],[{badUser:true},'P4D_FOUNDATION_USERS_MISMATCH']])
  await assert.rejects(Verify.inspect(fake(fault),{},ack,validators),{code});
 assert.throws(()=>Verify.validateRecord({...ack,status:'COMMITTING'}),{code:'P4D_FOUNDATION_ACK_REQUIRED'});
 assert.throws(()=>Verify.validateRecord({...ack,ids:{...ack.ids,member:'1'}}),{code:'P4D_FOUNDATION_ACK_REQUIRED'});
});
test('CLI is offline by default and rejects noninteractive credentials',()=>{
 const {spawnSync}=require('node:child_process'),file=require.resolve('./p4d-foundation-verify.cjs');
 const plan=spawnSync(process.execPath,[file,'--plan'],{encoding:'utf8'});assert.equal(plan.status,0);assert.equal(JSON.parse(plan.stdout).databaseConnected,false);
 const check=spawnSync(process.execPath,[file,'--check'],{stdio:['pipe','pipe','pipe'],encoding:'utf8',env:require('./server.cjs').cleanEnvironment(process.env)});
 assert.equal(check.status,1);assert.equal(JSON.parse(check.stderr).code,'P4D_FOUNDATION_VERIFY_TTY_REQUIRED');
});
