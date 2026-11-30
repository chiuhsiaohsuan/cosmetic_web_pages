'use strict';
// Offline fixture specification only. No database connection, grants, or execution.
const Rules=require('../../backend/services/points-rules');
const Earn=require('../../backend/services/points-earn-policy');
const COLUMNS=Object.freeze({
 users:Object.freeze(['name','email','password','role','status','is_deleted','auth_version']),
 business_divisions:Object.freeze(['code','name','is_active','show_in_nav','updated_by','created_at','updated_at']),
 points_rules:Object.freeze(['name','status','earn_points','per_amount','min_order_amount','grant_event','maturity_days','created_by','created_at','activated_at']),
});
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function insert(table,values){
 const cols=COLUMNS[table];need(cols&&values.length===cols.length,'P4D_FOUNDATION_STATEMENT_INVALID');
 const expressions=values.map(value=>value===UTC?'UTC_TIMESTAMP(3)':'?');
 return {sql:'INSERT INTO `'+table+'` ('+cols.map(c=>'`'+c+'`').join(',')+') VALUES ('+expressions.join(',')+')',params:values.filter(value=>value!==UTC)};
}
const UTC=Symbol('UTC_TIMESTAMP');
function validateTag(tag){need(typeof tag==='string'&&/^WEB-[a-f0-9]{16}$/.test(tag),'P4D_FOUNDATION_TAG_INVALID');}
function users(tag,hashes){
 validateTag(tag);
 need(hashes&&['admin','member'].every(role=>typeof hashes[role]==='string'&&/^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/.test(hashes[role])),'P4D_FOUNDATION_HASH_INVALID');
 return ['admin','member'].map(role=>insert('users',[tag+'-'+role,`${tag.toLowerCase()}-${role}@example.invalid`,hashes[role],role,'active',0,0]));
}
function foundation(tag,adminId){
 validateTag(tag);
 need(typeof adminId==='string'&&/^[1-9]\d{0,9}$/.test(adminId)&&BigInt(adminId)<=2147483647n,'P4D_FOUNDATION_ADMIN_INVALID');
 const rule=Rules.validateRule({name:tag+'-points',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8});
 return [
  insert('business_divisions',['beauty',tag+'-beauty',1,1,adminId,UTC,UTC]),
  insert('points_rules',[rule.name,'active',rule.earnPoints,rule.perAmount,rule.minOrderAmount,rule.grantEvent,rule.maturityDays,adminId,UTC,UTC]),
 ];
}
function plan(){
 return {status:'PLAN_ONLY',target:require('./p4d-app-readonly.cjs').TARGET.schema,
  fixtureCounts:{admin:1,member:1,beautyDivision:1,activePointsRule:1},
  pointPolicy:Earn.VERSION,insertColumns:COLUMNS,
  preconditions:['fresh synthetic-only schema','no existing users, divisions or points rules','verified P4-4D APP identity and exact grants','explicit fixture authorization','exclusive run and persistent one-shot record'],
  databaseConnected:false,databaseWrites:false,websiteStarted:false};
}
if(require.main===module){
 if(process.argv.length===2||process.argv.length===3&&process.argv[2]==='--plan')console.log(JSON.stringify(plan(),null,2));
 else{console.error(JSON.stringify({status:'STOPPED',code:'P4D_FOUNDATION_PLAN_ONLY'}));process.exitCode=1;}
}
module.exports={COLUMNS,users,foundation,plan};
