'use strict';
// Shared by enqueue and the standalone worker; never reads a Messaging token.
function officialPolicy(env=process.env) {
  if(env.LINE_OFFICIAL_ENABLED!=='true')return {enabled:false};
  const database=env.LINE_OFFICIAL_DATABASE,activationId=env.LINE_OFFICIAL_ACTIVATION_ID;
  const activatedAt=env.LINE_OFFICIAL_ACTIVATED_AT,serverUuid=env.LINE_OFFICIAL_SERVER_UUID;
  if(env.LINE_SENDER_MODE!=='line'||env.LINE_DB_RESERVATION!=='true'||env.LINE_RESERVATION_STRATEGY!=='db'||
    !/^[a-z][a-z0-9_]{0,63}$/.test(database||'')||database!==env.DB_NAME||
    /^cosmetic_copy_|^cosmetic_test_line_(?:p3_|acceptance_)/.test(database)||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(activationId||'')||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(serverUuid||'')||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(activatedAt||'')||!Number.isFinite(Date.parse(activatedAt)))
    throw Error('official_line_configuration_invalid');
  return {enabled:true,database,activationId,activatedAt,serverUuid};
}
function sourceReason(row,shipment,policy) {
  if(!policy.enabled)return 'official_disabled';
  let payload;try{payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;}catch{return 'source_invalid';}
  const marker=payload?._notification;
  if(!marker||marker.source!=='official-site-v1'||marker.activationId!==policy.activationId||
    row.event_key!==`shipment:${shipment.id}:dispatched`||row.sender_mode!=='line'||
    row.status!=='pending'||Number(row.attempts)!==0||row.first_attempt_at||
    typeof marker.createdAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(marker.createdAt)||
    !Number.isFinite(Date.parse(marker.createdAt))||Date.parse(marker.createdAt)<Date.parse(policy.activatedAt))return 'source_not_allowed';
  return null;
}
module.exports={officialPolicy,sourceReason};
