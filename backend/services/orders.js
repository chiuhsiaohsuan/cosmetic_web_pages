const pool = require('../db').promise();
const pricingMoney = cents => require('./money').formatCents(BigInt(cents));
const { dispatchVersion } = require('./dispatch-version');
const { trustedTrackingLink } = require('./tracking-link');
const { enqueueNotification } = require('./in-app-notifications');
const { grantForOrderEvent } = require('./points-lifecycle');
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
async function transaction(work) {
  const c = await pool.getConnection();
  let committing = false;
  try {
    await c.beginTransaction();
    const result = await work(c);
    committing = true;
    await c.commit();
    return result;
  } catch (err) {
    let rolledBack = false;
    try { await c.rollback(); rolledBack = true; } catch {}
    if (committing || !rolledBack)
      throw Object.assign(Error('訂單操作結果尚未確認，請保留原請求鍵並查詢狀態'), {
        code: 'ORDER_COMMIT_UNKNOWN', status: 503, outcome: 'unknown', retryAllowed: false,
      });
    throw Object.assign(err, { outcome: 'rolled_back' });
  } finally {
    c.release();
  }
}
const run = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    if (!err.status) console.error({event:'order_operation_failed',code:err.code||'UNKNOWN'});
    res.status(err.status || 500).json({ message: err.status ? err.message : '資料庫操作失敗',
      ...(err.code === 'ORDER_COMMIT_UNKNOWN' ? { code: err.code, outcome: 'unknown', retryAllowed: false } : {}),
      ...(err.code === 'SHIPMENT_SCHEMA_NOT_READY' ? { code: err.code } : {}),
    });
  }
};
async function locked(c, id, userId) {
  const [rows] = await c.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [id]);
  const o = rows[0];
  if (!o || (userId !== undefined && Number(o.user_id) !== Number(userId))) fail('找不到訂單', 404);
  return o;
}
async function detail(id, userId) {
  const [rows] = await pool.query(
    `SELECT o.*, DATE_FORMAT(o.shipped_at,'%Y-%m-%d %H:%i:%s.%f') AS shipped_at, u.name AS user_name, u.role AS buyer_role FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.id=?${userId === undefined ? '' : ' AND o.user_id=?'}`,
    userId === undefined ? [id] : [id, userId],
  );
  if (!rows.length) fail('找不到訂單', 404);
  const redemption = rows[0].payment_method === 'points'
    ? await require('./points-redemption').orderSnapshot(pool, Number(id), userId) : null;
  const [items] = await pool.query(
    'SELECT oi.*, p.name AS product_name, oi.quantity*oi.price AS subtotal FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?',
    [id],
  );
  const [shipments] = await pool.query("SELECT *,DATE_FORMAT(shipped_at,'%Y-%m-%d %H:%i:%s.%f') AS shipped_at,DATE_FORMAT(delivered_at,'%Y-%m-%d %H:%i:%s.%f') AS delivered_at,DATE_FORMAT(status_updated_at,'%Y-%m-%d %H:%i:%s.%f') AS status_updated_at FROM shipments WHERE order_id=? ORDER BY id", [
    id,
  ]);
  const [payments] = await pool.query('SELECT id,payer_name,account_last5,amount,status,submitted_at,confirmed_at FROM payments WHERE order_id=? ORDER BY id', [id]);
  if (redemption) for (const item of items) if (Number(item.product_id) === Number(redemption.product_id)) item.product_name = redemption.product_name_snapshot || item.product_name;
  for(const item of items){
    if(item.snapshot_version===1){let snapshot;try{snapshot=typeof item.product_snapshot==='string'?JSON.parse(item.product_snapshot):item.product_snapshot;}catch{}
      if(!snapshot||snapshot.skuId!==String(item.product_id))fail('訂單 SKU 快照資料無法驗證',503);
      item.product_name=item.product_name_snapshot;item.sku_snapshot=snapshot;item.snapshot_status='captured';
    }else{item.sku_snapshot=null;item.snapshot_status='legacy_unknown';}
  }
  // Mixed checkout: the other half of a cash order + points redemption shipped together (schema 051).
  let linked_order_id = null;
  try {
    const [[l]] = await pool.query('SELECT redemption_order_id,cash_order_id FROM points_mall_order_links WHERE cash_order_id=? OR redemption_order_id=? LIMIT 1', [id, id]);
    if (l) linked_order_id = String(Number(l.cash_order_id) === Number(id) ? l.redemption_order_id : l.cash_order_id);
  } catch (e) { if (e.code && e.code !== 'ER_NO_SUCH_TABLE') throw e; } // informational: no table yet (pre-051) or a test double
  const { points_earn_policy: _internalEarnPolicy, ...orderDto } = rows[0];
  // The delivery method the customer chose at checkout, from the item snapshots (general orders keep it under
  // shipping.delivery, points-mall orders under delivery). Older orders have none.
  let delivery = null;
  for (const item of items) {
    const d = item.sku_snapshot?.shipping?.delivery || item.sku_snapshot?.delivery;
    if (d && typeof d.code === 'string' && typeof d.label === 'string') { delivery = { code: d.code, label: d.label, chosen_label: d.label, destination: d.destination === 'store' ? 'store' : 'address' }; break; }
  }
  if (delivery) {
    try {
      const [[m]] = await pool.query('SELECT label FROM shipping_methods WHERE code=? LIMIT 1', [delivery.code]);
      if (m?.label) delivery.label = m.label;
    } catch (e) { if (e.code && e.code !== 'ER_NO_SUCH_TABLE') throw e; } // informational; a test double may not know the table
  }
  const time=require('./shipment-time');
  const shipmentDtos=shipments.map(s=>time.serialize(s,['shipped_at','delivered_at','status_updated_at']));
  // 綠界物流 (schema 061): store or address, parcel number and the latest status; the admin also sees ECPay's ids.
  const L = require('./ecpay-orders');
  let logistics = null;
  try { logistics = L.view(await L.row(pool, id), { admin: userId === undefined }); }
  catch (e) { if (e.code && e.code !== 'ER_NO_SUCH_TABLE') throw e; } // informational; a test double may not know the table
  return { ...time.serialize(orderDto,['shipped_at']), order_type: redemption ? 'points_redemption' : 'cash', redemption, linked_order_id, delivery, logistics,
    items, shipments: userId===undefined?shipmentDtos:shipmentDtos.map(s=>({...s,tracking_url:trustedTrackingLink(s.tracking_url)})), payments, dispatch_version: dispatchVersion(rows[0].id, shipments[0]) };
}
async function create(body, userId, admin = false, requestKey, actorId = userId) {
  const addressKeys=['county','district','postalCode','addressDetail','dataVersion'];
  let addressSnapshot;
  if(addressKeys.some(k=>Object.hasOwn(body,k))){
    if(process.env.MEMBER_ADDRESS_SNAPSHOTS_ENABLED!=='true')fail('結構化地址功能尚未開放',503);
    const validator=require('./member-validation');
    addressSnapshot=validator.address({recipientName:body.receiver_name,phone:body.receiver_phone,
      county:body.county,district:body.district,postalCode:body.postalCode,detail:body.addressDetail,dataVersion:body.dataVersion});
    body={...body,receiver_name:addressSnapshot.recipientName,receiver_phone:addressSnapshot.phone,receiver_address:validator.fullAddress(addressSnapshot)};
  }
  const method = body.payment_method ?? 'bank_transfer';
  if (!['bank_transfer', 'cash_on_delivery'].includes(method)) fail('無效付款方式');
  if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(requestKey))
    fail('缺少有效的 Idempotency-Key');
  for (const key of [
    'receiver_name',
    'receiver_phone',
    'receiver_address',
  ]) {
    if (
      typeof body[key] !== 'string' ||
      !body[key].trim() ||
      body[key].length >
        { receiver_name: 50, receiver_phone: 20, receiver_address: 255 }[key]
    )
      fail('收件資料不完整');
  }
  if (!admin || (body.receiver_email != null && body.receiver_email !== '')) {
    const email = require('./email-policy').normalizeEmail(body.receiver_email);
    if (!email) fail('收件電子郵件格式不正確或超過 254 字元');
    body = { ...body, receiver_email: email };
  }
  return transaction(async (c) => {
    const scope = `${admin ? 'admin' : 'member'}:${actorId}`;
    const digest = require('crypto')
      .createHash('sha256')
      .update(JSON.stringify({ body, userId }))
      .digest('hex');
    await c.query(
      'INSERT INTO order_requests (scope,request_key,payload_hash) VALUES (?,?,?) ON DUPLICATE KEY UPDATE request_key=request_key',
      [scope, requestKey, digest],
    );
    const [[request]] = await c.query(
      'SELECT * FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE',
      [scope, requestKey],
    );
    if (request.payload_hash !== digest) fail('同一請求代碼不可重複用於不同資料', 409);
    if (request.result_json)
      return typeof request.result_json === 'string'
        ? JSON.parse(request.result_json)
        : request.result_json;
    if (userId != null) {
      const [users] = await c.query('SELECT id FROM users WHERE id=? FOR UPDATE', [userId]);
      if (!users.length) fail('會員不存在');
    }
    let items = body.items;
    if (!admin)
      [items] = await c.query(
        'SELECT product_id, quantity FROM cart_item WHERE user_id=? ORDER BY product_id FOR UPDATE',
        [userId],
      );
    if (!Array.isArray(items) || !items.length) fail('購物車或商品明細不可為空');
    const quantities = new Map();
    for (const it of items) {
      if (
        !Number.isSafeInteger(it.quantity) ||
        it.quantity <= 0 ||
        !Number.isSafeInteger(Number(it.product_id)) ||
        Number(it.product_id) <= 0
      )
        fail('商品數量必須為正整數');
      quantities.set(
        Number(it.product_id),
        (quantities.get(Number(it.product_id)) || 0) + it.quantity,
      );
    }
    const lines = [];
    let cents = 0;
    for (const [id, quantity] of [...quantities].sort((a, b) => a[0] - b[0])) {
      const [products] = await c.query('SELECT * FROM products WHERE id=? FOR UPDATE', [id]);
      const p = products[0];
      require('./sku-legacy-guard').product(p);
      if (!p || p.status !== 'active' || p.stock < quantity) fail('商品不存在、未上架或庫存不足');
      if(!require('./product-catalog').cashEligible(p))fail('此商品不提供一般現金結帳',409);
      const pricing = require('./product-pricing');
      const priceCents = pricing.amount(pricing.quote(p, userId != null).price);
      if (!Number.isSafeInteger(priceCents) || priceCents < 0 || !Number.isSafeInteger(quantity))
        fail('商品資料無效');
      const nextCents = BigInt(cents) + BigInt(priceCents) * BigInt(quantity);
      if (nextCents > require('./money').MAX_CENTS) fail('Order amount exceeds limit');
      cents = Number(nextCents);
      lines.push({ id, quantity, price: pricing.fromCents(priceCents) });
    }
    if (!Number.isSafeInteger(cents) || cents > 2147483647 * 100) fail('金額超出範圍');
    const [result] = await c.query(
      addressSnapshot
        ? "INSERT INTO orders (user_id,receiver_name,receiver_phone,receiver_email,receiver_address,total_amount,payment_method,order_status,payment_status,receiver_county,receiver_district,receiver_postal_code,receiver_address_detail,receiver_address_data_version) VALUES (?,?,?,?,?,?,?,?,'未付款',?,?,?,?,?)"
        : "INSERT INTO orders (user_id,receiver_name,receiver_phone,receiver_email,receiver_address,total_amount,payment_method,order_status,payment_status) VALUES (?,?,?,?,?,?,?,?,'未付款')",
      [
        userId,
        body.receiver_name,
        body.receiver_phone,
        body.receiver_email || '',
        body.receiver_address,
        pricingMoney(cents),
        method,
        method === 'cash_on_delivery' ? '已成立' : '待付款',
        ...(addressSnapshot ? [addressSnapshot.county,addressSnapshot.district,addressSnapshot.postalCode,addressSnapshot.detail,addressSnapshot.dataVersion] : []),
      ],
    );
    await require('./points-earn-policy').captureForNewOrder(c, result.insertId);
    for (const it of lines) {
      const [updated] = await c.query('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?', [
        it.quantity,
        it.id,
        it.quantity,
      ]);
      if (updated.affectedRows !== 1) fail('庫存不足');
      await c.query(
        'INSERT INTO order_items (order_id,product_id,quantity,price) VALUES (?,?,?,?)',
        [result.insertId, it.id, it.quantity, it.price],
      );
    }
    if (!admin) await c.query('DELETE FROM cart_item WHERE user_id=?', [userId]);
    if(userId)await enqueueNotification(c,{userId,kind:'order_created',reference:result.insertId,eventKey:'order:'+result.insertId+':created'});
    const response = { order_id: result.insertId, total_amount: cents / 100 };
    await c.query('UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?', [
      JSON.stringify(response),
      scope,
      requestKey,
    ]);
    return response;
  });
}
async function confirmPayment(c, o) {
  if(require('./commerce-policy').enabled()){const [[t]]=await c.query('SELECT order_id FROM commerce_order_terms WHERE order_id=?',[o.id]);if(t)fail('新版訂單請由付款核對流程填寫實際銀行入帳時間',409);}
  if (o.payment_method === 'points') fail('點數訂單的運費付款政策尚未開放，不可標記現金收款', 409);
  if (o.order_status === '已取消') fail('已取消訂單不可付款');
  if (o.payment_status === '已付款') return;
  if (o.payment_method === 'cash_on_delivery') {
    if (!['已出貨', '已完成'].includes(o.order_status)) fail('貨到付款須出貨後，依物流收現 / 結算紀錄確認收款', 409);
    await c.query("UPDATE orders SET payment_status='已付款',paid_at=COALESCE(paid_at,NOW()) WHERE id=?", [o.id]);
    if(o.user_id)await enqueueNotification(c,{userId:o.user_id,kind:'payment_confirmed',reference:o.id,eventKey:'order:'+o.id+':payment_confirmed'});
    await grantForOrderEvent(c,{orderId:o.id,event:'payment_confirmed'});
    return;
  }
  if (o.order_status !== '待付款') fail('訂單狀態不允許確認付款', 409);
  await c.query(
    "UPDATE orders SET payment_status='已付款', order_status='已成立',paid_at=COALESCE(paid_at,NOW()) WHERE id=?",
    [o.id],
  );
  await c.query(
    "UPDATE payments SET status='已確認',confirmed_at=COALESCE(confirmed_at,NOW()) WHERE order_id=? AND status='待確認'",
    [o.id],
  );
  if(o.user_id)await enqueueNotification(c,{userId:o.user_id,kind:'payment_confirmed',reference:o.id,eventKey:'order:'+o.id+':payment_confirmed'});
  await grantForOrderEvent(c,{orderId:o.id,event:'payment_confirmed'});
}
async function status(id, body, userId, admin = false) {
  return transaction(async (c) => {
    const o = await locked(c, id, userId);
    if (o.payment_method === 'points') fail('點數訂單請使用點數商城交易流程', 409);
    const target = body.order_status,
      payment = body.payment_status;
    if (
      (!target && !payment) ||
      (target && !['待付款', '已成立', '已出貨', '已完成', '已取消'].includes(target)) ||
      (payment && !['未付款', '待確認', '已付款'].includes(payment))
    )
      fail('無效狀態');
    if (!admin && (payment || !['已取消', '已完成'].includes(target))) fail('不允許此操作', 403);
    if (target && payment) fail('請分別操作付款與訂單狀態');
    if (payment) {
      if (payment === o.payment_status) return { message: '狀態未變更' };
      if (payment !== '已付款') fail('待確認由付款回報建立，已付款不可回退', 409);
      await confirmPayment(c, o);
    } else if (target !== o.order_status) {
      if (target === '已取消') {
        if (o.payment_method === 'points') fail('點數訂單取消與返點政策尚未確定，請聯絡客服', 409);
        if (!['待付款', '已成立'].includes(o.order_status)) fail('此訂單不可取消', 409);
        if (
          typeof body.cancel_reason !== 'string' ||
          !body.cancel_reason.trim() ||
          body.cancel_reason.length > 255
        )
          fail('請填寫取消原因');
        const [items] = await c.query(
          'SELECT product_id,quantity FROM order_items WHERE order_id=? ORDER BY product_id',
          [id],
        );
        for (const it of items)
          require('./sku-legacy-guard').product((await c.query('SELECT * FROM products WHERE id=? FOR UPDATE',[it.product_id]))[0][0]);
        for (const it of items)
          await c.query('UPDATE products SET stock=stock+? WHERE id=?', [
            it.quantity,
            it.product_id,
          ]);
        await c.query(
          "UPDATE orders SET order_status='已取消',cancel_reason=?,cancelled_at=NOW() WHERE id=?",
          [body.cancel_reason, id],
        );
        // 優惠券 (063): an order cancelled before payment gives its coupon back; after payment it stays used.
        if (o.payment_status === '未付款') await require('./coupons').release(c, id);
        // 滿額贈 (075): a cancelled order was never shipped, so its gift goes back to the gift's stock.
        await require('./order-gifts').release(c, id);
        if(o.user_id)await enqueueNotification(c,{userId:o.user_id,kind:'order_cancelled',reference:id,eventKey:'order:'+id+':cancelled'});
      } else if (target === '已完成' && o.order_status === '已出貨') {
        await c.query(
          "UPDATE orders SET order_status='已完成',completed_at=COALESCE(completed_at,NOW()),customer_received_at=COALESCE(customer_received_at,NOW()) WHERE id=?",
          [id],
        );
        await grantForOrderEvent(c,{orderId:id,event:'order_completed'});
      } else fail('不允許此狀態轉換；請由付款確認或配送確認操作', 409);
    }
    return { message: '狀態已更新' };
  });
}
const shipmentStatuses = ['待交寄', '運送中', '配送中', '已送達', '配送異常', '退回'];
function shipmentInput(b) {
  for (const key of ['carrier_name', 'carrier_code', 'tracking_number', 'tracking_url'])
    if (typeof b[key] !== 'string' || b[key].length > (key === 'tracking_url' ? 2048 : 200))
      fail('配送欄位格式錯誤');
  if (!shipmentStatuses.includes(b.logistics_status)) fail('無效物流狀態');
  if (b.tracking_url) {
    let u;
    try {
      u = new URL(b.tracking_url);
    } catch {
      fail('查件網址必須是 HTTPS');
    }
    if (u.protocol !== 'https:' || u.username || u.password) fail('查件網址必須是 HTTPS');
    b = { ...b, tracking_url: u.href };
  }
  return b;
}
// 確認出貨 on an order and its shipment already locked in this transaction (the admin's button, or 綠界物流 reporting
// that the carrier has the parcel: source 'ecpay').
async function dispatchLocked(c, o, s, { senderMode, source = 'manual' } = {}) {
  const id = o.id;
  const pointsReady = o.payment_method === 'points' && require('./points-redemption').freeOrderReady(o,
    await require('./points-redemption').orderSnapshot(c, Number(id)));
  const paymentReady = o.payment_method === 'points' ? pointsReady : o.payment_method === 'cash_on_delivery' || o.payment_status === '已付款';
  if (
    o.order_status !== '已成立' ||
    !paymentReady ||
    typeof s?.carrier_name !== 'string' || !s.carrier_name.trim() ||
    typeof s?.tracking_number !== 'string' || !s.tracking_number.trim()
  )
    fail('須為已成立訂單，匯款須先確認收款，並先儲存宅配公司及託運單號', 409);
  // DATETIME has no timezone. Match the notification UTC clock explicitly;
  // mysql2 timezone options do not change MySQL CURRENT_TIMESTAMP semantics.
  const [[stamp]] = await c.query("SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%d %H:%i:%s.%f') AS shipment_event_at");
  await c.query(
    "UPDATE shipments SET logistics_status='運送中',shipped_at=?,shipped_at_basis='UTC',status_updated_at=?,status_updated_at_basis='UTC',source=? WHERE id=?",
    [stamp.shipment_event_at, stamp.shipment_event_at, source, s.id],
  );
  await c.query(
    "UPDATE orders SET order_status='已出貨',shipped_at_basis=CASE WHEN shipped_at IS NULL THEN 'UTC' ELSE shipped_at_basis END,shipped_at=COALESCE(shipped_at,?) WHERE id=?",
    [stamp.shipment_event_at, id],
  );
  await require('./notification-outbox').enqueueShipment(c, o, s, { senderMode });
  if(o.user_id)await enqueueNotification(c,{userId:o.user_id,kind:'shipment_dispatched',reference:id,eventKey:'shipment:'+s.id+':dispatched'});
}
async function shipment(id, body, dispatch = false, { senderMode } = {}) {
  return transaction(async (c) => {
    await require('./shipment-schema').assertShipmentSchema(c);
    const o = await locked(c, id);
    if (o.payment_method === 'points') fail('點數訂單配送尚未接入新版交易流程', 409);
    if(require('./commerce-policy').enabled())await require('./commerce-orders').assertPhysicalFulfillment(c,id);
    if (o.order_status === '已取消') fail('已取消訂單不可維護配送', 409);
    const [rows] = await c.query(
      'SELECT * FROM shipments WHERE order_id=? ORDER BY id LIMIT 1 FOR UPDATE',
      [id],
    );
    const s = rows[0];
    if (dispatch) {
      if (s?.shipped_at) return { message: '已確認出貨' };
      // Both reads above are locking reads in this same transaction. Never compare
      // against a prior GET or updated_at, and never apply client delivery fields.
      const expected = body?.expected_dispatch_version;
      if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected) ||
          expected !== dispatchVersion(o.id, s)) {
        fail('配送資料已變更或缺少有效版本，請重新核對後再確認出貨', 409);
      }
      await dispatchLocked(c, o, s, { senderMode });
    } else {
      const b = shipmentInput(body);
      if (!s?.shipped_at && b.logistics_status !== '待交寄') fail('請先確認出貨');
      if (s)
        await c.query(
          "UPDATE shipments SET carrier_name=?,carrier_code=?,tracking_number=?,tracking_url=?,logistics_status=?,delivered_at_basis=CASE WHEN ?='已送達' AND delivered_at IS NULL THEN 'UTC' ELSE delivered_at_basis END,delivered_at=CASE WHEN ?='已送達' THEN COALESCE(delivered_at,UTC_TIMESTAMP(3)) ELSE delivered_at END,status_updated_at=UTC_TIMESTAMP(3),status_updated_at_basis='UTC',source='manual' WHERE id=?",
          [
            b.carrier_name,
            b.carrier_code,
            b.tracking_number,
            b.tracking_url,
            b.logistics_status,
            b.logistics_status,
            b.logistics_status,
            s.id,
          ],
        );
      else
        await c.query(
          "INSERT INTO shipments (order_id,carrier_name,carrier_code,tracking_number,tracking_url,logistics_status,source,status_updated_at,status_updated_at_basis) VALUES (?,?,?,?,?,?,'manual',UTC_TIMESTAMP(3),'UTC')",
          [
            id,
            b.carrier_name,
            b.carrier_code,
            b.tracking_number,
            b.tracking_url,
            b.logistics_status,
          ],
        );
      if(o.user_id&&(!s||['carrier_name','carrier_code','tracking_number','tracking_url','logistics_status'].some(k=>s[k]!==b[k]))){
        const digest=require('node:crypto').createHash('sha256').update(JSON.stringify([b.carrier_name,b.carrier_code,b.tracking_number,b.tracking_url,b.logistics_status])).digest('hex');
        await enqueueNotification(c,{userId:o.user_id,kind:'shipment_updated',reference:id,eventKey:'order:'+id+':delivery:'+digest});
      }
    }
    return { message: dispatch ? '已確認出貨' : '配送資料已儲存' };
  });
}
module.exports = {
  pool,
  fail,
  transaction,
  run,
  locked,
  detail,
  create,
  status,
  confirmPayment,
  shipment,
  shipmentInput,
  dispatchLocked,
};
