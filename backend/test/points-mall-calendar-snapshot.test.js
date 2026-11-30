'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Version = require('../services/points-mall-calendar-version');
const Payment = require('../services/points-mall-payment-policy');
const Snapshot = require('../services/points-mall-calendar-snapshot');

function csv(year, changes = {}) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86400000) {
    const date = new Date(t), day = date.getUTCDay(), iso = date.toISOString().slice(0, 10);
    const work = Object.hasOwn(changes, iso) ? changes[iso] : day !== 0 && day !== 6;
    rows.push(`${iso.replaceAll('-', '')},${weekdays[day]},${work ? 0 : 2},`);
  }
  return rows.join('\n');
}
function fixture() {
  const versions = [], selections = {}, events = [], queries = [];
  function add(versionId, year, changes = {}) {
    const candidate = Version.prepare(csv(year, changes), year);
    versions.push({ ...candidate, versionId, importedAt: '2026-01-01 00:00:00.000',
      approvedBy: '1', approvedAt: '2026-01-02 00:00:00.000' });
    const revision = String(Number(selections[year]?.revision || 0) + 1);
    selections[year] = { versionId, revision, updatedAt: '2026-01-02 00:00:00.000', eventAt: '2026-01-02 00:00:00.000' };
    events.push({ year, revision, versionId, changedAt: '2026-01-02 00:00:00.000' });
  }
  const c = { async query(sql, params) {
    queries.push({ sql, params });
    if (sql.startsWith('SELECT calendar_year FROM points_mall_calendar_years'))
      return [[selections[params[0]] ? { calendar_year: params[0] } : undefined]];
    if (sql.startsWith('SELECT CAST(s.version_id AS CHAR)')) return [[selections[params[0]]]];
    if (sql.startsWith('SELECT CAST(version_id AS CHAR)'))
      return [[events.find(e => e.year === params[0] && e.revision === params[1])]];
    if (sql.startsWith('SELECT CAST(v.id AS CHAR)'))
      return [[versions.find(v => v.year === params[0] && v.versionId === params[1])]];
    throw Error('Unexpected SQL: ' + sql);
  }};
  return { c, add, versions, selections, events, queries };
}
const created = '2026-11-13T04:00:00.000Z';
const report = { amount: '80.00', transferredAt: '2026-11-13T05:00:00.000Z', accountLast5: '00123' };
const submitted = '2026-11-13T06:00:00.000Z';

test('submission pins approved version and verification ignores later selection changes', async () => {
  const f = fixture();
  f.add('1', 2026, { '2026-11-16': false });
  const old = await Snapshot.submit(f.c, Payment.initial('post', created), report, () => submitted);
  assert.equal(old.state.report.reviewDueAt, '2026-11-18T15:59:59.000Z');
  assert.deepEqual(old.calendarVersions, [{ year: 2026, versionId: '1', revision: '1' }]);
  assert.equal(await Snapshot.verify(f.c, old.state, old.calendarVersions), true);
  f.add('2', 2026);
  const next = await Snapshot.submit(f.c, Payment.initial('post', created), report, () => submitted);
  assert.equal(next.state.report.reviewDueAt, '2026-11-17T15:59:59.000Z');
  assert.equal(await Snapshot.verify(f.c, old.state, old.calendarVersions), true);
  assert.ok(f.queries.some(q => q.sql.includes('points_mall_calendar_years WHERE calendar_year=? FOR SHARE')));
});

test('cross-year snapshots require both approved calendars and preserve their order', async () => {
  const f = fixture();
  f.add('3', 2027); f.add('4', 2028, { '2028-01-01': true });
  const state = Payment.initial('post', '2027-12-29T23:00:00.000Z');
  const transfer = { amount: '80.00', transferredAt: '2027-12-29T23:30:00.000Z', accountLast5: '00123' };
  const value = await Snapshot.submit(f.c, state, transfer, () => '2027-12-30T00:00:00.000Z');
  assert.equal(value.state.report.reviewDueAt, '2028-01-01T15:59:59.000Z');
  assert.deepEqual(value.calendarVersions, [{ year: 2027, versionId: '3', revision: '1' }, { year: 2028, versionId: '4', revision: '1' }]);
  assert.equal(await Snapshot.verify(f.c, value.state, value.calendarVersions), true);
  await assert.rejects(Snapshot.verify(f.c, value.state, [...value.calendarVersions].reverse()));
  delete f.selections[2028];
  await assert.rejects(Snapshot.submit(f.c, state, transfer, () => '2027-12-30T00:00:00.000Z'),
    { code: 'POINTS_CALENDAR_SELECTION_MISSING' });
});

test('tampered deadlines, version references, or approval history fail closed', async () => {
  const f = fixture();
  f.add('1', 2026); f.add('2', 2026, { '2026-11-16': false });
  const value = await Snapshot.submit(f.c, Payment.initial('post', created), report, () => submitted);
  await assert.rejects(Snapshot.verify(f.c, { ...value.state, report: { ...value.state.report,
    reviewDueAt: '2026-11-19T15:59:59.000Z' } }, value.calendarVersions), { code: 'POINTS_CALENDAR_SNAPSHOT_INVALID' });
  await assert.rejects(Snapshot.verify(f.c, value.state, [{ year: 2026, versionId: '1', revision: '1' }]),
    { code: 'POINTS_CALENDAR_SNAPSHOT_INVALID' });
  f.events[1].versionId = '1';
  await assert.rejects(Snapshot.verify(f.c, value.state, value.calendarVersions), { code: 'POINTS_CALENDAR_SNAPSHOT_INVALID' });
  f.events[1].versionId = '2';
  f.versions[1].approvedAt = '2026-11-14 00:00:00.000';
  await assert.rejects(Snapshot.verify(f.c, value.state, value.calendarVersions), { code: 'POINTS_CALENDAR_APPROVAL_TIME_INVALID' });
  f.versions[1].approvedAt = '2026-01-02 00:00:00.000';
  f.versions[1].rawCsv += '\n';
  await assert.rejects(Snapshot.verify(f.c, value.state, value.calendarVersions));
});

test('lock waits cannot bypass payment expiry or silently change the submission day', async () => {
  const f = fixture(); f.add('1', 2026);
  const times = ['2026-11-14T03:59:59.999Z', '2026-11-14T04:00:00.000Z'];
  await assert.rejects(Snapshot.submit(f.c, Payment.initial('post', created), report, () => times.shift()),
    { code: 'POINTS_MALL_PAYMENT_DEADLINE_PASSED' });
  const crossing = ['2026-11-13T15:59:59.999Z', '2026-11-13T16:00:00.000Z'];
  await assert.rejects(Snapshot.submit(f.c, Payment.initial('post', created), report, () => crossing.shift()),
    { code: 'POINTS_CALENDAR_RETRY_REQUIRED' });
});
