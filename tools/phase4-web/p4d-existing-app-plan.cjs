'use strict';
// Offline preview only. Existing old-schema grants remain unchanged.
const App=require('./p4d-app-readonly.cjs'),OLD=require('../phase4-simple/run.cjs').TARGET;
function plan(){
 const recipient=' TO `'+OLD.user+'`@`127.0.0.1`';
 const grants=Object.entries(App.expectedGrants('foundation')).map(([object,privileges])=>({
  object,privileges,sql:'GRANT '+privileges+' ON `'+App.TARGET.schema+'`.`'+object+'`'+recipient,
 }));
 return {status:'PLAN_ONLY',account:OLD.user+'@127.0.0.1',oldSchema:OLD.database,newSchema:App.TARGET.schema,
  retainsOldSchemaDml:true,grants,
  limitations:['Account can access both test schemas','Requires existing administrator with grant option','Foundation initialization only; not full website privileges'],
  createsAccount:false,containsPassword:false,databaseConnected:false,databaseWrites:false,websiteStarted:false};
}
if(require.main===module){
 if(process.argv.length===2||process.argv.length===3&&process.argv[2]==='--plan')console.log(JSON.stringify(plan(),null,2));
 else{console.error(JSON.stringify({status:'STOPPED',code:'P4D_EXISTING_APP_PLAN_ONLY'}));process.exitCode=1;}
}
module.exports={plan};
