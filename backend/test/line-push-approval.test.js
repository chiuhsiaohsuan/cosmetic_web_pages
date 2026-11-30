'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {snapshot,digest,matchesApproval,singleSendPath,assertSingleSendUnused,reserveSingleSend}=require('../services/line-push-approval');
const fields={database:'cosmetic_test_push_001',memberId:1,orderId:501,shipmentId:601,outboxId:701,eventKey:'shipment:601:dispatched:v1',retryKey:'123e4567-e89b-42d3-a456-426614174000',bindingVersion:'version-1',recipientId:'U'+'a'.repeat(32),payload:{type:'text',text:'Synthetic order #501'}};
test('approval snapshot binds the exact target, retry key, binding version and payload without exposing LINE ID',()=>{
  const s=snapshot(fields),d=digest(fields);assert.equal(s.recipientDigest.length,64);assert.equal(JSON.stringify(s).includes(fields.recipientId),false);assert.equal(d,digest(fields));
  for(const patch of [{memberId:2},{orderId:502},{shipmentId:602},{outboxId:702},{retryKey:'123e4567-e89b-42d3-a456-426614174001'},{bindingVersion:'version-2'},{recipientId:'U'+'b'.repeat(32)},{payload:{type:'text',text:'changed'}}])assert.notEqual(digest({...fields,...patch}),d);
});
test('approval digest supports legacy preview text and rejects changed payload',()=>{
  const expected=digest(fields),legacy={approvalDigest:expected,payloadPreview:fields.payload.text},current={approvalDigest:expected,payloadSnapshot:fields.payload};
  assert.equal(matchesApproval(fields,legacy,expected),true);assert.equal(matchesApproval(fields,current,expected),true);
  assert.equal(matchesApproval({...fields,payload:{...fields.payload,text:'changed'}},legacy,expected),false);
  assert.equal(matchesApproval(fields,{...legacy,approvalDigest:'0'.repeat(64)},expected),false);
});
test('approval digest is stable across JSON object key ordering',()=>{
  const first={...fields,payload:{type:'text',text:'same content'}},second={...fields,payload:{text:'same content',type:'text'}};
  assert.equal(digest(first),digest(second));
});
test('one-send scope only accepts isolated test DBs and single atomic reservation',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'line-push-approval-'));
  try{
    const file=singleSendPath(dir,fields.database,1);assert.throws(()=>singleSendPath(dir,'production',1));assert.throws(()=>singleSendPath(dir,fields.database,2.5));
    const writer=(p,value,exclusive)=>fs.writeFileSync(p,JSON.stringify(value),{flag:exclusive?'wx':'w',mode:0o600});
    assertSingleSendUnused(file);reserveSingleSend(file,{runId:'run-one'},writer);assert.throws(()=>assertSingleSendUnused(file),/already used/);assert.throws(()=>reserveSingleSend(file,{runId:'run-two'},writer),/already used/);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{runId:'run-one'});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
