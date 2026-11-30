'use strict';
// Integrity only: persistence, official-source verification and admin authorization belong to the caller.
const crypto = require('node:crypto');
const Calendar = require('./points-mall-review-calendar');
const SV = require('./sku-validation');

const hash = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function calendarDigest(calendar) {
  return hash(JSON.stringify([calendar.year, Object.entries(calendar.days).sort()]));
}
function validated(rawCsv, year) {
  if (typeof rawCsv !== 'string' || rawCsv.length > 200000 || Buffer.from(rawCsv, 'utf8').toString('utf8') !== rawCsv)
    fail('POINTS_CALENDAR_VERSION_INVALID');
  const calendar = Calendar.parseOfficialCalendar(rawCsv, year);
  return { calendar, candidate: { year, rawCsv, sourceDigest: hash(rawCsv), calendarDigest: calendarDigest(calendar) } };
}
function prepare(rawCsv, year) { return validated(rawCsv, year).candidate; }
function restore(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record))
    fail('POINTS_CALENDAR_VERSION_INVALID');
  SV.id(record.approvedBy, 'actor');
  if (typeof record.approvedAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(record.approvedAt) ||
      !Number.isFinite(Date.parse(record.approvedAt)) ||
      new Date(record.approvedAt).toISOString() !== record.approvedAt)
    fail('POINTS_CALENDAR_VERSION_INVALID');
  const { calendar, candidate } = validated(record.rawCsv, record.year);
  if (candidate.sourceDigest !== record.sourceDigest || candidate.calendarDigest !== record.calendarDigest)
    fail('POINTS_CALENDAR_VERSION_MISMATCH');
  return calendar;
}
module.exports = { prepare, restore, calendarDigest };
