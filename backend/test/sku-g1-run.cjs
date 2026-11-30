'use strict';
// Explicit future single-Run entry. Default/--describe is entirely offline.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path');
const Pack=require('./sku-g1-schema.cjs'), M=require('./sku-g1-mysql.cjs'), F=require('./sku-g1-fixture.cjs');
function describe() {
  const p=Pack.loadPack(),{cases,blocked,contracts}=require('./sku-g1-cases.cjs');
  return {status:'PREPARED_REVIEW_ONLY_NO_MYSQL_RUN',artifactSha256:p.sqlFileSha256,testBundleSha256:M.bundleHash(),statements:p.statements.map(s=>({id:s.id,sha256:s.sha256,dependsOn:s.dependsOn,expectedFingerprintSha256:s.expectedFingerprintSha256})),cases:Pack.ids.map(id=>({id,implementation:cases[id]?'WIRED_INNODB_NOT_RUN':'BLOCKED',blocker:blocked[id]||null,contract:contracts[id]})),formalCategoryIdType:'UNKNOWN_BLOCKED',testOnlyApprovalRequired:true};
}
function evidenceWriter(root,directory,label) {
  M.assertOwned(directory,root);fs.mkdirSync(directory,{recursive:true});
  const stream=fs.openSync(path.join(directory,'g1-'+label+'-events.jsonl'),'ax');
  return {emit:event=>fs.writeSync(stream,JSON.stringify(event)+'\n'),close:()=>fs.closeSync(stream),directory};
}
async function applySchema(m,credentials) {
  const {runRoot,pack}=M.verifyPreconnect(m,'APPLY_G1_SCHEMA');
  const directory=M.assertOwned(m.new_evidence_dir,runRoot);fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(path.join(directory,'g1-schema-started.json'),JSON.stringify({at:new Date().toISOString(),artifact:pack.sqlFileSha256}),{flag:'wx'});
  const log=evidenceWriter(runRoot,directory,'schema'),checkpoints=[];let pool,c;
  try {
    pool=await M.openPool(m,credentials.schema,'schema',log.emit);c=await pool.getConnection();
    await Pack.assertFingerprint(c,{}); // must be a new empty allowlisted schema; never apply to existing DB
    for(const statement of pack.statements) {
      await c.query(statement.sql);
      const fingerprint=await Pack.assertFingerprint(c,statement.expectedFingerprint);
      const row={statementId:statement.id,sqlSha256:statement.sha256,...fingerprint};checkpoints.push(row);
      fs.writeFileSync(path.join(directory,'g1-schema-'+statement.id+'.json'),JSON.stringify(row,null,2),{flag:'wx'});
    }
    fs.writeFileSync(path.join(directory,'g1-schema-complete.json'),JSON.stringify({run_uuid:m.run_uuid,schema:m.approved_schema,runRoot,artifactSha256:pack.sqlFileSha256,checkpoints},null,2),{flag:'wx'});
    return {status:'SCHEMA_CHECKPOINTS_COMPLETED',statements:checkpoints.length};
  } catch(e) {log.emit({kind:'STOP_SCHEMA',code:e.code||'G1_FINGERPRINT_OR_ASSERTION_ERROR',sqlState:e.sqlState||null,completedStatements:checkpoints.map(x=>x.statementId)});throw e;}
  finally {c?.release();await pool?.end();log.close();} // operator must perform separately authorized normal server shutdown
}
async function runCases(m,credentials) {
  const {runRoot,pack}=M.verifyPreconnect(m,'RUN_G1_CASES');
  const proof=JSON.parse(fs.readFileSync(path.join(m.new_evidence_dir,'g1-schema-complete.json'),'utf8'));
  if(proof.run_uuid!==m.run_uuid||proof.schema!==m.approved_schema||proof.runRoot!==runRoot||proof.artifactSha256!==pack.sqlFileSha256||proof.checkpoints.length!==pack.statements.length)throw Error('G1 schema checkpoint evidence incomplete or from another Run');
  const directory=M.assertOwned(m.new_evidence_dir,runRoot);
  fs.writeFileSync(path.join(directory,'g1-cases-started.json'),JSON.stringify({at:new Date().toISOString(),bundle:M.bundleHash()}),{flag:'wx'});
  const log=evidenceWriter(runRoot,directory,'cases'),result=Pack.ids.map(id=>({id,status:'NOT RUN'}));
  const ctx={runRoot,uploadRoot:M.assertOwned(m.new_upload_dir,runRoot),emit:log.emit};
  const registry=require('./sku-g1-cases.cjs');
  try {
    for(const role of ['fixture','catalog','observer'])ctx[role]=await M.openPool(m,credentials[role],role,event=>ctx.emit(event));
    const c=await ctx.fixture.getConnection();try{await Pack.assertFingerprint(c,pack.statements.at(-1).expectedFingerprint);}finally{c.release();}
    await F.seed(ctx.fixture);
    for(const row of result) {
      if(registry.blocked[row.id]) {row.status='BLOCKED';row.reason=registry.blocked[row.id];fs.writeFileSync(path.join(directory,'g1-case-'+row.id+'.json'),JSON.stringify(row,null,2),{flag:'wx'});continue;}
      const start=new Date().toISOString();ctx.emit=event=>log.emit({caseId:row.id,...event});
      try {
        const fixture=await F.caseFixture(ctx,row.id);
        row.contract=registry.contracts[row.id];row.beforeFixtureRowsSha256=Pack.sha(await F.snapshot(ctx.fixture));
        await ctx.catalog.transaction(require('../services/sku-schema-contract').assertSchema);
        await registry.cases[row.id](ctx,fixture);
        row.afterFixtureRowsSha256=Pack.sha(await F.snapshot(ctx.fixture));
        row.status='PASS';row.startedAt=start;row.completedAt=new Date().toISOString();
      } catch(e) {
        row.status='FAIL';row.code=e.code||'G1_ASSERTION_OR_SCHEMA_ERROR';row.sqlState=e.sqlState||null;
        for(const role of ['fixture','catalog','observer'])ctx[role].stop();
        log.emit({kind:'STOP_CASE',caseId:row.id,code:row.code,sqlState:row.sqlState});
        fs.writeFileSync(path.join(directory,'g1-case-'+row.id+'.json'),JSON.stringify(row,null,2),{flag:'wx'});break;
      }
      fs.writeFileSync(path.join(directory,'g1-case-'+row.id+'.json'),JSON.stringify(row,null,2),{flag:'wx'});
    }
    return {status:result.some(r=>r.status==='FAIL')?'STOPPED':result.some(r=>r.status==='BLOCKED')?'INCOMPLETE_BLOCKED':'COMPLETED',cases:result};
  } finally {
    const endings=await Promise.allSettled(['fixture','catalog','observer'].map(role=>ctx[role]?.end()));
    fs.writeFileSync(path.join(directory,'g1-cases-result.json'),JSON.stringify({run_uuid:m.run_uuid,schema:m.approved_schema,runRoot,cases:result,original97MatrixUnchanged:true,serverShutdown:'OPERATOR_REQUIRED_NOT_PERFORMED_BY_RUNNER'},null,2),{flag:'wx'});log.close();
    if(endings.some(r=>r.status==='rejected'))throw Object.assign(Error('G1 pool closure or credential cleanup failed'),{code:'G1_DRIVER_CLEANUP_FAILED'});
  }
}
async function main(args) {
  if(args.length===0||args[0]==='--describe'){console.log(JSON.stringify(describe(),null,2));return;}
  if(!['--apply-reviewed-schema','--run-g1'].includes(args[0])||args.length!==2)throw Error('Explicit action and private approved manifest path required');
  const m=JSON.parse(fs.readFileSync(args[1],'utf8'));
  M.validateManifest(m,args[0]==='--apply-reviewed-schema'?'APPLY_G1_SCHEMA':'RUN_G1_CASES'); // reject draft before reading any secrets or touching the network
  M.verifyMysqlDistribution(m);
  const chunks=[];let size=0;for await(const chunk of process.stdin){size+=chunk.length;if(size>32768)throw Error('G1 credential input too large');chunks.push(chunk);}
  const credentials=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const result=args[0]==='--apply-reviewed-schema'?await applySchema(m,credentials):await runCases(m,credentials);
  console.log(JSON.stringify(result));
}
module.exports={describe,applySchema,runCases,main};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:'G1_REFUSED_OR_STOPPED',code:e.code||'G1_PRECONDITION_FAILURE',sqlState:e.sqlState||null}));process.exitCode=1;});
