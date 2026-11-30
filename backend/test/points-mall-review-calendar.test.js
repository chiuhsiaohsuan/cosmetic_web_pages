'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const C = require('../services/points-mall-review-calendar');
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function calendarCsv(year, overrides = {}) {
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let time = Date.UTC(year, 0, 1); time < Date.UTC(year + 1, 0, 1); time += 86400000) {
    const date = new Date(time), iso = date.toISOString().slice(0, 10), weekday = date.getUTCDay();
    const work = Object.hasOwn(overrides, iso) ? overrides[iso] : weekday !== 0 && weekday !== 6;
    rows.push(`${iso.replaceAll('-', '')},${WEEKDAYS[weekday]},${work ? 0 : 2},"synthetic, note"`);
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}

test('deadline starts after Taipei submission day and uses announced makeup workdays', () => {
  const calendar = C.parseOfficialCalendar(calendarCsv(2026, {
    '2026-11-16': false, '2026-11-21': true,
  }), 2026);
  assert.equal(C.reviewDeadline('2026-11-13T04:00:00.000Z', [calendar]), '2026-11-18T15:59:59.000Z');
  assert.equal(C.reviewDeadline('2026-11-20T15:30:00.000Z', [calendar]), '2026-11-23T15:59:59.000Z');
  assert.equal(C.reviewDeadline('2026-11-20T16:00:00.000Z', [calendar]), '2026-11-24T15:59:59.000Z');
  assert.throws(() => C.reviewDeadline('2026-11-13T04:00:00.000Z', [calendar, calendar]), { code: 'POINTS_CALENDAR_INCOMPLETE' });
});

test('cross-year and leap-day calculations require both complete calendars', () => {
  const a = C.parseOfficialCalendar(calendarCsv(2027), 2027);
  const b = C.parseOfficialCalendar(calendarCsv(2028, { '2028-01-01': true }), 2028);
  assert.equal(C.reviewDeadline('2027-12-30T00:00:00.000Z', [a, b]), '2028-01-01T15:59:59.000Z');
  assert.throws(() => C.reviewDeadline('2027-12-30T00:00:00.000Z', [a]), { code: 'POINTS_CALENDAR_INCOMPLETE' });
  assert.equal(C.reviewDeadline('2028-02-28T00:00:00.000Z', [b]), '2028-03-01T15:59:59.000Z');
});

test('rejects missing, duplicate, malformed and ambiguous official calendar data', () => {
  const csv = calendarCsv(2026);
  assert.throws(() => C.parseOfficialCalendar(csv.replace('20260101,四,0,"synthetic, note"\r\n', ''), 2026), { code: 'POINTS_CALENDAR_INCOMPLETE' });
  assert.throws(() => C.parseOfficialCalendar(csv + '20260101,四,0,\r\n', 2026), { code: 'POINTS_CALENDAR_INVALID' });
  assert.throws(() => C.parseOfficialCalendar(csv.replace('20260101,四,0', '20260101,四,1'), 2026), { code: 'POINTS_CALENDAR_INVALID' });
  assert.throws(() => C.parseOfficialCalendar(csv.replace('20260101,四,0', '20260101,五,0'), 2026), { code: 'POINTS_CALENDAR_INVALID' });
  assert.throws(() => C.parseOfficialCalendar(csv + '"unfinished', 2026), { code: 'POINTS_CALENDAR_INVALID' });
  assert.throws(() => C.reviewDeadline('2026-11-13 12:00:00', []), { code: 'POINTS_CALENDAR_TIME_INVALID' });
  assert.throws(() => C.reviewDeadline('2026-11-13T04:00:00.000Z', [{ year: 2026, days: {} }]), { code: 'POINTS_CALENDAR_INCOMPLETE' });
});
