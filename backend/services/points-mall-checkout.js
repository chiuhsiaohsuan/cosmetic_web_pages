'use strict';
// Composed only by points-mall-checkout-isolated.js (tests) or points-mall-checkout-production.js
// (closed by default). verifyTarget must come from one of those reviewed compositions.
// 038 sidecar is the order-level state; item snapshots carry delivery and catalog facts.
// The legacy 032 fulfillment/read adapter is single-SKU and must not read these orders.
const V = require('./sku-validation');
const MV = require('./member-validation');
const R = require('./points-repository');
const Read = require('./points-mall-mysql-read-store');
const Catalog = require('./sku-orders');
const Metadata = require('./sku-points');
const Shipping = require('./points-mall-policy');
const Fulfillment = require('./points-mall-fulfillment');
const Payment = require('./points-mall-payment-policy');
const Methods = require('./shipping-methods');
const Calendar = require('./points-mall-calendar-snapshot');
const Points = require('./points-mall-hold-store');
const Stock = require('./points-mall-stock-hold');
const Money = require('./money');
const { dispatchVersion } = require('./dispatch-version');
const Logistics = require('./ecpay-logistics');
const Tiers = require('./member-tiers');

function fail(code, status = 409) { throw Object.assign(Error(code), { code, status }); }
const json = x => typeof x === 'string' ? JSON.parse(x) : x;
// Debited redemptions (points and stock consumed); the first two had a shipping fee paid (transfer or 綠界金流).
const SHIPPING_PAID = ['paid', 'paid_online'];
const DEBITED = [...SHIPPING_PAID, 'no_payment_required'];
// 綠界金流 tables not there yet (066) or not readable by this account yet (067).
const ONLINE_ABSENT = ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR'];
const sqlTime = at => R.sqlUtc(new Date(at));
const date = (alias, name, out = name) => `DATE_FORMAT(${alias}.${name},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${out}`;
async function insert(c, table, values) {
  const names = Object.keys(values);
  const [r] = await c.query(`INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`, Object.values(values));
  if (r.affectedRows !== 1) fail('POINTS_CHECKOUT_WRITE_UNCONFIRMED', 503);
  return r.insertId == null ? null : String(r.insertId);
}
async function change(c, sql, args) {
  const [r] = await c.query(sql, args);
  if (r.affectedRows !== 1) fail('POINTS_CHECKOUT_CONFLICT');
}
function shippingRule(value) {
  V.fields(value, ['mode', 'pointsThreshold']);
  if (!['fixed', 'free', 'threshold_free'].includes(value.mode)) fail('POINTS_SHIPPING_RULE_INVALID');
  if (value.mode === 'threshold_free') V.integer(value.pointsThreshold, 1);
  else if (value.pointsThreshold !== undefined) fail('POINTS_SHIPPING_RULE_INVALID');
  return Object.freeze({ ...value });
}
function request(body) {
  V.fields(body, ['items', 'deliveryCode', 'destination', 'expectedShippingFee', 'linkedOrderId']);
  // The method itself (fee, address vs store) is resolved inside the transaction from the delivery source.
  if (typeof body.deliveryCode !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(body.deliveryCode)) fail('POINTS_DELIVERY_INVALID', 400);
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) fail('POINTS_CART_INVALID', 400);
  const items = body.items.map(i => {
    V.fields(i, ['skuId', 'quantity', 'pointsEach', 'offerVersion', 'skuVersion', 'familyVersion']);
    V.id(i.skuId, 'sku'); V.integer(i.quantity, 1, 99); V.integer(i.pointsEach, 1);
    for (const f of ['offerVersion', 'skuVersion', 'familyVersion']) V.version(i[f]);
    return { ...i };
  }).sort((a, b) => BigInt(a.skuId) < BigInt(b.skuId) ? -1 : 1);
  if (new Set(items.map(i => i.skuId)).size !== items.length) fail('POINTS_CART_DUPLICATE_SKU', 400);
  // Mixed checkout: the redemption ships with this general order and has no shipping fee of its own.
  const linkedOrderId = body.linkedOrderId === undefined || body.linkedOrderId === null ? null : V.id(String(body.linkedOrderId), 'sku');
  return { items, deliveryCode: body.deliveryCode, linkedOrderId,
    destinationBody: body.destination, destination: null, expectedShippingFee: body.expectedShippingFee };
}
// Same field limits as the existing shipments model (orders.shipmentInput).
function deliveryInput(body) {
  const optional = (v, max) => {
    if (v === undefined || v === null || v === '') return '';
    if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) fail('POINTS_SHIPMENT_INPUT_INVALID', 400);
    return v.trim();
  };
  const required = v => { const t = optional(v, 200); if (!t) fail('POINTS_SHIPMENT_INPUT_INVALID', 400); return t; };
  let trackingUrl = optional(body.trackingUrl, 2048);
  if (trackingUrl) {
    let u; try { u = new URL(trackingUrl); } catch { fail('POINTS_SHIPMENT_INPUT_INVALID', 400); }
    if (u.protocol !== 'https:' || u.username || u.password) fail('POINTS_SHIPMENT_INPUT_INVALID', 400);
    trackingUrl = u.href;
  }
  return { carrier_name: required(body.carrierName), carrier_code: optional(body.carrierCode, 200),
    tracking_number: required(body.trackingNumber), tracking_url: trackingUrl };
}
// 綠界物流 (schema 061): a method linked to an ECPay service needs ECPay's receiver rules (name, mobile, a store
// picked on ECPay's map). A linked redemption ships in its general order's parcel, so only one placed on its own is recorded.
function ecpayReceiver(a) {
  return a.kind === 'store' ? { name: a.recipientName, phone: a.phone, storeId: a.storeId, storeName: a.storeName, storeAddress: a.storeAddress }
    : { name: a.recipientName, phone: a.phone, postalCode: a.postalCode, city: a.county, district: a.district, address: a.detail };
}
function ecpayCheck(method, destination) {
  if (!method.ecpay) return null;
  Logistics.checkRecipient(method.ecpay, ecpayReceiver(destination));
  return method.ecpay;
}
const ADMIN_ACTIONS = ['confirm', 'reject', 'refund', 'expire', 'delivery', 'ship'];

// deliveryMethods: where delivery options come from. Production passes the admin-managed shipping_methods
// source; the default keeps the original fixed options (isolated tests, legacy behaviour).
function create({ pool, verifyTarget, shipping, clock = () => new Date(), units = {}, fulfillment = false,
  deliveryMethods = Methods.staticSource(Shipping.DELIVERY) } = {}) {
  // verifyTarget must come from an explicitly reviewed isolated test composition.
  // No default pool, credentials, environment flags, HTTP mounting or schema creation.
  if (!pool || typeof pool.getConnection !== 'function' || typeof verifyTarget !== 'function' || typeof clock !== 'function')
    throw Error('Explicit isolated pool, target review and clock required');
  // Shipment reads/writes need shipments privileges; closed unless explicitly enabled.
  if (typeof fulfillment !== 'boolean') throw Error('Explicit fulfillment flag required');
  const rule = shippingRule(shipping);
  if (!deliveryMethods || typeof deliveryMethods.find !== 'function' || typeof deliveryMethods.list !== 'function')
    throw Error('Explicit delivery method source required');
  const U = { points: Points, stock: Stock, calendar: Calendar, catalog: Catalog, metadata: Metadata, read: Read, ...units };
  // An active method for the points mall, or POINTS_DELIVERY_INVALID. A zero fee means no shipping payment.
  async function methodFor(c, code) {
    const m = await deliveryMethods.find(c, code);
    if (!m) fail('POINTS_DELIVERY_INVALID');
    return m;
  }
  const freeFor = (method, points) => rule.mode === 'free' || method.fee === '0.00' ||
    (rule.mode === 'threshold_free' && points >= rule.pointsThreshold);
  let halted = false;
  function now() {
    const at = clock();
    if (!(at instanceof Date) || !Number.isFinite(at.getTime()) || at.getUTCFullYear() < 2000 || at.getUTCFullYear() > 9998)
      fail('POINTS_CLOCK_INVALID');
    return at.toISOString();
  }
  async function transaction(work, readOnly = false) {
    if (halted && !readOnly) fail('POINTS_CHECKOUT_HALTED', 503);
    const c = await pool.getConnection();
    let begun = false, attempting = false, committing = false, discard = false;
    try {
      const target = await verifyTarget(c);
      if (target?.verified !== true || !['isolated', 'production'].includes(target.kind) || target.reservationPayment038 !== true)
        fail('POINTS_CHECKOUT_ISOLATED_TARGET_REQUIRED', 503);
      await c.query("SET SESSION time_zone='+00:00'");
      await c.query(`SET TRANSACTION ISOLATION LEVEL READ COMMITTED, ${readOnly ? 'READ ONLY' : 'READ WRITE'}`);
      attempting = true; await c.beginTransaction(); begun = true;
      if (halted && !readOnly) fail('POINTS_CHECKOUT_HALTED', 503);
      const value = await work(c);
      committing = true; await c.commit(); return value;
    } catch (e) {
      if (committing || (attempting && !begun)) discard = true;
      else if (begun) { try { await c.rollback(); } catch { discard = true; } }
      if (discard) {
        halted = true;
        throw Object.assign(Error('POINTS_CHECKOUT_TRANSACTION_UNKNOWN'), {
          code: 'POINTS_CHECKOUT_TRANSACTION_UNKNOWN', status: 503, outcome: 'unknown', retryAllowed: false,
        });
      }
      throw e;
    } finally {
      try { if (discard) c.destroy(); else c.release(); } catch { halted = true; }
    }
  }
  async function authorize(c, actor, admin, lock = true) {
    V.fields(actor, ['ownerId', 'authVersion']); V.id(actor.ownerId, 'actor'); V.integer(actor.authVersion);
    const [[u]] = await c.query('SELECT role,status,is_deleted,auth_version FROM users WHERE id=?' + (lock ? ' FOR SHARE' : ''), [actor.ownerId]);
    if (!u || u.status !== 'active' || Number(u.is_deleted) !== 0 || Number(u.auth_version) !== actor.authVersion ||
        u.role !== (admin ? 'admin' : 'member')) fail('POINTS_MALL_FORBIDDEN', 403);
  }
  async function idempotent(c, actor, action, body, key, work, beforeInsert = null) {
    key = MV.requestKey(key).toLowerCase();
    const scope = `points-mall-v2:${action}:${actor.ownerId}`, hash = V.digest(body);
    if (beforeInsert) {
      const [[existing]] = await c.query('SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE', [scope, key]);
      if (existing) {
        if (existing.payload_hash !== hash) fail('POINTS_MALL_IDEMPOTENCY_CONFLICT');
        if (existing.result_json !== null) return { ...json(existing.result_json), replayed: true };
        fail('POINTS_MALL_UNRESOLVED', 503);
      }
      await beforeInsert();
    }
    let added = true;
    try { await insert(c, 'order_requests', { scope, request_key: key, payload_hash: hash }); }
    catch (e) { if (e.code !== 'ER_DUP_ENTRY') throw e; added = false; }
    const [[r]] = await c.query('SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=? FOR UPDATE', [scope, key]);
    if (!r || r.payload_hash !== hash) fail('POINTS_MALL_IDEMPOTENCY_CONFLICT');
    if (r.result_json !== null) return { ...json(r.result_json), replayed: true };
    if (!added) fail('POINTS_MALL_UNRESOLVED', 503);
    const result = await work(hash);
    await insert(c, 'commerce_admin_audit', { actor_id: actor.ownerId, order_id: result.orderId,
      action: `points_mall_${action}`, details: JSON.stringify({ ...result, requestHash: hash }), created_at: sqlTime(now()) });
    await change(c, 'UPDATE order_requests SET result_json=? WHERE scope=? AND request_key=? AND payload_hash=? AND result_json IS NULL',
      [JSON.stringify(result), scope, key, hash]);
    return { ...result, replayed: false };
  }
  async function consume(c, ownerId, orderId, state, paymentId = null) {
    await U.stock.assertComplete(c, { userId: ownerId, orderId, state: 'active' });
    const debit = await U.points.consume(c, { userId: ownerId, orderId }, { clock });
    await change(c, `UPDATE points_redemption_orders SET debit_txn_id=?,payment_state=?,shipping_payment_status=?
WHERE order_id=? AND user_id=? AND debit_txn_id IS NULL AND payment_state=?`,
    [debit.txnId, state.status, state.status === 'paid' ? 'paid' : 'not_required', orderId, ownerId,
      state.status === 'paid' ? 'awaiting_review' : 'reserving_no_payment']);
    await U.stock.consume(c, { userId: ownerId, orderId }, { clock });
    await change(c, "UPDATE orders SET payment_status='已付款',paid_at=? WHERE id=? AND payment_method='points' AND shipped_at IS NULL",
      [sqlTime(now()), orderId]);
    return { orderId, paymentState: state.status, pointsSpent: debit.points, paymentId };
  }
  async function checkPaymentWindow(c, state) {
    const createdAt = state.createdAt;
    const report = { amount: state.shippingFee, transferredAt: createdAt, accountLast5: '00000' };
    for (const submittedAt of [createdAt, new Date(Date.parse(state.paymentDueAt) - 1).toISOString()])
      await U.calendar.submit(c, state, report, () => new Date(submittedAt));
  }
  async function redeem(actor, body, key) {
    const input = request(body);
    return transaction(async c => {
      await authorize(c, actor, false);
      const method = await methodFor(c, input.deliveryCode);
      input.destination = Fulfillment.destinationFor(method, input.destinationBody);
      const ecpay = input.linkedOrderId ? null : ecpayCheck(method, input.destination);
      const requestedPoints = input.items.reduce((sum, item) => sum + item.quantity * item.pointsEach, 0);
      V.integer(requestedPoints, 1);
      const requestedFree = !!input.linkedOrderId || freeFor(method, requestedPoints);
      return idempotent(c, actor, 'redeem', input, key, async hash => {
        await R.lockAccount(c, Number(actor.ownerId));
        await U.catalog.lockCatalog(c, input.items.map(i => i.skuId));
        // Offers are read-only here. Shared locks prevent offer edits/deletes until
        // commit; lockCatalog already holds exclusive locks on mutable SKU stock.
        for (const i of input.items) await c.query('SELECT product_id FROM points_redemption_items WHERE product_id=? FOR SHARE', [i.skuId]);
        const at = now(), lines = [];
        let total = 0;
        const reader = U.read.repository(c, [input.deliveryCode]);
        let tier = null; // looked up only when an offer is tier-limited (084)
        for (const i of input.items) {
          const o = await reader.offer(i.skuId);
          if (!o || !o.active || o.kind !== 'fixed_physical' || o.policyVersion !== Shipping.VERSION ||
              o.temperature !== 'ambient' || !o.deliveryCodes.includes(input.deliveryCode)) fail('POINTS_OFFER_UNAVAILABLE');
          for (const field of ['pointsEach', 'offerVersion', 'skuVersion', 'familyVersion'])
            if (i[field] !== o[field]) fail('POINTS_OFFER_CHANGED');
          V.integer(o.stock); V.integer(o.perOrderLimit, 1);
          if (o.stock < i.quantity) fail('OUT_OF_STOCK');
          if (o.perOrderLimit < i.quantity) fail('REDEMPTION_LIMIT');
          if ((o.startsAt && o.startsAt > at) || (o.endsAt && o.endsAt <= at)) fail('REDEMPTION_PERIOD_CLOSED');
          if (o.minTier && o.minTier !== 'white' && !Tiers.reaches(tier ??= await Tiers.viewerTier(c, actor.ownerId), o.minTier)) fail('POINTS_TIER_REQUIRED');
          if (o.memberLimitScope !== 'sku_lifetime' || !['unlimited', 'units', 'requests'].includes(o.memberLimitUnit))
            fail('MEMBER_LIMIT_POLICY_UNDECIDED');
          if (o.memberLimitUnit !== 'unlimited') {
            V.integer(o.memberLimit, 1);
            const usage = await U.stock.memberUsage(c, { userId: actor.ownerId, productId: i.skuId });
            V.integer(usage[o.memberLimitUnit]);
            if (usage[o.memberLimitUnit] + (o.memberLimitUnit === 'units' ? i.quantity : 1) > o.memberLimit) fail('MEMBER_LIMIT');
          }
          total += i.quantity * i.pointsEach; V.integer(total, 1);
          lines.push({ ...i, metadata: await U.metadata.metadata(c, i.skuId) });
        }
        const linked = input.linkedOrderId ? await linkedCashOrder(c, actor.ownerId, input.linkedOrderId, input.deliveryCode, at) : null;
        const free = !!linked || freeFor(method, total);
        const state = Payment.initial(input.deliveryCode, at, { freeShipping: free, fee: method.fee });
        if (input.expectedShippingFee !== state.shippingFee) fail('POINTS_SHIPPING_FEE_CHANGED');
        // Recheck using the persisted creation time in case offer locks crossed a calendar boundary.
        if (!free) await checkPaymentWindow(c, state);
        const a = input.destination;
        const [[user]] = await c.query('SELECT email FROM users WHERE id=?', [actor.ownerId]);
        const orderId = V.id(await insert(c, 'orders', { user_id: actor.ownerId, receiver_name: a.recipientName,
          receiver_phone: a.phone, receiver_email: MV.email(user?.email),
          receiver_address: a.kind === 'address' ? MV.fullAddress(a) : a.storeAddress,
          receiver_county: a.county ?? null, receiver_district: a.district ?? null, receiver_postal_code: a.postalCode ?? null,
          receiver_address_detail: a.detail ?? null, receiver_address_data_version: a.dataVersion ?? null,
          total_amount: state.shippingFee, payment_method: 'points', order_status: '已成立', payment_status: '未付款', created_at: sqlTime(at) }), 'sku');
        const items = [];
        for (const i of lines) {
          const p = i.metadata;
          const snapshot = { schemaVersion: 1, mallVersion: 2, familyId: p.family_id, skuId: i.skuId,
            name: p.name, label: p.variant_label, code: p.product_code, options: json(p.options_json),
            familyVersion: i.familyVersion, skuVersion: i.skuVersion, offerVersion: i.offerVersion,
            pointsEach: i.pointsEach, quantity: i.quantity, pointsSpent: i.pointsEach * i.quantity,
            priceBasis: 'points', productKind: 'fixed_physical', fulfillmentKind: 'shipping',
            recipient: a, deliveryCode: input.deliveryCode,
            shipping: linked ? { mode: 'free', fee: state.shippingFee, linkedOrderId: linked } : { ...rule, fee: state.shippingFee },
            delivery: { code: method.code, label: method.label, destination: method.destination, ...(ecpay ? { ecpay } : {}) },
            policyVersion: Shipping.VERSION, createdAt: at };
          const itemId = V.id(await insert(c, 'order_items', { order_id: orderId, product_id: i.skuId, quantity: i.quantity,
            price: 0, snapshot_version: 1, family_id_snapshot: p.family_id, product_name_snapshot: p.name,
            sku_code_snapshot: p.product_code, sku_label_snapshot: p.variant_label, family_version_snapshot: i.familyVersion,
            sku_version_snapshot: i.skuVersion, regular_price_snapshot: p.price, member_price_snapshot: p.member_price ?? p.price,
            price_basis: 'points', product_snapshot: JSON.stringify(snapshot) }), 'sku');
          items.push({ itemId, skuId: i.skuId, quantity: i.quantity });
        }
        await insert(c, 'points_redemption_orders', { order_id: orderId, user_id: actor.ownerId, product_id: null,
          quantity: null, points_each: null, points_spent: total, order_item_id: null, shipping_mode: linked ? 'free' : free ? rule.mode : 'fixed',
          shipping_fee: Number(state.shippingFee.split('.')[0]), shipping_payment_status: free ? 'not_required' : 'unpaid',
          debit_txn_id: null, created_at: sqlTime(at), payment_due_at: state.paymentDueAt && sqlTime(state.paymentDueAt),
          payment_state: linked ? 'linked_hold' : free ? 'reserving_no_payment' : 'awaiting_payment', active_payment_id: null, active_payment_kind: null });
        if (ecpay) await require('./ecpay-orders').recordAtCheckout(c, orderId, ecpay, ecpayReceiver(a));
        if (linked) await insert(c, 'points_mall_order_links', { redemption_order_id: orderId, cash_order_id: linked, user_id: actor.ownerId, created_at: sqlTime(at) });
        await U.points.reserve(c, { userId: actor.ownerId, orderId, points: total }, { clock });
        await U.stock.reserveAll(c, { userId: actor.ownerId, orderId, items, requestHash: hash }, { clock });
        await U.stock.assertComplete(c, { userId: actor.ownerId, orderId, state: 'active' });
        // Linked: points and stock stay held until the cash order is paid (settleLinked), or are released.
        const result = linked ? { orderId, paymentState: 'linked_hold', pointsSpent: 0, linkedOrderId: linked }
          : free ? await consume(c, actor.ownerId, orderId, state) : { orderId, paymentState: state.status, pointsSpent: 0 };
        return { ...result, reservedPoints: free && !linked ? 0 : total, items, shippingFee: state.shippingFee, paymentDueAt: state.paymentDueAt };
      }, async () => {
        if (!requestedFree) await checkPaymentWindow(c, Payment.initial(input.deliveryCode, now(), { fee: method.fee }));
      });
    });
  }
  /** The member's own, just-created, unpaid general order with the same delivery method; not linked yet. */
  async function linkedCashOrder(c, ownerId, cashId, deliveryCode, at) {
    const [[o]] = await c.query(`SELECT CAST(o.user_id AS CHAR) AS ownerId,o.payment_method,o.order_status,o.payment_status,o.shipped_at,t.kind,
${date('o', 'created_at', 'createdAt')} FROM orders o JOIN commerce_order_terms t ON t.order_id=o.id WHERE o.id=? FOR SHARE`, [cashId]);
    if (!o || o.ownerId !== String(ownerId) || o.payment_method === 'points' || o.kind !== 'physical' || o.order_status !== '待付款' ||
        o.payment_status !== '未付款' || o.shipped_at !== null) fail('POINTS_LINKED_ORDER_INVALID');
    if (Date.parse(at) - Date.parse(Read.instant(o.createdAt)) > 30 * 60 * 1000) fail('POINTS_LINKED_ORDER_INVALID');
    const [[taken]] = await c.query('SELECT redemption_order_id FROM points_mall_order_links WHERE cash_order_id=? FOR SHARE', [cashId]);
    if (taken) fail('POINTS_LINKED_ORDER_TAKEN');
    const [[item]] = await c.query('SELECT product_snapshot FROM order_items WHERE order_id=? ORDER BY id LIMIT 1', [cashId]);
    if (json(item?.product_snapshot)?.shipping?.delivery?.code !== deliveryCode) fail('POINTS_LINKED_DELIVERY_MISMATCH');
    return String(cashId);
  }
  /**
   * Linked redemptions follow their cash order: paid -> debit points and stock (no_payment_required);
   * cancelled/expired -> release the holds. Each order in its own transaction; safe to repeat.
   */
  async function syncLinked({ limit = 20 } = {}) {
    const ids = await transaction(async c => (await c.query(`SELECT CAST(l.redemption_order_id AS CHAR) AS id FROM points_mall_order_links l
JOIN points_redemption_orders r ON r.order_id=l.redemption_order_id WHERE r.payment_state='linked_hold' ORDER BY l.redemption_order_id LIMIT ?`, [limit]))[0], true);
    const results = [];
    for (const { id } of ids) {
      try { results.push(await settleLinked(id)); }
      catch (e) { results.push({ orderId: id, status: 'failed', code: e.code || 'ERROR' }); if (halted) break; }
    }
    return results;
  }
  async function settleLinked(orderId) {
    V.id(orderId, 'sku');
    return transaction(async c => {
      const [[l]] = await c.query('SELECT CAST(cash_order_id AS CHAR) AS cashId,CAST(user_id AS CHAR) AS userId FROM points_mall_order_links WHERE redemption_order_id=?', [orderId]);
      if (!l) fail('POINTS_LINK_NOT_FOUND', 404);
      await R.lockAccount(c, Number(l.userId));
      const [[r]] = await c.query('SELECT payment_state FROM points_redemption_orders WHERE order_id=? FOR UPDATE', [orderId]);
      if (r?.payment_state !== 'linked_hold') return { orderId, status: 'unchanged' };
      const [[cash]] = await c.query('SELECT order_status,payment_status FROM orders WHERE id=? FOR SHARE', [l.cashId]);
      const at = now();
      if (cash?.payment_status === '已付款') {
        await U.stock.assertComplete(c, { userId: l.userId, orderId, state: 'active' });
        const debit = await U.points.consume(c, { userId: l.userId, orderId }, { clock });
        await change(c, "UPDATE points_redemption_orders SET debit_txn_id=?,payment_state='no_payment_required' WHERE order_id=? AND payment_state='linked_hold' AND debit_txn_id IS NULL", [debit.txnId, orderId]);
        await U.stock.consume(c, { userId: l.userId, orderId }, { clock });
        await change(c, "UPDATE orders SET payment_status='已付款',paid_at=? WHERE id=? AND payment_method='points' AND shipped_at IS NULL", [sqlTime(at), orderId]);
        return { orderId, status: 'settled', pointsSpent: debit.points };
      }
      if (cash?.order_status === '已取消') {
        await U.stock.release(c, { userId: l.userId, orderId, actorId: null, requestHash: V.digest({ linkedRelease: orderId, cashOrderId: l.cashId }) }, { clock });
        await U.points.release(c, { userId: l.userId, orderId }, { clock });
        await change(c, "UPDATE points_redemption_orders SET payment_state='linked_released' WHERE order_id=? AND payment_state='linked_hold'", [orderId]);
        await change(c, "UPDATE orders SET order_status='已取消',cancelled_at=?,cancel_reason=? WHERE id=? AND shipped_at IS NULL AND order_status='已成立'", [sqlTime(at), '同筆一般訂單已取消', orderId]);
        return { orderId, status: 'released' };
      }
      return { orderId, status: 'waiting' };
    });
  }
  // 綠界金流 (066/067): the redemption's own online payment, or its 合併付款 group's. paid = the verified paid payment;
  // open = a number that can still be paid, or a payment the buyer started in the last 30 minutes. Before 066/067
  // (no table, or no SELECT for this account) there are none: the site offers online payment only once 067 is applied.
  async function online(c, orderId, at) {
    let rows;
    try {
      [rows] = await c.query(`SELECT CAST(p.id AS CHAR) AS id,p.status,${date('p', 'expire_at', 'expireAt')},${date('p', 'created_at', 'createdAt')},${date('p', 'paid_at', 'paidAt')}
FROM ecpay_payments p WHERE (p.scope='order' AND p.order_id=?) OR (p.scope='group' AND p.order_id=(SELECT g.group_id FROM order_payment_groups g WHERE g.order_id=?))
ORDER BY p.id`, [orderId, orderId]);
    } catch (e) { if (ONLINE_ABSENT.includes(e.code)) return { paid: null, open: false }; throw e; }
    const t = Date.parse(at);
    const paid = rows.find(p => p.status === 'paid') || null;
    const open = rows.some(p => (p.status === 'awaiting_payment' && (!p.expireAt || Date.parse(Read.instant(p.expireAt)) > t)) ||
      (p.status === 'started' && t - Date.parse(Read.instant(p.createdAt)) < 30 * 60 * 1000));
    return { paid: paid && { id: paid.id, paidAt: Read.instant(paid.paidAt) }, open };
  }
  /** A 合併付款 group with a cash order still waiting for payment (schema 067 grants the read; before it, no check). */
  async function groupStillOpen(c, orderId) {
    try {
      const [[r]] = await c.query(`SELECT COUNT(*) AS n FROM order_payment_groups g JOIN orders o ON o.id=g.order_id
        WHERE g.group_id=(SELECT x.group_id FROM order_payment_groups x WHERE x.order_id=?) AND o.payment_method<>'points' AND o.order_status='待付款'`, [orderId]);
      return Number(r?.n || 0) > 0;
    } catch (e) { if (ONLINE_ABSENT.includes(e.code)) return false; throw e; }
  }
  /** Redemptions still awaiting their shipping fee whose online payment (own or group) is paid: debit and mark paid_online. */
  async function syncOnline({ limit = 20 } = {}) {
    let ids;
    try {
      ids = await transaction(async c => (await c.query(`SELECT CAST(r.order_id AS CHAR) AS id FROM points_redemption_orders r
WHERE r.payment_state='awaiting_payment' AND EXISTS (SELECT 1 FROM ecpay_payments p WHERE p.status='paid' AND ((p.scope='order' AND p.order_id=r.order_id)
OR (p.scope='group' AND p.order_id=(SELECT g.group_id FROM order_payment_groups g WHERE g.order_id=r.order_id)))) ORDER BY r.order_id LIMIT ?`, [limit]))[0], true);
    } catch (e) { if (ONLINE_ABSENT.includes(e.code)) return []; throw e; }
    const results = [];
    for (const { id } of ids) {
      try { results.push(await settleOnline(id)); }
      catch (e) { results.push({ orderId: id, status: 'failed', code: e.code || 'ERROR' }); if (halted) break; }
    }
    return results;
  }
  // The shipping fee was paid online: debit the held points and stock like a confirmed transfer (no payments row and
  // no review calendar; the payment is the ecpay_payments row). The 24-hour deadline does not apply to money received
  // for a number ECPay issued in time. Points debt still needs the admin (as with a transfer).
  async function settleOnline(orderId) {
    V.id(orderId, 'sku');
    return transaction(async c => {
      const [[order]] = await c.query('SELECT CAST(user_id AS CHAR) AS ownerId,payment_method,order_status,shipped_at FROM orders WHERE id=? FOR UPDATE', [orderId]);
      if (!order || order.payment_method !== 'points') fail('POINTS_MALL_NOT_FOUND', 404);
      const [[r]] = await c.query('SELECT payment_state FROM points_redemption_orders WHERE order_id=? FOR UPDATE', [orderId]);
      if (r?.payment_state !== 'awaiting_payment') return { orderId, status: 'unchanged' };
      if (order.order_status !== '已成立' || order.shipped_at !== null) return { orderId, status: 'review', code: 'POINTS_ORDER_TERMINAL' };
      await R.lockAccount(c, Number(order.ownerId));
      const { paid } = await online(c, orderId, now());
      if (!paid) return { orderId, status: 'waiting' };
      const totals = await R.ledgerTotals(c, Number(order.ownerId));
      if (totals.debt > 0) return { orderId, status: 'review', code: 'POINTS_MALL_DEBT_MANUAL_REVIEW_REQUIRED' };
      await U.stock.assertComplete(c, { userId: order.ownerId, orderId, state: 'active' });
      const debit = await U.points.consume(c, { userId: order.ownerId, orderId }, { clock });
      await change(c, `UPDATE points_redemption_orders SET debit_txn_id=?,payment_state='paid_online',shipping_payment_status='paid'
WHERE order_id=? AND payment_state='awaiting_payment' AND debit_txn_id IS NULL AND active_payment_id IS NULL`, [debit.txnId, orderId]);
      await U.stock.consume(c, { userId: order.ownerId, orderId }, { clock });
      await change(c, "UPDATE orders SET payment_status='已付款',paid_at=? WHERE id=? AND payment_method='points' AND shipped_at IS NULL",
        [sqlTime(paid.paidAt || now()), orderId]);
      return { orderId, status: 'settled', pointsSpent: debit.points, onlinePaymentId: paid.id };
    });
  }
  async function locked(c, actor, orderId, admin) {
    V.id(orderId, 'sku');
    const [[order]] = await c.query('SELECT CAST(user_id AS CHAR) AS ownerId,payment_method,order_status,shipped_at FROM orders WHERE id=? FOR UPDATE', [orderId]);
    if (!order || order.payment_method !== 'points' || (!admin && order.ownerId !== actor.ownerId)) fail('POINTS_MALL_NOT_FOUND', 404);
    if (order.order_status !== '已成立' || order.shipped_at !== null) fail('POINTS_ORDER_TERMINAL');
    const [[r]] = await c.query(`SELECT r.*,CAST(r.active_payment_id AS CHAR) AS paymentId,
${date('r', 'created_at', 'createdAt')},${date('r', 'payment_due_at', 'paymentDueAt')}
FROM points_redemption_orders r WHERE r.order_id=? FOR UPDATE`, [orderId]);
    if (!r || ['legacy', 'reserving_no_payment'].includes(r.payment_state) || String(r.user_id) !== order.ownerId)
      fail('POINTS_ORDER_UNSUPPORTED');
    await R.lockAccount(c, Number(order.ownerId));
    const [items] = await c.query('SELECT product_snapshot FROM order_items WHERE order_id=? ORDER BY id FOR SHARE', [orderId]);
    const snapshots = items.map(i => json(i.product_snapshot));
    const first = snapshots[0];
    if (!first || snapshots.some(s => s.mallVersion !== 2 || s.deliveryCode !== first.deliveryCode ||
        V.digest(s.shipping) !== V.digest(first.shipping)) ||
        snapshots.reduce((sum, s) => sum + s.pointsEach * s.quantity, 0) !== Number(r.points_spent)) fail('POINTS_ORDER_SNAPSHOT_INVALID', 503);
    const state = { status: r.payment_state, deliveryCode: first.deliveryCode,
      shippingFee: Money.formatCents(Money.parseMoneyToCents(String(r.shipping_fee))),
      createdAt: Read.instant(r.createdAt), paymentDueAt: Read.instant(r.paymentDueAt), report: null, receipt: null };
    // shipping_fee is stored in whole dollars, unlike payments.amount (DECIMAL).
    if (state.shippingFee !== first.shipping.fee) fail('POINTS_ORDER_SNAPSHOT_INVALID', 503);
    return { orderId, ownerId: order.ownerId, state, paymentId: r.paymentId, row: r };
  }
  async function event(c, o, type, actorId, hash, at, reason = null) {
    await insert(c, 'points_mall_payment_events', { order_id: o.orderId, payment_id: o.paymentId,
      payment_kind: 'points_mall_shipping', event_type: type, actor_user_id: actorId,
      // A rejected report may be submitted again with identical contents. Each
      // payment attempt has its own identity; request replay is handled above.
      event_key: V.digest({ orderId: o.orderId, paymentId: o.paymentId, type, hash }), reason, occurred_at: sqlTime(at) });
  }
  async function command(actor, action, body, key) {
    const admin = ADMIN_ACTIONS.includes(action);
    if (!['submit', 'cancel', ...ADMIN_ACTIONS].includes(action)) fail('POINTS_ACTION_INVALID');
    if (['delivery', 'ship'].includes(action) && !fulfillment) fail('POINTS_FULFILLMENT_NOT_OPEN', 503);
    const extras = { submit: ['amount', 'transferredAt', 'accountLast5'], confirm: ['amount', 'bankReceivedAt', 'reference'], reject: ['reason'], cancel: ['reason'], expire: [], refund: ['reason'],
      delivery: ['carrierName', 'carrierCode', 'trackingNumber', 'trackingUrl', 'expectedDispatchVersion'], ship: ['expectedDispatchVersion'] }[action];
    V.fields(body, ['orderId', 'expectedState', 'paymentId', ...extras]);
    V.id(body.orderId, 'sku');
    // Expiry is an explicit admin command, not a newly enabled background worker.
    return transaction(async c => {
      await authorize(c, actor, admin);
      return idempotent(c, actor, action, body, key, async hash => {
        const o = await locked(c, actor, body.orderId, admin);
        if (body.expectedState !== o.state.status || (body.paymentId ?? null) !== o.paymentId) fail('POINTS_CHECKOUT_CONFLICT');
        let at = now(), result;
        if (action === 'refund') {
          if (!DEBITED.includes(o.state.status)) fail('POINTS_REFUND_NOT_DEBITED');
          const reason = MV.text(body.reason, 1, 200, 'reason');
          await U.stock.assertComplete(c, { userId: o.ownerId, orderId: o.orderId, state: 'consumed' });
          const restored = await U.points.refund(c, { userId: o.ownerId, orderId: o.orderId, actorId: actor.ownerId }, { clock });
          await U.stock.refund(c, { userId: o.ownerId, orderId: o.orderId, actorId: actor.ownerId, requestHash: hash }, { clock });
          await change(c, "UPDATE orders SET order_status='已取消',cancelled_at=?,cancel_reason=? WHERE id=? AND shipped_at IS NULL AND order_status='已成立'", [sqlTime(now()), reason, o.orderId]);
          // Keep sidecar paid/no_payment_required and consumed holds as original payment evidence.
          result = { ...restored, paymentState: o.state.status, orderStatus: 'cancelled',
            shippingRefundRequired: SHIPPING_PAID.includes(o.state.status), reason };
        } else if (action === 'delivery' || action === 'ship') {
          // Only fully debited orders: points consumed, stock consumed, shipping paid or not required.
          if (!DEBITED.includes(o.state.status) || o.row.debit_txn_id == null) fail('POINTS_SHIPMENT_NOT_READY');
          await U.stock.assertComplete(c, { userId: o.ownerId, orderId: o.orderId, state: 'consumed' });
          const [[s]] = await c.query(`SELECT CAST(id AS CHAR) AS id,carrier_name,carrier_code,tracking_number,tracking_url,logistics_status,shipped_at
FROM shipments WHERE order_id=? ORDER BY id LIMIT 1 FOR UPDATE`, [o.orderId]);
          if ((body.expectedDispatchVersion ?? null) !== dispatchVersion(o.orderId, s)) fail('POINTS_SHIPMENT_VERSION_CONFLICT');
          if (s && (s.shipped_at !== null || s.logistics_status !== '待交寄')) fail('POINTS_SHIPMENT_STATE_INVALID');
          at = now(); const t = sqlTime(at);
          if (action === 'delivery') {
            const d = deliveryInput(body);
            let shipmentId = s?.id;
            if (s) await change(c, `UPDATE shipments SET carrier_name=?,carrier_code=?,tracking_number=?,tracking_url=?,logistics_status='待交寄',
source='manual',status_updated_at=?,status_updated_at_basis='UTC' WHERE id=? AND order_id=? AND shipped_at IS NULL`,
              [d.carrier_name, d.carrier_code, d.tracking_number, d.tracking_url, t, s.id, o.orderId]);
            else shipmentId = V.id(await insert(c, 'shipments', { order_id: o.orderId, ...d, logistics_status: '待交寄', source: 'manual',
              status_updated_at: t, status_updated_at_basis: 'UTC' }), 'sku');
            result = { orderId: o.orderId, shipmentId, logisticsStatus: '待交寄', paymentState: o.state.status,
              dispatchVersion: dispatchVersion(o.orderId, { id: shipmentId, ...d }) };
          } else {
            if (!s?.carrier_name?.trim() || !s.tracking_number?.trim()) fail('POINTS_SHIPMENT_DATA_INCOMPLETE');
            await change(c, `UPDATE shipments SET logistics_status='運送中',shipped_at=?,shipped_at_basis='UTC',status_updated_at=?,status_updated_at_basis='UTC'
WHERE id=? AND order_id=? AND shipped_at IS NULL AND logistics_status='待交寄'`, [t, t, s.id, o.orderId]);
            await change(c, `UPDATE orders SET order_status='已出貨',shipped_at=?,shipped_at_basis='UTC'
WHERE id=? AND payment_method='points' AND order_status='已成立' AND shipped_at IS NULL`, [t, o.orderId]);
            // No LINE/in-app/outbox notification and no carrier integration in this phase.
            result = { orderId: o.orderId, orderStatus: 'shipped', shipmentId: s.id, shippedAt: at, paymentState: o.state.status };
          }
        } else if (action === 'submit') {
          const ol = await online(c, o.orderId, at);
          if (ol.paid || ol.open) fail('POINTS_MALL_ONLINE_PAYMENT_OPEN');
          const submitted = await U.calendar.submit(c, o.state, { amount: body.amount, transferredAt: body.transferredAt, accountLast5: body.accountLast5 }, clock);
          const report = submitted.state.report; at = report.submittedAt;
          const paymentId = V.id(await insert(c, 'payments', { order_id: o.orderId, payer_name: null, account_last5: report.accountLast5,
            amount: report.amount, status: '待確認', payment_kind: 'points_mall_shipping', submitted_at: sqlTime(at),
            mall_submitted_at: sqlTime(at), mall_transfer_at: sqlTime(report.transferredAt), mall_review_due_at: sqlTime(report.reviewDueAt) }), 'sku');
          for (const ref of submitted.calendarVersions) await insert(c, 'points_mall_payment_calendar_snapshots', {
            payment_id: paymentId, order_id: o.orderId, payment_kind: 'points_mall_shipping', calendar_year: ref.year,
            revision: ref.revision, version_id: ref.versionId });
          await change(c, `UPDATE points_redemption_orders SET payment_state='awaiting_review',active_payment_id=?,active_payment_kind='points_mall_shipping'
WHERE order_id=? AND payment_state='awaiting_payment' AND active_payment_id IS NULL`, [paymentId, o.orderId]);
          o.paymentId = paymentId;
          await event(c, o, 'report_submitted', actor.ownerId, hash, at);
          result = { orderId: o.orderId, paymentState: 'awaiting_review', paymentId, reviewDueAt: report.reviewDueAt };
        } else if (action === 'confirm' || action === 'reject') {
          if (o.state.status !== 'awaiting_review' || !o.paymentId) fail('POINTS_MALL_PAYMENT_STATE_INVALID');
          const [[p]] = await c.query(`SELECT p.*,${date('p', 'mall_submitted_at', 'submittedAt')},${date('p', 'mall_transfer_at', 'transferredAt')},
${date('p', 'mall_review_due_at', 'reviewDueAt')} FROM payments p WHERE p.id=? AND p.order_id=? AND p.payment_kind='points_mall_shipping' FOR UPDATE`, [o.paymentId, o.orderId]);
          if (!p || p.status !== '待確認') fail('POINTS_PAYMENT_REPORT_INVALID');
          const [refs] = await c.query('SELECT calendar_year AS year,CAST(version_id AS CHAR) AS versionId,CAST(revision AS CHAR) AS revision FROM points_mall_payment_calendar_snapshots WHERE payment_id=? ORDER BY calendar_year', [o.paymentId]);
          // Restore digests from approved immutable versions, then verify exact historical selection.
          const digests = [];
          for (const ref of refs) {
            const [[version]] = await c.query('SELECT calendar_sha256 AS digest FROM points_mall_calendar_versions WHERE id=? AND calendar_year=?', [ref.versionId, ref.year]);
            if (!version) fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
            digests.push({ year: Number(ref.year), digest: version.digest }); ref.year = Number(ref.year);
          }
          o.state.report = { amount: Money.formatCents(Money.parseMoneyToCents(String(p.amount))), accountLast5: p.account_last5,
            submittedAt: Read.instant(p.submittedAt), transferredAt: Read.instant(p.transferredAt), reviewDueAt: Read.instant(p.reviewDueAt), calendarDigests: digests };
          await U.calendar.verify(c, o.state, refs);
          at = now();
          if (action === 'confirm') {
            const totals = await R.ledgerTotals(c, Number(o.ownerId));
            const next = Payment.confirm(o.state, { amount: body.amount, bankReceivedAt: body.bankReceivedAt, reference: body.reference }, at, actor.ownerId, totals.debt);
            result = await consume(c, o.ownerId, o.orderId, next, o.paymentId);
            await change(c, "UPDATE payments SET status='已確認',confirmed_at=? WHERE id=? AND status='待確認'", [sqlTime(at), o.paymentId]);
            await event(c, o, 'payment_confirmed', actor.ownerId, hash, at);
            result.receipt = next.receipt;
          } else {
            Payment.reject(o.state, at);
            const reason = MV.text(body.reason, 1, 200, 'reason');
            await change(c, "UPDATE payments SET status='已退回' WHERE id=? AND status='待確認'", [o.paymentId]);
            await change(c, "UPDATE points_redemption_orders SET payment_state='awaiting_payment',active_payment_id=NULL,active_payment_kind=NULL WHERE order_id=? AND payment_state='awaiting_review' AND active_payment_id=?", [o.orderId, o.paymentId]);
            await event(c, o, 'report_rejected', actor.ownerId, hash, at, reason);
            result = { orderId: o.orderId, paymentState: 'awaiting_payment', paymentId: null, paymentDueAt: o.state.paymentDueAt };
          }
        } else {
          if (['awaiting_review', ...SHIPPING_PAID].includes(o.state.status)) fail('POINTS_MALL_PAYMENT_MANUAL_REVIEW_REQUIRED');
          // A number the member can still pay (or a payment already received) keeps the redemption.
          const ol = await online(c, o.orderId, at);
          if (ol.paid || ol.open) fail('POINTS_MALL_ONLINE_PAYMENT_OPEN');
          // 合併付款: the member cancels the whole group (its cash orders first, in 我的訂單 or through this page).
          if (action === 'cancel' && await groupStillOpen(c, o.orderId)) fail('POINTS_MALL_GROUP_CANCEL');
          const next = Payment.cancelUnpaid(o.state, at, action === 'expire');
          const reason = action === 'cancel' ? MV.text(body.reason, 1, 200, 'reason') : null;
          await U.stock.release(c, { userId: o.ownerId, orderId: o.orderId, actorId: actor.ownerId, requestHash: hash }, { clock });
          const released = await U.points.release(c, { userId: o.ownerId, orderId: o.orderId }, { clock });
          await change(c, "UPDATE points_redemption_orders SET payment_state=? WHERE order_id=? AND payment_state='awaiting_payment' AND debit_txn_id IS NULL", [next.status, o.orderId]);
          await change(c, "UPDATE orders SET order_status='已取消',cancelled_at=?,cancel_reason=? WHERE id=? AND shipped_at IS NULL AND order_status='已成立'", [sqlTime(at), reason ?? 'Payment expired', o.orderId]);
          await event(c, o, action === 'expire' ? 'payment_expired' : 'reservation_cancelled', action === 'expire' ? null : actor.ownerId, hash, at, reason);
          result = { orderId: o.orderId, paymentState: next.status, paymentId: null, ...released };
        }
        return result;
      });
    });
  }
  async function lookup(actor, action, key) {
    if (!['redeem', 'submit', 'cancel', ...ADMIN_ACTIONS].includes(action)) fail('POINTS_ACTION_INVALID');
    key = MV.requestKey(key).toLowerCase();
    return transaction(async c => {
      await authorize(c, actor, ADMIN_ACTIONS.includes(action), false);
      const [[r]] = await c.query('SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=?',
        [`points-mall-v2:${action}:${actor.ownerId}`, key]);
      return r?.result_json != null ? { status: 'committed', result: json(r.result_json), retryAllowed: false }
        : { status: r ? 'unresolved' : 'not_found', retryAllowed: false };
    }, true);
  }
  async function quote(actor, body) {
    V.fields(body, ['items', 'deliveryCode', 'destination']);
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 50) fail('POINTS_CART_INVALID', 400);
    if (typeof body.deliveryCode !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(body.deliveryCode)) fail('POINTS_DELIVERY_INVALID', 400);
    const input = body.items.map(i => {
      V.fields(i, ['skuId', 'quantity']); V.id(i.skuId, 'sku'); V.integer(i.quantity, 1, 99); return i;
    });
    if (new Set(input.map(i => i.skuId)).size !== input.length) fail('POINTS_CART_DUPLICATE_SKU', 400);
    return transaction(async c => {
      await authorize(c, actor, false, false);
      const method = await methodFor(c, body.deliveryCode);
      const destination = Fulfillment.destinationFor(method, body.destination);
      ecpayCheck(method, destination);
      const reader = U.read.repository(c, [body.deliveryCode]), items = []; let totalPoints = 0;
      let tier = null;
      for (const i of input) {
        const o = await reader.offer(i.skuId);
        if (!o?.active || o.kind !== 'fixed_physical') fail('POINTS_OFFER_UNAVAILABLE');
        if (o.minTier && o.minTier !== 'white' && !Tiers.reaches(tier ??= await Tiers.viewerTier(c, actor.ownerId), o.minTier)) fail('POINTS_TIER_REQUIRED');
        if (o.stock < i.quantity) fail('OUT_OF_STOCK');
        if (o.perOrderLimit < i.quantity) fail('REDEMPTION_LIMIT');
        items.push({ ...i, pointsEach: o.pointsEach, offerVersion: o.offerVersion, skuVersion: o.skuVersion, familyVersion: o.familyVersion });
        totalPoints += i.quantity * o.pointsEach; V.integer(totalPoints, 1);
      }
      const free = freeFor(method, totalPoints);
      const state = Payment.initial(body.deliveryCode, now(), { freeShipping: free, fee: method.fee });
      return { request: { items, destination: body.destination, deliveryCode: body.deliveryCode, expectedShippingFee: state.shippingFee },
        destination, delivery: { code: method.code, label: method.label, destination: method.destination },
        totalPoints, shippingFee: state.shippingFee, paymentRequired: !free,
        serverNow: now(), reservation: false };
    }, true);
  }
  async function inspectIn(c, actor, orderId, admin) {
    V.id(orderId, 'sku');
    const [[r]] = await c.query(`SELECT CAST(o.id AS CHAR) AS orderId,CAST(o.user_id AS CHAR) AS ownerId,
o.order_status AS orderStatus,o.shipped_at,${date('o','shipped_at','shippedAt')},CAST(p.active_payment_id AS CHAR) AS paymentId,CAST(p.debit_txn_id AS CHAR) AS debitTxnId,
p.payment_state AS paymentState,p.points_spent AS totalPoints,p.shipping_fee AS shippingFee,
${date('p','payment_due_at','paymentDueAt')},${date('p','created_at','createdAt')}
FROM orders o JOIN points_redemption_orders p ON p.order_id=o.id
WHERE o.id=? AND o.payment_method='points' AND p.product_id IS NULL AND (?=1 OR o.user_id=?)`, [orderId, admin ? 1 : 0, actor.ownerId]);
    if (!r || (!admin && r.ownerId !== actor.ownerId)) fail('POINTS_ORDER_NOT_FOUND', 404);
    const [rows] = await c.query('SELECT product_snapshot FROM order_items WHERE order_id=? ORDER BY id', [orderId]);
    const items = rows.map(row => json(row.product_snapshot));
    if (!items.length || items.some(i => i.mallVersion !== 2)) fail('POINTS_ORDER_SNAPSHOT_INVALID', 503);
    const [payments] = await c.query(`SELECT CAST(id AS CHAR) AS paymentId,status,amount,account_last5 AS accountLast5,
${date('payments','mall_transfer_at','transferredAt')},${date('payments','mall_review_due_at','reviewDueAt')}
FROM payments WHERE order_id=? AND payment_kind='points_mall_shipping' ORDER BY id`, [orderId]);
    const current = payments.find(p => p.paymentId === r.paymentId);
    let s = null;
    if (fulfillment) [[s]] = await c.query(`SELECT CAST(id AS CHAR) AS id,carrier_name,carrier_code,tracking_number,tracking_url,logistics_status,
${date('shipments','shipped_at','shippedAt')} FROM shipments WHERE order_id=? ORDER BY id LIMIT 1`, [orderId]);
    const at = now(), open = r.orderStatus === '已成立' && r.shipped_at === null;
    const due = Read.instant(r.paymentDueAt);
    const debited = fulfillment && DEBITED.includes(r.paymentState) && r.debitTxnId != null;
    const ol = r.paymentState === 'awaiting_payment' ? await online(c, orderId, now()) : { paid: null, open: false };
    const shippable = debited && s?.logistics_status === '待交寄' && !s.shippedAt && !!s.carrier_name?.trim() && !!s.tracking_number?.trim();
    const actions = !open ? [] : admin
      ? r.paymentState === 'awaiting_review' ? ['confirm','reject']
        : DEBITED.includes(r.paymentState) ? [...(debited ? ['delivery'] : []), ...(shippable ? ['ship'] : []), 'refund']
        : r.paymentState === 'awaiting_payment' && due <= at && !ol.paid && !ol.open ? ['expire'] : []
      : r.paymentState === 'awaiting_payment' && !ol.paid && !ol.open ? (due > at ? ['submit','cancel'] : ['cancel']) : [];
    const [[link]] = await c.query('SELECT CAST(cash_order_id AS CHAR) AS cashId FROM points_mall_order_links WHERE redemption_order_id=?', [orderId]);
    const [[group]] = await c.query('SELECT CAST(group_id AS CHAR) AS groupId FROM order_payment_groups WHERE order_id=?', [orderId]).catch(e => {
      if (ONLINE_ABSENT.includes(e.code)) return [[]]; throw e; });
    return { orderId, orderStatus: r.orderStatus, paymentState: r.paymentState, paymentId: r.paymentId, linkedOrderId: link?.cashId ?? null,
      groupId: group?.groupId ?? null, onlinePayment: ol.paid ? 'paid' : ol.open ? 'open' : null,
      totalPoints: Number(r.totalPoints), shippingFee: Number(r.shippingFee).toFixed(2),
      createdAt: Read.instant(r.createdAt), paymentDueAt: due, serverNow: at, actions,
      reviewDueAt: current ? Read.instant(current.reviewDueAt) : null,
      destination: items[0].recipient, items: items.map(i => ({ skuId: i.skuId, name: i.name, quantity: i.quantity, pointsEach: i.pointsEach })),
      payments: payments.map(p => ({ ...p, amount: String(p.amount), transferredAt: Read.instant(p.transferredAt), reviewDueAt: Read.instant(p.reviewDueAt) })),
      shippingRefundRequired: r.orderStatus === '已取消' && SHIPPING_PAID.includes(r.paymentState), cashRefundConfirmed: false,
      shippedAt: Read.instant(r.shippedAt),
      // 綠界物流: the admin books the parcel on the order page (訂單與出貨).
      ...(items[0].delivery?.ecpay ? { ecpay: items[0].delivery.ecpay } : {}),
      shipment: s ? { carrierName: s.carrier_name, carrierCode: s.carrier_code, trackingNumber: s.tracking_number, trackingUrl: s.tracking_url,
        logisticsStatus: s.logistics_status, shippedAt: Read.instant(s.shippedAt), ...(admin ? { dispatchVersion: dispatchVersion(orderId, s) } : {}) } : null };
  }
  async function inspect(actor, orderId, admin = false) {
    return transaction(async c => { await authorize(c, actor, admin, false); return inspectIn(c, actor, orderId, admin); }, true);
  }
  async function list(actor, { before = null, state = null } = {}, admin = false) {
    if (before !== null) V.id(before, 'sku');
    if (state !== null && !['awaiting_payment','awaiting_review','paid','paid_online','no_payment_required','cancelled','expired','linked_hold','linked_released',...(admin ? ['awaiting_dispatch','linked'] : [])].includes(state)) fail('POINTS_STATE_INVALID', 400);
    // Redemptions shipped together with a general order form their own group (合併寄送) for admins; they are not
    // listed under 免運已成立 even though no shipping payment is needed.
    const LINKED = 'EXISTS (SELECT 1 FROM points_mall_order_links l WHERE l.redemption_order_id=o.id)';
    const condition = state === 'awaiting_dispatch'
      ? "(p.payment_state IN ('paid','paid_online','no_payment_required') AND o.order_status='已成立' AND p.debit_txn_id IS NOT NULL)"
      : state === 'linked' ? LINKED
      : state === 'no_payment_required' && admin ? `(p.payment_state='no_payment_required' AND NOT ${LINKED})`
      : '(? IS NULL OR p.payment_state=?)';
    const conditionArgs = condition.includes('?') ? [state, state] : [];
    return transaction(async c => {
      await authorize(c, actor, admin, false);
      const [rows] = await c.query(`SELECT CAST(o.id AS CHAR) AS id FROM orders o JOIN points_redemption_orders p ON p.order_id=o.id
WHERE o.payment_method='points' AND p.product_id IS NULL AND (?=1 OR o.user_id=?)
AND (? IS NULL OR o.id<?) AND ${condition} ORDER BY o.id DESC LIMIT 21`,
      [admin ? 1 : 0, actor.ownerId, before, before, ...conditionArgs]);
      const data = []; for (const row of rows.slice(0,20)) data.push(await inspectIn(c, actor, row.id, admin));
      return { data, nextBefore: rows.length > 20 ? rows[19].id : null, serverNow: now() };
    }, true);
  }
  async function catalog(actor, before = null) {
    if (before !== null) V.id(before, 'sku');
    return transaction(async c => {
      await authorize(c,actor,false,false);
      const [ids] = await c.query("SELECT CAST(product_id AS CHAR) AS id FROM points_redemption_items WHERE status='active' AND (? IS NULL OR product_id<?) ORDER BY product_id DESC LIMIT 21",[before,before]);
      const data = [], reader = U.read.repository(c,(await deliveryMethods.list(c)).map(d=>d.code));
      for(const {id} of ids.slice(0,20)) {
        try {
          const o = await reader.offer(id), p = await U.metadata.metadata(c,id);
          if(o?.active) data.push({skuId:id,name:p.name,label:p.variant_label,pointsEach:o.pointsEach,stock:o.stock,perOrderLimit:o.perOrderLimit,minTier:o.minTier});
        } catch(e) { if(e.status!==404) throw e; }
      }
      return {data,nextBefore:ids.length>20?ids[19].id:null};
    },true);
  }
  // ---- Public (guest) reads: browse the mall without signing in. Read-only, no member data. ----
  async function publicOffer(c, reader, id) {
    const o = await reader.offer(id);
    if (!o?.active) return null;
    const p = await U.metadata.metadata(c, id);
    const [[f]] = await c.query('SELECT description,content_layout FROM product_families WHERE id=?', [p.family_id]);
    const layout = f?.content_layout ? json(f.content_layout) : null;
    return { skuId: String(id), familyId: String(p.family_id), name: p.name, label: p.variant_label,
      description: f?.description ?? '', contentLayout: layout?.version === 2 ? layout : null, imageId: p.asset_id ? String(p.asset_id) : null,
      pointsEach: o.pointsEach, stock: o.stock, perOrderLimit: o.perOrderLimit,
      startsAt: o.startsAt ?? null, endsAt: o.endsAt ?? null, minTier: o.minTier ?? 'white' };
  }
  async function publicCatalog(before = null) {
    if (before !== null) V.id(before, 'sku');
    return transaction(async c => {
      const [ids] = await c.query("SELECT CAST(product_id AS CHAR) AS id FROM points_redemption_items WHERE status='active' AND (? IS NULL OR product_id<?) ORDER BY product_id DESC LIMIT 25", [before, before]);
      const reader = U.read.repository(c, (await deliveryMethods.list(c)).map(d => d.code)), data = [];
      for (const { id } of ids.slice(0, 24)) {
        try { const item = await publicOffer(c, reader, id); if (item) data.push(item); }
        catch (e) { if (e.status !== 404 && e.status !== 409) throw e; }
      }
      return { data, nextBefore: ids.length > 24 ? ids[23].id : null };
    }, true);
  }
  async function publicItem(skuId) {
    V.id(skuId, 'sku');
    return transaction(async c => {
      const reader = U.read.repository(c, (await deliveryMethods.list(c)).map(d => d.code));
      let item = null;
      try { item = await publicOffer(c, reader, skuId); }
      catch (e) { if (e.status !== 404 && e.status !== 409) throw e; }
      if (!item) fail('POINTS_OFFER_UNAVAILABLE', 404);
      return item;
    }, true);
  }
  /** Stored path of an image, only while it belongs to an active offer (main or variant image). */
  async function publicAssetPath(assetId) {
    V.id(assetId, 'asset');
    return transaction(async c => {
      const [[row]] = await c.query(`SELECT a.stored_path FROM product_media_assets a
WHERE a.id=? AND a.status='attached' AND EXISTS (SELECT 1 FROM points_redemption_items i JOIN products p ON p.id=i.product_id
JOIN product_families f ON f.id=p.family_id WHERE i.status='active' AND (p.variant_asset_id=a.id OR f.main_asset_id=a.id)) LIMIT 1`, [assetId]);
      if (!row) fail('POINTS_ASSET_NOT_PUBLIC', 404);
      return row.stored_path;
    }, true);
  }
  // Admin batch expiry (phase 1; no worker). Read-only candidate list plus review-overdue reminders.
  async function expirable(actor, { before = null } = {}) {
    if (before !== null) V.id(before, 'sku');
    return transaction(async c => {
      await authorize(c, actor, true, false);
      const at = now();
      const [due] = await c.query(`SELECT CAST(o.id AS CHAR) AS orderId,CAST(o.user_id AS CHAR) AS ownerId,p.points_spent AS totalPoints,
p.shipping_fee AS shippingFee,${date('p', 'payment_due_at', 'paymentDueAt')} FROM orders o JOIN points_redemption_orders p ON p.order_id=o.id
WHERE o.payment_method='points' AND p.product_id IS NULL AND o.order_status='已成立' AND o.shipped_at IS NULL
AND p.payment_state='awaiting_payment' AND p.payment_due_at<=? AND (? IS NULL OR o.id<?) ORDER BY o.id DESC LIMIT 51`, [sqlTime(at), before, before]);
      // Review deadlines are computed from approved business-day calendars at submission. Remind only.
      const [review] = await c.query(`SELECT CAST(o.id AS CHAR) AS orderId,CAST(p.active_payment_id AS CHAR) AS paymentId,
${date('y', 'mall_review_due_at', 'reviewDueAt')} FROM orders o JOIN points_redemption_orders p ON p.order_id=o.id
JOIN payments y ON y.id=p.active_payment_id AND y.order_id=o.id
WHERE o.payment_method='points' AND p.product_id IS NULL AND o.order_status='已成立' AND p.payment_state='awaiting_review'
AND y.mall_review_due_at<? ORDER BY y.mall_review_due_at,o.id LIMIT 50`, [sqlTime(at)]);
      const blocked = new Set();
      for (const r of due.slice(0, 50)) { const ol = await online(c, r.orderId, at); if (ol.paid || ol.open) blocked.add(r.orderId); }
      return { serverNow: at, nextBefore: due.length > 50 ? due[49].orderId : null,
        due: due.slice(0, 50).filter(r => !blocked.has(r.orderId)).map(r => ({ orderId: r.orderId, ownerId: r.ownerId, totalPoints: Number(r.totalPoints),
          shippingFee: Number(r.shippingFee).toFixed(2), paymentDueAt: Read.instant(r.paymentDueAt) })),
        reviewOverdue: review.map(r => ({ orderId: r.orderId, paymentId: r.paymentId, reviewDueAt: Read.instant(r.reviewDueAt) })) };
    }, true);
  }
  // Each order is expired by the existing command in its own transaction, with a per-order key derived
  // from the batch key: replaying the batch replays committed items and re-checks the rest.
  async function expireBatch(actor, body, key) {
    V.fields(body, ['orderIds']);
    if (!Array.isArray(body.orderIds) || body.orderIds.length < 1 || body.orderIds.length > 50) fail('POINTS_BATCH_INVALID', 400);
    for (const id of body.orderIds) V.id(id, 'sku');
    if (new Set(body.orderIds).size !== body.orderIds.length) fail('POINTS_BATCH_DUPLICATE_ORDER', 400);
    const base = MV.requestKey(key).toLowerCase();
    await transaction(c => authorize(c, actor, true, false), true);
    const derive = id => {
      const h = require('node:crypto').createHash('sha256').update(`points-mall-expire-batch:${base}:${id}`).digest('hex');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
    };
    const results = []; let stopped = false;
    for (const orderId of body.orderIds) {
      const requestKey = derive(orderId);
      if (stopped) { results.push({ orderId, status: 'not_attempted', requestKey }); continue; }
      try {
        const r = await command(actor, 'expire', { orderId, expectedState: 'awaiting_payment' }, requestKey);
        results.push({ orderId, status: 'expired', replayed: r.replayed === true, requestKey });
      } catch (e) {
        if (Number.isInteger(e.status) && e.status >= 400 && e.status < 500) results.push({ orderId, status: 'skipped', code: e.code || 'POINTS_REQUEST_INVALID', requestKey });
        else {
          // Unknown or unavailable: stop; never guess. The per-order key allows exact lookup/replay.
          results.push({ orderId, status: 'failed', code: e.outcome === 'unknown' ? 'POINTS_CHECKOUT_TRANSACTION_UNKNOWN' : 'POINTS_CHECKOUT_UNAVAILABLE',
            ...(e.outcome === 'unknown' ? { outcome: 'unknown' } : {}), requestKey });
          stopped = true;
        }
      }
    }
    const count = s => results.filter(r => r.status === s).length;
    const counts = { requested: results.length, expired: count('expired'), skipped: count('skipped'), failed: count('failed'), notAttempted: count('not_attempted') };
    return { results, counts, complete: counts.expired === counts.requested, serverNow: now() };
  }
  // Active delivery options for the capabilities endpoint (public shape: code, label, fee, destination).
  // A plain verified read (not transaction()): a failed options read must never halt Checkout.
  async function deliveryOptions() {
    const c = await pool.getConnection();
    try {
      const target = await verifyTarget(c);
      if (target?.verified !== true) fail('POINTS_CHECKOUT_ISOLATED_TARGET_REQUIRED', 503);
      return await deliveryMethods.list(c);
    } finally { c.release(); }
  }
  return Object.freeze({ redeem, command, lookup, quote, inspect, list, catalog, expirable, expireBatch, deliveryOptions,
    publicCatalog, publicItem, publicAssetPath, syncLinked, settleLinked, syncOnline, settleOnline });
}
module.exports = { create, shippingRule };
