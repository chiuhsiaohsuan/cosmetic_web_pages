'use strict';
const assert=require('node:assert/strict');
const POLICY=Object.freeze({largeRows:200,rowRatioBlock:1.5,rowDeltaBlock:1000,timeRatioBlock:2,timeDeltaMs:5,observations:5,absoluteMs:5000});
function summarize(values){assert.ok(values.length);assert.ok(values.every(v=>Number.isFinite(v)&&v>=0));const a=[...values].sort((a,b)=>a-b);return{n:a.length,min:a[0],median:a[Math.floor(a.length/2)],max:a.at(-1)};}
function sameResult(actual,expected){assert.deepEqual(actual,expected,'query result / ordering / pagination mismatch');}
function identity(p){return JSON.stringify([p.label,p.kind,p.sql,p.args]);}
function judge(p,before,{requireSamples=false}={}){
 assert.ok(p.analyze?.iterators>0,'missing actual ANALYZE');assert.ok(!/\b(?:FORCE|IGNORE)\s+INDEX\b/i.test(p.sql),'index hint forbidden');
 const warnings=[];
 for(const r of p.plan){
  assert.ok(!(r.type==='ALL'&&(r.rows>POLICY.largeRows||p.analyze.maxRows>POLICY.largeRows)),'large base-table ALL scan: '+p.label);
  if(r.rows>POLICY.largeRows)assert.ok(r.key,'possible_keys alone is insufficient');
  if(r.key&&p.allowedKeys)assert.ok(p.allowedKeys.includes(r.key),'unexpected chosen index: '+r.key);
 }
 const sorts=p.plan.filter(r=>/filesort/i.test(r.extra||''));
 if(sorts.length){
  const multipleRanges=/\bNOT IN\s*\(|payment_method\s*<>/i.test(p.sql);
  const covering=sorts.every(r=>r.key&&['range','index','ref'].includes(r.type)&&/Using index(?:;|$)/i.test(r.extra||''));
  assert.ok(multipleRanges&&covering,'unexpected / noncovering filesort: '+p.label);
  warnings.push('covering multiple-range merge sort: assess observed work and latency');
 }
 assert.ok(p.analyze.rootMs<POLICY.absoluteMs,'query exceeded diagnostic ceiling');
 if(before){
  assert.equal(identity(p),identity(before),'baseline SQL / parameters mismatch');sameResult(p.queryResult,before.queryResult);
  assert.ok(!(p.analyze.maxRows>before.analyze.maxRows*POLICY.rowRatioBlock&&p.analyze.maxRows>before.analyze.maxRows+POLICY.rowDeltaBlock),'actual iterator work materially regressed: '+p.label);
 }
 const measured=before?.timing?.n>=POLICY.observations&&p.timing?.n>=POLICY.observations;
 if(measured){
  const slower=p.timing.median>before.timing.median*POLICY.timeRatioBlock&&p.timing.median>before.timing.median+POLICY.timeDeltaMs;
  if(slower){assert.ok(p.timing.min<=before.timing.max,'repeated nonoverlapping latency regression: '+p.label);warnings.push('median latency regression with overlapping ranges: investigate measurement variability');}
 }else warnings.push('insufficient repeated paired evidence: no stable performance conclusion');
 if(/OFFSET/i.test(p.sql)&&Number(p.args?.at(-1))>=500)warnings.push('deep OFFSET skips rows; consider a separately versioned keyset contract');
 if(p.kind==='count')warnings.push('exact COUNT scans matching entries; aggregate output rows do not measure physical reads');
 if(requireSamples)assert.ok(measured,'missing repeated before/after observations');
 return{status:before&&measured?'PASS':'REVIEW',warnings,stablePerformanceClaim:false,sampleCondition:measured?'paired warm observations':'insufficient',policy:POLICY};
}
function complete(before,after){assert.ok(before.length>0);assert.equal(after.length,before.length,'missing after evidence');assert.equal(new Set(after.map(identity)).size,after.length,'duplicate after evidence');return after.map(p=>{const b=before.find(b=>identity(b)===identity(p));assert.ok(b,'missing paired baseline');return{label:p.label,kind:p.kind,...judge(p,b,{requireSamples:true})};});}
module.exports={POLICY,summarize,sameResult,identity,judge,complete};
