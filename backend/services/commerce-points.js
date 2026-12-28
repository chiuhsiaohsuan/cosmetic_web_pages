'use strict';
const M=require('./money');
const P=require('./commerce-policy'),C=require('./points-completion-policy'),R=require('./points-repository'),N=require('./commerce-notifications');
const earnedFromCents=cents=>C.earnedPoints((cents/100n)*100n);
/** The 點數贈點 pinned on the order when it was placed (orders.points_earn_policy.bonus), or null. */
function pinnedBonus(order){let p=order?.points_earn_policy;try{if(typeof p==='string')p=JSON.parse(p);}catch{P.fail('POINTS_DATA_INVALID','點數規則資料不一致',503);}const b=p?.bonus;if(!b)return null;
 if(!Number.isSafeInteger(b.minAmount)||b.minAmount<0||(b.pointsMultiplier==null)===(b.bonusPoints==null)||(b.pointsMultiplier!=null&&!(Number.isSafeInteger(b.pointsMultiplier)&&b.pointsMultiplier>=2&&b.pointsMultiplier<=10))||(b.bonusPoints!=null&&!(Number.isSafeInteger(b.bonusPoints)&&b.bonusPoints>0)))P.fail('POINTS_DATA_INVALID','點數贈點資料不一致',503);return b;}
/** Points for the goods kept: base 1 point per NT$1, plus the pinned bonus while the kept goods reach its threshold. */
const orderPoints=(order,cents)=>require('./promotion-engine').pointsWithBonus(earnedFromCents(cents),cents,pinnedBonus(order));
const {dateColumns}=require('./commerce-store');
const number=v=>{const n=Number(v||0);if(!Number.isSafeInteger(n)||n<0)P.fail('POINTS_DATA_INVALID','點數資料不一致',503);return n;};
async function totals(c,user){const [[r]]=await c.query('SELECT pending_points,available_points,debt_points FROM points_accounts WHERE user_id=? FOR UPDATE',[user]);if(!r)P.fail('POINTS_ACCOUNT_UNAVAILABLE','點數帳戶不存在',503);return {pending:number(r.pending_points),available:number(r.available_points),debt:number(r.debt_points)};}
async function ledger(c,{user,order,lot=null,type,ref,pending=0,available=0,debt=0,actor=null,now,reason}){
 const key=R.ledgerKey(type,user,ref),hash=R.sha256(JSON.stringify([user,order,lot,type,ref,pending,available,debt]));
 const existing=await R.findLedger(c,key);if(existing){R.replayOrConflict(existing,hash);return {id:existing.id,replayed:true};}
 await c.query('INSERT INTO points_transactions(user_id,type,pending_delta,available_delta,debt_delta,lot_id,order_id,idem_key,request_hash,reason,actor_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[user,type,pending,available,debt,lot,order,key,hash,reason,actor,P.sqlDate(now)]);
 const result=await R.findLedger(c,key);if(!result)P.fail('POINTS_POST_UNCONFIRMED','點數流水尚未確認',503);return {id:result.id,replayed:false};
}
async function openRefunds(c,order){const [[r]]=await c.query("SELECT COUNT(*) AS n FROM commerce_refunds WHERE order_id=? AND status='requested'",[order]);return number(r.n);}
async function postCompletion(c,order,terms,now){
 // 訪客結帳: guest buyers do not earn points.
 const [[buyer]]=await c.query('SELECT role FROM users WHERE id=?',[order.user_id]);if(buyer?.role==='guest')return {status:'guest_no_points'};
 if(order.order_status!=='已完成'||order.payment_status!=='已付款'||!terms.completed_at)return {status:'not_completed'};
 // 會員等級 (084): a completed order may lift the buyer to 藍鑽 / 紅鑽 (never fails the order; see member-tiers).
 await require('./member-tiers').afterCompletion(c,order.user_id,now);
 if(!['none','partial'].includes(terms.refund_state)||await openRefunds(c,order.id))return {status:'held_refund'};
 const goodsPaidCents=M.parseMoneyToCents(String(terms.goods_paid)),refundedCents=M.parseMoneyToCents(String(terms.refunded_goods));
 if(refundedCents>goodsPaidCents)P.fail('POINTS_DATA_INVALID','商品退款金額超過實付金額',503);
 const points=orderPoints(order,goodsPaidCents-refundedCents);if(!points)return {status:'no_points'};
 const times=C.timeline(P.fromSql(terms.completed_at));
 return R.postEarn(c,{userId:order.user_id,orderId:order.id,points,ruleId:null,maturesAt:new Date(times.effectiveAt),now,reason:P.VERSION});
}
async function activate(c,{lotId,userId},{now=new Date()}={}){
 const [[hint]]=await c.query("SELECT source_ref FROM points_lots WHERE id=? AND user_id=? AND source_type='order_earn'",[lotId,userId]);if(!hint)return null;
 const {locked}=require('./commerce-store');let data;
 const [[termsHint]]=await c.query('SELECT order_id FROM commerce_order_terms WHERE order_id=?',[hint.source_ref]);if(!termsHint)return null;
 data=await locked(c,hint.source_ref);const {order,terms}=data;await R.lockAccount(c,userId);
 const [[lot]]=await c.query('SELECT CAST(l.id AS CHAR) AS id,l.points'+dateColumns('l',['matures_at','effective_at','expires_at','voided_at'])+' FROM points_lots l WHERE id=? AND user_id=? FOR UPDATE',[lotId,userId]);
 if(!lot)P.fail('POINTS_LOT_NOT_FOUND','點數批次不存在',404);
 if(lot.effective_at||lot.voided_at)return {status:'skipped'};
 const decision=C.activationDecision({orderStatus:order.order_status,paymentStatus:order.payment_status,completedAt:P.fromSql(terms.completed_at), refundState:await openRefunds(c,order.id)?'processing':terms.refund_state,now});
 if(['held','pending'].includes(decision.status))return {status:decision.status,reason:decision.reason};
 if(P.fromSql(lot.matures_at)!==decision.effectiveAt)P.fail('POINTS_MATURITY_MISMATCH','點數等待時間不一致',503);
 const [[used]]=await c.query('SELECT COALESCE(SUM(points),0) AS n FROM points_allocations WHERE lot_id=?',[lotId]);
 const remaining=number(lot.points)-number(used.n);if(remaining<0)P.fail('POINTS_DATA_INVALID','點數分配超額',503);
 if(!remaining){await c.query('UPDATE points_lots SET voided_at=? WHERE id=? AND voided_at IS NULL',[P.sqlDate(now),lotId]);return {status:'voided'};}
 const account=await totals(c,userId);if(account.pending<remaining)P.fail('POINTS_DATA_INVALID','待生效餘額不足',503);
 await c.query('UPDATE points_lots SET effective_at=?,expires_at=? WHERE id=? AND effective_at IS NULL',[P.sqlDate(decision.effectiveAt),P.sqlDate(decision.expiresAt),lotId]);
 const txn=await ledger(c,{user:userId,order:order.id,lot:lotId,type:'activate',ref:'release:'+lotId,pending:-remaining,available:remaining,now,reason:P.VERSION});
 await c.query('UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points+?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',[remaining,remaining,userId]);
 if(decision.status==='expired'){await require('./points-lifecycle').expireLot(c,{lotId,userId},{now});return {status:'activated_expired'};}
 const settlement=Math.min(account.debt,remaining);
 if(settlement){
  const settled=await ledger(c,{user:userId,order:order.id,lot:lotId,type:'reversal',ref:'debt-settle:'+lotId,available:-settlement,debt:-settlement,now,reason:'Repay previously used refunded points'});
  if(!settled.replayed){await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,UTC_TIMESTAMP(3))',[settled.id,lotId,settlement]);await c.query('UPDATE points_accounts SET available_points=available_points-?,debt_points=debt_points-?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',[settlement,settlement,userId]);}
 }
 await N.enqueue(c,{userId,kind:remaining===settlement?'points_debt_settled':'points_available',eventKey:'points:'+lotId+':available',details:{effectiveAt:decision.effectiveAt,expiresAt:decision.expiresAt,points:remaining-settlement,debtSettled:settlement}});
 return {status:'activated',txnId:txn.id};
}
async function recover(c,{order,terms,refundId,actor,now=new Date()}){
 await R.lockAccount(c,order.user_id);
 // A mall reservation (hold) blocks point writes; checked only before this refund actually changes points, so a
 // refund with nothing to recover (e.g. before the order completed) is not held up by an unrelated redemption.
 const guard=()=>require('./points-hold-compatibility').assertLegacyWrite(c,order.user_id);
 const [[lot]]=await c.query("SELECT CAST(l.id AS CHAR) AS id,l.points"+dateColumns('l',['effective_at','expires_at','voided_at'])+" FROM points_lots l WHERE user_id=? AND source_type='order_earn' AND source_ref=? FOR UPDATE",[order.user_id,String(order.id)]);
 if(!lot)return {recovered:0,debt:0}; // Refund before completion: future earn uses retained merchandise.
 if(lot.effective_at&&!lot.voided_at&&new Date(P.fromSql(lot.expires_at))<=now){await guard();await require('./points-lifecycle').expireLot(c,{lotId:String(lot.id),userId:order.user_id},{now});}
 const [[expired]]=await c.query("SELECT COALESCE(SUM(a.points),0) AS n FROM points_allocations a JOIN points_transactions t ON t.id=a.txn_id WHERE a.lot_id=? AND t.type='expire'",[lot.id]);
 const goodsPaidCents=M.parseMoneyToCents(String(terms.goods_paid)),refundedCents=M.parseMoneyToCents(String(terms.refunded_goods));
 if(refundedCents>goodsPaidCents)P.fail('POINTS_DATA_INVALID','商品退款金額超過實付金額',503);
 const retained=orderPoints(order,goodsPaidCents-refundedCents);
 const target=Math.max(0,number(lot.points)-retained-number(expired.n));
 const need=Math.max(0,target-number(terms.points_recovered));if(!need)return {recovered:0,debt:0};
 await guard();
 const account=await totals(c,order.user_id);let pending=0,available=0,debt=0,allocations=[];
 if(!lot.effective_at){
  const [[used]]=await c.query('SELECT COALESCE(SUM(points),0) AS n FROM points_allocations WHERE lot_id=?',[lot.id]);
  pending=need;if(need>number(lot.points)-number(used.n)||need>account.pending)P.fail('POINTS_DATA_INVALID','待生效回收額不一致',503);allocations=[{lotId:lot.id,points:need}];
 }else{
  const [lots]=await c.query(`${R.LOT_SELECT} AND l.effective_at IS NOT NULL AND l.voided_at IS NULL AND l.expires_at>? ORDER BY (l.id=?) DESC,l.expires_at,l.id FOR UPDATE`,[order.user_id,order.user_id,P.sqlDate(now),lot.id]);
  let left=need;for(const l of lots){const take=Math.min(left,Math.max(0,number(l.lotPoints)-number(l.allocated)));if(take){allocations.push({lotId:l.lotId,points:take});left-=take;}if(!left)break;}
  available=need-left;debt=left;if(available>account.available)P.fail('POINTS_DATA_INVALID','點數可用額不一致',503);
 }
 const txn=await ledger(c,{user:order.user_id,order:order.id,lot:lot.id,type:'revoke',ref:'refund:'+refundId,pending:-pending,available:-available,debt,actor:actor.id,now,reason:'Approved refund; unused expired points excluded'});
 if(!txn.replayed){
  for(const a of allocations)await c.query('INSERT INTO points_allocations(txn_id,lot_id,points,created_at) VALUES(?,?,?,UTC_TIMESTAMP(3))',[txn.id,a.lotId,a.points]);
  await c.query('UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points-?,debt_points=debt_points+?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=?',[pending,available,debt,order.user_id]);
  await c.query('UPDATE commerce_order_terms SET points_recovered=points_recovered+? WHERE order_id=?',[need,order.id]);
  if(!lot.effective_at&&terms.refund_state==='full')await c.query('UPDATE points_lots SET voided_at=? WHERE id=? AND voided_at IS NULL',[P.sqlDate(now),lot.id]);
 }
 await N.enqueue(c,{userId:order.user_id,kind:'points_recovered',eventKey:'refund:'+refundId+':points',details:{recovered:need,debt}});
 return {recovered:need,debt};
}
module.exports={postCompletion,activate,recover,ledger,openRefunds};
