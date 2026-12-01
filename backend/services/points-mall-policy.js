'use strict';
// Approved release rules. This module does not enable redemption or post a ledger entry.
const VERSION='points-mall-shipping-bank-v1';
const DELIVERY=Object.freeze([
 Object.freeze({code:'pelican',label:'宅配通',fee:'125.00',destination:'address'}),
 Object.freeze({code:'post',label:'郵局',fee:'80.00',destination:'address'}),
 Object.freeze({code:'seven_eleven',label:'7-11',fee:'60.00',destination:'store'}),
 Object.freeze({code:'family_mart',label:'全家',fee:'60.00',destination:'store'}),
]);
function fail(code){throw Object.assign(Error(code),{code,status:400});}
function shipping(code){const option=DELIVERY.find(x=>x.code===code);if(!option)fail('POINTS_DELIVERY_INVALID');return {...option,paymentMethod:'bank_transfer',paymentRequired:true};}
function quote({deliveryCode,pointsEach,quantity,availablePoints}){
 if(![pointsEach,quantity,availablePoints].every(Number.isSafeInteger)||pointsEach<1||quantity<1||availablePoints<0)fail('POINTS_QUOTE_INVALID');
 const required=BigInt(pointsEach)*BigInt(quantity);if(required>BigInt(Number.MAX_SAFE_INTEGER))fail('POINTS_QUOTE_OVERFLOW');
 const delivery=shipping(deliveryCode),requiredPoints=Number(required);
 return {policyVersion:VERSION,pointsEach,quantity,requiredPoints,remainingPoints:availablePoints>=requiredPoints?availablePoints-requiredPoints:null,
  sufficientPoints:availablePoints>=requiredPoints,cashTopUpAllowed:false,goodsCash:'0.00',shipping:delivery,cashTotal:delivery.fee,earnPoints:0};
}
function utc(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))fail('POINTS_REFUND_DATE_INVALID');const d=new Date(value);if(!Number.isFinite(d.getTime())||d.toISOString()!==value)fail('POINTS_REFUND_DATE_INVALID');return d;}
// An expired allocation is reversed for audit, but is not a new spendable grant.
// Actual cancellation must atomically restore/expire through the existing immutable ledger.
function cancellationLot({originalExpiresAt,cancelledAt,points}){
 if(!Number.isSafeInteger(points)||points<1)fail('POINTS_REFUND_INVALID');
 const expires=utc(originalExpiresAt),at=utc(cancelledAt),expired=expires<=at;
 return {points,originalExpiresAt,expiresAt:originalExpiresAt,graceDays:0,expired,spendablePoints:expired?0:points,expiredPoints:expired?points:0};
}
module.exports={VERSION,DELIVERY,shipping,quote,cancellationLot};
