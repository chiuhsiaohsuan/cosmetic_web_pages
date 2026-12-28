'use strict';
// Unmounted read-only adapter. No default pool, credentials, environment loading or retry.
const R = require('./points-repository');
const V = require('./member-validation');
const SV = require('./sku-validation');
const S = require('./points-mall-snapshot');
const Policy = require('./points-mall-policy');
const Money = require('./money');
const CONTRACT = 'points-mall-mysql-read-v1';
function fail(code) { throw Object.assign(Error(code), { code, status: 503 }); }
function integer(value) {
  if (!/^(0|[1-9]\d*)$/.test(String(value)) || !Number.isSafeInteger(Number(value))) fail('POINTS_MYSQL_DATA_INVALID');
  return Number(value);
}
function instant(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}000Z$/.test(value))
    fail('POINTS_MYSQL_TIME_INVALID');
  const canonical = value.replace(/000Z$/, 'Z');
  if (!Number.isFinite(Date.parse(canonical)) || new Date(canonical).toISOString() !== canonical) fail('POINTS_MYSQL_TIME_INVALID');
  return canonical;
}
const dateColumn = (alias, name, result) => `DATE_FORMAT(${alias}.${name},'%Y-%m-%dT%H:%i:%s.%fZ') AS ${result}`;
function json(value) { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { fail('POINTS_MYSQL_DATA_INVALID'); } }

function repository(c, deliveryCodes) {
  return Object.freeze({
    async member(ownerId) {
      SV.id(ownerId, 'actor');
      const [[u]] = await c.query('SELECT role,status,is_deleted,auth_version FROM users WHERE id=?', [ownerId]);
      if (!u) return null;
      const totals = await R.ledgerTotals(c, Number(ownerId));
      return { active: u.status === 'active' && integer(u.is_deleted) === 0 && ['member','admin'].includes(u.role),
        admin: u.role === 'admin', authVersion: integer(u.auth_version), debtPoints: totals.debt };
    },
    async offer(skuId) {
      SV.id(skuId, 'sku');
      // Reuse complete public family/taxonomy/media/channel eligibility, not just product.status.
      const p = await require('./sku-points').metadata(c, skuId);
      const [[o]] = await c.query(`SELECT i.*,CAST(i.offer_version AS CHAR) AS offerVersion,${dateColumn('i','starts_at','startsAt')},${dateColumn('i','ends_at','endsAt')} FROM points_redemption_items i WHERE i.product_id=?`, [skuId]);
      if (!o) return null;
      const profile = json(p.fulfillment_profile);
      if (!profile || profile.kind !== 'shipping' || profile.policyVersion !== Policy.VERSION || profile.temperature !== 'ambient' ||
          Object.keys(profile).some(k => !['kind','policyVersion','temperature'].includes(k))) fail('POINTS_SHIPPING_PROFILE_NOT_READY');
      return { active: p.sku_status === 'active' && o.status === 'active', kind: p.product_kind,
        policyVersion: profile.policyVersion, temperature: profile.temperature, deliveryCodes: [...deliveryCodes],
        stock: integer(p.stock), perOrderLimit: integer(o.per_order_limit), pointsEach: integer(o.points_cost),
        startsAt: instant(o.startsAt), endsAt: instant(o.endsAt),
        memberLimitUnit: o.member_limit_unit, memberLimitScope: o.member_limit_scope,
        memberLimit: o.per_member_limit === null ? null : integer(o.per_member_limit),
        offerVersion: SV.version(o.offerVersion), familyVersion: SV.version(p.family_version),
        skuVersion: SV.version(p.sku_version), specDigest: SV.digest(json(p.options_json)),
        // 084 限定兌換: lowest member tier allowed to redeem (white = every member). Before 084 the column is absent.
        minTier: ['blue', 'red'].includes(o.min_tier) ? o.min_tier : 'white' };
    },
    async usage(ownerId, skuId) {
      SV.id(ownerId, 'actor'); SV.id(skuId, 'sku');
      const [[r]] = await c.query('SELECT CAST(COUNT(*) AS CHAR) AS requests,CAST(COALESCE(SUM(quantity),0) AS CHAR) AS units FROM points_redemption_orders WHERE user_id=? AND product_id=?', [ownerId, skuId]);
      return { requests: integer(r.requests), units: integer(r.units) };
    },
    async address(ownerId, addressId) {
      SV.id(ownerId, 'actor'); SV.id(addressId);
      const [[a]] = await c.query('SELECT *,CAST(version AS CHAR) AS addressVersion FROM member_addresses WHERE user_id=? AND id=?', [ownerId, addressId]);
      if (!a) return null;
      return { version: SV.version(a.addressVersion), destination: V.address({ recipientName: a.recipient_name,
        phone: a.phone, county: a.county, district: a.district, postalCode: a.postal_code,
        detail: a.address_detail, dataVersion: a.address_data_version }) };
    },
    async availablePoints(ownerId, at) {
      SV.id(ownerId, 'actor');
      const summary = await R.getSummary(c, Number(ownerId), { now: new Date(at) });
      if (summary.debt !== 0) fail('POINTS_DEBT');
      return summary.available;
    },
    async findRequest(scope, key) {
      if (typeof scope !== 'string' || !/^points-mall-v1:(redeem|cancel|confirm_payment|ship):[1-9]\d{0,9}$/.test(scope)) fail('POINTS_MYSQL_SCOPE_INVALID');
      V.requestKey(key);
      const [[r]] = await c.query('SELECT payload_hash,result_json FROM order_requests WHERE scope=? AND request_key=?', [scope, key]);
      return r ? { hash: r.payload_hash, result: r.result_json === null ? null : json(r.result_json) } : null;
    },
    async order(orderId) {
      SV.id(orderId, 'sku');
      const [[r]] = await c.query(`SELECT CAST(f.order_id AS CHAR) AS orderId,CAST(f.version AS CHAR) AS version,f.envelope,f.policy_version,f.delivery_code,f.shipping_fee,f.fulfillment_status,
CAST(o.user_id AS CHAR) AS ownerId,o.payment_method,o.total_amount,o.payment_status,o.order_status,o.shipped_at,o.shipped_at_basis,
${dateColumn('o','cancelled_at','orderCancelledAt')},${dateColumn('f','cancelled_at','fulfillmentCancelledAt')},
CAST(p.user_id AS CHAR) AS redemptionOwner,CAST(p.product_id AS CHAR) AS productId,p.quantity,p.points_each,p.points_spent,p.shipping_mode,p.shipping_fee AS redemptionFee,p.shipping_payment_status
FROM points_mall_fulfillment f JOIN points_redemption_orders p ON p.order_id=f.order_id JOIN orders o ON o.id=f.order_id WHERE f.order_id=?`, [orderId]);
      if (!r) return null;
      const e = S.canonicalEnvelope(json(r.envelope));
      const fee = S.feeFromWhole(r.delivery_code, integer(r.shipping_fee));
      const orderState = { pending: ['已成立'], shipped: ['已出貨','已完成'], cancelled: ['已取消'] }[r.fulfillment_status];
      if (r.orderId !== orderId || r.ownerId !== e.ownerId || r.redemptionOwner !== e.ownerId || r.productId !== e.skuId ||
          r.policy_version !== e.policyVersion || r.delivery_code !== e.deliveryCode || fee !== e.shippingFee ||
          integer(r.quantity) !== e.quantity || integer(r.points_each) !== e.pointsEach || integer(r.points_spent) !== e.requiredPoints ||
          r.payment_method !== 'points' || r.shipping_mode !== 'fixed' || integer(r.redemptionFee) !== integer(r.shipping_fee) ||
          Money.parseMoneyToCents(r.total_amount) !== Money.parseMoneyToCents(fee) || !orderState?.includes(r.order_status) ||
          !['unpaid','paid'].includes(r.shipping_payment_status) ||
          (r.fulfillment_status === 'shipped' && r.shipping_payment_status !== 'paid') ||
          (r.fulfillment_status === 'shipped' ? r.shipped_at == null || r.shipped_at_basis !== 'UTC' : r.shipped_at != null) ||
          r.payment_status !== (r.shipping_payment_status === 'paid' ? '已付款' : '未付款')) fail('POINTS_ORDER_SNAPSHOT_INVALID');
      if (r.fulfillment_status === 'cancelled' && (!r.orderCancelledAt || !r.fulfillmentCancelledAt ||
          instant(r.orderCancelledAt) !== instant(r.fulfillmentCancelledAt))) fail('POINTS_ORDER_SNAPSHOT_INVALID');
      return { orderId, ownerId: r.ownerId, version: SV.version(r.version), envelope: e,
        state: { policyVersion: e.policyVersion, deliveryCode: e.deliveryCode, shippingFee: fee,
          paymentMethod: 'bank_transfer', shippingPaymentStatus: r.shipping_payment_status, fulfillmentStatus: r.fulfillment_status } };
    },
    async receipt(orderId) {
      SV.id(orderId, 'sku');
      const [[r]] = await c.query(`SELECT r.amount,r.reference,CAST(r.confirmed_by AS CHAR) AS confirmedBy,${dateColumn('r','bank_received_at','bankReceivedAt')},${dateColumn('r','confirmed_at','confirmedAt')},f.delivery_code FROM points_mall_shipping_receipts r JOIN points_mall_fulfillment f ON f.order_id=r.order_id WHERE r.order_id=?`, [orderId]);
      return r ? { amount: S.feeFromWhole(r.delivery_code, integer(r.amount)), reference: r.reference,
        confirmedBy: SV.id(r.confirmedBy, 'actor'), bankReceivedAt: instant(r.bankReceivedAt), confirmedAt: instant(r.confirmedAt) } : null;
    },
    async shipment(orderId) {
      SV.id(orderId,'sku');
      const [rows]=await c.query(`SELECT s.carrier_code,s.tracking_number,s.shipped_at_basis,${dateColumn('s','shipped_at','shippedAt')} FROM shipments s WHERE s.order_id=?`,[orderId]);
      if(rows.length>1)fail('POINTS_SHIPMENT_DATA_INVALID');
      if(!rows.length)return null;
      const r=rows[0];if(r.shipped_at_basis!=='UTC')fail('POINTS_SHIPMENT_DATA_INVALID');
      return {carrierCode:r.carrier_code,trackingNumber:r.tracking_number,shippedAt:instant(r.shippedAt)};
    },
    async cancellation(orderId) {
      SV.id(orderId, 'sku');
      const [[r]] = await c.query(`SELECT reason,restored_points,expired_points,${dateColumn('c','cancelled_at','cancelledAt')} FROM points_mall_cancellations c WHERE order_id=?`, [orderId]);
      return r ? { reason: r.reason, restoredPoints: integer(r.restored_points), expiredPoints: integer(r.expired_points), at: instant(r.cancelledAt) } : null;
    },
  });
}

function create({ pool, verifyConnection, verifySchema, deliveryCodes } = {}) {
  if (!pool || typeof pool.getConnection !== 'function' || typeof verifyConnection !== 'function' || typeof verifySchema !== 'function' ||
      !Array.isArray(deliveryCodes) || !deliveryCodes.length || new Set(deliveryCodes).size !== deliveryCodes.length)
    throw Error('Explicit pool, target/schema review and approved delivery codes required');
  deliveryCodes = deliveryCodes.map(code => Policy.shipping(code).code);
  return Object.freeze({
    async begin() { fail('POINTS_MALL_MYSQL_WRITES_NOT_READY'); },
    async read(work) {
      if (typeof work !== 'function') throw Error('Read callback required');
      const c = await pool.getConnection();
      let begun = false, discard = false;
      try {
        const identity = await verifyConnection(c);
        if (identity?.verified !== true) fail('POINTS_MYSQL_TARGET_NOT_VERIFIED');
        await c.query("SET SESSION time_zone='+00:00'");
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        await c.beginTransaction(); begun = true;
        const schema = await verifySchema(c);
        if (schema?.verified !== true || schema.contract !== CONTRACT) fail('POINTS_MYSQL_SCHEMA_NOT_VERIFIED');
        const result = await work(repository(c, deliveryCodes));
        // End the read-only snapshot without COMMIT; no application writes can be published.
        begun = false; await c.rollback();
        return result;
      } catch (error) {
        if (!begun) discard = true;
        if (begun) {
          try { await c.rollback(); } catch { discard = true; }
        }
        throw error;
      } finally {
        if (discard) c.destroy(); else c.release();
      }
    },
  });
}
module.exports = { CONTRACT, create, repository, instant };
