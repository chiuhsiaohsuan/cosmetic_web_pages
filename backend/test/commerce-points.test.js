'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Points=require('../services/commerce-points'),{fixture}=require('./commerce-points-memory.cjs');
const at=new Date('2026-11-16T16:00:00.000Z'),actor={id:2,role:'admin'};
test('pending points are not available before Taipei calendar day 8 begins',async()=>{
 const db=fixture();const result=await Points.activate(db,{lotId:'91',userId:1},{now:new Date(at.getTime()-1)});assert.equal(result.status,'pending');assert.equal(db.s.account.available_points,0);assert.equal(db.s.ledger.length,0);
});
test('actual release activation moves pending exactly once and starts a full year at maturity',async()=>{
 const db=fixture();const value=await Points.activate(db,{lotId:'91',userId:1},{now:at});assert.equal(value.status,'activated');assert.deepEqual(db.s.account,{pending_points:0,available_points:1000,debt_points:0}); assert.equal(db.s.lot.expires_at,'2027-11-17 16:00:00.000');assert.equal(db.s.notes.length,1);
 assert.equal((await Points.activate(db,{lotId:'91',userId:1},{now:new Date(at.getTime()+86400000)})).status,'skipped');assert.equal(db.s.account.available_points,1000);assert.equal(db.s.ledger.length,1);
});
test('open refunds, unpaid orders and incomplete orders never promote pending points',async()=>{
 for(const mutate of [s=>s.openRefunds=1,s=>s.order.payment_status='未付款',s=>s.order.order_status='已出貨']){const db=fixture();mutate(db.s);const r=await Points.activate(db,{lotId:'91',userId:1},{now:at});assert.equal(r.status,'held');assert.equal(db.s.account.available_points,0);assert.equal(db.s.ledger.length,0);}
});
test('requested, processing, full and unknown refund states fail closed without an open row',async()=>{
 for(const refundState of ['requested','processing','full','unknown']){
  const db=fixture();db.s.terms.refund_state=refundState;
  const result=await Points.activate(db,{lotId:'91',userId:1},{now:at});
  assert.equal(result.status,'held');
  assert.equal(db.s.account.available_points,0);
  assert.equal(db.s.ledger.length,0);
 }
});
test('refund during waiting period reverses pending points without creating debt',async()=>{
 const db=fixture({refunded:1000});const result=await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'10',actor,now:at});assert.deepEqual(result,{recovered:1000,debt:0});assert.deepEqual(db.s.account,{pending_points:0,available_points:0,debt_points:0});assert.ok(db.s.lot.voided_at);assert.equal(db.s.allocs[0].points,1000);assert.equal(db.s.ledger[0].type,'revoke');
});
test('partial refund reduces eventual activation without rewriting the lot or old ledger',async()=>{
 const db=fixture({refunded:400});await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'11',actor,now:new Date(at.getTime()-86400000)});assert.equal(db.s.account.pending_points,600);assert.equal(db.s.lot.points,1000);
 await Points.activate(db,{lotId:'91',userId:1},{now:at});assert.deepEqual(db.s.account,{pending_points:0,available_points:600,debt_points:0});assert.equal(db.s.lot.points,1000);
});
test('two approved partial refunds recover only each additional amount',async()=>{
 const db=fixture({points:1000,effective:true});
 db.s.terms.refunded_goods=300;db.s.terms.refund_state='partial';
 assert.deepEqual(await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'20',actor,now:at}),{recovered:300,debt:0});
 db.s.terms.refunded_goods=700;db.s.terms.refund_state='partial';
 assert.deepEqual(await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'21',actor,now:at}),{recovered:400,debt:0});
 assert.equal(db.s.terms.points_recovered,700);
 assert.deepEqual(db.s.account,{pending_points:0,available_points:300,debt_points:0});
});
test('fractional goods refunds recalculate points from the exact remaining cents',async()=>{
 const db=fixture({points:1000,effective:true});
 db.s.terms.goods_paid='1000.00';db.s.terms.refunded_goods='0.01';db.s.terms.refund_state='partial';
 assert.deepEqual(await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'22',actor,now:at}),{recovered:1,debt:0});
 assert.deepEqual(db.s.account,{pending_points:0,available_points:999,debt_points:0});
});
test('1000 earned / 800 spent / 200 left refund recovers 200 and records 800 debt',async()=>{
 const db=fixture({effective:true,spent:800,refunded:1000});const original=structuredClone(db.s.ledger);const r=await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'12',actor,now:at});assert.deepEqual(r,{recovered:1000,debt:800});assert.deepEqual(db.s.account,{pending_points:0,available_points:0,debt_points:800});assert.deepEqual(db.s.ledger.slice(0,original.length),original);
 const before=structuredClone(db.s);const replay=await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'12',actor,now:at});assert.equal(replay.recovered,0);assert.deepEqual(db.s,before);
});
test('newly activated 500 points settle 500 of 800 debt before becoming spendable',async()=>{
 const db=fixture({points:500,debt:800});await Points.activate(db,{lotId:'91',userId:1},{now:at});assert.deepEqual(db.s.account,{pending_points:0,available_points:0,debt_points:300});assert.equal(db.s.ledger.find(t=>t.type==='reversal').debt,-500);assert.equal(db.s.allocs[0].points,500);
 assert.equal(db.s.notes[0].kind,'points_debt_settled');
 const paid=fixture({points:500,debt:300});await Points.activate(paid,{lotId:'91',userId:1},{now:at});assert.deepEqual(paid.s.account,{pending_points:0,available_points:200,debt_points:0});
 assert.equal(paid.s.notes[0].kind,'points_available');
});
test('already expired unused points are excluded from refund debt',async()=>{
 const db=fixture({effective:true,spent:300,expired:700,refunded:1000});const r=await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'13',actor,now:at});assert.deepEqual(r,{recovered:300,debt:300});assert.equal(db.s.account.debt_points,300);
});

test('點數贈點 pinned on the order: refunds recover with the same formula (2× shrinks, a fixed bonus goes below its threshold)',async()=>{
 // NT$1,000 of goods at 2× = 2,000 points; refund NT$400 → keep 600 × 2 = 1,200 → recover 800.
 const db=fixture({refunded:400});db.s.order.points_earn_policy={version:'x',bonus:{promotionId:'4',name:'點數加倍',minAmount:0,bonusPoints:null,pointsMultiplier:2}};
 db.s.lot.points=2000;db.s.account.pending_points=2000;
 assert.deepEqual(await Points.recover(db,{order:db.s.order,terms:db.s.terms,refundId:'30',actor,now:new Date(at.getTime()-86400000)}),{recovered:800,debt:0});
 // 滿 NT$800 加贈 200: 1,000 goods = 1,200 points; refund NT$300 → keep 700 (< 800) → 700 points → recover 500.
 const fixed=fixture({refunded:300});fixed.s.order.points_earn_policy=JSON.stringify({version:'x',bonus:{promotionId:'5',name:'滿額贈點',minAmount:800,bonusPoints:200,pointsMultiplier:null}});
 fixed.s.lot.points=1200;fixed.s.account.pending_points=1200;
 assert.deepEqual(await Points.recover(fixed,{order:fixed.s.order,terms:fixed.s.terms,refundId:'31',actor,now:new Date(at.getTime()-86400000)}),{recovered:500,debt:0});
 // A damaged bonus never guesses points.
 const bad=fixture({refunded:300});bad.s.order.points_earn_policy={bonus:{minAmount:0,bonusPoints:100,pointsMultiplier:2}};
 await assert.rejects(Points.recover(bad,{order:bad.s.order,terms:bad.s.terms,refundId:'32',actor,now:at}),{code:'POINTS_DATA_INVALID'});
});

test('點數贈點: the best one adds most points, and only while the goods reach its threshold',()=>{
 const E=require('../services/promotion-engine');
 const bonuses=[{promotionId:'1',minAmount:0,bonusPoints:100,pointsMultiplier:null},{promotionId:'2',minAmount:3000,bonusPoints:null,pointsMultiplier:2},{promotionId:'3',minAmount:0,bonusPoints:null,pointsMultiplier:3}];
 assert.equal(E.bestBonus(bonuses,99000n).promotionId,'3'); // 990 × 3 beats +100 and the unreached 2×
 assert.equal(E.bestBonus([bonuses[0]],5000n).promotionId,'1'); // 50 + 100
 assert.equal(E.bestBonus([bonuses[1]],299900n),null); // NT$2,999 < 3,000
 assert.equal(E.pointsWithBonus(500,50000n,bonuses[1]),500);
 assert.equal(E.pointsWithBonus(0,0n,bonuses[0]),0); // nothing kept, no bonus
});
