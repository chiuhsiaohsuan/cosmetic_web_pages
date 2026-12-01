'use strict';
// Adapter-owned persistence; no default DB, HTTP mounting, worker or external sender.
const crypto = require('node:crypto');
const V = require('./member-validation');
const SV = require('./sku-validation');
const S = require('./points-mall-snapshot');
const F = require('./points-mall-fulfillment');
const C = require('./points-mall-cancellation');
const Policy = require('./points-mall-policy');
function fail(code, status = 409) { throw Object.assign(Error(code), { code, status }); }
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function actorValue(actor) {
  SV.fields(actor, ['ownerId', 'authVersion']); SV.id(actor.ownerId, 'actor');
  SV.integer(actor.authVersion); return actor;
}
function requestValue(body) {
  SV.fields(body, ['skuId', 'quantity', 'deliveryCode', 'destination', 'addressId', 'addressVersion']);
  SV.id(body.skuId, 'sku'); SV.integer(body.quantity, 1, 99);
  const delivery = Policy.shipping(body.deliveryCode);
  if (delivery.destination === 'store') {
    if (body.addressId !== undefined || body.addressVersion !== undefined) fail('POINTS_SNAPSHOT_ADDRESS_INVALID');
    const { kind, carrier, ...destination } = F.destination(body.deliveryCode, body.destination);
    return { skuId: body.skuId, quantity: body.quantity, deliveryCode: body.deliveryCode, destination };
  }
  if (body.destination !== undefined) fail('POINTS_SNAPSHOT_ADDRESS_INVALID');
  SV.id(body.addressId); SV.version(body.addressVersion);
  return { skuId: body.skuId, quantity: body.quantity, deliveryCode: body.deliveryCode,
    addressId: body.addressId, addressVersion: body.addressVersion };
}
function create({ store, tokens, clock = () => new Date(), ttlSeconds = 300 }) {
  if (!store || typeof store.begin !== 'function' || typeof store.read !== 'function' ||
      !tokens || typeof tokens.issue !== 'function' || typeof tokens.read !== 'function' ||
      !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 3600)
    throw Error('Explicit store, token codec and bounded TTL required');
  let halted = false;
  function now() { const d = clock(); if (!(d instanceof Date) || !Number.isFinite(d.getTime())) fail('POINTS_CLOCK_INVALID'); return d.toISOString(); }
  async function member(repo, actor, admin = false) {
    const m = await repo.member(actor.ownerId);
    if (!m || m.active !== true || m.authVersion !== actor.authVersion || (admin && m.admin !== true))
      fail('POINTS_MALL_FORBIDDEN', 403);
    return m;
  }
  async function transaction(work) {
    if (halted) fail('POINTS_MALL_SESSION_HALTED', 503);
    let unit;
    try { unit = await store.begin(); }
    catch(error) { if(error.outcome==='unknown')halted=true; throw error; }
    let committing = false;
    try {
      if (halted) fail('POINTS_MALL_SESSION_HALTED', 503);
      const result = await work(unit.repo);
      committing = true; await unit.commit(); return result;
    } catch (error) {
      let rolledBack = false;
      try { await unit.rollback(); rolledBack = true; } catch {}
      if (committing || !rolledBack) {
        halted = true;
        throw Object.assign(Error('POINTS_MALL_TRANSACTION_UNKNOWN'), {
          code:'POINTS_MALL_TRANSACTION_UNKNOWN',status:503,outcome:'unknown',retryAllowed:false,
        });
      }
      throw error;
    } finally {
      // Cleanup cannot replace an UNKNOWN result or turn a known COMMIT into a failure.
      try { await unit.release(); } catch { halted = true; }
    }
  }
  async function context(repo, actor, input, at) {
    const m = await member(repo, actor), offer = await repo.offer(input.skuId);
    if (m.admin !== false) fail('SKU_BUYER_NOT_APPROVED', 403);
    if (!offer || offer.active !== true || offer.kind !== 'fixed_physical' ||
        offer.policyVersion !== Policy.VERSION || offer.temperature !== 'ambient' ||
        !Array.isArray(offer.deliveryCodes) || !offer.deliveryCodes.includes(input.deliveryCode))
      fail('POINTS_OFFER_UNAVAILABLE');
    if (!Number.isSafeInteger(offer.stock) || offer.stock < input.quantity) fail('OUT_OF_STOCK');
    if (!Number.isSafeInteger(offer.perOrderLimit) || offer.perOrderLimit < 1 || input.quantity > offer.perOrderLimit)
      fail('REDEMPTION_LIMIT');
    if (!Number.isSafeInteger(offer.pointsEach) || offer.pointsEach < 1 ||
        BigInt(offer.pointsEach) * BigInt(input.quantity) > 2147483647n) fail('POINTS_OFFER_DATA_INVALID');
    for (const field of ['startsAt', 'endsAt']) {
      if (offer[field] !== null && (typeof offer[field] !== 'string' ||
          !Number.isFinite(Date.parse(offer[field])) || new Date(offer[field]).toISOString() !== offer[field]))
        fail('POINTS_OFFER_DATA_INVALID');
    }
    if ((offer.startsAt && offer.startsAt > at) || (offer.endsAt && offer.endsAt <= at)) fail('REDEMPTION_PERIOD_CLOSED');
    if (m.debtPoints !== 0) fail('POINTS_DEBT');
    const usage = await repo.usage(actor.ownerId, input.skuId);
    if (!['units', 'requests', 'unlimited'].includes(offer.memberLimitUnit) ||
        offer.memberLimitScope !== 'sku_lifetime' ||
        (offer.memberLimitUnit !== 'unlimited' && (!Number.isSafeInteger(offer.memberLimit) || offer.memberLimit < 1)))
      fail('MEMBER_LIMIT_POLICY_UNDECIDED');
    if (offer.memberLimitUnit !== 'unlimited') {
      const used = usage[offer.memberLimitUnit];
      if (!Number.isSafeInteger(used) || used < 0) fail('POINTS_OFFER_DATA_INVALID');
      if (BigInt(used) + BigInt(offer.memberLimitUnit === 'units' ? input.quantity : 1) > BigInt(offer.memberLimit))
        fail('MEMBER_LIMIT');
    }
    let destination = input.destination;
    if (input.addressId) {
      const address = await repo.address(actor.ownerId, input.addressId);
      if (!address || address.version !== input.addressVersion) fail('SKU_POINTS_ADDRESS_CHANGED');
      destination = address.destination;
    }
    const assembled = S.assemble({ ...input, destination, ownerId: actor.ownerId, authVersion: actor.authVersion,
      offerVersion: offer.offerVersion, familyVersion: offer.familyVersion, skuVersion: offer.skuVersion,
      specDigest: offer.specDigest, pointsEach: offer.pointsEach,
      availablePoints: await repo.availablePoints(actor.ownerId, at) });
    return assembled;
  }
  async function quote(actor, body) {
    actor = { ...actorValue(actor) }; const input = requestValue(body), at = now();
    return store.read(async repo => {
      const result = await context(repo, actor, input, at);
      return { ...result.quote, confirmationToken: result.quote.sufficientPoints ? tokens.issue(result.envelope, ttlSeconds) : null,
        destination: result.envelope.destination, submissionEnabled: false };
    });
  }
  async function command(actor, action, body, key) {
    actor = { ...actorValue(actor) }; key = V.requestKey(key).toLowerCase();
    let input;
    if (action === 'redeem') {
      SV.fields(body, ['request', 'confirmationToken']);
      if (typeof body.confirmationToken !== 'string' || body.confirmationToken.length > 16000) fail('POINTS_MALL_TOKEN_INVALID');
      input = { request: requestValue(body.request), confirmationToken: body.confirmationToken };
    } else {
      const extra = { confirm_payment: ['amount', 'bankReceivedAt', 'reference'], ship: ['carrierCode', 'trackingNumber'], cancel: ['reason'] }[action];
      if (!extra) fail('POINTS_FULFILLMENT_ACTION_INVALID');
      SV.fields(body, ['orderId', 'expectedVersion', ...extra]);
      SV.id(body.orderId, 'sku'); SV.version(body.expectedVersion);
      input = { orderId: body.orderId, expectedVersion: body.expectedVersion };
      if (action === 'cancel') input.reason = V.text(body.reason, 1, 200, '取消原因');
      if (action === 'ship') Object.assign(input, { carrierCode: body.carrierCode,
        trackingNumber: V.text(body.trackingNumber, 1, 100, '配送單號') });
      if (action === 'confirm_payment') Object.assign(input, { amount: body.amount,
        bankReceivedAt: body.bankReceivedAt, reference: V.text(body.reference, 1, 100, '入帳參考碼') });
    }
    const scope = `points-mall-v1:${action}:${actor.ownerId}`, digest = hash(input);
    return transaction(async repo => {
      const prior = await repo.request(scope, key, digest);
      await member(repo, actor, ['confirm_payment', 'ship'].includes(action));
      if (prior) {
        if (prior.hash !== digest) fail('POINTS_MALL_IDEMPOTENCY_CONFLICT');
        if (!prior.result) fail('POINTS_MALL_UNRESOLVED', 503);
        return { ...prior.result, replayed: true };
      }
      let at = now();
      let result;
      if (action === 'redeem') {
        tokens.read(input.confirmationToken, actor);
        let current = await context(repo, actor, input.request, at);
        // Account/catalog/address locks may have waited across expiry boundaries.
        const afterLocks = now();
        if (afterLocks !== at) { at = afterLocks; current = await context(repo, actor, input.request, at); }
        const accepted = tokens.read(input.confirmationToken, actor);
        S.assertConfirmation(accepted, current.envelope);
        if (!current.quote.sufficientPoints) fail('POINTS_INSUFFICIENT');
        const orderId = await repo.createOrder({ ownerId: actor.ownerId, envelope: current.envelope, at,
          state: F.initialState(input.request.deliveryCode), version: '1' });
        SV.id(orderId, 'sku');
        const debit = await repo.debitPoints({ ownerId: actor.ownerId, points: current.quote.requiredPoints, orderId, key, at });
        if (!debit || debit.points !== current.quote.requiredPoints || typeof debit.txnId !== 'string')
          fail('REDEMPTION_DEBIT_INCONSISTENT', 503);
        if (await repo.takeStock(input.request.skuId, input.request.quantity) !== true) fail('OUT_OF_STOCK');
        await repo.attachDebit(orderId, debit.txnId);
        result = { orderId, version: '1', pointsSpent: debit.points, shippingFee: current.envelope.shippingFee,
          shippingPaymentStatus: 'unpaid', fulfillmentStatus: 'pending' };
      } else {
        const order = await repo.order(input.orderId);
        if (!order || (action === 'cancel' && order.ownerId !== actor.ownerId)) fail('POINTS_MALL_NOT_FOUND', 404);
        const snapshot = S.canonicalEnvelope(order.envelope);
        if (snapshot.ownerId !== order.ownerId || snapshot.deliveryCode !== order.state?.deliveryCode ||
            snapshot.shippingFee !== order.state.shippingFee || order.orderId !== input.orderId)
          fail('POINTS_ORDER_SNAPSHOT_INVALID', 503);
        if (order.version !== input.expectedVersion) fail('POINTS_MALL_VERSION_CHANGED');
        at = now();
        const next = F.transition(order.state, action);
        let detail = {};
        if (action === 'confirm_payment') {
          if (input.amount !== order.state.shippingFee) fail('POINTS_SHIPPING_FEE_MISMATCH');
          if (typeof input.bankReceivedAt !== 'string' || !Number.isFinite(Date.parse(input.bankReceivedAt)) ||
              new Date(input.bankReceivedAt).toISOString() !== input.bankReceivedAt || input.bankReceivedAt > at)
            fail('POINTS_BANK_DATE_INVALID');
          detail = { amount: input.amount, bankReceivedAt: input.bankReceivedAt, reference: input.reference,
            confirmedAt: at, confirmedBy: actor.ownerId };
          await repo.insertReceipt(order.orderId, detail);
        } else if (action === 'ship') {
          const receipt = await repo.receipt(order.orderId);
          if (!receipt || receipt.amount !== order.state.shippingFee) fail('POINTS_SHIPPING_RECEIPT_MISSING');
          if (input.carrierCode !== order.state.deliveryCode) fail('POINTS_DELIVERY_INVALID');
          detail = { carrierCode: input.carrierCode, trackingNumber: input.trackingNumber, shippedAt: at };
          await repo.insertShipment(order.orderId, detail);
        } else {
          const source = await repo.cancellationInputs(order.orderId);
          at = now();
          const plan = C.plan({ ...source, cancelledAt: at });
          if (plan.originalPoints !== order.envelope.requiredPoints) fail('POINTS_CANCELLATION_DATA_INVALID');
          await repo.restorePoints(order, plan, at);
          await repo.returnStock(order.envelope.skuId, order.envelope.quantity);
          detail = { reason: input.reason, restoredPoints: plan.restoredPoints, expiredPoints: plan.expiredPoints,
            refundReviewRequired: order.state.shippingPaymentStatus === 'paid' };
          await repo.insertCancellation(order.orderId, { ...detail, plan, at, actorId: actor.ownerId });
        }
        const version = String(BigInt(order.version) + 1n); SV.version(version);
        if (await repo.updateOrder(order.orderId, order.version, next, version, at) !== true) fail('POINTS_MALL_VERSION_CHANGED');
        result = { orderId: order.orderId, version, shippingPaymentStatus: next.shippingPaymentStatus,
          fulfillmentStatus: next.fulfillmentStatus, ...detail };
      }
      await repo.audit({ actorId: actor.ownerId, orderId: result.orderId, action, at, version: result.version });
      await repo.finish(scope, key, digest, result);
      return result;
    });
  }
  async function lookup(actor, action, key) {
    actor = { ...actorValue(actor) }; V.requestKey(key);
    if (!['redeem', 'confirm_payment', 'ship', 'cancel'].includes(action)) fail('POINTS_FULFILLMENT_ACTION_INVALID');
    return store.read(async repo => {
      await member(repo, actor, ['confirm_payment', 'ship'].includes(action));
      const request = await repo.findRequest(`points-mall-v1:${action}:${actor.ownerId}`, key.toLowerCase());
      return request?.result ? { status: 'committed', result: request.result, retryAllowed: false }
        : { status: 'not_found', retryAllowed: false };
    });
  }
  async function inspect(actor, orderId, admin = false) {
    actor = { ...actorValue(actor) }; SV.id(orderId, 'sku');
    if (typeof admin !== 'boolean') fail('POINTS_MALL_FORBIDDEN', 403);
    return store.read(async repo => {
      await member(repo, actor, admin);
      const order = await repo.order(orderId);
      if (!order || (!admin && order.ownerId !== actor.ownerId)) fail('POINTS_MALL_NOT_FOUND', 404);
      const envelope = S.canonicalEnvelope(order.envelope); F.validate(order.state); SV.version(order.version);
      if (order.orderId !== orderId || envelope.ownerId !== order.ownerId || envelope.shippingFee !== order.state.shippingFee ||
          envelope.deliveryCode !== order.state.deliveryCode) fail('POINTS_ORDER_SNAPSHOT_INVALID', 503);
      const receipt = await repo.receipt(orderId), cancellation = await repo.cancellation(orderId);
      const shipment = await repo.shipment(orderId);
      if(order.state.fulfillmentStatus==='shipped' ? !shipment : !!shipment)fail('POINTS_SHIPMENT_DATA_INVALID',503);
      if(shipment&&(shipment.carrierCode!==envelope.deliveryCode||!utc(shipment.shippedAt)||
        typeof shipment.trackingNumber!=='string'||!shipment.trackingNumber.trim()||shipment.trackingNumber.length>100))fail('POINTS_SHIPMENT_DATA_INVALID',503);
      if (order.state.shippingPaymentStatus === 'paid' ? !receipt || receipt.amount !== envelope.shippingFee : !!receipt)
        fail('POINTS_SHIPPING_RECEIPT_INCONSISTENT', 503);
      if (receipt && (!utc(receipt.bankReceivedAt) || !utc(receipt.confirmedAt) || receipt.bankReceivedAt > receipt.confirmedAt ||
          typeof receipt.reference !== 'string' || !receipt.reference.trim())) fail('POINTS_SHIPPING_RECEIPT_INCONSISTENT', 503);
      if (receipt) SV.id(receipt.confirmedBy, 'actor');
      if (order.state.fulfillmentStatus === 'cancelled' ? !cancellation : !!cancellation)
        fail('POINTS_CANCELLATION_DATA_INVALID', 503);
      if (cancellation && (![cancellation.restoredPoints, cancellation.expiredPoints].every(v => Number.isSafeInteger(v) && v >= 0) ||
          cancellation.restoredPoints + cancellation.expiredPoints !== envelope.requiredPoints || !utc(cancellation.at) ||
          typeof cancellation.reason !== 'string' || !cancellation.reason.trim()))
        fail('POINTS_CANCELLATION_DATA_INVALID', 503);
      return { orderId, version: order.version, skuId: envelope.skuId, quantity: envelope.quantity,
        pointsEach: envelope.pointsEach, pointsSpent: envelope.requiredPoints,
        policyVersion: envelope.policyVersion, deliveryCode: envelope.deliveryCode, shippingFee: envelope.shippingFee,
        shippingPaymentStatus: order.state.shippingPaymentStatus, fulfillmentStatus: order.state.fulfillmentStatus,
        destination: envelope.destination,
        shipment:shipment?{carrierCode:shipment.carrierCode,trackingNumber:shipment.trackingNumber,shippedAt:shipment.shippedAt}:null,
        receipt: receipt ? { amount: receipt.amount, bankReceivedAt: receipt.bankReceivedAt, confirmedAt: receipt.confirmedAt,
          ...(admin ? { reference: receipt.reference, confirmedBy: receipt.confirmedBy } : {}) } : null,
        cancellation: cancellation ? { reason: cancellation.reason, restoredPoints: cancellation.restoredPoints,
          expiredPoints: cancellation.expiredPoints, cancelledAt: cancellation.at } : null,
        refundReviewRequired: order.state.fulfillmentStatus === 'cancelled' && order.state.shippingPaymentStatus === 'paid',
        submissionEnabled: false };
    });
  }
  return Object.freeze({ quote, command, lookup, inspect });
}
module.exports = { create };
