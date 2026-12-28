'use strict';
// 顯示用會員號 (schema 085): CY + year + sequence, issued once per member, nothing before 085.
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../services/member-numbers');

/** A fake connection: users by id and one counter per year, with MySQL's LAST_INSERT_ID(expr) behaviour. */
function fakeDb({ users = {}, counters = {}, missing = false } = {}) {
  let lastId = 0; const sql = [];
  const c = {
    sql, users, counters,
    async query(q, args = []) {
      sql.push(q);
      if (missing && /member_no/.test(q)) throw Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' });
      if (q.startsWith('SELECT role,member_no FROM users')) { const u = users[args[0]]; return [[u ? { role: u.role, member_no: u.member_no ?? null } : undefined].filter(Boolean)]; }
      if (q.startsWith('INSERT INTO member_no_counters')) { const y = args[0]; counters[y] = (counters[y] || 0) + 1; lastId = counters[y]; return [{ affectedRows: 1 }]; }
      if (q.startsWith('SELECT LAST_INSERT_ID()')) return [[{ n: lastId }]];
      if (q.startsWith('UPDATE users SET member_no')) { const u = users[args[1]]; if (!u || u.member_no || u.role !== 'member') return [{ affectedRows: 0 }]; u.member_no = args[0]; return [{ affectedRows: 1 }]; }
      if (q.startsWith('SELECT member_no FROM users')) return [[{ member_no: users[args[0]]?.member_no ?? null }]];
      if (q.startsWith("SELECT id FROM users WHERE role='member' AND member_no IS NULL")) return [Object.entries(users).filter(([, u]) => u.role === 'member' && !u.member_no).map(([id]) => ({ id: Number(id) })).slice(0, args[0])];
      throw new Error('unexpected SQL: ' + q);
    },
  };
  return c;
}

test('format: CY + two-digit year + 4-digit sequence, longer only past 9,999', () => {
  assert.equal(N.format(2026, 1), 'CY260001');
  assert.equal(N.format(2027, 123), 'CY270123');
  assert.equal(N.format(2026, 12345), 'CY2612345');
  assert.match(N.format(2026, 1), N.PATTERN);
});

test('the year is Taipei time (a sign-up at 2026-12-31 23:30 Taipei is 2026; 00:30 on 1 January is 2027)', () => {
  assert.equal(N.taipeiYear(new Date('2026-12-31T15:30:00Z')), 2026);
  assert.equal(N.taipeiYear(new Date('2026-12-31T16:30:00Z')), 2027);
});

test('assign: a member gets the next number of the year once; asking again returns the same number', async () => {
  const db = fakeDb({ users: { 5: { role: 'member' }, 6: { role: 'member' } }, counters: { 2026: 18 } });
  const now = new Date('2026-12-28T04:00:00Z');
  assert.equal(await N.assign(db, 5, now), 'CY260019');
  assert.equal(await N.assign(db, 6, now), 'CY260020');
  assert.equal(await N.assign(db, 5, now), 'CY260019');
  assert.equal(db.counters[2026], 20); // the repeat did not use a number
});

test('assign: a new year starts at 0001; admins and unknown users get none', async () => {
  const db = fakeDb({ users: { 7: { role: 'member' }, 3: { role: 'admin' } }, counters: { 2026: 40 } });
  assert.equal(await N.assign(db, 7, new Date('2027-01-02T00:00:00Z')), 'CY270001');
  assert.equal(await N.assign(db, 3), null);
  assert.equal(await N.assign(db, 99), null);
  assert.equal(db.users[3].member_no, undefined);
});

test('assign uses one pooled connection for the counter and LAST_INSERT_ID(), and releases it', async () => {
  const c = fakeDb({ users: { 5: { role: 'member' } } });
  let got = 0, released = 0;
  const pool = { async getConnection() { got++; return { ...c, query: c.query, release() { released++; } }; } };
  assert.equal(await N.assign(pool, 5, new Date('2026-12-28T00:00:00Z')), 'CY260001');
  assert.deepEqual([got, released], [1, 1]);
});

test('before 085: nothing is issued and nothing fails', async () => {
  const db = fakeDb({ users: { 5: { role: 'member' } }, missing: true });
  assert.equal(await N.assign(db, 5), null);
  assert.equal(await N.assignMissing(db), 0);
});

test('assignMissing (worker): members without a number get one, oldest first; numbered members are left alone', async () => {
  const db = fakeDb({ users: { 4: { role: 'member', member_no: 'CY260001' }, 8: { role: 'member' }, 9: { role: 'member' }, 10: { role: 'admin' } }, counters: { 2026: 1 } });
  assert.equal(await N.assignMissing(db, { now: new Date('2026-12-28T00:00:00Z') }), 2);
  assert.deepEqual([db.users[4].member_no, db.users[8].member_no, db.users[9].member_no, db.users[10].member_no], ['CY260001', 'CY260002', 'CY260003', undefined]);
  assert.equal(await N.assignMissing(db), 0);
});

test('numbersOf and idOf: look up by id and by a typed number (any case); before 085 they find nothing', async () => {
  const rows = [{ id: 6, member_no: 'CY260002' }];
  const db = { async query(sql, args) {
    if (sql.startsWith('SELECT id,member_no FROM users WHERE id IN')) return [rows.filter((r) => args[0].includes(String(r.id)))];
    if (sql.startsWith('SELECT id FROM users WHERE member_no=?')) return [rows.filter((r) => r.member_no === args[0])];
    throw Error('unexpected ' + sql);
  } };
  assert.deepEqual([...(await N.numbersOf(db, [6, '6', 9, null]))], [['6', 'CY260002']]);
  assert.equal((await N.numbersOf(db, [])).size, 0);
  assert.equal(await N.idOf(db, ' cy260002 '), '6');
  assert.equal(await N.idOf(db, 'CY269999'), null);
  assert.equal(await N.idOf(db, '6'), null);
  const old = { async query() { throw Object.assign(Error('x'), { code: 'ER_BAD_FIELD_ERROR' }); } };
  assert.equal((await N.numbersOf(old, [6])).size, 0);
  assert.equal(await N.idOf(old, 'CY260002'), null);
});
