'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const CLI = require('../../tools/phase4-web/points-mall-offline.cjs');
test('offline command defaults to a disconnected plan and requires explicit synthetic mode', async () => {
  assert.equal((await CLI.main([])).mode, 'PLAN_ONLY');
  assert.equal((await CLI.main(['--plan'])).database, false);
  for (const args of [['--start'], ['--synthetic'], ['--synthetic', '--scenario=production'],
    ['--synthetic', '--scenario=ship', '--password=ignored']]) await assert.rejects(CLI.main(args));
});
test('all synthetic scenarios finish without printing private snapshots or tokens', async () => {
  for (const scenario of CLI.plan().scenarios) {
    const result = await CLI.exercise(scenario);
    assert.equal(result.database, false); assert.equal(result.listener, false);
    assert.equal(result.mysqlAcceptance, 'NOT_VERIFIED');
    assert.equal(result.fulfillmentStatus, scenario === 'ship' ? 'shipped' : 'cancelled');
    assert.equal(result.shippingPaymentStatus, ['ship', 'cancel-paid'].includes(scenario) ? 'paid' : 'unpaid');
    assert.equal(result.refundReviewRequired, scenario === 'cancel-paid');
    assert.equal(result.stock, scenario === 'ship' ? 8 : 10);
    if (scenario === 'cancel-expired') { assert.equal(result.expiredPoints, 150); assert.equal(result.restoredPoints, 50); }
    assert.ok(!/confirmationToken|recipientName|bankReceivedAt|SYNTHETIC-RECEIPT/.test(JSON.stringify(result)));
  }
});
