'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { expiresAt, lastValidDate, noticeDueAt, currentNoticeWindow } = require('../services/points-calendar');
const { planFefo, reconcile, remaining } = require('../services/points-allocation');
const rules = require('../services/points-rules');

const taipei = (s) => new Date(s + '+08:00');
const iso = (d) => d.toISOString();

test('reconcile accepts signed cancellation releases and debt settlement while rejecting wrong allocation signs', () => {
  const now = new Date('2026-11-13T00:00:00.000Z');
  const transactions = [
    {id:'1',type:'earn',pendingDelta:100,availableDelta:0,debtDelta:0},
    {id:'2',type:'activate',pendingDelta:-100,availableDelta:100,debtDelta:0},
    {id:'3',type:'redeem',pendingDelta:0,availableDelta:-40,debtDelta:0},
    {id:'4',type:'reversal',pendingDelta:0,availableDelta:40,debtDelta:0},
    {id:'5',type:'revoke',pendingDelta:0,availableDelta:0,debtDelta:10},
    {id:'6',type:'reversal',pendingDelta:0,availableDelta:-10,debtDelta:-10},
  ];
  const input = {account:{pending:0,available:90,debt:0},transactions,
    lots:[{id:'1',points:100,allocated:10,effectiveAt:'2026-11-01T00:00:00.000Z',expiresAt:'2027-01-01T00:00:00.000Z',voidedAt:null}],
    allocations:[{txnId:'3',points:40},{txnId:'4',points:-40},{txnId:'6',points:10}],now};
  assert.equal(reconcile(input).ok,true);
  const bad = reconcile({...input,allocations:input.allocations.map(a=>a.txnId==='4'?{...a,points:40}:a)});
  assert.ok(bad.issues.some(i=>i.code==='TXN_ALLOCATION_MISMATCH'&&i.txnId==='4'));
});

test('12 calendar months remain valid through the anniversary day in Asia/Taipei', () => {
  assert.equal(iso(expiresAt(taipei('2026-10-22T15:00:00'))), iso(taipei('2027-10-23T00:00:00')));
  assert.equal(iso(expiresAt(taipei('2028-02-29T09:00:00'))), iso(taipei('2029-03-01T00:00:00')));
  assert.equal(iso(expiresAt(taipei('2027-02-28T09:00:00'))), iso(taipei('2028-02-29T00:00:00')));
  assert.equal(iso(expiresAt(taipei('2026-01-31T23:59:59'))), iso(taipei('2027-02-01T00:00:00')));
  assert.equal(iso(expiresAt(taipei('2026-12-31T00:00:00'))), iso(taipei('2028-01-01T00:00:00')));
  assert.equal(iso(expiresAt(taipei('2026-08-31T10:00:00'), 6)), iso(taipei('2027-03-01T00:00:00')));
  // 23:30 UTC on the 21st is already the 22nd in Taipei.
  assert.equal(iso(expiresAt(new Date('2026-10-21T23:30:00Z'))), iso(taipei('2027-10-23T00:00:00')));
  assert.throws(() => expiresAt('bad'), RangeError);
  assert.throws(() => expiresAt(new Date(), 0), RangeError);
});

test('last valid date is the day before the exclusive expiry instant', () => {
  assert.equal(lastValidDate(taipei('2027-10-22T00:00:00')), '2027-10-21');
  assert.equal(lastValidDate(taipei('2029-02-28T00:00:00')), '2029-02-27');
});

test('expiry notice picks only the tightest due window and never after expiry', () => {
  const exp = taipei('2027-10-22T00:00:00');
  assert.equal(iso(noticeDueAt(exp, 30)), iso(taipei('2027-09-22T00:00:00')));
  assert.equal(currentNoticeWindow(exp, taipei('2027-09-21T23:59:59')), null);
  assert.equal(currentNoticeWindow(exp, taipei('2027-09-22T00:00:00')), 30);
  assert.equal(currentNoticeWindow(exp, taipei('2027-10-14T23:59:59')), 30);
  assert.equal(currentNoticeWindow(exp, taipei('2027-10-15T00:00:00')), 7);
  assert.equal(currentNoticeWindow(exp, taipei('2027-10-22T00:00:00')), null);
});

const lot = (id, points, effective, expires, extra = {}) => ({
  id,
  points,
  allocated: 0,
  effectiveAt: effective ? taipei(effective) : null,
  expiresAt: expires ? taipei(expires) : null,
  voidedAt: null,
  ...extra,
});
const NOW = taipei('2026-11-01T12:00:00');

test('FEFO consumes earliest expiry first, skips pending, expired, void and exhausted lots', () => {
  const lots = [
    lot('3', 100, '2026-06-01T00:00:00', '2027-06-01T00:00:00'),
    lot('1', 50, '2026-01-01T00:00:00', '2026-12-01T00:00:00'),
    lot('2', 40, '2026-02-01T00:00:00', '2026-12-01T00:00:00'),
    lot('4', 999, '2025-01-01T00:00:00', '2026-01-01T00:00:00'),
    lot('5', 999, null, null),
    lot('6', 999, '2026-01-01T00:00:00', '2027-01-01T00:00:00', { voidedAt: NOW }),
    lot('7', 30, '2026-01-01T00:00:00', '2026-11-30T00:00:00', { allocated: 30 }),
    lot('8', 999, '2026-12-01T00:00:00', '2027-12-01T00:00:00'),
  ];
  const plan = planFefo({ lots, need: 120, now: NOW });
  assert.deepEqual(plan, {
    allocations: [
      { lotId: '1', points: 50 },
      { lotId: '2', points: 40 },
      { lotId: '3', points: 30 },
    ],
    shortfall: 0,
  });
  assert.equal(planFefo({ lots, need: 5000, now: NOW }).shortfall, 5000 - (50 + 40 + 100));
  assert.deepEqual(planFefo({ lots: [], need: 1, now: NOW }), { allocations: [], shortfall: 1 });
  assert.throws(() => planFefo({ lots, need: 0, now: NOW }), RangeError);
  assert.throws(() => planFefo({ lots, need: 1.5, now: NOW }), RangeError);
  assert.equal(lots[0].allocated, 0, 'planning never mutates lots');
});

test('FEFO is deterministic for equal expiry and effective time', () => {
  const lots = [lot('10', 5, '2026-01-01T00:00:00', '2026-12-01T00:00:00'), lot('9', 5, '2026-01-01T00:00:00', '2026-12-01T00:00:00')];
  assert.deepEqual(planFefo({ lots, need: 6, now: NOW }).allocations, [
    { lotId: '9', points: 5 },
    { lotId: '10', points: 1 },
  ]);
});

function ledgerFixture() {
  const lots = [
    lot('1', 100, '2026-01-01T00:00:00', '2027-01-01T00:00:00', { allocated: 30 }),
    lot('2', 50, null, null),
  ];
  const t = (id, pendingDelta, availableDelta, debtDelta = 0) => ({ id, pendingDelta, availableDelta, debtDelta });
  const transactions = [t('1', 100, 0), t('2', -100, 100), t('3', 0, -30), t('4', 50, 0)];
  const allocations = [{ txnId: '3', lotId: '1', points: 30 }];
  return { account: { pending: 50, available: 70, debt: 0 }, transactions, lots, allocations, now: NOW };
}

test('reconcile passes when account, ledger, lots and allocations agree', () => {
  const r = reconcile(ledgerFixture());
  assert.deepEqual(r.issues, []);
  assert.equal(r.ok, true);
  assert.equal(remaining(ledgerFixture().lots[0]), 70);
});

test('reconcile reports every kind of drift instead of trusting the cache', () => {
  const f = ledgerFixture();
  f.account.available = 71;
  f.lots[0].allocated = 31;
  f.lots[1].voidedAt = NOW;
  f.allocations.push({ txnId: '4', lotId: '2', points: 5 });
  const codes = new Set(reconcile(f).issues.map((i) => i.code));
  for (const code of ['ACCOUNT_LEDGER_MISMATCH', 'LOTS_LEDGER_MISMATCH', 'VOID_LOT_HAS_BALANCE', 'TXN_ALLOCATION_MISMATCH'])
    assert.ok(codes.has(code), code);
});

test('reconcile flags negative ledger, over-allocation, bad expiry and expiry backlog', () => {
  const f = ledgerFixture();
  f.transactions.push({ id: '5', pendingDelta: 0, availableDelta: -500, debtDelta: 0 });
  f.account.available = 70 - 500;
  f.lots[0].allocated = 130;
  f.lots[0].expiresAt = f.lots[0].effectiveAt;
  const codes = new Set(reconcile(f).issues.map((i) => i.code));
  for (const code of ['NEGATIVE_LEDGER_BALANCE', 'LOT_OVER_ALLOCATED', 'LOT_EXPIRY_INVALID']) assert.ok(codes.has(code), code);
  const late = ledgerFixture();
  late.now = taipei('2027-02-01T00:00:00');
  const r = reconcile(late);
  assert.equal(r.ok, true);
  assert.equal(r.expiredBacklog, 70, 'expired but not yet written-off points are reported, not hidden');
});

test('debt and expiry ledger entries reconcile with partial allocation', () => {
  const f = ledgerFixture();
  f.transactions.push({ id: '6', pendingDelta: 0, availableDelta: -70, debtDelta: 20 });
  f.allocations.push({ txnId: '6', lotId: '1', points: 70 });
  f.lots[0].allocated = 100;
  f.account = { pending: 50, available: 0, debt: 20 };
  assert.deepEqual(reconcile(f).issues, []);
});

test('earn rule is admin supplied, validated, strict, and calculated in integer cents with round down', () => {
  const base = { name: '一般訂單', earnPoints: 1, perAmount: 100, minOrderAmount: 0, grantEvent: 'payment_confirmed', maturityDays: 7 };
  const rule = rules.validateRule(base);
  assert.equal(rules.calculateEarn(rule, 99999), 9);
  assert.equal(rules.calculateEarn(rule, 100000), 10);
  assert.equal(rules.calculateEarn({ ...rule, earnPoints: 3, perAmount: 200 }, 12345), 1);
  assert.equal(rules.calculateEarn({ ...rule, minOrderAmount: 500 }, 49999), 0);
  assert.equal(rules.calculateEarn({ ...rule, minOrderAmount: 500 }, 50000), 5);
  assert.equal(rules.calculateEarn(rule, 0), 0);
  assert.throws(() => rules.calculateEarn(rule, -1), { code: 'POINTS_AMOUNT_INVALID' });
  assert.throws(() => rules.calculateEarn({ ...rule, earnPoints: 1000000 }, Number.MAX_SAFE_INTEGER), { code: 'POINTS_AMOUNT_INVALID' });
  for (const bad of [
    { ...base, earnPoints: 0 },
    { ...base, perAmount: 0 },
    { ...base, earnPoints: 1.5 },
    { ...base, grantEvent: 'order_created' },
    { ...base, maturityDays: -1 },
    { ...base, name: '  ' },
    { ...base, ratio: 1 },
    null,
  ])
    assert.throws(() => rules.validateRule(bad), { code: 'POINTS_RULE_INVALID' });
});

test('redemption item and shipping settings validate per mode and restricted fails closed', () => {
  const base = { pointsCost: 300, status: 'active', perOrderLimit: 2, shippingMode: 'free' };
  assert.equal(rules.validateRedemptionItem(base).shippingFee, null);
  assert.equal(rules.shippingFor(base, 600).shippingFee, 0);
  const fixed = rules.validateRedemptionItem({ ...base, shippingMode: 'fixed', shippingFee: 80 });
  assert.equal(rules.shippingFor(fixed, 300).shippingFee, 80);
  const threshold = rules.validateRedemptionItem({ ...base, shippingMode: 'threshold_free', shippingFee: 80, freeShippingMinPoints: 500 });
  assert.equal(rules.shippingFor(threshold, 499).shippingFee, 80);
  assert.equal(rules.shippingFor(threshold, 500).shippingFee, 0);
  const restricted = rules.validateRedemptionItem({ ...base, shippingMode: 'restricted' });
  assert.throws(() => rules.shippingFor(restricted, 300), { code: 'POINTS_SHIPPING_RESTRICTED', status: 409 });
  for (const bad of [
    { ...base, pointsCost: 0 },
    { ...base, status: 'on' },
    { ...base, perOrderLimit: 0 },
    { ...base, shippingMode: 'fixed' },
    { ...base, shippingMode: 'free', shippingFee: 10 },
    { ...base, shippingMode: 'threshold_free', shippingFee: 80 },
    { ...base, shippingMode: 'fixed', shippingFee: 80, freeShippingMinPoints: 5 },
    { ...base, startsAt: '2026-12-01', endsAt: '2026-11-01' },
    { ...base, stock: 99 },
  ])
    assert.throws(() => rules.validateRedemptionItem(bad), { code: 'POINTS_ITEM_INVALID' });
});
