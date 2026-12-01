'use strict';
// Proposal fixture tests only: not production appointment/payment/attendance implementation.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  D = require('../../verification/service-booking-demo.cjs');
test('service direction contract uses bank transfer, one store, no transfer and no points', () => {
  const s = D.reset();
  assert.equal(s.productionSubmittable, false);
  assert.equal(s.directions.paymentMethod, 'bank_transfer');
  assert.equal(s.directions.locationCount, 1);
  assert.equal(s.directions.customerChoosesBeautician, false);
  assert.equal(s.entitlement.transferable, false);
  assert.ok(
    s.catalog
      .filter((x) => x.productKind !== 'fixed_physical')
      .every((x) => x.pointsEligible === false && !Object.hasOwn(x, 'stock')),
  );
});
test('unapproved booking boundaries remain explicitly labelled Demo assumptions', () => {
  const s = D.reset();
  assert.equal(s.assumptions.demoAssumption, true);
  assert.equal(D.selectable(s, '2026-10-29T01:59:59.999Z'), false);
  assert.equal(D.selectable(s, '2026-10-29T02:00:00.000Z'), true);
  assert.equal(D.selectable(s, '2026-11-10T02:00:00.000Z'), true);
  assert.equal(D.selectable(s, '2026-11-10T02:00:00.001Z'), false);
});
test('all isolated scenarios reset private state and preserve package arithmetic', () => {
  for (const name of [
    'pending_transfer',
    'reported',
    'confirmed',
    'late_payment_review',
    'package_usage',
    'qr_manual_race',
    'partial_refund_review',
    'unknown_result',
  ]) {
    const a = D.scenario(name),
      b = D.scenario(name, '1001');
    assert.equal(a.ownerId, '1000');
    assert.equal(b.booking.ownerId, '1001');
    assert.equal(b.order.ownerId, '1001');
    assert.equal(b.entitlement.ownerId, '1001');
    assert.equal(D.available(a.entitlement), 1);
    assert.equal(
      b.events.some((x) => x.ownerId === '1000'),
      false,
    );
  }
});
test('remittance report is unpaid; expired hold plus paid funds requires review', () => {
  assert.equal(D.scenario('reported').booking.paymentStatus, 'unpaid');
  const late = D.scenario('late_payment_review');
  assert.equal(late.booking.paymentStatus, 'mock_bank_confirmed');
  assert.equal(late.booking.status, 'review_required');
  assert.equal(late.booking.receipt, null);
  assert.throws(() =>
    D.apply(D.reset(), { type: 'mock_bank_confirm', ownerId: '1000', role: 'member' }),
  );
});
test('Demo QR and manual paths share one receipt and never consume twice', () => {
  let s = D.scenario('qr_manual_race');
  s = D.apply(s, { type: 'attendance', ownerId: '1000', role: 'demo_store', method: 'qr' });
  const first = structuredClone(s.entitlement);
  s = D.apply(s, {
    type: 'attendance',
    ownerId: '1000',
    role: 'demo_store',
    method: 'manual',
    reason: '合成核對',
  });
  assert.deepEqual(s.entitlement, first);
  assert.equal(s.entitlement.used, 2);
  assert.equal(s.entitlement.reserved, 0);
  assert.equal(D.available(s.entitlement), 1);
  assert.equal(s.events.filter((x) => x.type === 'attendance').length, 1);
});
test('unknown result queries original key without resubmitting; refunds remain pending', () => {
  const s = D.scenario('unknown_result');
  assert.throws(() => D.apply(s, { type: 'report_transfer', ownerId: '1000' }), {
    code: 'LOOKUP_ORIGINAL_KEY_ONLY',
  });
  assert.equal(
    D.apply(s, { type: 'lookup', ownerId: '1000', key: s.booking.requestKey }).status,
    'committed',
  );
  assert.equal(D.apply(s, { type: 'lookup', ownerId: '1000', key: 'missing' }).retryAllowed, false);
  assert.throws(() => D.apply(s, { type: 'lookup', ownerId: '1001', key: s.booking.requestKey }), {
    code: 'OWNER_FORBIDDEN',
  });
  assert.equal(D.scenario('partial_refund_review').refundStatus, 'review_required');
});
test('service Schema remains guarded, typed-token review only and separate from physical stock', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '../migrations/023_service_booking.proposed.sql'),
    'utf8',
  );
  const uncommented = sql.replace(/--[^\n]*/g, '');
  assert.match(uncommented.trim(), /^SIGNAL SQLSTATE '45000'/);
  assert.match(sql, /\{\{ORDER_ID_TYPE\}\}/);
  assert.ok(
    !/\b(?:UPDATE|ALTER|DELETE FROM|INSERT INTO)\s+(?:products|orders|order_items|points_\w+)\b/i.test(
      uncommented,
    ),
  );
  assert.match(sql, /PRIMARY KEY\(appointment_id\)/);
  assert.match(sql, /held\+confirmed<=capacity/);
  assert.match(sql, /reserved\+used\+expired<=granted/);
});
