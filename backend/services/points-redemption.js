'use strict';
// Caller owns the transaction. No worker, sender, retry, environment mutation or pool singleton.
const P = require('./points-repository');
const V = require('./member-validation');
const { enqueueNotification } = require('./in-app-notifications');
const modeOf = mode => mode === 'threshold_free' ? 'free_over_points' : mode;
function request(body, key) {
  V.fields(body, ['productId', 'quantity', 'addressId']);
  const productId = P.parseIntId(body.productId);
  const addressId = P.parseId(String(body.addressId));
  if (!Number.isSafeInteger(body.quantity) || body.quantity < 1 || body.quantity > 99)
    P.fail(400, 'REDEMPTION_QUANTITY_INVALID', '兌換數量須為 1–99 的整數');
  return { productId, quantity: body.quantity, addressId, ...(key === undefined ? {} : { key: V.requestKey(key).toLowerCase() }) };
}
// The only executable shipping policy in this phase is explicitly configured free shipping.
// Other modes retain their configuration, but no amount/payment method is invented.
function shipping(item) {
  const mode = modeOf(item.shipping_mode);
  if (mode === 'restricted') return { mode, fee: null, paymentStatus: null, blocker: 'SHIPPING_RESTRICTED' };
  if (!['free', 'fixed', 'free_over_points'].includes(mode))
    return { mode, fee: null, paymentStatus: null, blocker: 'SHIPPING_CONFIG_INVALID' };
  const fee = item.shipping_fee == null ? null : Number(item.shipping_fee);
  const min = item.free_shipping_min_points == null ? null : Number(item.free_shipping_min_points);
  const uint = v => Number.isSafeInteger(v) && v >= 0;
  const valid = mode === 'free' ? fee === null && min === null
    : uint(fee) && (mode === 'fixed' ? min === null : uint(min) && min > 0);
  if (!valid) return { mode, fee: null, paymentStatus: null, blocker: 'SHIPPING_CONFIG_INVALID' };
  if (mode !== 'free') return { mode, fee, paymentStatus: null, blocker: 'SHIPPING_POLICY_UNDECIDED' };
  return { mode, fee: 0, paymentStatus: 'not_required', blocker: null };
}
async function load(c, userId, input, now, locking) {
  const suffix = locking ? ' FOR UPDATE' : '';
  const [[product]] = await c.query('SELECT id,name,status,stock,fulfillment_type,catalog_visibility FROM products WHERE id=?' + suffix, [input.productId]);
  await require('./sku-legacy-guard').mappedId(c,input.productId);
  const [[item]] = await c.query('SELECT * FROM points_redemption_items WHERE product_id=?' + suffix, [input.productId]);
  if (!product || product.status !== 'active' || !item || item.status !== 'active')
    P.fail(409, 'REDEMPTION_ITEM_UNAVAILABLE', '商品未公開或兌換規則已停用');
  if(product.catalog_visibility!=='points_only')P.fail(409,'POINTS_CATALOG_SEPARATION_REQUIRED','此商品尚未建立獨立商城庫存');
  const at = now.getTime();
  const instant = v => new Date(v instanceof Date ? v : String(v).includes('T') ? v : String(v).replace(' ', 'T') + 'Z').getTime();
  if ((item.starts_at && (!Number.isFinite(instant(item.starts_at)) || instant(item.starts_at) > at)) ||
      (item.ends_at && (!Number.isFinite(instant(item.ends_at)) || instant(item.ends_at) <= at)))
    P.fail(409, 'REDEMPTION_PERIOD_CLOSED', '目前不在商品兌換期間');
  if (input.quantity > Number(item.per_order_limit)) P.fail(409, 'REDEMPTION_LIMIT', '超過此商品每單兌換上限');
  if (!Number.isSafeInteger(Number(item.per_order_limit)) || Number(item.per_order_limit) < 1 ||
      Number(item.per_order_limit) > 99 || typeof product.name !== 'string' || !product.name.trim() || product.name.length > 255)
    P.fail(409, 'REDEMPTION_CONFIG_INVALID', '兌換商品設定不完整');
  const pointsEach = P.parsePoints(Number(item.points_cost));
  const pointsRequired = P.parsePoints(pointsEach * input.quantity);
  const [[raw]] = await c.query('SELECT * FROM member_addresses WHERE user_id=? AND id=?' + suffix, [userId, input.addressId]);
  if (!raw) P.fail(404, 'REDEMPTION_ADDRESS_NOT_FOUND', '找不到您的收件地址');
  const address = V.address({ recipientName: raw.recipient_name, phone: raw.phone, county: raw.county, district: raw.district,
    postalCode: raw.postal_code, detail: raw.address_detail, dataVersion: raw.address_data_version });
  const summary = await P.getSummary(c, userId, { now });
  const delivery = shipping(item), blockers = [];
  if((product.fulfillment_type??'physical')!=='physical')blockers.push('FULFILLMENT_POLICY_UNRESOLVED');
  if (delivery.blocker) blockers.push(delivery.blocker);
  if (!Number.isSafeInteger(Number(product.stock)) || Number(product.stock) < input.quantity) blockers.push('OUT_OF_STOCK');
  if (summary.debt > 0) blockers.push('POINTS_DEBT');
  if (summary.available < pointsRequired) blockers.push('POINTS_INSUFFICIENT');
  return { productId: String(product.id), productName: product.name, quantity: input.quantity, pointsEach, pointsRequired,
    available: summary.available, estimatedRemaining: Math.max(0, summary.available - pointsRequired),
    address, shipping: delivery, blockers, submissionEnabled: false };
}
async function quote(c, userId, body, { now = new Date() } = {}) {
  return load(c, P.parseIntId(userId), request(body), now, false);
}
async function redeem(c, userId, body, key, { env = process.env, now = new Date() } = {}) {
  if (env.POINTS_ENABLED !== 'true' || env.POINTS_REDEMPTION_ENABLED !== 'true')
    P.fail(503, 'REDEMPTION_DISABLED', '點數兌換尚未開放');
  userId = P.parseIntId(userId);
  const input = request(body, V.requestKey(key)), scope = 'points:' + userId;
  const digest = P.sha256(JSON.stringify(['points-order-v1', userId, input.productId, input.quantity, input.addressId]));
  await c.query('INSERT INTO order_requests (scope,request_key,payload_hash) VALUES (?,?,?) ON DUPLICATE KEY UPDATE request_key=request_key', [scope, input.key, digest]);
  const [[prior]] = await c.query('SELECT * FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE', [scope, input.key]);
  if (prior.payload_hash !== digest) P.fail(409, 'REDEMPTION_IDEMPOTENCY_CONFLICT', '同一請求鍵不可用於不同兌換內容');
  if (prior.result_json) return { ...json(prior.result_json), replayed: true };
  const [[user]] = await c.query('SELECT id,email,status,is_deleted FROM users WHERE id=? FOR UPDATE', [userId]);
  if (!user || user.status !== 'active' || user.is_deleted) P.fail(403, 'REDEMPTION_MEMBER_INACTIVE', '此會員目前無法兌換');
  // First consistent read happens after the member/account locks, avoiding stale RR snapshots.
  await P.lockAccount(c, userId);
  const preview = await load(c, userId, input, now, true);
  if (preview.blockers.length) P.fail(409, preview.blockers[0], '目前無法兌換，請核對點數、庫存與配送設定');
  const a = preview.address;
  const [created] = await c.query(`INSERT INTO orders
(user_id,receiver_name,receiver_phone,receiver_email,receiver_address,total_amount,payment_method,order_status,payment_status,
receiver_county,receiver_district,receiver_postal_code,receiver_address_detail,receiver_address_data_version)
VALUES(?,?,?,?,?,0,'points','已成立','未付款',?,?,?,?,?)`,
    [userId, a.recipientName, a.phone, V.email(user.email), V.fullAddress(a), a.county, a.district, a.postalCode, a.detail, a.dataVersion]);
  const orderId = P.parseIntId(created.insertId);
  await c.query('INSERT INTO order_items (order_id,product_id,quantity,price) VALUES (?,?,?,0)', [orderId, input.productId, input.quantity]);
  const debit = await P.postRedemptionDebit(c, { userId, need: preview.pointsRequired, orderId, requestKey: input.key, now });
  if (debit.status !== 'posted') P.fail(503, 'REDEMPTION_DEBIT_INCONSISTENT', '兌換扣點與訂單狀態不一致');
  const [stock] = await c.query('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?', [input.quantity, input.productId, input.quantity]);
  if (stock.affectedRows !== 1) P.fail(409, 'OUT_OF_STOCK', '商品庫存不足');
  await c.query(`INSERT INTO points_redemption_orders
(order_id,user_id,product_id,quantity,points_each,points_spent,shipping_mode,shipping_fee,shipping_payment_status,debit_txn_id,product_name_snapshot,created_at)
VALUES(?,?,?,?,?,?,'free',0,'not_required',?,?,?)`,
    [orderId, userId, input.productId, input.quantity, preview.pointsEach, preview.pointsRequired, debit.txnId, preview.productName, P.sqlUtc(now)]);
  await enqueueNotification(c, { userId, kind: 'order_created', reference: orderId, eventKey: `order:${orderId}:created` }, env);
  const result = { orderId, type: 'points_redemption', pointsSpent: preview.pointsRequired, debitTxnId: debit.txnId, shippingFee: 0, shippingPaymentStatus: 'not_required' };
  const [saved] = await c.query('UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=?', [JSON.stringify(result), scope, input.key]);
  if (saved.affectedRows !== 1) P.fail(503, 'REDEMPTION_RESULT_UNSAVED', '兌換結果未能保存');
  return result;
}
const json = value => typeof value === 'string' ? JSON.parse(value) : value;
async function byRequest(c, userId, key) {
  const [[row]] = await c.query('SELECT result_json FROM order_requests WHERE scope=? AND request_key=?', ['points:' + P.parseIntId(userId), V.requestKey(key).toLowerCase()]);
  return row?.result_json ? { status: 'committed', result: json(row.result_json) } : { status: 'not_found', retryAllowed: false };
}
async function history(c, userId, before) {
  userId = P.parseIntId(userId);
  const cursor = before === undefined ? null : P.parseIntId(before);
  const [rows] = await c.query(`SELECT r.order_id AS orderId,r.product_name_snapshot AS productName,r.quantity,r.points_spent AS pointsSpent,
r.shipping_fee AS shippingFee,r.shipping_payment_status AS shippingPaymentStatus,o.order_status AS orderStatus,r.created_at AS createdAt,
CASE WHEN JSON_UNQUOTE(JSON_EXTRACT(i.product_snapshot,'$.shipping.policyVersion'))='points-mall-shipping-bank-v1' THEN 'shipping_bank_v1' ELSE 'legacy' END AS fulfillmentFlow
FROM points_redemption_orders r JOIN orders o ON o.id=r.order_id LEFT JOIN order_items i ON i.id=r.order_item_id AND i.order_id=r.order_id WHERE r.user_id=?${cursor ? ' AND r.order_id<?' : ''} ORDER BY r.order_id DESC LIMIT 21`, [userId, ...(cursor ? [cursor] : [])]);
  return { items: rows.slice(0, 20), nextCursor: rows.length > 20 ? String(rows[19].orderId) : null };
}
async function orderSnapshot(c, orderId, userId) {
  const [[row]] = await c.query(`SELECT r.*,CAST(r.debit_txn_id AS CHAR) AS debit_txn_id FROM points_redemption_orders r WHERE r.order_id=?${userId === undefined ? '' : ' AND r.user_id=?'}`, [P.parseIntId(orderId), ...(userId === undefined ? [] : [P.parseIntId(userId)])]);
  if (!row) P.fail(404, 'REDEMPTION_NOT_FOUND', '找不到點數兌換訂單');
  return row;
}
const zeroMoney = value => { try { return require('./money').parseMoneyToCents(value) === 0n; } catch { return false; } };
const freeOrderReady = (o, r) => o.payment_method === 'points' && zeroMoney(o.total_amount) &&
  r?.shipping_mode === 'free' && Number(r.shipping_fee) === 0 && r.shipping_payment_status === 'not_required';
module.exports = { request, shipping, quote, redeem, byRequest, history, orderSnapshot, freeOrderReady, modeOf };
