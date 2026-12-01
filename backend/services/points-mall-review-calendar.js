'use strict';

const DAY_MS = 86400000;
const OFFSET_MS = 8 * 3600000;
const HEADERS = ['西元日期', '星期', '是否放假', '備註'];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const parsedCalendars = new WeakSet();

function fail(code) {
  throw Object.assign(new Error(code), { code, status: 503 });
}

function csvRows(text) {
  if (typeof text !== 'string' || text.length > 200000) fail('POINTS_CALENDAR_INVALID');
  const rows = [], row = [];
  let field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else field += ch;
    } else if (ch === '"' && !field && !closed) quoted = true;
    else if (ch === ',' || ch === '\r' || ch === '\n') {
      row.push(field); field = ''; closed = false;
      if (ch !== ',') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        rows.push(row.splice(0));
      }
    } else {
      if (ch === '"' || closed) fail('POINTS_CALENDAR_INVALID');
      field += ch;
    }
  }
  if (quoted) fail('POINTS_CALENDAR_INVALID');
  if (field || row.length || closed) { row.push(field); rows.push(row); }
  return rows;
}

function parseOfficialCalendar(text, year) {
  if (!Number.isInteger(year) || year < 2000 || year > 9998) fail('POINTS_CALENDAR_INVALID');
  const rows = csvRows(typeof text === 'string' ? text.replace(/^\uFEFF/, '') : text);
  if (!rows.length || rows[0].length !== HEADERS.length || rows[0].some((v, i) => v !== HEADERS[i]))
    fail('POINTS_CALENDAR_INVALID');
  const days = Object.create(null);
  for (const row of rows.slice(1)) {
    if (row.length !== 4 || !/^\d{8}$/.test(row[0]) || !['0', '2'].includes(row[2]))
      fail('POINTS_CALENDAR_INVALID');
    const date = `${row[0].slice(0, 4)}-${row[0].slice(4, 6)}-${row[0].slice(6, 8)}`;
    const time = Date.parse(date + 'T00:00:00.000Z');
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date ||
        Number(row[0].slice(0, 4)) !== year || row[1] !== WEEKDAYS[new Date(time).getUTCDay()] ||
        Object.hasOwn(days, date)) fail('POINTS_CALENDAR_INVALID');
    days[date] = row[2] === '0';
  }
  const start = Date.UTC(year, 0, 1), end = Date.UTC(year + 1, 0, 1);
  for (let time = start; time < end; time += DAY_MS)
    if (!Object.hasOwn(days, new Date(time).toISOString().slice(0, 10))) fail('POINTS_CALENDAR_INCOMPLETE');
  const calendar = Object.freeze({ year, days: Object.freeze(days) });
  parsedCalendars.add(calendar);
  return calendar;
}

function reviewDeadline(submittedAt, calendars) {
  if (typeof submittedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(submittedAt) ||
      !Number.isFinite(Date.parse(submittedAt)) || new Date(submittedAt).toISOString() !== submittedAt)
    fail('POINTS_CALENDAR_TIME_INVALID');
  if (!Array.isArray(calendars) || calendars.some(calendar => !parsedCalendars.has(calendar)))
    fail('POINTS_CALENDAR_INCOMPLETE');
  const local = new Date(Date.parse(submittedAt) + OFFSET_MS);
  let day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  let count = 0;
  while (count < 2) {
    day += DAY_MS;
    const date = new Date(day).toISOString().slice(0, 10);
    const year = Number(date.slice(0, 4));
    const matching = calendars.filter(calendar => calendar && calendar.year === year);
    if (matching.length !== 1 || !matching[0].days || typeof matching[0].days[date] !== 'boolean')
      fail('POINTS_CALENDAR_INCOMPLETE');
    if (matching[0].days[date]) count++;
  }
  return new Date(day + DAY_MS - OFFSET_MS - 1000).toISOString();
}

module.exports = { parseOfficialCalendar, reviewDeadline };
