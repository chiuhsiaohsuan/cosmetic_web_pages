'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/commerce-store');
const Application = require('../services/points-mall-refund-case-application');
const at = new Date('2026-11-17T00:00:00.000Z');
const admin = { id: 9, role: 'admin', auth_version: 2 };

function fixture({ auditFailure = false, schemaVerified = true } = {}) {
  const state = {
    requests: {},
    resolutions: [],
    audits: [],
    commits: 0,
    rollbacks: 0,
  };
  let snapshot;
  const connection = {
    async query(sql, args = []) {
      if (sql.startsWith('SET TRANSACTION')) return [[]];
      if (sql.includes('FROM information_schema.COLUMNS'))
        return [Object.entries(S.CONTRACT).flatMap(([TABLE_NAME, columns]) =>
          columns.map(COLUMN_NAME => ({ TABLE_NAME, COLUMN_NAME })))];
      if (sql.includes('k.CHECK_CLAUSE'))
        return [[...S.CHECKS.map(CONSTRAINT_NAME => ({ CONSTRAINT_NAME, ENFORCED: 'YES' })),
          { CONSTRAINT_NAME: 'chk_points_lot_values', ENFORCED: 'YES',
            CHECK_CLAUSE: 'expires_at IS NOT NULL' }]];
      if (sql.includes('FROM commerce_audit_trigger_metadata'))
        return [[...['UPDATE', 'DELETE'].map(EVENT_MANIPULATION => ({
          TRIGGER_NAME: `commerce_audit_no_${EVENT_MANIPULATION.toLowerCase()}`,
          ACTION_TIMING: 'BEFORE',
          EVENT_MANIPULATION,
          EVENT_OBJECT_TABLE: 'commerce_admin_audit',
          ACTION_ORIENTATION: 'ROW',
          ACTION_STATEMENT: "BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Commerce audit is append-only'; END",
        }))]];
      if (sql.startsWith('INSERT INTO order_requests')) {
        const key = `${args[0]}:${args[1]}`;
        if (state.requests[key]) throw Object.assign(Error('Duplicate key'), { code: 'ER_DUP_ENTRY' });
        state.requests[key] = { payload_hash: args[2], result_json: null };
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT payload_hash,result_json FROM order_requests')) {
        return [[state.requests[`${args[0]}:${args[1]}`]]];
      }
      if (sql.startsWith('SELECT result_json FROM order_requests')) {
        const row = state.requests[`${args[0]}:${args[1]}`];
        return [row ? [{ result_json: row.result_json }] : []];
      }
      if (sql.startsWith('UPDATE order_requests')) {
        state.requests[`${args[1]}:${args[2]}`].result_json = args[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO points_accounts'))
        return [{ affectedRows: 1 }];
      if (sql.startsWith('SELECT user_id FROM points_accounts'))
        return [[{ user_id: 7 }]];
      if (sql.startsWith('SELECT c.refund_id'))
        return [[]];
      if (sql.startsWith('SELECT CAST(c.refund_id AS CHAR) AS refundId'))
        return [[]];
      if (sql.includes('SELECT CAST(e.user_id AS CHAR) AS userId') &&
          sql.includes('FROM points_mall_refund_reconciliation_cases c'))
        return [[{ userId: '7' }]];
      if (sql.startsWith('SELECT source_lot_id AS sourceLotId') ||
          (sql.includes('FROM points_mall_refund_reconciliation_cases') && sql.includes('FOR UPDATE')))
        return [[{ sourceLotId: '1', unresolvedPoints: 3 }]];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,CAST(user_id AS CHAR) AS userId'))
        return [[{ id: '1', userId: '7' }]];
      if (sql.startsWith('SELECT classification,CAST(hold_order_id AS CHAR) AS holdOrderId'))
        return [state.resolutions.map(row => ({ ...row }))];
      if (sql.includes('AS points') && sql.includes('FROM points_allocations a JOIN points_transactions'))
        return [[{ points: 10 }]];
      if (sql.includes('FROM points_mall_refund_debt_parts p') ||
          sql.includes('FROM points_mall_refund_case_resolutions WHERE source_lot_id=?') ||
          sql.includes('FROM points_mall_refund_hold_impacts WHERE') ||
          sql.includes('FROM points_mall_refund_substitutes WHERE') ||
          sql.includes('FROM points_mall_refund_case_resolutions') && sql.includes('hold_order_id=?'))
        return [[{ points: 0 }]];
      if (sql.startsWith('INSERT INTO points_mall_refund_case_resolutions')) {
        state.resolutions.push({
          classification: args[2], holdOrderId: args[3], points: args[4],
        });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO commerce_admin_audit')) {
        if (auditFailure) throw Error('Injected audit failure');
        state.audits.push(args);
        return [{ affectedRows: 1 }];
      }
      throw Error(`Unexpected SQL in test: ${sql}`);
    },
    async beginTransaction() { snapshot = structuredClone(state); },
    async commit() { state.commits++; snapshot = null; },
    async rollback() {
      Object.assign(state, snapshot);
      state.rollbacks++;
    },
    release() {},
    destroy() {},
  };
  const pool = { async getConnection() { return connection; } };
  const verifyCalls = [];
  const application = Application.create({
    pool,
    verifyCaseSchema: async c => {
      assert.equal(c, connection);
      verifyCalls.push(c);
      return { verified: schemaVerified };
    },
    now: () => at,
  });
  return { application, state, verifyCalls };
}

test('requires a pool and an explicit case schema verifier before composing the application', () => {
  assert.throws(() => Application.create({ pool: { getConnection() {} } }));
  assert.throws(() => Application.create({ verifyCaseSchema() {} }));
});

test('case listing runs behind commerce and case schema verification in one transaction', async () => {
  const f = fixture();
  const result = await f.application.listOpen(admin, { limit: 20 });
  assert.deepEqual(result, []);
  assert.equal(f.verifyCalls.length, 1);
  assert.equal(f.state.commits, 1);
  assert.equal(f.state.rollbacks, 0);
});

test('request lookup distinguishes absent, unresolved, and committed results within the admin scope', async () => {
  const f = fixture();
  const absent = await f.application.lookup(admin, 'refund-case-lookup-0001');
  assert.deepEqual(absent, { status: 'not_found', retryAllowed: false });
  f.state.requests[`commerce:points-mall-refund-case-resolution:${admin.id}:refund-case-lookup-0002`] = {
    payload_hash: 'synthetic-hash',
    result_json: null,
  };
  const unresolved = await f.application.lookup(admin, 'refund-case-lookup-0002');
  assert.deepEqual(unresolved, { status: 'unresolved', retryAllowed: false });
  f.state.requests[`commerce:points-mall-refund-case-resolution:${admin.id}:refund-case-lookup-0003`] = {
    payload_hash: 'synthetic-hash',
    result_json: JSON.stringify({ refundId: '55', status: 'resolved' }),
  };
  const committed = await f.application.lookup(admin, 'refund-case-lookup-0003');
  assert.deepEqual(committed, {
    status: 'committed',
    result: { refundId: '55', status: 'resolved' },
    retryAllowed: false,
  });
  assert.equal(f.verifyCalls.length, 3);
  assert.equal(f.state.commits, 3);
});

test('classification, idempotency result, and admin audit commit together and replay once', async () => {
  const f = fixture();
  const input = {
    refundId: '55',
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 3, reason: 'verified ledger' }],
    idempotencyKey: 'refund-case-resolution-01',
  };
  const first = await f.application.resolve(admin, input);
  const replay = await f.application.resolve(admin, input);
  assert.equal(first.status, 'resolved');
  assert.equal(first.balanceChanged, false);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(f.state.resolutions.length, 1);
  assert.equal(f.state.audits.length, 1);
  assert.equal(f.state.commits, 2);
  assert.equal(f.state.rollbacks, 0);
  assert.equal(JSON.parse(f.state.audits[0][3]).balanceChanged, false);
  await assert.rejects(f.application.resolve(admin, {
    ...input,
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 2, reason: 'different' }],
  }), { code: 'COMMERCE_REQUEST_CONFLICT' });
  assert.equal(f.state.resolutions.length, 1);
  assert.equal(f.state.audits.length, 1);
});

test('audit failure rolls back the case event and idempotency row together', async () => {
  const f = fixture({ auditFailure: true });
  await assert.rejects(f.application.resolve(admin, {
    refundId: '55',
    entries: [{ classification: 'redeemed', holdOrderId: null, points: 3, reason: 'verified ledger' }],
    idempotencyKey: 'refund-case-resolution-02',
  }), /Injected audit failure/);
  assert.equal(f.state.resolutions.length, 0);
  assert.equal(Object.keys(f.state.requests).length, 0);
  assert.equal(f.state.audits.length, 0);
  assert.equal(f.state.commits, 0);
  assert.equal(f.state.rollbacks, 1);
});

test('schema verification failure prevents case reads and rolls back', async () => {
  const f = fixture({ schemaVerified: false });
  await assert.rejects(f.application.listOpen(admin), {
    code: 'POINTS_REFUND_CASE_SCHEMA_NOT_READY',
  });
  assert.equal(f.state.commits, 0);
  assert.equal(f.state.rollbacks, 1);
});

test('application rejects non-admin actors before opening a transaction', async () => {
  const f = fixture();
  assert.throws(() => f.application.resolve({ ...admin, role: 'member' }, {
    refundId: '55',
    entries: [],
    idempotencyKey: 'refund-case-resolution-03',
  }), { code: 'ADMIN_REQUIRED' });
  assert.equal(f.verifyCalls.length, 0);
});
