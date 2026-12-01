'use strict';
// Strict query double; neither a SQL engine nor a locking/durability simulation.
const assert = require('node:assert/strict');
const Policy = require('../services/points-mall-policy');
function fixture() {
  let state = {requests:{},orders:{},items:{},redemptions:{},fulfillments:{},receipts:{},shipments:{},cancellations:{},cancelLines:[],movements:[],audits:[],txns:[],allocations:[],account:650,debt:0,next:1,
    product:{sku_id:'12',id:'12',family_id:'2',product_kind:'fixed_physical',fulfillment_type:'physical',catalog_visibility:'points_only',
      family_status:'active',main_status:'attached',division_active:1,category_active:1,group_active:1,show_in_nav:1,division:'beauty',
      sku_version:'4',stock_version:'1',family_version:'3',options_json:JSON.stringify({schemaVersion:1,size:'30ml'}),price:'100.00',member_price:'90.00',
      sku_status:'active',status:'active',stock:10,fulfillment_profile:{kind:'shipping',temperature:'ambient',policyVersion:Policy.VERSION},
      name:'合成點數商品',variant_label:'30ml',product_code:'SYNTHETIC-12',category_id:'3',category_name:'合成分類',group_id:'4',group_name:'合成群組'},
    lots:[{id:'21',points:150,expires:'2026-11-14T00:00:00.000Z'},{id:'22',points:500,expires:'2027-01-01T00:00:00.000Z'}]};
  const trace=[],control={fault:null,commit:null,rollbackFail:false,storeAddressNullable:true},stats={connections:0,commits:0,rollbacks:0,destroys:0,releases:0};
  function hint() {return {sku_id:'12',family_id:'2',division_id:'1',category_id:'3',group_id:'4'};}
  const iso6 = value => value == null ? null : value.endsWith('Z') ? value.replace(/Z$/,'000Z') : value.replace(' ','T')+'000Z';
  const pool = {async getConnection() {
    stats.connections++; const s=structuredClone(state);
    async function dispatch(sql,a) {
      if (sql.startsWith('SET ')) return [];
      if(sql.startsWith('SELECT s.carrier_code,s.tracking_number,s.shipped_at_basis')){const r=s.shipments[a[0]];return r?[{...r,shippedAt:iso6(r.shipped_at)}]:[];}
      if (sql.startsWith('SELECT role,status')) return [{role:String(a[0])==='1'?'admin':'member',status:'active',is_deleted:0,auth_version:1}];
      if (sql.startsWith('SELECT email')) return [{email:'synthetic@example.invalid'}];
      if (sql.includes('SUM(pending_delta)')) return [{pending:0,available:s.lots.reduce((n,l)=>n+l.points,0)+s.txns.reduce((n,t)=>n+t.available_delta,0),debt:s.debt}];
      if (sql.startsWith('SELECT type,CAST')) return ['redeem','expire','revoke'].flatMap(type=>{
        const rows=s.txns.filter(t=>t.type===type);return rows.length?[{type,total:-rows.reduce((n,t)=>n+t.available_delta+t.pending_delta,0)}]:[];
      });
      if(sql.startsWith('SELECT a.points AS originalPoints'))return s.allocations.filter(entry=>entry.txn_id===a[0]).map(entry=>{
        const l=s.lots.find(l=>l.id===entry.lot_id);return {originalPoints:entry.points,lotId:l.id,lotPoints:l.points,sourceType:'order_earn',
          effectiveAt:iso6('2026-11-01T00:00:00.000Z'),expiresAt:iso6(l.expires),voidedAt:iso6(l.voidedAt),
          allocated:s.allocations.filter(a=>a.lot_id===l.id).reduce((n,a)=>n+a.points,0),sourceReversed:Object.hasOwn(l,'sourceReversed')?l.sourceReversed:0};
      });
      if (sql.startsWith('SELECT CAST(l.id AS CHAR) AS lotId')) return s.lots.map(l=>({lotId:l.id,sourceType:'order_earn',lotPoints:l.points,
        allocated:s.allocations.filter(a=>a.lot_id===l.id).reduce((n,a)=>n+a.points,0),maturesAt:'2026-11-01T00:00:00.000Z',
        effectiveAt:'2026-11-01T00:00:00.000Z',expiresAt:l.expires,voidedAt:l.voidedAt??null})).filter(l=>!sql.includes('l.points >')||l.lotPoints>l.allocated);
      if (sql.startsWith('SELECT p.id AS sku_id') && sql.includes('CAST(f.division_id AS CHAR) AS division_id')) return [hint()];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS lock_id')) return [{lock_id:a[0]}];
      if (sql.startsWith('SELECT p.*')) return [s.product];
      if (sql.includes('FROM products p JOIN product_families')) return [s.product];
      if (sql.includes('FROM points_redemption_items i')) return [{status:'active',per_order_limit:5,points_cost:100,offerVersion:'2',startsAt:null,endsAt:null,
        member_limit_unit:'unlimited',member_limit_scope:'sku_lifetime',per_member_limit:null}];
      if (sql.startsWith('SELECT CAST(COUNT(*)')) return [{requests:String(Object.keys(s.redemptions).length),units:String(Object.values(s.redemptions).reduce((n,r)=>n+r.quantity,0))}];
      if (sql.startsWith('INSERT INTO points_accounts')) return {affectedRows:1};
      if (sql.startsWith('SELECT user_id FROM points_accounts')) return [{user_id:a[0]}];
      if(sql.startsWith('SELECT pending_points,available_points,debt_points'))return [{pending_points:0,available_points:s.account,debt_points:s.debt}];
      if(sql.startsWith('SELECT pending_points AS pending'))return [{pending:0,available:s.account,debt:s.debt}];
      if(sql.startsWith('SELECT CAST(debit_txn_id AS CHAR)')){const r=s.redemptions[a[0]];return r?[{debitTxnId:r.debit_txn_id,itemId:r.order_item_id}]:[];}
      if(sql.startsWith('SELECT snapshot_version,product_snapshot')){const i=s.items[a[0]];return i&&i.order_id===a[1]&&i.product_id===a[2]?[i]:[];}
      if(sql.startsWith('SELECT CAST(t.id AS CHAR) AS id,t.type')){
        if(sql.includes('WHERE t.user_id=?')){
          const initial=s.lots.reduce((n,l)=>n+l.points,0);
          return [{id:'1000000',type:'earn',pendingDelta:initial,availableDelta:0,debtDelta:0},
            {id:'1000001',type:'activate',pendingDelta:-initial,availableDelta:initial,debtDelta:0},
            ...s.txns.map(t=>({id:t.id,type:t.type,pendingDelta:t.pending_delta,availableDelta:t.available_delta,debtDelta:t.debt_delta}))];
        }
        return s.txns.filter(t=>t.id===a[0]);
      }
      if(sql.startsWith('SELECT CAST(al.txn_id AS CHAR) AS txnId'))return s.allocations.map(a=>({txnId:a.txn_id,allocPoints:a.points}));
      if(sql.startsWith('SELECT id,shipped_at,logistics_status FROM shipments'))return s.shipments[a[0]]?[s.shipments[a[0]]]:[];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash')) return s.txns.filter(t=>t.idem_key===a[0]).map(t=>({id:t.id,requestHash:t.request_hash}));
      if (sql.startsWith('INSERT INTO points_transactions')) {
        const id=String(s.next++); s.txns.push({id,user_id:a[0],type:a[1],pending_delta:a[2],available_delta:a[3],debt_delta:0,lot_id:a[4],order_id:a[5],idem_key:a[6],request_hash:a[7]});
        return {affectedRows:1,insertId:id};
      }
      if (sql.startsWith('INSERT INTO points_allocations')) {s.allocations.push({txn_id:a[0],lot_id:a[1],points:a[2]});return {affectedRows:1};}
      if (sql.startsWith('UPDATE points_accounts SET available_points=available_points-')) {s.account-=a[0];return {affectedRows:1};}
      if (sql.startsWith('UPDATE points_accounts SET available_points=available_points+')) {s.account+=a[0];return {affectedRows:1};}
      if (sql.startsWith('SELECT payload_hash,result_json')) {const r=s.requests[a[0]+':'+a[1]];return r?[r]:[];}
      if (sql.startsWith('UPDATE order_requests SET result_json')) {
        const r=s.requests[a[1]+':'+a[2]]; if (!r || r.payload_hash!==a[3] || r.result_json!==null) return {affectedRows:0}; r.result_json=a[0];return {affectedRows:1};
      }
      if (sql.startsWith('UPDATE products SET stock=stock-')) {
        if (s.product.stock<a[0] || s.product.stock_version!==a[3]) return {affectedRows:0};
        s.product.stock-=a[0];s.product.stock_version=String(BigInt(s.product.stock_version)+1n);return {affectedRows:1};
      }
      if(sql.startsWith('UPDATE products SET stock=stock+')){
        if(s.product.stock_version!==a[2])return {affectedRows:0};s.product.stock+=a[0];s.product.stock_version=String(BigInt(s.product.stock_version)+1n);return {affectedRows:1};
      }
      if (/^SELECT (id FROM orders|order_id FROM points_mall_fulfillment|order_id FROM points_redemption_orders)/.test(sql)) return [{id:a[0],order_id:a[0]}];
      if (sql.startsWith('SELECT CAST(f.order_id AS CHAR)')) {
        const f=s.fulfillments[a[0]],r=s.redemptions[a[0]],o=s.orders[a[0]]; if (!f||!r||!o) return [];
        return [{...f,orderId:String(a[0]),ownerId:o.user_id,version:String(f.version),payment_method:o.payment_method,total_amount:o.total_amount,
          payment_status:o.payment_status,order_status:o.order_status,redemptionOwner:r.user_id,productId:r.product_id,
          shipped_at:o.shipped_at??null,shipped_at_basis:o.shipped_at_basis??null,orderCancelledAt:iso6(o.cancelled_at),fulfillmentCancelledAt:iso6(f.cancelled_at),
          quantity:r.quantity,points_each:r.points_each,points_spent:r.points_spent,shipping_mode:r.shipping_mode,redemptionFee:r.shipping_fee,shipping_payment_status:r.shipping_payment_status}];
      }
      if(sql.startsWith('UPDATE points_mall_fulfillment SET fulfillment_status')){
        const f=s.fulfillments[a[4]];if(!f||f.version!==a[5]||f.fulfillment_status!=='pending')return {affectedRows:0};
        Object.assign(f,{fulfillment_status:a[0],version:a[1],updated_at:a[2],cancelled_at:a[3]});return {affectedRows:1};
      }
      if (sql.startsWith('UPDATE points_mall_fulfillment')) {
        const f=s.fulfillments[a[2]]; if (!f||f.version!==a[3]) return {affectedRows:0};f.version=a[0];f.updated_at=a[1];return {affectedRows:1};
      }
      if (sql.startsWith('UPDATE points_redemption_orders')) {const r=s.redemptions[a[0]];if (!r||r.shipping_payment_status!=='unpaid')return {affectedRows:0};r.shipping_payment_status='paid';return {affectedRows:1};}
      if (sql.startsWith('UPDATE orders SET payment_status')) {const o=s.orders[a[1]];if (!o||o.payment_status!=='未付款')return {affectedRows:0};o.payment_status='已付款';o.paid_at=a[0];return {affectedRows:1};}
      if(sql.startsWith("UPDATE orders SET order_status='已出貨'")){const o=s.orders[a[1]];if(!o||o.order_status!=='已成立'||o.payment_status!=='已付款'||o.shipped_at)return {affectedRows:0};Object.assign(o,{order_status:'已出貨',shipped_at:a[0],shipped_at_basis:'UTC'});return {affectedRows:1};}
      if(sql.startsWith("UPDATE orders SET order_status='已取消'")){const o=s.orders[a[2]];if(!o||o.order_status!=='已成立'||o.shipped_at)return {affectedRows:0};Object.assign(o,{order_status:'已取消',cancelled_at:a[0],cancel_reason:a[1]});return {affectedRows:1};}
      if (sql.includes('FROM points_mall_shipping_receipts r')) {
        const r=s.receipts[a[0]];return r?[{amount:r.amount,reference:r.reference,confirmedBy:r.confirmed_by,
          bankReceivedAt:iso6(r.bank_received_at),confirmedAt:iso6(r.confirmed_at),delivery_code:s.fulfillments[a[0]].delivery_code}]:[];
      }
      if (sql.includes('FROM points_mall_cancellations')){const r=s.cancellations[a[0]];return r?[{...r,cancelledAt:iso6(r.cancelled_at)}]:[];}
      const match=/^INSERT INTO (\w+)\(([^)]+)\) VALUES\(([^)]+)\)$/.exec(sql);
      if (match) {
        const cols=match[2].split(',');assert.equal(cols.length,a.length);assert.equal(match[3].split(',').length,a.length);
        const r=Object.fromEntries(cols.map((k,i)=>[k,a[i]])),id=String(s.next++);
        const tables={orders:'orders',order_items:'items',points_redemption_orders:'redemptions',points_mall_fulfillment:'fulfillments',points_mall_shipping_receipts:'receipts',shipments:'shipments',points_mall_cancellations:'cancellations'};
        if (match[1]==='order_requests') {
          const key=r.scope+':'+r.request_key;if(s.requests[key])throw Object.assign(Error('synthetic duplicate'),{code:'ER_DUP_ENTRY'});
          s.requests[key]={payload_hash:r.payload_hash,result_json:null};
        } else if (match[1]==='sku_inventory_movements') s.movements.push(r);
        else if (match[1]==='commerce_admin_audit') s.audits.push(r);
        else if(match[1]==='points_mall_cancellation_lots')s.cancelLines.push(r);
        else if (tables[match[1]]) {
          const key=match[1]==='orders'||match[1]==='order_items'?id:r.order_id;
          if (s[tables[match[1]]][key]) throw Object.assign(Error('synthetic duplicate'),{code:'ER_DUP_ENTRY'});
          s[tables[match[1]]][key]={...r,id};
        } else assert.fail('Unhandled insert '+match[1]);
        return {affectedRows:1,insertId:id};
      }
      assert.fail('Unhandled synthetic SQL: '+sql);
    }
    return {async query(sql,args=[]) {
      if(sql.startsWith('SELECT order_id FROM points_mall_point_holds'))throw Object.assign(Error('pre-035 fixture'),{code:'ER_NO_SUCH_TABLE',errno:1146});
      trace.push({sql,args:structuredClone(args)});const result=await dispatch(sql,args);
      if(control.fault&&sql.includes(control.fault))throw Object.assign(Error('synthetic fault'),{code:'INJECTED'});
      return [result];
    },async beginTransaction(){},async commit(){stats.commits++;if(control.commit==='before')throw Error('commit failed');state=structuredClone(s);if(control.commit==='after')throw Error('lost ACK');},
    async rollback(){stats.rollbacks++;if(control.rollbackFail)throw Error('rollback lost ACK');},
    destroy(){stats.destroys++;},release(){stats.releases++;}};
  }};
  return {pool,control,stats,trace,get state(){return state;}};
}
module.exports={fixture};
