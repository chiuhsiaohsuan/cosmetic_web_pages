'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/commerce-store');
const O = require('../services/commerce-orders');
const CS = require('../services/commerce-services');
const Points = require('../services/commerce-points');
const NS = require('../services/service-no-shows');

const admin = { id: 1, role: 'admin' };
const STARTS = '2026-12-30T06:00:00.000Z', ENDS = '2026-12-30T07:00:00.000Z';

function setup({ appointment = { version: '3', status: 'scheduled', slot_id: 9, starts_at: STARTS, ends_at: ENDS }, order = {}, terms = {}, table = true } = {}) {
  const calls = { inserts: [], audits: [], complete: [], appointment: [] };
  const c = {
    async query(sql, p) {
      if (/^SELECT id FROM service_no_shows LIMIT 0/.test(sql)) { if (!table) throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); return [[]]; }
      if (/FROM service_appointments a WHERE order_id=\? FOR UPDATE/.test(sql)) return [[appointment].filter(Boolean)];
      if (/^INSERT INTO service_no_shows/.test(sql)) { calls.inserts.push(p); return [{}]; }
      throw Error('unexpected ' + sql);
    },
  };
  const saved = { locked: S.locked, audit: S.audit, complete: O.complete, appointment: CS.appointment, openRefunds: Points.openRefunds };
  S.locked = async () => ({ order: { id: 41, user_id: 6, payment_status: '已付款', order_status: '已成立', ...order }, terms: { kind: 'service', refund_state: 'none', ...terms } });
  S.audit = async (_c, _a, id, action, details) => { calls.audits.push({ id, action, details }); };
  O.complete = async (_c, _a, id, _now, opts) => { calls.complete.push({ id, opts }); return { orderId: id, completed: false, sessionCompleted: 2, sessionsTotal: 5 }; };
  CS.appointment = async (_c, _a, id, body, _now, opts) => { calls.appointment.push({ id, body, opts }); return { status: 'cancelled' }; };
  Points.openRefunds = async () => false;
  const restore = () => Object.assign(S, { locked: saved.locked, audit: saved.audit }) && Object.assign(O, { complete: saved.complete }) && Object.assign(CS, { appointment: saved.appointment }) && Object.assign(Points, { openRefunds: saved.openRefunds });
  return { c, calls, restore };
}
const after = new Date('2026-12-30T06:20:00Z');

test('未到並扣堂: the session is used up through 療程已完成 (allowed from the start time) and recorded with its number', async () => {
  const { c, calls, restore } = setup();
  try {
    const r = await NS.mark(c, admin, '41', { deduct: true }, after);
    assert.deepEqual(r, { orderId: '41', noShow: true, deducted: true, sessionNo: 2, completed: false, sessionsTotal: 5 });
    assert.deepEqual(calls.complete, [{ id: '41', opts: { service: true, noShow: true } }]);
    assert.equal(calls.appointment.length, 0);
    assert.deepEqual(calls.inserts, [['41', 6, '2026-12-30 06:00:00.000', '2026-12-30 07:00:00.000', 9, 1, 2, '2026-12-30 06:20:00.000', 1]]);
    assert.deepEqual(calls.audits, [{ id: '41', action: 'mark_no_show', details: { deducted: true, sessionNo: 2 } }]);
  } finally { restore(); }
});

test('未到不扣堂: the appointment is cancelled quietly so the session can be booked again', async () => {
  const { c, calls, restore } = setup();
  try {
    const r = await NS.mark(c, admin, '41', { deduct: false }, after);
    assert.equal(r.deducted, false);
    assert.equal(r.sessionNo, null);
    assert.deepEqual(calls.appointment, [{ id: '41', body: { cancel: true, expectedVersion: '3' }, opts: { noShow: true } }]);
    assert.equal(calls.complete.length, 0);
    assert.equal(calls.inserts[0][5], 0);
    assert.equal(calls.inserts[0][6], null);
  } finally { restore(); }
});

test('未到 is refused before the start time, without a booking, for members, without a choice, or before 093', async () => {
  const early = setup();
  try { await assert.rejects(NS.mark(early.c, admin, '41', { deduct: true }, new Date('2026-12-30T05:59:00Z')), { code: 'NO_SHOW_TOO_EARLY' }); } finally { early.restore(); }
  const none = setup({ appointment: { version: '2', status: 'cancelled', starts_at: STARTS, ends_at: ENDS } });
  try { await assert.rejects(NS.mark(none.c, admin, '41', { deduct: false }, after), { code: 'APPOINTMENT_NOT_SCHEDULED' }); } finally { none.restore(); }
  const refunding = setup({ terms: { refund_state: 'full' } });
  try { await assert.rejects(NS.mark(refunding.c, admin, '41', { deduct: false }, after), { code: 'NO_SHOW_NOT_ALLOWED' }); } finally { refunding.restore(); }
  const x = setup();
  try {
    await assert.rejects(NS.mark(x.c, { id: 6, role: 'member' }, '41', { deduct: false }, after), { code: 'ADMIN_REQUIRED' });
    await assert.rejects(NS.mark(x.c, admin, '41', {}, after), { code: 'NO_SHOW_DEDUCT_REQUIRED' });
    assert.equal(x.calls.inserts.length, 0);
  } finally { x.restore(); }
  const old = setup({ table: false });
  try { await assert.rejects(NS.mark(old.c, admin, '41', { deduct: true }, after), { code: 'SERVICE_NO_SHOWS_NOT_READY' }); } finally { old.restore(); }
});

test('未到 records per order and the member count; empty before 093', async () => {
  const c = {
    async query(sql, p) {
      if (/FROM service_no_shows n WHERE n.order_id IN/.test(sql)) {
        assert.deepEqual(p, [['41', '42']]);
        return [[{ orderId: '41', deducted: 1, session_no: 2, starts_at: STARTS, ends_at: ENDS }, { orderId: '41', deducted: 0, session_no: null, starts_at: STARTS, ends_at: ENDS }]];
      }
      if (/FROM service_no_shows WHERE user_id=\?/.test(sql)) return [[{ total: 2, deducted: '1', last_at: STARTS }]];
      throw Error('unexpected ' + sql);
    },
  };
  const m = await NS.forOrders(c, ['41', '42', '41', 'x']);
  assert.deepEqual(m.get('41'), [
    { startsAt: STARTS, endsAt: ENDS, deducted: true, sessionNo: 2 },
    { startsAt: STARTS, endsAt: ENDS, deducted: false, sessionNo: null },
  ]);
  assert.equal(m.has('42'), false);
  assert.deepEqual(await NS.memberSummary(c, '6'), { total: 2, deducted: 1, lastAt: STARTS });
  const old = { query: async () => { throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.equal((await NS.forOrders(old, ['41'])).size, 0);
  assert.equal(await NS.memberSummary(old, '6'), null);
  assert.equal((await NS.forOrders(old, [])).size, 0);
});
