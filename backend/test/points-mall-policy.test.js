'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),P=require('../services/points-mall-policy');
test('approved shipping carriers have fixed bank-transfer fees and distinct destinations',()=>{
 assert.deepEqual(P.DELIVERY.map(x=>[x.code,x.fee]),[['pelican','125.00'],['post','80.00'],['seven_eleven','60.00'],['family_mart','60.00']]);
 assert.equal(P.shipping('seven_eleven').destination,'store');assert.equal(P.shipping('post').destination,'address');
 for(const code of ['free','cash_on_delivery','tcat',null,{}])assert.throws(()=>P.shipping(code),{code:'POINTS_DELIVERY_INVALID'});
 assert.ok(Object.isFrozen(P.DELIVERY));assert.ok(P.DELIVERY.every(Object.isFrozen));
});
test('offer sets points price; cash covers only shipping and earns no points',()=>{
 const q=P.quote({deliveryCode:'pelican',pointsEach:250,quantity:2,availablePoints:600});
 assert.equal(q.requiredPoints,500);assert.equal(q.remainingPoints,100);assert.equal(q.goodsCash,'0.00');assert.equal(q.cashTotal,'125.00');assert.equal(q.earnPoints,0);assert.equal(q.cashTopUpAllowed,false);
 const short=P.quote({deliveryCode:'post',pointsEach:250,quantity:2,availablePoints:499});assert.equal(short.sufficientPoints,false);assert.equal(short.remainingPoints,null);assert.equal(short.cashTotal,'80.00');
});
test('rejects fractional, invalid or unsafe points and multiplication overflow',()=>{
 for(const patch of [{pointsEach:1.5},{quantity:0},{availablePoints:-1},{pointsEach:'250'},{quantity:Number.MAX_SAFE_INTEGER}])assert.throws(()=>P.quote({deliveryCode:'post',pointsEach:250,quantity:2,availablePoints:600,...patch}));
});
test('cancel returns only the unexpired portion without extending original deadlines',()=>{
 const cancelledAt='2026-11-13T00:00:00.000Z';
 for(const originalExpiresAt of ['2026-11-12T23:59:59.999Z',cancelledAt]){
  const r=P.cancellationLot({originalExpiresAt,cancelledAt,points:100});assert.equal(r.spendablePoints,0);assert.equal(r.expiredPoints,100);assert.equal(r.expiresAt,originalExpiresAt);assert.equal(r.graceDays,0);
 }
 const r=P.cancellationLot({originalExpiresAt:'2026-11-14T00:00:00.000Z',cancelledAt,points:100});assert.equal(r.spendablePoints,100);assert.equal(r.expiredPoints,0);
 assert.throws(()=>P.cancellationLot({originalExpiresAt:'2026-11-14 00:00:00',cancelledAt,points:100}));
});
