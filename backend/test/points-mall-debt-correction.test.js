'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Correction = require('../services/points-mall-debt-correction');

const at = '2026-11-15T00:00:00.000Z';
const settlement = (values = {}) => ({ txnId: '4', lotId: '7', points: 30, reversiblePoints: 30,
  settledAt: '2026-11-10T00:00:00.000Z', expiresAt: '2026-12-01T00:00:00.000Z', sourceValid: true, ...values });
const input = () => ({ linkedPoints: 100, outstandingPoints: 70, accountDebtPoints: 90, settlements: [settlement()], at });

test('only linked outstanding debt is cleared and settled points return to their original lot', () => {
  const value = input(), original = structuredClone(value);
  const result = Correction.plan(value);
  assert.deepEqual(result, {
    entries: [{ txnId: '4', lotId: '7', points: 30, originalExpiresAt: '2026-12-01T00:00:00.000Z',
      reversalAvailableDelta: 30, reversalDebtDelta: 30, reversalAllocation: -30,
      expiryAvailableDelta: 0, expiryAllocation: 0 }],
    linkedPoints: 100, outstandingPoints: 70, settledPoints: 30, expiredPoints: 0,
    undoSettlementsDebtDelta: 30, correctLinkedDebtDelta: -100, netDebtDelta: -70, netAvailableDelta: 30,
  });
  assert.equal(value.accountDebtPoints + result.netDebtDelta, 20, 'unrelated debt is preserved');
  assert.deepEqual(value, original);
});

test('a restored settlement lot expires at its original boundary without a grace period', () => {
  const value = input();
  value.settlements[0].expiresAt = at;
  const result = Correction.plan(value);
  assert.equal(result.expiredPoints, 30);
  assert.equal(result.netAvailableDelta, 0);
  assert.equal(result.entries[0].expiryAvailableDelta, -30);
  assert.equal(result.entries[0].expiryAllocation, 30);
});

test('fully outstanding and fully settled linked debts are both reconciled without affecting other debt', () => {
  const outstanding = Correction.plan({ linkedPoints: 100, outstandingPoints: 100, accountDebtPoints: 100, settlements: [], at });
  assert.equal(outstanding.netDebtDelta, -100);
  const settled = Correction.plan({ linkedPoints: 30, outstandingPoints: 0, accountDebtPoints: 5, settlements: [settlement()], at });
  assert.equal(settled.netDebtDelta, 0);
  assert.equal(settled.netAvailableDelta, 30);
});

test('one settlement transaction can allocate to multiple debt parts on the same lot', () => {
  const result = Correction.plan({ linkedPoints: 40, outstandingPoints: 0, accountDebtPoints: 40, at,
    settlements: [
      settlement({ partId: '11', points: 15, reversiblePoints: 40 }),
      settlement({ partId: '12', points: 25, reversiblePoints: 40 }),
    ] });
  assert.deepEqual(result.entries.map(entry => [entry.partId, entry.points]), [['11', 15], ['12', 25]]);
  assert.equal(result.settledPoints, 40);
});

test('multiple settlement lots are reversed independently with their original expiries', () => {
  const result = Correction.plan({ linkedPoints: 100, outstandingPoints: 40, accountDebtPoints: 40, at,
    settlements: [settlement(), settlement({ lotId: '8', expiresAt: at })] });
  assert.equal(result.settledPoints, 60);
  assert.equal(result.expiredPoints, 30);
  assert.equal(result.netAvailableDelta, 30);
  assert.equal(result.entries[0].expiryAllocation, 0);
  assert.equal(result.entries[1].expiryAllocation, 30);
});

test('unproven, duplicate, over-reversed or time-inconsistent settlements fail closed', () => {
  for (const bad of [
    { ...input(), accountDebtPoints: 69 },
    { ...input(), linkedPoints: 101 },
    { ...input(), settlements: [settlement({ reversiblePoints: 29 })] },
    { ...input(), settlements: [settlement({ sourceValid: false })] },
    { ...input(), settlements: [null] },
    { ...input(), settlements: [settlement({ settledAt: '2026-11-16T00:00:00.000Z' })] },
    { ...input(), settlements: [settlement({ settledAt: '2026-12-01T00:00:00.000Z' })] },
    { ...input(), linkedPoints: 130, settlements: [settlement(), settlement()] },
  ]) assert.throws(() => Correction.plan(bad));
});

test('one refund settles redeemed debt before reserved debt, then orders parts by time and numeric ID', () => {
  const parts = [
    { id: '2', refundId: '5', kind: 'reserved', createdAt: '2026-11-06T00:00:00.000Z', remainingPoints: 50 },
    { id: '10', refundId: '5', kind: 'redeemed', createdAt: '2026-11-07T00:00:00.000Z', remainingPoints: 20 },
    { id: '9', refundId: '5', kind: 'redeemed', createdAt: '2026-11-07T00:00:00.000Z', remainingPoints: 10 },
  ];
  const original = structuredClone(parts);
  assert.deepEqual(Correction.allocateRepayment({ refundId: '5', parts, pointsToSettle: 40, at }), {
    allocations: [{ partId: '9', points: 10 }, { partId: '10', points: 20 }, { partId: '2', points: 10 }],
    settledPoints: 40, remainingPoints: 0,
  });
  assert.deepEqual(parts, original);
  assert.deepEqual(Correction.allocateRepayment({ refundId: '5', parts, pointsToSettle: 90, at }), {
    allocations: [{ partId: '9', points: 10 }, { partId: '10', points: 20 }, { partId: '2', points: 50 }],
    settledPoints: 80, remainingPoints: 10,
  });
});

test('repayment cannot mix refunds or accept duplicate, future or invalid debt parts', () => {
  const part = { id: '2', refundId: '5', kind: 'reserved', createdAt: '2026-11-06T00:00:00.000Z', remainingPoints: 50 };
  for (const parts of [
    [part, part],
    [{ ...part, refundId: '6' }],
    [{ ...part, kind: 'unknown' }],
    [{ ...part, createdAt: '2026-11-16T00:00:00.000Z' }],
    [{ ...part, remainingPoints: -1 }],
  ]) assert.throws(() => Correction.allocateRepayment({ refundId: '5', parts, pointsToSettle: 40, at }));
  assert.deepEqual(Correction.allocateRepayment({ refundId: '5', parts: [part], pointsToSettle: 0, at }),
    { allocations: [], settledPoints: 0, remainingPoints: 0 });
});

test('repayment prioritizes older refunds before newer redeemed debt', () => {
  const refunds = [
    { id: '10', createdAt: '2026-11-02T00:00:00.000Z', parts: [
      { id: '10', refundId: '10', kind: 'redeemed', createdAt: '2026-11-03T00:00:00.000Z', remainingPoints: 30 },
    ] },
    { id: '9', createdAt: '2026-11-01T00:00:00.000Z', parts: [
      { id: '9', refundId: '9', kind: 'reserved', createdAt: '2026-11-04T00:00:00.000Z', remainingPoints: 50 },
    ] },
  ];
  assert.deepEqual(Correction.allocateRepayments({ refunds, pointsToSettle: 60, at }), {
    allocations: [{ refundId: '9', partId: '9', points: 50 }, { refundId: '10', partId: '10', points: 10 }],
    settledPoints: 60, remainingPoints: 0,
  });
  refunds[0].createdAt = refunds[1].createdAt;
  assert.equal(Correction.allocateRepayments({ refunds, pointsToSettle: 1, at }).allocations[0].refundId, '9');
});

test('repayment validates all refunds even when an earlier refund exhausts the payment', () => {
  const refunds = [
    { id: '1', createdAt: '2026-11-01T00:00:00.000Z', parts: [
      { id: '1', refundId: '1', kind: 'redeemed', createdAt: '2026-11-02T00:00:00.000Z', remainingPoints: 10 },
    ] },
    { id: '2', createdAt: '2026-11-03T00:00:00.000Z', parts: [
      { id: '2', refundId: '3', kind: 'reserved', createdAt: '2026-11-04T00:00:00.000Z', remainingPoints: 10 },
    ] },
  ];
  assert.throws(() => Correction.allocateRepayments({ refunds, pointsToSettle: 1, at }));
  refunds[1].parts[0].refundId = '2';
  refunds[1].parts[0].id = '1';
  assert.throws(() => Correction.allocateRepayments({ refunds, pointsToSettle: 1, at }));
  refunds[1].parts[0].id = '2';
  refunds[1].parts[0].createdAt = '2026-11-02T00:00:00.000Z';
  assert.throws(() => Correction.allocateRepayments({ refunds, pointsToSettle: 1, at }));
});

const releaseInput = () => ({
  at, createdAt: '2026-11-01T00:00:00.000Z', accountDebtPoints: 25,
  lots: [
    { id: '1', points: 100, allocated: 20, held: 80, effectiveAt: '2026-01-01T00:00:00.000Z',
      expiresAt: at, voidedAt: null },
    { id: '2', points: 100, allocated: 0, held: 20, effectiveAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-12-01T00:00:00.000Z', voidedAt: null },
  ],
  allocations: [{ lotId: '1', points: 80 }, { lotId: '2', points: 20 }],
  recoveries: [{
    refundTxnId: '5', sourceLotId: '1', recoveredAt: '2026-11-05T00:00:00.000Z', outstandingPoints: 20,
    settlements: [settlement({ partId: '12', points: 10, reversiblePoints: 10, expiresAt: at })],
    substitutes: [{ substituteId: '21', txnId: '6', lotId: '8', points: 15, reversiblePoints: 15, recoveredAt: '2026-11-05T00:00:00.000Z',
      expiresAt: '2026-12-01T00:00:00.000Z', sourceValid: true }],
  }],
});

test('release separates refunded source recovery, held expiry, debt correction and substitute restoration', () => {
  const input = releaseInput(), before = structuredClone(input);
  const result = Correction.planRelease(input);
  assert.deepEqual(result.entries, [
    { lotId: '1', points: 80, originalExpiresAt: at, recoveryPoints: 45, expirePoints: 35, unexpiredUnrecoveredPoints: 0 },
    { lotId: '2', points: 20, originalExpiresAt: '2026-12-01T00:00:00.000Z',
      recoveryPoints: 0, expirePoints: 0, unexpiredUnrecoveredPoints: 20 },
  ]);
  assert.equal(result.sourceRecoveryPoints, 45);
  assert.equal(result.expiredPoints, 35);
  assert.equal(result.outstandingPoints, 20);
  assert.equal(result.corrections[0].debt.netDebtDelta, -20);
  assert.equal(result.corrections[0].debt.entries[0].expiryAllocation, 10);
  assert.deepEqual(result.corrections[0].substitutes[0], {
    substituteId: '21', txnId: '6', lotId: '8', points: 15, originalExpiresAt: '2026-12-01T00:00:00.000Z',
    reversalAllocation: -15, reversalAvailableDelta: 15, expiryAllocation: 0, expiryAvailableDelta: 0,
  });
  assert.deepEqual(input, before);
});

test('release without linked refunds preserves original expiry and unrelated debt', () => {
  const input = releaseInput();
  input.recoveries = [];
  const result = Correction.planRelease(input);
  assert.equal(result.sourceRecoveryPoints, 0);
  assert.equal(result.expiredPoints, 80);
  assert.equal(result.entries[1].unexpiredUnrecoveredPoints, 20);
  assert.equal(result.outstandingPoints, 0);
});

test('release expires restored substitute points at their original boundary', () => {
  const input = releaseInput();
  input.recoveries[0].substitutes[0].expiresAt = at;
  const entry = Correction.planRelease(input).corrections[0].substitutes[0];
  assert.equal(entry.reversalAvailableDelta, 15);
  assert.equal(entry.expiryAvailableDelta, -15);
  assert.equal(entry.expiryAllocation, 15);
});

test('release continues with provable corrections and reports invalid settlement and substitute sources', () => {
  const input = releaseInput();
  input.recoveries[0].settlements[0].sourceValid = false;
  input.recoveries[0].substitutes[0].sourceValid = false;
  const result = Correction.planRelease(input);
  assert.equal(result.sourceRecoveryPoints, 30, 'the linked debt is still recovered from the released hold');
  assert.equal(result.entries[0].recoveryPoints, 30);
  assert.equal(result.corrections[0].correctedDebtPoints, 20, 'only the outstanding, provable debt is corrected');
  assert.equal(result.corrections[0].debt.netDebtDelta, -20);
  assert.equal(result.corrections[0].debt.settledPoints, 0);
  assert.deepEqual(result.unresolved, [
    { refundTxnId: '5', sourceLotId: '1', kind: 'debt_settlement', partId: '12', txnId: '4', lotId: '7',
      points: 10, reason: 'source_invalid' },
    { refundTxnId: '5', sourceLotId: '1', kind: 'substitute_recovery', substituteId: '21', txnId: '6', lotId: '8',
      points: 15, reason: 'source_invalid' },
  ]);
});

test('release reverses substitute recovery against its original refund ledger, not the refund ID', () => {
  const input = releaseInput();
  input.recoveries[0].refundTxnId = '50';
  input.recoveries[0].substitutes[0].txnId = '60';
  const entry = Correction.planRelease(input).corrections[0].substitutes[0];
  assert.equal(entry.txnId, '60');
  assert.notEqual(entry.txnId, input.recoveries[0].refundTxnId);
});

test('release rejects invalid source flags, attribution over the hold, unrelated debt and chronology', () => {
  for (const mutate of [
    value => { value.recoveries[0].outstandingPoints = 56; value.accountDebtPoints = 60; },
    value => { value.accountDebtPoints = 19; },
    value => { value.recoveries[0].substitutes[0].sourceValid = null; },
    value => { value.recoveries[0].settlements[0].settledAt = '2026-11-04T00:00:00.000Z'; },
    value => { value.createdAt = at; },
    value => { value.recoveries.push(structuredClone(value.recoveries[0])); },
  ]) {
    const input = releaseInput(); mutate(input);
    assert.throws(() => Correction.planRelease(input));
  }
});

test('release aggregates reversible allocation limits and outstanding debt across distinct links', () => {
  const input = releaseInput();
  input.recoveries[0].settlements[0].reversiblePoints = 15;
  input.recoveries.push({ refundTxnId: '6', sourceLotId: '2', recoveredAt: '2026-11-05T00:00:00.000Z',
    outstandingPoints: 5, settlements: [settlement({ partId: '13', points: 6, reversiblePoints: 15, expiresAt: at })],
    substitutes: [] });
  assert.throws(() => Correction.planRelease(input), { code: 'POINTS_DEBT_CORRECTION_INVALID' });
  input.recoveries[1].settlements[0].points = 5;
  assert.equal(Correction.planRelease(input).outstandingPoints, 25);
  input.recoveries[1].settlements[0].settledAt = '2026-11-11T00:00:00.000Z';
  assert.throws(() => Correction.planRelease(input), { code: 'POINTS_DEBT_CORRECTION_INVALID' });
  input.recoveries[1].settlements[0].settledAt = '2026-11-10T00:00:00.000Z';
  input.recoveries[1].outstandingPoints = 6;
  assert.throws(() => Correction.planRelease(input), { code: 'POINTS_DEBT_CORRECTION_INVALID' });
});

test('refund evidence migration remains guarded, unresolved and append-only', () => {
  const fs = require('node:fs'), path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '036_points_mall_refund_evidence.proposed.sql'), 'utf8');
  const body = sql.split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n').trimStart();
  assert.match(body, /^SIGNAL SQLSTATE '45000'/);
  assert.match(body, /\{\{REFUND_ID_TYPE\}\}/);
  assert.match(body, /\{\{POINTS_TXN_ID_TYPE\}\}/);
  assert.doesNotMatch(body, /\b(?:INSERT|ALTER|GRANT)\b/i);
  const tables = [...body.matchAll(/CREATE TABLE\s+(\w+)/gi)].map(match => match[1]);
  const expected = [
    'points_mall_refund_evaluations', 'points_mall_refund_reconciliation_cases',
    'points_mall_refund_case_resolutions',
    'points_mall_refund_hold_impacts', 'points_mall_refund_substitutes',
    'points_mall_refund_debt_parts', 'points_mall_debt_settlements', 'points_mall_hold_release_events',
    'points_mall_refund_hold_corrections', 'points_mall_release_reconciliation_cases',
    'points_mall_release_allocation_reversals', 'points_mall_release_expiries',
  ];
  assert.deepEqual(tables, expected);
  for (const table of expected) for (const event of ['UPDATE', 'DELETE'])
    assert.match(body, new RegExp(`BEFORE ${event} ON ${table} `));
  assert.match(body, /FOREIGN KEY\(refund_id,source_lot_id\)\s+REFERENCES points_mall_refund_reconciliation_cases\(refund_id,source_lot_id\)/);
  assert.match(body, /FOREIGN KEY\(hold_order_id,source_lot_id\)\s+REFERENCES points_mall_point_hold_lots\(order_id,lot_id\)/);
});

test('release schema binds each order to its stock movement and prevents duplicate redeemed debt parts', () => {
  const fs = require('node:fs'), path = require('node:path');
  const readBody = name => fs.readFileSync(path.join(__dirname, '..', 'migrations', name), 'utf8')
    .split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n').trimStart();
  const holds = readBody('035_points_mall_holds.proposed.sql');
  const evidence = readBody('036_points_mall_refund_evidence.proposed.sql');
  assert.match(holds, /^SIGNAL SQLSTATE '45000'/);
  assert.match(holds, /PRIMARY KEY\(order_item_id\)/);
  assert.match(holds, /release_order_id=order_id/);
  assert.match(evidence, /^SIGNAL SQLSTATE '45000'/);
  assert.match(evidence, /redeemed_guard TINYINT GENERATED ALWAYS AS \(CASE WHEN kind='redeemed' THEN 1 ELSE NULL END\) STORED/);
  assert.match(evidence, /UNIQUE KEY uq_mall_debt_part_redeemed_guard\(refund_id,redeemed_guard\)/);
  assert.doesNotMatch(evidence, /stock_movement_id/);
  assert.match(evidence, /FOREIGN KEY\(refund_id,release_order_id,held_source_lot_id\)\s+REFERENCES points_mall_refund_hold_corrections\(refund_id,hold_order_id,source_lot_id\)/);
  assert.match(evidence, /FOREIGN KEY\(refund_id,release_order_id,held_source_lot_id\)\s+REFERENCES points_mall_refund_hold_impacts\(refund_id,hold_order_id,source_lot_id\)/);
  assert.match(evidence, /CREATE TRIGGER trg_mall_release_case_no_update BEFORE UPDATE ON points_mall_release_reconciliation_cases/);
});

test('one refund recovery transaction can correct multiple independently attributed holds', () => {
  const fs = require('node:fs'), path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '036_points_mall_refund_evidence.proposed.sql'), 'utf8')
    .split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n');
  assert.match(sql, /KEY idx_mall_correction_recovery\(source_recovery_txn_id,hold_order_id,source_lot_id\)/);
  assert.doesNotMatch(sql, /UNIQUE KEY uq_mall_correction_recovery\(source_recovery_txn_id\)/);
  assert.match(sql, /PRIMARY KEY\(refund_id,hold_order_id,source_lot_id\)/);
  assert.match(sql, /CONSTRAINT fk_mall_impact_refund FOREIGN KEY\(refund_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id\)/);
  assert.match(sql, /CONSTRAINT fk_mall_impact_hold FOREIGN KEY\(hold_order_id,source_lot_id\)\s+REFERENCES points_mall_point_hold_lots\(order_id,lot_id\)/);
  assert.doesNotMatch(sql, /fk_mall_impact_refund FOREIGN KEY\(refund_id,source_lot_id\)/);
  assert.match(sql, /FOREIGN KEY\(refund_id,source_lot_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,source_lot_id\)/);
  assert.match(sql, /FOREIGN KEY\(refund_id,revoke_txn_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,revoke_txn_id\)/);
  assert.match(sql, /CREATE TRIGGER trg_mall_refund_case_no_update BEFORE UPDATE ON points_mall_refund_reconciliation_cases/);
  assert.match(sql, /FOREIGN KEY\(refund_id,source_recovery_txn_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,revoke_txn_id\)/);
  assert.doesNotMatch(sql, /FOREIGN KEY\(source_recovery_txn_id\)\s+REFERENCES points_transactions/);
});

test('settlement reversal evidence distinguishes debt parts sharing one transaction and lot', () => {
  const fs = require('node:fs'), path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '036_points_mall_refund_evidence.proposed.sql'), 'utf8')
    .split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n');
  assert.match(sql, /debt_part_id BIGINT UNSIGNED NULL/);
  assert.match(sql, /debt_part_guard BIGINT UNSIGNED GENERATED ALWAYS AS \(COALESCE\(debt_part_id,0\)\) STORED NOT NULL/);
  assert.match(sql, /UNIQUE KEY uq_mall_release_reversal_link\([^)]*debt_part_guard\)/);
  assert.match(sql, /FOREIGN KEY\(debt_part_id,source_txn_id,allocation_lot_id\)\s+REFERENCES points_mall_debt_settlements\(part_id,settlement_txn_id,settlement_lot_id\)/);
  assert.match(sql, /FOREIGN KEY\(refund_id,debt_part_id\)\s+REFERENCES points_mall_refund_debt_parts\(refund_id,id\)/);
  assert.match(sql, /reversal_kind='debt_settlement' AND debt_part_id IS NOT NULL AND refund_recovery_txn_id IS NULL AND substitute_id IS NULL/);
});

test('each reversal kind must reference its exact refund recovery or substitute evidence row', () => {
  const fs = require('node:fs'), path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '036_points_mall_refund_evidence.proposed.sql'), 'utf8')
    .split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n');
  assert.match(sql, /FOREIGN KEY\(refund_id,refund_recovery_txn_id\)\s+REFERENCES points_mall_refund_evaluations\(refund_id,revoke_txn_id\)/);
  assert.match(sql, /FOREIGN KEY\(substitute_id,refund_id,release_order_id,held_source_lot_id,source_txn_id,allocation_lot_id\)\s+REFERENCES points_mall_refund_substitutes\(id,refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id\)/);
  assert.match(sql, /reversal_kind='refund_recovery' AND debt_part_id IS NULL AND refund_recovery_txn_id=source_txn_id AND substitute_id IS NULL/);
  assert.match(sql, /reversal_kind='substitute_recovery' AND debt_part_id IS NULL AND refund_recovery_txn_id IS NULL AND substitute_id IS NOT NULL/);
  assert.match(sql, /UNIQUE KEY uq_mall_substitute_release_source\(id,refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id\)/);
  assert.match(sql, /UNIQUE KEY uq_mall_debt_part_refund_id\(refund_id,id\)/);
  assert.match(sql, /FOREIGN KEY\(debt_part_id,source_txn_id,allocation_lot_id\)\s+REFERENCES points_mall_debt_settlements\(part_id,settlement_txn_id,settlement_lot_id\)/);
  assert.match(sql, /FOREIGN KEY\(substitute_id,refund_id,release_order_id,held_source_lot_id,source_txn_id,allocation_lot_id\)\s+REFERENCES points_mall_refund_substitutes\(id,refund_id,hold_order_id,source_lot_id,revoke_txn_id,substitute_lot_id\)/);
  assert.match(sql, /issue_kind='debt_settlement' AND debt_part_id IS NOT NULL AND substitute_id IS NULL/);
  assert.match(sql, /issue_kind='substitute_recovery' AND debt_part_id IS NULL AND substitute_id IS NOT NULL/);
});
