'use strict';
// Offline review only: this module never creates users or issues grants.
const App=require('./p4d-app-readonly.cjs');
function plan(){
 const grants=Object.entries(App.expectedGrants('foundation')).map(([object,privileges])=>({
  object,privileges,sql:'GRANT '+privileges+' ON `'+App.TARGET.schema+'`.`'+object+'` TO `cosmetic_p4d_app`@`127.0.0.1`',
 }));
 return {status:'PLAN_ONLY',target:App.TARGET,grants,
  createAccount:'Dedicated local account only; password must be entered securely, not included in SQL preview.',
  limitations:['No schema-level or global grants','No UPDATE, DELETE, DDL, or GRANT OPTION','Foundation initialization only; not full website privileges'],
  databaseConnected:false,databaseWrites:false,websiteStarted:false};
}
if(require.main===module){
 if(process.argv.length===2||process.argv.length===3&&process.argv[2]==='--plan')console.log(JSON.stringify(plan(),null,2));
 else{console.error(JSON.stringify({status:'STOPPED',code:'P4D_ACCOUNT_PLAN_ONLY'}));process.exitCode=1;}
}
module.exports={plan};
