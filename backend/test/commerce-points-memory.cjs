'use strict';
// Small SQL double for release point mutations. No server, mysql2 or .env.
const assert=require('node:assert/strict'),R=require('../services/points-repository'),P=require('../services/commerce-policy');
function fixture({points=1000,spent=0,expired=0,effective=false,debt=0,refunded=0}={}){
 const s={order:{id:1,user_id:1,order_status:'已完成',payment_status:'已付款'},terms:{order_id:1,policy_version:P.VERSION,goods_paid:points,refunded_goods:refunded,points_recovered:0,refund_state:refunded===points?'full':refunded?'partial':'none',completed_at:'2026-11-09 07:00:00.000'},lot:{id:'91',source_ref:'1',points,matures_at:'2026-11-16 16:00:00.000',effective_at:effective?'2026-11-16 16:00:00.000':null,expires_at:effective?'2027-11-17 16:00:00.000':null,voided_at:null},account:{pending_points:effective?0:points,available_points:effective?points-spent-expired:0,debt_points:debt},ledger:[],allocs:[],notes:[],openRefunds:0};
 let next=100;
 if(spent){s.ledger.push({id:'80',type:'redeem'});s.allocs.push({txn_id:'80',lot_id:'91',points:spent});}
 if(expired){s.ledger.push({id:'81',type:'expire',key:R.ledgerKey('expire',1,'91'),hash:R.sha256(JSON.stringify(['expire',1,'91',points]))});s.allocs.push({txn_id:'81',lot_id:'91',points:expired});s.lot.expires_at='2026-01-01 00:00:00.000';}
 const used=()=>s.allocs.filter(a=>a.lot_id===s.lot.id).reduce((n,a)=>n+a.points,0);
 async function query(sql,args=[]){
  if(sql.startsWith('SELECT order_id FROM points_mall_point_holds'))throw Object.assign(Error('pre-035 fixture'),{code:'ER_NO_SUCH_TABLE',errno:1146});
  assert.equal((sql.match(/\?/g)||[]).length,args.length,sql);
  if(sql.startsWith('INSERT INTO points_accounts'))return [{affectedRows:1}];
  if(sql.startsWith('SELECT user_id FROM points_accounts'))return [[{user_id:1}]];
  if(sql.startsWith('SELECT pending_points'))return [[structuredClone(s.account)]];
  if(sql.startsWith('SELECT source_ref FROM points_lots'))return [[{source_ref:s.lot.source_ref}]];
  if(sql.startsWith('SELECT order_id FROM commerce_order_terms'))return [[{order_id:s.order.id}]];
  if(sql.startsWith('SELECT * FROM orders'))return [[structuredClone(s.order)]];
  if(sql.includes('FROM commerce_order_terms t'))return [[structuredClone(s.terms)]];
  if(sql.startsWith('SELECT COUNT(*) AS n FROM commerce_refunds'))return [[{n:s.openRefunds}]];
  if(sql.startsWith('SELECT CAST(l.id AS CHAR) AS id,l.points'))return [[structuredClone(s.lot)]];
  if(sql.startsWith('SELECT COALESCE(SUM(points),0) AS n'))return [[{n:used()}]];
  if(sql.includes('FROM points_allocations a JOIN points_transactions'))return [[{n:s.allocs.filter(a=>s.ledger.some(t=>t.id===a.txn_id&&t.type==='expire')).reduce((n,a)=>n+a.points,0)}]];
  if(sql.startsWith('SELECT CAST(l.id AS CHAR) AS lotId,l.source_type'))return [[{lotId:s.lot.id,lotPoints:s.lot.points,allocated:used()}]];
  if(sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash')){const t=s.ledger.find(t=>t.key===args[0]);return [t?[{id:t.id,requestHash:t.hash}]:[]];}
  if(sql.startsWith('INSERT INTO points_transactions')){const old=sql.includes('VALUES(?,?,?,?,0,');s.ledger.push({id:String(++next),type:args[1],pending:args[2],available:args[3],debt:old?0:args[4],key:args[old?6:7],hash:args[old?7:8]});return [{insertId:next}];}
  if(sql.startsWith('INSERT INTO points_allocations')){s.allocs.push({txn_id:String(args[0]),lot_id:String(args[1]),points:args[2]});return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE points_lots SET effective_at')){s.lot.effective_at=args[0];s.lot.expires_at=args[1];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE points_lots SET voided_at')){s.lot.voided_at=args[0];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points+?')){s.account.pending_points-=args[0];s.account.available_points+=args[1];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE points_accounts SET available_points=available_points-?,debt_points=debt_points-?')){s.account.available_points-=args[0];s.account.debt_points-=args[1];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points-?')){s.account.pending_points-=args[0];s.account.available_points-=args[1];s.account.debt_points+=args[2];return [{affectedRows:1}];}
  if(sql.startsWith('UPDATE commerce_order_terms SET points_recovered')){s.terms.points_recovered+=args[0];return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO commerce_notifications')){if(!s.notes.some(n=>n.key===args[1]))s.notes.push({key:args[1],kind:args[2]});return [{affectedRows:1}];}
  if(sql.startsWith('INSERT INTO member_notifications'))return [{affectedRows:1}];
  if(sql.startsWith('SELECT points,DATE_FORMAT(expires_at'))return [[{points:s.lot.points,expiresAt:P.fromSql(s.lot.expires_at),voidedAt:s.lot.voided_at,effectiveAt:s.lot.effective_at}]];
  if(sql.startsWith('SELECT CAST(COALESCE(SUM(points),0) AS SIGNED) AS used'))return [[{used:used()}]];
  throw Error('Unexpected release points SQL: '+sql);
 }
 return {s,query};
}
module.exports={fixture};
