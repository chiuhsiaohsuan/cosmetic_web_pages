'use strict';
// Explicit synthetic exercise only: never imports a DB pool, env loader, HTTP or Worker.
const SCENARIOS = ['ship', 'cancel-unpaid', 'cancel-paid', 'cancel-expired'];
function plan() {
  return { mode: 'PLAN_ONLY', database: false, listener: false, externalNotifications: false,
    persistence: 'synthetic memory only', scenarios: SCENARIOS,
    command: 'node tools/phase4-web/points-mall-offline.cjs --synthetic --scenario=ship' };
}
async function exercise(scenario) {
  if (!SCENARIOS.includes(scenario)) throw Error('Unknown synthetic scenario');
  const crypto = require('node:crypto');
  const f = require('../../backend/test/points-mall-memory.cjs').fixture();
  let at = Date.parse('2026-11-13T00:00:00.000Z');
  const actor = { ownerId: '9', authVersion: 1 }, admin = { ownerId: '1', authVersion: 1 };
  const service = require('../../backend/services/points-mall-application').create({ store: f.store,
    tokens: require('../../backend/services/points-mall-token').codec(crypto.randomBytes(32), () => at),
    clock: () => new Date(at) });
  const request = { skuId: '12', quantity: 2, deliveryCode: 'seven_eleven',
    destination: { recipientName: '合成測試會員', phone: '0912345678', storeId: '001234',
      storeName: '合成測試門市', storeAddress: '合成測試路一號' } };
  const quote = await service.quote(actor, request);
  const redemption = await service.command(actor, 'redeem', { request, confirmationToken: quote.confirmationToken }, 'synthetic-demo-redeem-0001');
  let version = redemption.version;
  if (['ship', 'cancel-paid'].includes(scenario)) {
    const paid = await service.command(admin, 'confirm_payment', { orderId: redemption.orderId, expectedVersion: version,
      amount: '60.00', bankReceivedAt: '2026-11-12T23:00:00.000Z', reference: 'SYNTHETIC-RECEIPT' }, 'synthetic-demo-payment-0001');
    version = paid.version;
  }
  if (scenario === 'cancel-expired') at = Date.parse('2026-11-14T00:00:00.000Z');
  const result = scenario === 'ship'
    ? await service.command(admin, 'ship', { orderId: redemption.orderId, expectedVersion: version,
      carrierCode: 'seven_eleven', trackingNumber: 'SYNTHETIC-SHIPMENT' }, 'synthetic-demo-shipment-0001')
    : await service.command(actor, 'cancel', { orderId: redemption.orderId, expectedVersion: version,
      reason: '合成測試取消' }, 'synthetic-demo-cancel-0001');
  // No token, recipient, bank reference or credential is emitted.
  return { mode: 'SYNTHETIC_ONLY', scenario, database: false, listener: false,
    mysqlAcceptance: 'NOT_VERIFIED', orderId: result.orderId, version: result.version,
    pointsSpent: redemption.pointsSpent, shippingFee: redemption.shippingFee,
    shippingPaymentStatus: result.shippingPaymentStatus, fulfillmentStatus: result.fulfillmentStatus,
    restoredPoints: result.restoredPoints ?? 0, expiredPoints: result.expiredPoints ?? 0,
    refundReviewRequired: result.refundReviewRequired ?? false,
    stock: f.state.offers['12'].stock, ledgerEntries: f.state.ledger.length, auditEntries: f.state.audits.length };
}
async function main(args) {
  if (!args.length || (args.length === 1 && args[0] === '--plan')) return plan();
  if (args.length !== 2 || args[0] !== '--synthetic' || !args[1].startsWith('--scenario='))
    throw Error('Use --plan or --synthetic --scenario=<scenario>');
  return exercise(args[1].slice('--scenario='.length));
}
module.exports = { plan, exercise, main };
if (require.main === module) main(process.argv.slice(2)).then(value => console.log(JSON.stringify(value, null, 2)))
  .catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
