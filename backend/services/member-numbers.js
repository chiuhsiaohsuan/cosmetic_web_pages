'use strict';
// 顯示用會員號 (schema 085): 'CY' + the two-digit year (Taipei) it was issued + that year's sequence, 4 digits
// (more only past 9,999 in a year), e.g. CY260001. users.id stays the internal key; numbers are never reused.
// Before 085 nothing is issued and callers get null.

const SCHEMA_MISSING = new Set(['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE']);
const taipeiYear = (now) => new Date(now.getTime() + 8 * 3600 * 1000).getUTCFullYear();
const format = (year, n) => 'CY' + String(year % 100).padStart(2, '0') + String(n).padStart(4, '0');
const PATTERN = /^CY\d{6,}$/;

/** Runs fn on one connection (the counter's LAST_INSERT_ID() is per connection). */
async function onConnection(db, fn) {
  if (typeof db.getConnection !== 'function') return fn(db);
  const c = await db.getConnection();
  try { return await fn(c); } finally { c.release(); }
}

/** Gives a member their number if they have none; returns it (null for non-members or before 085). */
async function assign(db, userId, now = new Date()) {
  try {
    return await onConnection(db, async (c) => {
      const [[u]] = await c.query('SELECT role,member_no FROM users WHERE id=?', [userId]);
      if (!u || u.role !== 'member') return null;
      if (u.member_no) return u.member_no;
      const year = taipeiYear(now);
      await c.query('INSERT INTO member_no_counters(year,last_no) VALUES(?,LAST_INSERT_ID(1)) ON DUPLICATE KEY UPDATE last_no=LAST_INSERT_ID(last_no+1)', [year]);
      const [[{ n }]] = await c.query('SELECT LAST_INSERT_ID() AS n');
      const no = format(year, Number(n));
      const [r] = await c.query("UPDATE users SET member_no=? WHERE id=? AND member_no IS NULL AND role='member'", [no, userId]);
      if (r.affectedRows) return no;
      const [[again]] = await c.query('SELECT member_no FROM users WHERE id=?', [userId]);
      return again?.member_no || null;
    });
  } catch (e) {
    if (SCHEMA_MISSING.has(e.code)) return null;
    throw e;
  }
}

/** Worker: members still without a number (registered by a site older than 085) get one, oldest first. */
async function assignMissing(db, { now = new Date(), limit = 100 } = {}) {
  let rows;
  try {
    [rows] = await db.query("SELECT id FROM users WHERE role='member' AND member_no IS NULL ORDER BY id LIMIT ?", [limit]);
  } catch (e) {
    if (SCHEMA_MISSING.has(e.code)) return 0;
    throw e;
  }
  let given = 0;
  for (const { id } of rows) if (await assign(db, id, now)) given++;
  return given;
}

/** user id -> member number for the given ids (members without one, and everyone before 085, are left out). */
async function numbersOf(db, ids) {
  const list = [...new Set(ids.filter((v) => v != null).map(String))];
  if (!list.length) return new Map();
  try {
    const [rows] = await db.query('SELECT id,member_no FROM users WHERE id IN (?) AND member_no IS NOT NULL', [list]);
    return new Map(rows.map((r) => [String(r.id), r.member_no]));
  } catch (e) {
    if (SCHEMA_MISSING.has(e.code)) return new Map();
    throw e;
  }
}

/** A typed member number (any case) -> its user id as a string; null when none matches or before 085. */
async function idOf(db, text) {
  const no = String(text ?? '').trim().toUpperCase();
  if (!PATTERN.test(no)) return null;
  try {
    const [[u]] = await db.query('SELECT id FROM users WHERE member_no=? LIMIT 1', [no]);
    return u ? String(u.id) : null;
  } catch (e) {
    if (SCHEMA_MISSING.has(e.code)) return null;
    throw e;
  }
}

module.exports = { assign, assignMissing, numbersOf, idOf, format, taipeiYear, PATTERN };
