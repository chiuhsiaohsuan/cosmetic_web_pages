'use strict';
const fs=require('node:fs'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const {ROOT,TARGET,CSP,need,cleanEnvironment,applyEnvironment}=require('./server.cjs');
function options(){
 const workspace=JSON.parse(fs.readFileSync(path.join(ROOT,'angular.json'),'utf8'));
 need(workspace.projects.cosmetic.architect.build.configurations['feature-local'].fileReplacements.some(r=>r.with==='src/enviroments/enviroment.local.ts'),'LOCAL_ANGULAR_CONFIGURATION_REQUIRED');
 const proxy=JSON.parse(fs.readFileSync(path.join(ROOT,'proxy.conf.json'),'utf8'));need(Object.keys(proxy).length===2&&['/api','/uploads'].every(k=>proxy[k].target==='http://127.0.0.1:3000'),'LOCAL_PROXY_REQUIRED');
 return {host:'127.0.0.1',port:4200,open:false,ssl:false,allowedHosts:['127.0.0.1'],proxyConfig:path.join(ROOT,'proxy.conf.json'),headers:{'Content-Security-Policy':CSP,'Referrer-Policy':'no-referrer'}};
}
function checkHealth(health){need((health.mode==='PHASE4_LOCAL_READ_ONLY'&&health.readOnly===true||health.mode==='PHASE4_LOCAL_INTERACTIVE'&&health.readOnly===false&&health.externalServices===false&&health.pointsEnabled===false)&&health.target.host===TARGET.host&&health.target.port===TARGET.port&&health.target.database===TARGET.database&&health.target.user===TARGET.user&&health.target.uuid===TARGET.uuid&&health.checks.count===48&&health.checks.enforced===48,'LOCAL_BACKEND_REQUIRED');}
function checkReleaseHealth(health){const expected=require('./release-checks.cjs').expectedReleaseCount(health.checks);need(expected!==null&&health.mode==='PHASE4_LOCAL_RELEASE_INTERACTIVE'&&health.readOnly===false&&health.externalServices===false&&health.pointsEnabled===true&&health.releaseVersion===require('../../backend/services/commerce-policy').VERSION&&health.target.host===TARGET.host&&health.target.port===TARGET.port&&health.target.database===TARGET.database&&health.target.user===TARGET.user&&health.target.uuid===TARGET.uuid&&health.checks.count===expected&&health.checks.enforced===health.checks.count&&health.checks.baselineCount===48&&health.checks.shipmentTimeBasis==='UTC_MARKED_V1'&&Number.isFinite(health.auditRemainingMs)&&health.auditRemainingMs>0&&health.auditRemainingMs<=3600000,'LOCAL_RELEASE_BACKEND_REQUIRED');}
async function keepServing(run,signals=process,{timeoutMs,schedule=setTimeout,cancel=clearTimeout}={}){
 let subscription,stop,timer;
 try{
  await new Promise((resolve,reject)=>{
   stop=()=>resolve();signals.once('SIGINT',stop);signals.once('SIGTERM',stop);
   if(timeoutMs!==undefined)timer=schedule(()=>reject(Object.assign(Error('Local audit review expired'),{code:'LOCAL_AUDIT_REVIEW_EXPIRED'})),Math.max(0,timeoutMs));
   subscription=run.output.subscribe({
    // Architect.result resolves after the first build, not server shutdown.
    next:result=>{if(!result.success)reject(Object.assign(Error('Local build failed'),{code:'LOCAL_BUILD_FAILED'}));},
    error:reject,complete:resolve,
   });
  });
 }finally{
  signals.removeListener('SIGINT',stop);signals.removeListener('SIGTERM',stop);
  if(timer!==undefined)cancel(timer);
  subscription?.unsubscribe();await run.stop();
 }
}
async function main(args){
 const overrides=options();if(args.length===0||args.length===1&&args[0]==='--plan'){console.log(JSON.stringify({mode:'PLAN_ONLY',target:'cosmetic:serve:feature-local',options:overrides},null,2));return;}
 const release=args.length===2&&args[1]==='--release';need((args.length===1||release)&&args[0]==='--start','ARGUMENTS');need(!process.env.NODE_OPTIONS&&process.execArgv.length===0,'PRELOAD_FORBIDDEN');
 // Disable CLI prompts: an occupied port must fail, never select another port.
 applyEnvironment(cleanEnvironment(process.env,{NODE_ENV:'development',NG_CLI_ANALYTICS:'false',NG_FORCE_TTY:'0'}));
 const healthStarted=performance.now(),response=await fetch('http://127.0.0.1:3000/api/health',{redirect:'error',signal:AbortSignal.timeout(5000)});need(response.ok,'LOCAL_BACKEND_REQUIRED');const health=await response.json();(release?checkReleaseHealth:checkHealth)(health);const deadline=release?healthStarted+health.auditRemainingMs:null;
 // Existing Angular Architect/dev-server; overrides stay in memory, angular.json unchanged.
 const localRequire=require('node:module').createRequire(path.join(ROOT,'package.json'));
 const {workspaces,schema}=localRequire('@angular-devkit/core'),{NodeJsSyncHost}=localRequire('@angular-devkit/core/node');
 const {Architect}=localRequire('@angular-devkit/architect'),{WorkspaceNodeModulesArchitectHost}=localRequire('@angular-devkit/architect/node');
 const {workspace}=await workspaces.readWorkspace(ROOT,workspaces.createWorkspaceHost(new NodeJsSyncHost()));
 const registry=new schema.CoreSchemaRegistry();registry.addPostTransform(schema.transforms.addUndefinedDefaults);
 const architect=new Architect(new WorkspaceNodeModulesArchitectHost(workspace,ROOT),registry);
 const run=await architect.scheduleTarget({project:'cosmetic',target:'serve',configuration:release?'release-local':'feature-local'},overrides);
 await keepServing(run,process,release?{timeoutMs:Math.max(0,deadline-performance.now())}:{});
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'BLOCKED',code:e.code||'LOCAL_ANGULAR_START_FAILED'}));process.exitCode=1;});
module.exports={options,checkHealth,checkReleaseHealth,keepServing};
