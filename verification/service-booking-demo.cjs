'use strict';
// DESIGN/TEST ONLY. No app, router, database, network, storage, secrets or real QR credentials.
// These assumptions are NOT approved policies and MUST NOT be used by a production adapter.
const directions = Object.freeze({
  onlineBooking: true,
  advanceDays: 2,
  futureWeeks: 2,
  freeCancellationHours: 24,
  customerChoosesBeautician: false,
  paymentMethod: 'bank_transfer',
  packageTransferable: false,
  mixedCart: true,
  partialCancellation: true,
  partialRefund: true,
  attendanceMethods: ['qr', 'manual'],
  locationCount: 1,
  pointsForServices: false,
});
const assumptions = Object.freeze({
  demoAssumption: true,
  leadMode: 'elapsed_hours',
  leadHours: 48,
  windowHours: 336,
  endIncluded: true,
  freeCancelBoundaryIncluded: true,
  holdMinutes: 30,
  timezone: 'Asia/Taipei',
});
function reset(ownerId = '1000') {
  if (!['1000', '1001'].includes(ownerId)) throw Error('Synthetic members only');
  return {
    demoOnly: true,
    productionSubmittable: false,
    ownerId,
    now: '2026-10-27T02:00:00.000Z',
    directions: structuredClone(directions),
    assumptions: structuredClone(assumptions),
    location: { locationId: '1', name: '合成展示門市', timezone: 'Asia/Taipei' },
    catalog: [
      {
        familyId: '9007199254741999',
        skuId: '901',
        label: '合成60分鐘療程',
        productKind: 'appointment_service',
        fulfillmentKind: 'appointment',
        regularPrice: '1500.00',
        pointsEligible: false,
      },
      {
        familyId: '9007199254741999',
        skuId: '902',
        label: '合成90分鐘療程',
        productKind: 'appointment_service',
        fulfillmentKind: 'appointment',
        regularPrice: '2200.00',
        pointsEligible: false,
      },
      {
        familyId: '9007199254742000',
        skuId: '903',
        label: '合成3次套票',
        productKind: 'service_package',
        fulfillmentKind: 'entitlement_grant',
        uses: 3,
        regularPrice: '4000.00',
        pointsEligible: false,
      },
      {
        familyId: '9007199254742000',
        skuId: '904',
        label: '合成5次套票',
        productKind: 'service_package',
        fulfillmentKind: 'entitlement_grant',
        uses: 5,
        regularPrice: '6500.00',
        pointsEligible: false,
      },
      {
        familyId: '9007199254742002',
        skuId: '905',
        label: '合成保養品30ml',
        productKind: 'fixed_physical',
        fulfillmentKind: 'shipping',
        stock: 3,
        regularPrice: '1200.00',
      },
    ],
    booking: {
      bookingId: '9007199254742001',
      ownerId,
      requestKey: 'demo-booking-original-0001',
      status: 'held',
      funding: 'cash',
      paymentStatus: 'unpaid',
      remittanceStatus: 'not_reported',
      startsAt: '2026-10-30T02:00:00.000Z',
      expiresAt: '2026-10-27T02:30:00.000Z',
      receipt: null,
    },
    // Separately purchased historical package, funded by a synthetic earlier confirmed order.
    entitlement: {
      entitlementId: '9007199254742003',
      ownerId,
      sourceOrderItemId: '7999',
      funding: 'mock_bank_confirmed',
      granted: 3,
      used: 1,
      reserved: 1,
      expired: 0,
      transferable: false,
    },
    order: {
      orderId: '8101',
      ownerId,
      lines: [
        { orderItemId: '8102', skuId: '901', fulfillmentKind: 'appointment' },
        {
          orderItemId: '8103',
          skuId: '905',
          fulfillmentKind: 'shipping',
          addressSnapshot: { city: '合成縣', district: '展示區', street: '測試地址，不寄送' },
        },
      ],
    },
    events: [],
    requests: {},
    unknown: false,
    refundStatus: null,
  };
}
function error(code) {
  throw Object.assign(Error(code), { code });
}
function available(e) {
  return e.granted - e.used - e.reserved - e.expired;
}
function selectable(state, startsAt) {
  const hours = (Date.parse(startsAt) - Date.parse(state.now)) / 3600000;
  return (
    Number.isFinite(hours) &&
    hours >= state.assumptions.leadHours &&
    hours <= state.assumptions.windowHours
  );
}
function apply(state, command) {
  if (!state.demoOnly || state.productionSubmittable !== false) error('DEMO_ONLY');
  const next = structuredClone(state),
    b = next.booking;
  if (command.ownerId !== next.ownerId) error('OWNER_FORBIDDEN');
  if (command.type === 'lookup')
    return {
      status: next.requests[command.key] ? 'committed' : 'not_found',
      result: next.requests[command.key] || null,
      retryAllowed: false,
      demoOnly: true,
    };
  if (next.unknown) error('LOOKUP_ORIGINAL_KEY_ONLY');
  if (command.type === 'report_transfer') {
    b.remittanceStatus = 'reported';
  } else if (command.type === 'expire') {
    if (b.status === 'held') b.status = 'expired';
  } else if (command.type === 'mock_bank_confirm') {
    if (command.role !== 'demo_finance') error('FINANCE_REQUIRED');
    b.paymentStatus = 'mock_bank_confirmed';
    b.status = b.status === 'expired' ? 'review_required' : 'confirmed';
  } else if (command.type === 'unknown') {
    next.unknown = true;
    next.requests[b.requestKey] = { bookingId: b.bookingId, status: b.status };
  } else if (command.type === 'attendance') {
    if (command.role !== 'demo_store' || !['manual', 'qr'].includes(command.method))
      error('STORE_REQUIRED');
    if (command.method === 'manual' && !command.reason?.trim()) error('MANUAL_REASON_REQUIRED');
    if (b.receipt) return next; // Same appointment, shared receipt for QR/manual.
    if (
      b.status !== 'confirmed' ||
      (b.funding === 'cash' && b.paymentStatus !== 'mock_bank_confirmed')
    )
      error('NOT_CONFIRMED');
    if (b.funding === 'package') {
      const e = next.entitlement;
      if (e.ownerId !== next.ownerId || e.reserved < 1) error('ENTITLEMENT_INVALID');
      e.reserved--;
      e.used++;
    }
    b.status = 'completed';
    b.receipt = {
      method: command.method,
      actor: 'DEMO STORE ONLY',
      credential: 'DEMO ONLY - NOT A REAL QR',
      reason: command.reason || null,
    };
  } else if (command.type === 'request_partial_refund') {
    next.refundStatus = 'review_required';
  } else error('UNKNOWN_DEMO_ACTION');
  if (available(next.entitlement) < 0) error('INVALID_DEMO_BALANCE');
  next.events.push({ type: command.type, ownerId: next.ownerId, demoOnly: true });
  return next;
}
function scenario(name, ownerId = '1000') {
  let s = reset(ownerId);
  const command = (type, extra = {}) => {
    s = apply(s, { type, ownerId, ...extra });
  };
  if (name === 'reported') command('report_transfer');
  else if (name === 'confirmed') command('mock_bank_confirm', { role: 'demo_finance' });
  else if (name === 'late_payment_review') {
    command('expire');
    command('mock_bank_confirm', { role: 'demo_finance' });
  } else if (name === 'package_usage' || name === 'qr_manual_race') {
    s.booking.funding = 'package';
    s.booking.status = 'confirmed';
  } else if (name === 'partial_refund_review') command('request_partial_refund');
  else if (name === 'unknown_result') command('unknown');
  else if (name !== 'pending_transfer') error('UNKNOWN_DEMO_SCENARIO');
  return s;
}
module.exports = { directions, assumptions, reset, available, selectable, apply, scenario };
