'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
function snapshot({database,memberId,orderId,shipmentId,outboxId,eventKey,retryKey,bindingVersion,recipientId,payload}){
  return {database:String(database),memberId:Number(memberId),orderId:Number(orderId),shipmentId:Number(shipmentId),outboxId:Number(outboxId),eventKey:String(eventKey),retryKey:String(retryKey),bindingVersion:String(bindingVersion),recipientDigest:hash(String(recipientId)),payload:canonical(typeof payload==='string'?JSON.parse(payload):payload)};
}
function digest(fields){return hash(JSON.stringify(snapshot(fields)));}
function matchesApproval(fields,record,expectedDigest){
  const approvedPayload=record?.payloadSnapshot||(typeof record?.payloadPreview==='string'?{type:'text',text:record.payloadPreview}:null);
  return !!approvedPayload&&record.approvalDigest===expectedDigest&&digest(fields)===expectedDigest&&digest({...fields,payload:approvedPayload})===expectedDigest;
}
function singleSendPath(directory,database,memberId){
  if(!/^cosmetic_(?:copy|test)_[a-z0-9_]+$/.test(database||'')||!Number.isSafeInteger(Number(memberId))||Number(memberId)<1)throw Error('Invalid single-send scope');
  return path.join(directory,`line-push-once-${database}-member-${Number(memberId)}.json`);
}
function assertSingleSendUnused(file){if(fs.existsSync(file))throw Error('This member already used or reserved the one-message authorization');}
function reserveSingleSend(file,value,writePrivate){
  assertSingleSendUnused(file);
  try{writePrivate(file,value,true);}catch(err){if(err?.code==='EEXIST')throw Error('This member already used or reserved the one-message authorization');throw err;}
}
module.exports={snapshot,digest,matchesApproval,singleSendPath,assertSingleSendUnused,reserveSingleSend};
