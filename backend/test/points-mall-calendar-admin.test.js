'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Admin = require('../services/points-mall-calendar-admin');
const Version = require('../services/points-mall-calendar-version');

const actor = { id: '1', authVersion: 3 };
const now = '2026-01-02T00:00:00.000Z';
const key = 'calendar-select-request-0001';
function csv(changed = false) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 86400000) {
    const date = new Date(t), day = date.getUTCDay(), iso = date.toISOString().slice(0, 10);
    const holiday = day === 0 || day === 6 || (changed && iso === '2026-11-16');
    rows.push(`${iso.replaceAll('-', '')},${weekdays[day]},${holiday ? 2 : 0},`);
  }
  return rows.join('\n');
}
function fixture() {
  let state = { years: [], versions: [], approvals: [], selections: [], events: [], next: 1 };
  let user = { role: 'admin', status: 'active', is_deleted: 0, auth_version: 3 }, breakEvent = false;
  const queries = [];
  async function transaction(work) {
    const snapshot = structuredClone(state);
    const c = { async query(sql, p = []) {
      queries.push(sql);
      if (sql.startsWith('SELECT role,status')) return [[user]];
      if (sql.startsWith('INSERT INTO points_mall_calendar_years')) {
        if (!state.years.includes(p[0])) state.years.push(p[0]);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT calendar_year FROM points_mall_calendar_years'))
        return [[state.years.includes(p[0]) ? { calendar_year: p[0] } : undefined]];
      if (sql.startsWith('INSERT INTO points_mall_calendar_versions')) {
        state.versions.push({ id: String(state.next++), year: p[0], rawCsv: p[1], sourceUrl: p[2],
          sourceDigest: p[3], calendarDigest: p[4], importedAt: p[6] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(LAST_INSERT_ID()')) return [[{ id: String(state.next - 1) }]];
      if (sql.startsWith('SELECT calendar_year AS year FROM points_mall_calendar_versions')) {
        const row = state.versions.find(v => v.id === p[0]);
        return [[row && { year: row.year }]];
      }
      if (sql.startsWith('SELECT CAST(v.id AS CHAR)')) return [[state.versions.find(v => v.id === p[0] && v.year === p[1])]];
      if (sql.startsWith('SELECT version_id FROM points_mall_calendar_approvals'))
        return [[state.approvals.find(a => a.versionId === p[0])]];
      if (sql.startsWith('INSERT INTO points_mall_calendar_approvals')) {
        state.approvals.push({ versionId: p[0], year: p[1], approvedBy: p[2], approvedAt: p[3] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(approved_by AS CHAR)'))
        return [[state.approvals.find(a => a.versionId === p[0] && a.year === p[1])]];
      if (sql.startsWith('SELECT CAST(version_id AS CHAR)'))
        return [[state.selections.find(s => s.year === p[0])]];
      if (sql.startsWith('INSERT INTO points_mall_calendar_selections')) {
        state.selections.push({ year: p[0], versionId: p[1], revision: p[2], updatedAt: p[4] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE points_mall_calendar_selections')) {
        const row = state.selections.find(s => s.year === p[4] && s.revision === p[5]);
        if (!row) return [{ affectedRows: 0 }];
        Object.assign(row, { versionId: p[0], revision: p[1], updatedAt: p[3] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO points_mall_calendar_selection_events')) {
        if (breakEvent) throw Error('event failure');
        state.events.push({ year: p[0], revision: p[1], versionId: p[2], actorId: p[3], key: p[4], at: p[5] });
        return [{ affectedRows: 1 }];
      }
      throw Error('Unexpected SQL: ' + sql);
    }};
    try { return await work(c); } catch (error) { state = snapshot; throw error; }
  }
  return { transaction, queries, state: () => state, setUser: value => { user = value; }, failEvent: () => { breakEvent = true; } };
}
async function imported(f, changed = false) {
  return f.transaction(c => Admin.importVersion(c, actor, { year: 2026, rawCsv: csv(changed), sourceUrl: 'https://data.gov.tw/dataset/14718' }, now));
}
function confirmation(record) {
  return { versionId: record.versionId, sourceDigest: record.sourceDigest, calendarDigest: record.calendarDigest, sourceConfirmed: true };
}

test('import, confirm and switch approved versions under year lock while retaining previous data', async () => {
  const f = fixture(), first = await imported(f);
  await f.transaction(c => Admin.approve(c, actor, confirmation(first), now));
  assert.deepEqual(await f.transaction(c => Admin.select(c, actor, { versionId: first.versionId, expectedRevision: '0' }, now, key)),
    { year: 2026, versionId: '1', revision: '1' });
  const second = await imported(f, true);
  await f.transaction(c => Admin.approve(c, actor, confirmation(second), now));
  assert.deepEqual(await f.transaction(c => Admin.select(c, actor, { versionId: second.versionId, expectedRevision: '1' }, now, 'calendar-select-request-0002')),
    { year: 2026, versionId: '2', revision: '2' });
  assert.equal(f.state().versions.length, 2);
  assert.deepEqual(f.state().events.map(e => e.versionId), ['1', '2']);
  const saved = f.state().versions[0], approval = f.state().approvals[0];
  assert.equal(Version.restore({ ...saved, ...approval, approvedAt: '2026-01-02T00:00:00.000Z' }).year, 2026);
  assert.ok(f.queries.some(q => q.includes('points_mall_calendar_years WHERE calendar_year=? FOR UPDATE')));
});

test('confirmation requires valid admin, unchanged digests and explicit source confirmation', async () => {
  const f = fixture(), first = await imported(f), good = confirmation(first);
  await assert.rejects(f.transaction(c => Admin.importVersion(c, actor,
    { year: 2026, rawCsv: csv(), sourceUrl: 'http://example.test/calendar.csv' }, now)),
  { code: 'POINTS_CALENDAR_SOURCE_INVALID' });
  await assert.rejects(f.transaction(c => Admin.approve(c, actor, { ...good, sourceConfirmed: false }, now)),
    { code: 'POINTS_CALENDAR_SOURCE_CONFIRMATION_REQUIRED' });
  await assert.rejects(f.transaction(c => Admin.approve(c, actor, { ...good, sourceDigest: '0'.repeat(64) }, now)),
    { code: 'POINTS_CALENDAR_CONFIRMATION_CHANGED' });
  await assert.rejects(f.transaction(c => Admin.approve(c, actor, good, '2026-01-01T23:59:59.999Z')),
    { code: 'POINTS_CALENDAR_TIME_INVALID' });
  f.setUser({ role: 'admin', status: 'active', is_deleted: null, auth_version: 3 });
  await assert.rejects(f.transaction(c => Admin.approve(c, actor, good, now)), { code: 'POINTS_CALENDAR_FORBIDDEN' });
  f.setUser({ role: 'admin', status: 'active', is_deleted: 0, auth_version: 4 });
  await assert.rejects(f.transaction(c => Admin.approve(c, actor, good, now)), { code: 'POINTS_CALENDAR_FORBIDDEN' });
  f.setUser({ role: 'member', status: 'active', is_deleted: 0, auth_version: 3 });
  await assert.rejects(f.transaction(c => Admin.approve(c, actor, good, now)), { code: 'POINTS_CALENDAR_FORBIDDEN' });
  assert.equal(f.state().approvals.length, 0);
});

test('selection rejects unapproved, stale or tampered versions and rolls back event failure', async () => {
  const f = fixture(), first = await imported(f), input = { versionId: first.versionId, expectedRevision: '0' };
  await assert.rejects(f.transaction(c => Admin.select(c, actor, input, now, key)), { code: 'POINTS_CALENDAR_NOT_APPROVED' });
  await f.transaction(c => Admin.approve(c, actor, confirmation(first), now));
  await assert.rejects(f.transaction(c => Admin.select(c, actor, { ...input, expectedRevision: '2' }, now, key)),
    { code: 'POINTS_CALENDAR_SELECTION_CHANGED' });
  f.state().versions[0].rawCsv += '\n';
  await assert.rejects(f.transaction(c => Admin.select(c, actor, input, now, key)));
  f.state().versions[0].rawCsv = csv();
  f.state().approvals[0].approvedAt = '2026-01-01 23:59:59.000';
  await assert.rejects(f.transaction(c => Admin.select(c, actor, input, now, key)), { code: 'POINTS_CALENDAR_TIME_INVALID' });
  f.state().approvals[0].approvedAt = '2026-01-02 00:00:00.000';
  f.failEvent();
  await assert.rejects(f.transaction(c => Admin.select(c, actor, input, now, key)), /event failure/);
  assert.deepEqual(f.state().selections, []);
  assert.deepEqual(f.state().events, []);
});
