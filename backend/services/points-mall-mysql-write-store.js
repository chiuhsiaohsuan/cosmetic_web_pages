'use strict';
// Unmounted, explicit-review adapter. No pool singleton, environment loader or retries.
const Read = require('./points-mall-mysql-read-store');
const R = require('./points-repository');
const V = require('./member-validation');
const SV = require('./sku-validation');
const S = require('./points-mall-snapshot');
const F = require('./points-mall-fulfillment');
const Policy = require('./points-mall-policy');
const Money = require('./money');
const Cancellation = require('./points-mall-cancellation');
const CONTRACT = 'points-mall-mysql-write-v2';
function fail(code, status = 503) { throw Object.assign(Error(code), { code, status }); }
function stamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('POINTS_MYSQL_TIME_INVALID');
  return R.sqlUtc(new Date(value));
}
function integer(value) { return SV.integer(Number(value)); }
const json = value => typeof value === 'string' ? JSON.parse(value) : value;
const money = value => Money.formatCents(Money.parseMoneyToCents(value));
async function insert(c, table, values) {
  // Identifiers are private call-site literals; all business values use placeholders.
  const columns = Object.keys(values);
  const [result] = await c.query(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`, Object.values(values));
  if (result.affectedRows !== 1) fail('POINTS_MYSQL_WRITE_UNCONFIRMED');
  return result;
}
function writeRepository(c, deliveryCodes, schema, assertActive) {
  let request = null, actor = null, metadata = null, products = null, created = null, locked = null;
  let receiptWritten = false, projectionWritten = false, audited = false, finished = false;
  let shipmentWritten = false, cancelSource = null, cancelProduct = null, cancelItem = null, restoration = null, cancellationWritten = false;
  const locking = { query(sql, args) {
    if (/^SELECT role,status,is_deleted,auth_version FROM users WHERE id=\?$/.test(sql) ||
        /FROM points_redemption_items i WHERE i.product_id=\?$/.test(sql)) sql += ' FOR UPDATE';
    if (/FROM member_addresses WHERE user_id=\? AND id=\?$/.test(sql)) sql += ' FOR SHARE';
    return c.query(sql,args);
  } };
  const read = Read.repository(locking,deliveryCodes);
  function requireRequest(action) {
    assertActive();
    if (!request || request.action !== action || !actor || !actor.active ||
        (['confirm_payment','ship'].includes(action) ? !actor.admin : actor.admin)) fail('POINTS_MYSQL_COMMAND_NOT_AUTHORIZED',403);
  }
  const repo = {
    ...read,
    async request(scope,key,hash) {
      assertActive();
      if (request) fail('POINTS_MYSQL_MULTIPLE_COMMANDS');
      const match = /^points-mall-v1:(redeem|confirm_payment|ship|cancel):([1-9]\d{0,9})$/.exec(scope);
      if (!match) fail('POINTS_MYSQL_ACTION_NOT_IMPLEMENTED');
      SV.id(match[2],'actor'); V.requestKey(key);
      if (!/^[a-f0-9]{64}$/.test(hash)) fail('POINTS_MYSQL_REQUEST_INVALID');
      let added = true;
      try { await insert(c,'order_requests',{scope,request_key:key,payload_hash:hash}); }
      catch (error) { if (error.code !== 'ER_DUP_ENTRY') throw error; added = false; }
      const [[row]] = await c.query('SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE',[scope,key]);
      if (!row) fail('POINTS_MYSQL_REQUEST_UNCONFIRMED');
      const result = row.result_json === null ? null : json(row.result_json);
      request = {scope,key,hash,action:match[1],actorId:match[2],replay:!added && row.payload_hash === hash && !!result};
      return added ? null : {hash:row.payload_hash,result};
    },
    async member(ownerId) {
      assertActive();
      if (!request || ownerId !== request.actorId) fail('POINTS_MYSQL_COMMAND_NOT_AUTHORIZED',403);
      actor = await read.member(ownerId); return actor;
    },
    async offer(skuId) {
      requireRequest('redeem');
      await R.lockAccount(c,Number(request.actorId));
      products = await require('./sku-orders').lockCatalog(c,[skuId]);
      metadata = await require('./sku-points').metadata(c,skuId);
      return read.offer(skuId);
    },
    async createOrder(record) {
      requireRequest('redeem');
      const e = S.canonicalEnvelope(record.envelope), a = e.destination;
      if (created || !metadata || !products || e.ownerId !== request.actorId || record.ownerId !== e.ownerId ||
          String(metadata.sku_id) !== e.skuId || metadata.family_version !== e.familyVersion || metadata.sku_version !== e.skuVersion ||
          SV.digest(json(metadata.options_json)) !== e.specDigest || record.version !== '1' ||
          SV.digest(record.state) !== SV.digest(F.initialState(e.deliveryCode))) fail('POINTS_ORDER_SNAPSHOT_INVALID');
      if (a.kind === 'store' && schema.storeAddressNullable !== true) fail('POINTS_STORE_ADDRESS_SCHEMA_NOT_READY');
      const [[user]] = await c.query('SELECT email FROM users WHERE id=?',[e.ownerId]);
      const at = stamp(record.at), whole = S.feeToWhole(e.deliveryCode,e.shippingFee);
      const order = await insert(c,'orders',{user_id:e.ownerId,receiver_name:a.recipientName,receiver_phone:a.phone,
        receiver_email:V.email(user?.email),receiver_address:a.kind === 'address' ? V.fullAddress(a) : a.storeAddress,
        receiver_county:a.kind === 'address' ? a.county : null,receiver_district:a.kind === 'address' ? a.district : null,
        receiver_postal_code:a.kind === 'address' ? a.postalCode : null,receiver_address_detail:a.kind === 'address' ? a.detail : null,
        receiver_address_data_version:a.kind === 'address' ? a.dataVersion : null,total_amount:e.shippingFee,
        payment_method:'points',order_status:'已成立',payment_status:'未付款'});
      const orderId = SV.id(String(order.insertId),'sku'), p = metadata;
      const snapshot = {schemaVersion:1,familyId:p.family_id,skuId:e.skuId,name:p.name,label:p.variant_label,code:p.product_code,
        options:json(p.options_json),familyVersion:e.familyVersion,skuVersion:e.skuVersion,division:p.division,
        category:{id:p.category_id,name:p.category_name},group:{id:p.group_id,name:p.group_name},
        offerId:e.skuId,offerVersion:e.offerVersion,pointsEach:e.pointsEach,quantity:e.quantity,pointsSpent:e.requiredPoints,
        regularPrice:money(p.price),memberPrice:money(p.member_price ?? p.price),unitPrice:'0.00',priceBasis:'points',
        productKind:'fixed_physical',fulfillmentKind:'shipping',shipping:{mode:'fixed',fee:whole,paymentStatus:'unpaid',policyVersion:Policy.VERSION},recipient:a};
      const item = await insert(c,'order_items',{order_id:orderId,product_id:e.skuId,quantity:e.quantity,price:0,snapshot_version:1,
        family_id_snapshot:p.family_id,product_name_snapshot:p.name,sku_code_snapshot:p.product_code,sku_label_snapshot:p.variant_label,
        family_version_snapshot:e.familyVersion,sku_version_snapshot:e.skuVersion,regular_price_snapshot:snapshot.regularPrice,
        member_price_snapshot:snapshot.memberPrice,price_basis:'points',product_snapshot:JSON.stringify(snapshot)});
      created = {orderId,itemId:SV.id(String(item.insertId),'sku'),e,at,whole,debit:null,stockMoved:false,attached:false};
      return orderId;
    },
    async debitPoints(input) {
      requireRequest('redeem');
      if (!created || created.debit || input.orderId !== created.orderId || input.ownerId !== created.e.ownerId ||
          input.points !== created.e.requiredPoints || input.key !== request.key || stamp(input.at) !== created.at) fail('POINTS_MYSQL_DEBIT_INVALID');
      const result = await R.postRedemptionDebit(c,{userId:Number(input.ownerId),need:input.points,orderId:Number(input.orderId),
        requestKey:SV.digest({namespace:'points-mall-v1',owner:input.ownerId,key:input.key}),now:new Date(input.at)});
      if (result.status !== 'posted') fail('REDEMPTION_DEBIT_INCONSISTENT');
      created.debit = SV.id(result.txnId);
      return {txnId:created.debit,points:input.points};
    },
    async takeStock(skuId,quantity) {
      requireRequest('redeem');
      if (!created || !created.debit || created.stockMoved || skuId !== created.e.skuId || quantity !== created.e.quantity) fail('POINTS_MYSQL_STOCK_INVALID');
      const product = products.get(skuId), before = integer(product.stock), version = String(product.stock_version);
      if (!/^(0|[1-9]\d{0,19})$/.test(version) || BigInt(version) > 18446744073709551615n) fail('POINTS_MYSQL_STOCK_INVALID');
      if (before < quantity) return false;
      const [changed] = await c.query('UPDATE products SET stock=stock-?,stock_version=stock_version+1 WHERE id=? AND stock>=? AND stock_version=?',[quantity,skuId,quantity,version]);
      if (changed.affectedRows !== 1) return false;
      await insert(c,'sku_inventory_movements',{product_id:skuId,movement_type:'sale',delta:-quantity,stock_before:before,stock_after:before-quantity,
        stock_version_after:SV.increment(version),order_item_id:created.itemId,event_key:`points-mall:${created.orderId}:sale:${skuId}`,
        request_hash:request.hash,actor_user_id:request.actorId,reason:'Points mall shipping redemption',created_at:created.at});
      created.stockMoved = true; return true;
    },
    async attachDebit(orderId,txnId) {
      requireRequest('redeem');
      if (!created || created.attached || !created.stockMoved || orderId !== created.orderId || txnId !== created.debit) fail('POINTS_MYSQL_DEBIT_INVALID');
      const {e,at,whole,itemId} = created;
      await insert(c,'points_redemption_orders',{order_id:orderId,user_id:e.ownerId,product_id:e.skuId,quantity:e.quantity,points_each:e.pointsEach,
        points_spent:e.requiredPoints,shipping_mode:'fixed',shipping_fee:whole,shipping_payment_status:'unpaid',debit_txn_id:txnId,
        product_name_snapshot:metadata.name,created_at:at,order_item_id:itemId});
      await insert(c,'points_mall_fulfillment',{order_id:orderId,policy_version:Policy.VERSION,delivery_code:e.deliveryCode,
        envelope:JSON.stringify(e),shipping_fee:whole,fulfillment_status:'pending',version:'1',created_at:at,updated_at:at});
      created.attached = true;
    },
    async order(orderId) {
      if (!['confirm_payment','ship','cancel'].includes(request?.action)) fail('POINTS_MYSQL_ACTION_NOT_IMPLEMENTED');
      requireRequest(request.action);
      await c.query('SELECT id FROM orders WHERE id=? FOR UPDATE',[SV.id(orderId,'sku')]);
      await c.query('SELECT order_id FROM points_mall_fulfillment WHERE order_id=? FOR UPDATE',[orderId]);
      await c.query('SELECT order_id FROM points_redemption_orders WHERE order_id=? FOR UPDATE',[orderId]);
      locked = await read.order(orderId); return locked;
    },
    async insertShipment(orderId,detail) {
      requireRequest('ship');
      if (!locked || shipmentWritten || orderId !== locked.orderId || locked.state.fulfillmentStatus !== 'pending' ||
          locked.state.shippingPaymentStatus !== 'paid' || detail.carrierCode !== locked.state.deliveryCode) fail('POINTS_MYSQL_SHIPMENT_INVALID');
      const receipt = await read.receipt(orderId);
      if (!receipt || receipt.amount !== locked.state.shippingFee || stamp(receipt.bankReceivedAt) > stamp(receipt.confirmedAt) ||
          stamp(receipt.confirmedAt) > stamp(detail.shippedAt)) fail('POINTS_SHIPPING_RECEIPT_INCONSISTENT');
      const [prior] = await c.query('SELECT id,shipped_at,logistics_status FROM shipments WHERE order_id=? FOR UPDATE',[orderId]);
      if (prior.length) fail('POINTS_SHIPMENT_REVIEW_REQUIRED',409);
      const at = stamp(detail.shippedAt), delivery = Policy.shipping(detail.carrierCode);
      await insert(c,'shipments',{order_id:orderId,carrier_name:delivery.label,carrier_code:delivery.code,
        tracking_number:V.text(detail.trackingNumber,1,100,'配送單號'),tracking_url:'',logistics_status:'運送中',source:'manual',
        shipped_at:at,shipped_at_basis:'UTC',status_updated_at:at,status_updated_at_basis:'UTC'});
      shipmentWritten = true;
    },
    async cancellationInputs(orderId) {
      requireRequest('cancel');
      if (!locked || cancelSource || orderId !== locked.orderId || locked.ownerId !== request.actorId || locked.state.fulfillmentStatus !== 'pending')
        fail('POINTS_MYSQL_CANCELLATION_INVALID');
      const [shipments] = await c.query('SELECT id,shipped_at,logistics_status FROM shipments WHERE order_id=? FOR UPDATE',[orderId]);
      if (shipments.some(s=>s.shipped_at !== null || s.logistics_status !== '待交寄')) fail('POINTS_SHIPMENT_REVIEW_REQUIRED',409);
      const existing = await read.cancellation(orderId);
      if (existing) fail('POINTS_CANCELLATION_DATA_INVALID');
      await R.lockAccount(c,Number(locked.ownerId));
      const [[account]] = await c.query('SELECT pending_points,available_points,debt_points FROM points_accounts WHERE user_id=? FOR UPDATE',[locked.ownerId]);
      const totals = await R.ledgerTotals(c,Number(locked.ownerId));
      if (!account || integer(account.pending_points) !== totals.pending || integer(account.available_points) !== totals.available ||
          integer(account.debt_points) !== totals.debt) fail('POINTS_LEDGER_INCONSISTENT');
      const [[link]] = await c.query('SELECT CAST(debit_txn_id AS CHAR) AS debitTxnId,CAST(order_item_id AS CHAR) AS itemId FROM points_redemption_orders WHERE order_id=? FOR UPDATE',[orderId]);
      if (!link) fail('POINTS_CANCELLATION_DATA_INVALID');
      SV.id(link.debitTxnId); SV.id(link.itemId,'sku');
      const [[item]] = await c.query('SELECT snapshot_version,product_snapshot,quantity,price FROM order_items WHERE id=? AND order_id=? AND product_id=? FOR UPDATE',[link.itemId,orderId,locked.envelope.skuId]);
      const snapshot = item && json(item.product_snapshot);
      if (!item || item.snapshot_version !== 1 || integer(item.quantity) !== locked.envelope.quantity || Money.parseMoneyToCents(item.price) !== 0n ||
          !snapshot || snapshot.skuId !== locked.envelope.skuId || snapshot.quantity !== locked.envelope.quantity || snapshot.pointsSpent !== locked.envelope.requiredPoints ||
          snapshot.priceBasis !== 'points' || snapshot.productKind !== 'fixed_physical' || snapshot.fulfillmentKind !== 'shipping') fail('POINTS_CANCELLATION_DATA_INVALID');
      const [[product]] = await c.query('SELECT p.*,CAST(p.stock_version AS CHAR) AS stock_version FROM products p WHERE p.id=? FOR UPDATE',[locked.envelope.skuId]);
      if (!product) fail('POINTS_CANCELLATION_DATA_INVALID');
      cancelProduct = product; cancelItem = link.itemId;
      const [[debit]] = await c.query('SELECT CAST(t.id AS CHAR) AS id,t.type,t.user_id,t.order_id,t.pending_delta,t.available_delta,t.debt_delta FROM points_transactions t WHERE t.id=? FOR UPDATE',[link.debitTxnId]);
      if (!debit || debit.id !== link.debitTxnId || debit.type !== 'redeem' || String(debit.user_id) !== locked.ownerId || String(debit.order_id) !== orderId ||
          debit.pending_delta !== 0 || debit.debt_delta !== 0 || debit.available_delta !== -locked.envelope.requiredPoints) fail('POINTS_CANCELLATION_DATA_INVALID');
      const [rows] = await c.query(`SELECT a.points AS originalPoints,CAST(l.id AS CHAR) AS lotId,l.points AS lotPoints,l.source_type AS sourceType,
DATE_FORMAT(l.effective_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS effectiveAt,DATE_FORMAT(l.expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,
DATE_FORMAT(l.voided_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS voidedAt,
(SELECT COALESCE(SUM(x.points),0) FROM points_allocations x WHERE x.lot_id=l.id) AS allocated,
(EXISTS(SELECT 1 FROM points_transactions t WHERE t.lot_id=l.id AND t.type='revoke') OR
 EXISTS(SELECT 1 FROM points_allocations x JOIN points_transactions t ON t.id=x.txn_id WHERE x.lot_id=l.id AND t.type='revoke') OR
 (l.source_type='order_earn' AND (NOT EXISTS(SELECT 1 FROM orders src WHERE CAST(src.id AS CHAR)=l.source_ref AND src.order_status<>'已取消') OR
 EXISTS(SELECT 1 FROM commerce_order_terms terms WHERE CAST(terms.order_id AS CHAR)=l.source_ref AND terms.refund_state<>'none') OR
 EXISTS(SELECT 1 FROM commerce_refunds rf WHERE CAST(rf.order_id AS CHAR)=l.source_ref AND rf.status IN ('requested','approved'))))) AS sourceReversed
FROM points_allocations a JOIN points_lots l ON l.id=a.lot_id WHERE a.txn_id=? AND l.user_id=? ORDER BY l.expires_at,l.effective_at,l.id FOR UPDATE`,[link.debitTxnId,locked.ownerId]);
      if (!rows.length) fail('POINTS_CANCELLATION_DATA_INVALID');
      const allocations = [], lots = [];
      for (const row of rows) {
        const lotId = SV.id(row.lotId), points = integer(row.originalPoints), allocated = integer(row.allocated), total = integer(row.lotPoints);
        const effective = Read.instant(row.effectiveAt), expires = Read.instant(row.expiresAt);
        if (!points || allocated < points || allocated > total || !effective || !expires || expires <= effective ||
            !['order_earn','admin_grant'].includes(row.sourceType) || ![0,1,'0','1'].includes(row.sourceReversed)) fail('POINTS_CANCELLATION_DATA_INVALID');
        allocations.push({lotId,points});
        lots.push({lotId,expiresAt:expires,voidedAt:Read.instant(row.voidedAt),sourceReversed:Number(row.sourceReversed) === 1});
      }
      cancelSource = {allocations,lots,debtPoints:totals.debt,debitTxnId:link.debitTxnId};
      return structuredClone(cancelSource);
    },
    async restorePoints(order,plan,at) {
      requireRequest('cancel');
      if (!locked || !cancelSource || restoration || order.orderId !== locked.orderId ||
          SV.digest(plan) !== SV.digest(Cancellation.plan({...cancelSource,cancelledAt:at})) || plan.originalPoints !== locked.envelope.requiredPoints)
        fail('POINTS_CANCELLATION_DATA_INVALID');
      const links = [];
      for (const entry of plan.entries) {
        async function post(type,delta,allocation,suffix) {
          const key = R.ledgerKey(type,locked.ownerId,`points-mall-cancel:${locked.orderId}:${entry.lotId}:${suffix}`);
          if (await R.findLedger(c,key)) fail('POINTS_CANCELLATION_DATA_INVALID');
          const txnId = await R.insertLedger(c,{userId:Number(locked.ownerId),type,pendingDelta:0,availableDelta:delta,lotId:entry.lotId,
            orderId:Number(locked.orderId),key,hash:SV.digest({orderId:locked.orderId,debit:cancelSource.debitTxnId,lotId:entry.lotId,type,delta,allocation}),
            actorUserId:Number(request.actorId),reason:'Points mall cancellation: '+suffix});
          await insert(c,'points_allocations',{txn_id:txnId,lot_id:entry.lotId,points:allocation,created_at:stamp(at)});
          return txnId;
        }
        const reversalTxnId = await post('reversal',entry.reversalAvailableDelta,entry.releaseAllocation,'release');
        const expiryTxnId = entry.expiredPoints ? await post('expire',entry.expiryAvailableDelta,entry.expireAllocation,'expired') : null;
        links.push({...entry,reversalTxnId,expiryTxnId});
      }
      const [updated] = await c.query('UPDATE points_accounts SET available_points=available_points+?,version=version+1,updated_at=? WHERE user_id=?',[plan.availableDelta,stamp(at),locked.ownerId]);
      if (updated.affectedRows !== 1) fail('POINTS_LEDGER_INCONSISTENT');
      const summary = await R.getSummary(c,Number(locked.ownerId),{now:new Date(at)}), totals = await R.ledgerTotals(c,Number(locked.ownerId));
      const [[cache]] = await c.query('SELECT pending_points,available_points,debt_points FROM points_accounts WHERE user_id=? FOR UPDATE',[locked.ownerId]);
      if (summary.debt !== 0 || !cache || integer(cache.available_points) !== totals.available || integer(cache.pending_points) !== totals.pending || integer(cache.debt_points) !== totals.debt)
        fail('POINTS_LEDGER_INCONSISTENT');
      restoration = {plan:structuredClone(plan),links,at,stockRestored:false};
    },
    async returnStock(skuId,quantity) {
      requireRequest('cancel');
      if (!restoration || restoration.stockRestored || !cancelProduct || skuId !== locked.envelope.skuId || quantity !== locked.envelope.quantity)
        fail('POINTS_MYSQL_STOCK_INVALID');
      const before = integer(cancelProduct.stock), after = SV.integer(before+quantity), version = String(cancelProduct.stock_version);
      if (!/^(0|[1-9]\d{0,19})$/.test(version) || BigInt(version) > 18446744073709551615n) fail('POINTS_MYSQL_STOCK_INVALID');
      const [updated] = await c.query('UPDATE products SET stock=stock+?,stock_version=stock_version+1 WHERE id=? AND stock_version=?',[quantity,skuId,version]);
      if (updated.affectedRows !== 1) fail('POINTS_MYSQL_STOCK_INVALID');
      await insert(c,'sku_inventory_movements',{product_id:skuId,movement_type:'approved_return',delta:quantity,stock_before:before,stock_after:after,
        stock_version_after:SV.increment(version),order_item_id:cancelItem,event_key:`points-mall:${locked.orderId}:cancel:${skuId}`,
        request_hash:request.hash,actor_user_id:request.actorId,reason:'Unshipped points mall cancellation',created_at:stamp(restoration.at)});
      restoration.stockRestored = true;
    },
    async insertCancellation(orderId,detail) {
      requireRequest('cancel');
      if (!restoration?.stockRestored || cancellationWritten || orderId !== locked.orderId || detail.actorId !== request.actorId || detail.at !== restoration.at ||
          detail.restoredPoints !== restoration.plan.restoredPoints || detail.expiredPoints !== restoration.plan.expiredPoints) fail('POINTS_CANCELLATION_DATA_INVALID');
      await insert(c,'points_mall_cancellations',{order_id:orderId,debit_txn_id:cancelSource.debitTxnId,actor_id:request.actorId,
        reason:V.text(detail.reason,1,200,'取消原因'),restored_points:detail.restoredPoints,expired_points:detail.expiredPoints,cancelled_at:stamp(detail.at)});
      for (const entry of restoration.links) await insert(c,'points_mall_cancellation_lots',{order_id:orderId,lot_id:entry.lotId,
        original_debit_txn_id:cancelSource.debitTxnId,original_points:entry.points,restored_points:entry.restoredPoints,expired_points:entry.expiredPoints,
        original_expires_at:stamp(entry.originalExpiresAt),reversal_txn_id:entry.reversalTxnId,expiry_txn_id:entry.expiryTxnId});
      cancellationWritten = true;
    },
    async insertReceipt(orderId,detail) {
      requireRequest('confirm_payment');
      if (!locked || receiptWritten || orderId !== locked.orderId || locked.state.fulfillmentStatus !== 'pending' ||
          locked.state.shippingPaymentStatus !== 'unpaid' || detail.amount !== locked.state.shippingFee ||
          detail.confirmedBy !== request.actorId || stamp(detail.bankReceivedAt) > stamp(detail.confirmedAt)) fail('POINTS_MYSQL_RECEIPT_INVALID');
      await insert(c,'points_mall_shipping_receipts',{order_id:orderId,amount:S.feeToWhole(locked.state.deliveryCode,detail.amount),
        reference:V.text(detail.reference,1,100,'入帳參考碼'),confirmed_by:detail.confirmedBy,
        bank_received_at:stamp(detail.bankReceivedAt),confirmed_at:stamp(detail.confirmedAt)});
      receiptWritten = true;
    },
    async updateOrder(orderId,expected,next,version,at) {
      if (!['confirm_payment','ship','cancel'].includes(request?.action)) fail('POINTS_MYSQL_ACTION_NOT_IMPLEMENTED');
      requireRequest(request.action);
      if (!locked || projectionWritten || orderId !== locked.orderId || expected !== locked.version ||
          version !== SV.increment(expected) || SV.digest(next) !== SV.digest(F.transition(locked.state,request.action))) fail('POINTS_MYSQL_STATE_INVALID');
      if (request.action !== 'confirm_payment') {
        if (request.action === 'ship' ? !shipmentWritten : !cancellationWritten) fail('POINTS_MYSQL_STATE_INVALID');
        const [sidecar] = await c.query("UPDATE points_mall_fulfillment SET fulfillment_status=?,version=?,updated_at=?,cancelled_at=? WHERE order_id=? AND version=? AND fulfillment_status='pending'",
          [next.fulfillmentStatus,version,stamp(at),request.action === 'cancel' ? stamp(at) : null,orderId,expected]);
        if (sidecar.affectedRows !== 1) return false;
        const sql = request.action === 'ship'
          ? "UPDATE orders SET order_status='已出貨',shipped_at=?,shipped_at_basis='UTC' WHERE id=? AND order_status='已成立' AND payment_status='已付款' AND shipped_at IS NULL"
          : "UPDATE orders SET order_status='已取消',cancelled_at=?,cancel_reason=? WHERE id=? AND order_status='已成立' AND shipped_at IS NULL";
        const reason = request.action === 'cancel' ? [V.text((await read.cancellation(orderId))?.reason,1,200,'取消原因')] : [];
        const [order] = await c.query(sql,[stamp(at),...reason,orderId]);
        if (order.affectedRows !== 1) fail('POINTS_MYSQL_PROJECTION_CONFLICT');
        projectionWritten = true; return true;
      }
      if (!receiptWritten) fail('POINTS_MYSQL_RECEIPT_INVALID');
      const [sidecar] = await c.query("UPDATE points_mall_fulfillment SET version=?,updated_at=? WHERE order_id=? AND version=? AND fulfillment_status='pending'",[version,stamp(at),orderId,expected]);
      if (sidecar.affectedRows !== 1) return false;
      const [redemption] = await c.query("UPDATE points_redemption_orders SET shipping_payment_status='paid' WHERE order_id=? AND shipping_payment_status='unpaid'",[orderId]);
      const [order] = await c.query("UPDATE orders SET payment_status='已付款',paid_at=? WHERE id=? AND payment_method='points' AND payment_status='未付款' AND order_status='已成立'",[stamp(at),orderId]);
      if (redemption.affectedRows !== 1 || order.affectedRows !== 1) fail('POINTS_MYSQL_PROJECTION_CONFLICT');
      projectionWritten = true; return true;
    },
    async audit(record) {
      assertActive();
      if (!request || audited || record.actorId !== request.actorId || record.action !== request.action ||
          record.orderId !== (created?.orderId ?? locked?.orderId) ||
          (request.action === 'redeem' ? !created?.attached : !projectionWritten)) fail('POINTS_MYSQL_AUDIT_INVALID');
      await insert(c,'commerce_admin_audit',{actor_id:record.actorId,order_id:record.orderId,action:'points_mall_'+record.action,
        details:JSON.stringify({version:record.version,requestHash:request.hash,policyVersion:Policy.VERSION}),created_at:stamp(record.at)});
      audited = true;
    },
    async finish(scope,key,hash,result) {
      assertActive();
      if (!request || !audited || finished || scope !== request.scope || key !== request.key || hash !== request.hash ||
          result.orderId !== (created?.orderId ?? locked?.orderId)) fail('POINTS_MYSQL_REQUEST_INVALID');
      const [saved] = await c.query('UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=? AND payload_hash=? AND result_json IS NULL',[JSON.stringify(result),scope,key,hash]);
      if (saved.affectedRows !== 1) fail('POINTS_MYSQL_RESULT_UNSAVED'); finished = true;
    },
  };
  const guarded = Object.fromEntries(Object.entries(repo).map(([name,method]) => [name,async (...args) => {
    assertActive(); return method(...args);
  }]));
  return {repo:Object.freeze(guarded),assertComplete() {
    if (!request || (!finished && !request.replay)) fail('POINTS_MYSQL_INCOMPLETE_TRANSACTION');
  }};
}
function create(options = {}) {
  const {pool,verifyConnection,verifyReadSchema,verifyWriteSchema,reviewWrite,writeApproved=false,clock=Date.now} = options;
  if (typeof writeApproved !== 'boolean' || typeof clock !== 'function' ||
      (writeApproved && (typeof verifyWriteSchema !== 'function' || typeof reviewWrite !== 'function')))
    throw Error('Explicit write approval and per-run review required');
  const reader = Read.create({pool,verifyConnection,verifySchema:verifyReadSchema,deliveryCodes:options.deliveryCodes});
  const deliveryCodes = options.deliveryCodes.map(code => Policy.shipping(code).code);
  return Object.freeze({read:reader.read,
    async begin() {
      if (!writeApproved) fail('POINTS_MALL_MYSQL_WRITES_NOT_APPROVED');
      const review = Object.freeze({...await reviewWrite()}), at = clock();
      if (review?.verified !== true || typeof review.targetKey !== 'string' || !review.targetKey ||
          !Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(review.expiresAt) || review.expiresAt <= at || review.expiresAt-at > 3600000)
        fail('POINTS_MYSQL_STARTUP_REVIEW_REQUIRED');
      const c = await pool.getConnection(); let begun = false, beginAttempted = false;
      try {
        const identity = await verifyConnection(c);
        if (identity?.verified !== true || identity.targetKey !== review.targetKey) fail('POINTS_MYSQL_TARGET_NOT_VERIFIED');
        await c.query("SET SESSION time_zone='+00:00'");
        await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE');
        beginAttempted = true; await c.beginTransaction(); begun = true;
        const schema = Object.freeze({...await verifyWriteSchema(c)});
        if (schema?.verified !== true || schema.contract !== CONTRACT) fail('POINTS_MYSQL_SCHEMA_NOT_VERIFIED');
        let state = 'active', released = false, destroyed = false;
        function assertActive() { if (state !== 'active' || released) fail('POINTS_MYSQL_TRANSACTION_CLOSED'); }
        function destroy() { if (!destroyed) { destroyed = true; c.destroy(); } }
        const writer = writeRepository(c,deliveryCodes,schema,assertActive);
        return {repo:writer.repo,
          async commit() {
            assertActive(); writer.assertComplete();
            const current = clock();
            if (!Number.isSafeInteger(current) || current < at || current >= review.expiresAt) fail('POINTS_MYSQL_STARTUP_REVIEW_EXPIRED');
            state = 'committing';
            try { await c.commit(); state = 'committed'; }
            catch (error) { state = 'unknown'; destroy(); throw error; }
          },
          async rollback() {
            assertActive(); state = 'rolling_back';
            try { await c.rollback(); state = 'rolled_back'; }
            catch (error) { state = 'unknown'; destroy(); throw error; }
          },
          async release() {
            if (released) return; released = true;
            if (state === 'active' || state === 'unknown' || state === 'committing' || state === 'rolling_back') destroy();
            else if (!destroyed) c.release();
          },
        };
      } catch (error) {
        let unknown = beginAttempted && !begun;
        if (begun) { try { await c.rollback(); } catch { unknown = true; } }
        c.destroy();
        if(unknown)throw Object.assign(Error('POINTS_MALL_TRANSACTION_UNKNOWN'),{
          code:'POINTS_MALL_TRANSACTION_UNKNOWN',status:503,outcome:'unknown',retryAllowed:false,
        });
        throw error;
      }
    },
  });
}
module.exports = {CONTRACT,create};
