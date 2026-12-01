'use strict';
// Unmounted transaction units. The caller must verify schema, authorize, lock the order,
// persist the report and version references atomically, and handle idempotency/unknown outcomes.
const Version = require('./points-mall-calendar-version');
const Calendar = require('./points-mall-review-calendar');
const Payment = require('./points-mall-payment-policy');
const P = require('./commerce-policy');
const SV = require('./sku-validation');

const DAY_MS = 86400000, OFFSET_MS = 8 * 3600000;
function fail(code) { throw Object.assign(Error(code), { code, status: 409 }); }
function stamp(value) { return P.utc(value).toISOString(); }
function nextDay(value) {
  const local = new Date(Date.parse(stamp(value)) + OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + DAY_MS);
}
function yearOf(day) {
  const year = day.getUTCFullYear();
  if (year < 2000 || year > 9998) fail('POINTS_CALENDAR_YEAR_UNAVAILABLE');
  return year;
}
async function selected(c, year) {
  const [[anchor]] = await c.query('SELECT calendar_year FROM points_mall_calendar_years WHERE calendar_year=? FOR SHARE', [year]);
  if (!anchor || Number(anchor.calendar_year) !== year) fail('POINTS_CALENDAR_SELECTION_MISSING');
  const [[selection]] = await c.query(`SELECT CAST(s.version_id AS CHAR) AS versionId,CAST(s.revision AS CHAR) AS revision,
DATE_FORMAT(s.updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt,
DATE_FORMAT(e.changed_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS eventAt
FROM points_mall_calendar_selections s JOIN points_mall_calendar_selection_events e
ON e.calendar_year=s.calendar_year AND e.revision=s.revision AND e.version_id=s.version_id
WHERE s.calendar_year=? FOR SHARE`, [year]);
  if (!selection) fail('POINTS_CALENDAR_SELECTION_MISSING');
  const updatedAt = P.fromSql(selection.updatedAt), eventAt = P.fromSql(selection.eventAt);
  if (!updatedAt || eventAt !== updatedAt) fail('POINTS_CALENDAR_SELECTION_TIME_INVALID');
  return { versionId: SV.id(selection.versionId), revision: SV.version(selection.revision), updatedAt };
}
async function approved(c, year, versionId, submittedAt) {
  const [[row]] = await c.query(`SELECT CAST(v.id AS CHAR) AS versionId,v.calendar_year AS year,v.raw_csv AS rawCsv,
v.source_sha256 AS sourceDigest,v.calendar_sha256 AS calendarDigest,
DATE_FORMAT(v.imported_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS importedAt,
CAST(a.approved_by AS CHAR) AS approvedBy,DATE_FORMAT(a.approved_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS approvedAt
FROM points_mall_calendar_versions v JOIN points_mall_calendar_approvals a
ON a.version_id=v.id AND a.calendar_year=v.calendar_year
WHERE v.calendar_year=? AND v.id=? FOR SHARE`, [year, versionId]);
  if (!row || row.versionId !== versionId || Number(row.year) !== year) fail('POINTS_CALENDAR_VERSION_NOT_APPROVED');
  const importedAt = P.fromSql(row.importedAt), approvedAt = P.fromSql(row.approvedAt);
  if (!importedAt || !approvedAt || approvedAt < importedAt || approvedAt > submittedAt)
    fail('POINTS_CALENDAR_APPROVAL_TIME_INVALID');
  return { calendar: Version.restore({ ...row, year, approvedAt }), approvedAt };
}
async function submit(c, state, body, clock) {
  Payment.validate(state);
  if (state.status !== 'awaiting_payment') fail('POINTS_MALL_PAYMENT_STATE_INVALID');
  if (typeof clock !== 'function') fail('POINTS_CALENDAR_CLOCK_INVALID');
  const before = stamp(clock()), firstDay = nextDay(before), startYear = yearOf(firstDay);
  const calendars = [], references = [], selections = [], approvalTimes = [];
  for (let year = startYear; year <= 9998; year++) {
    const selection = await selected(c, year);
    // The final submission clock is read after all calendar locks have been acquired.
    const version = await approved(c, year, selection.versionId, '9999-12-31T23:59:59.999Z');
    calendars.push(version.calendar);
    approvalTimes.push(version.approvedAt);
    if (selection.updatedAt < version.approvedAt) fail('POINTS_CALENDAR_SELECTION_TIME_INVALID');
    references.push({ year, versionId: selection.versionId, revision: selection.revision });
    selections.push(selection);
    try { Calendar.reviewDeadline(before, calendars); break; }
    catch (error) {
      if (error.code !== 'POINTS_CALENDAR_INCOMPLETE') throw error;
      if (year === 9998) fail('POINTS_CALENDAR_YEAR_UNAVAILABLE');
    }
  }
  const submittedAt = stamp(clock());
  if (submittedAt < before || nextDay(submittedAt).getTime() !== firstDay.getTime())
    fail('POINTS_CALENDAR_RETRY_REQUIRED');
  for (const selection of selections)
    if (!selection.updatedAt || selection.updatedAt > submittedAt) fail('POINTS_CALENDAR_SELECTION_TIME_INVALID');
  if (approvalTimes.some(at => at > submittedAt)) fail('POINTS_CALENDAR_APPROVAL_TIME_INVALID');
  return { state: Payment.submit(state, body, submittedAt, calendars), calendarVersions: references };
}
async function verify(c, state, references) {
  Payment.validate(state);
  if (!['awaiting_review', 'paid'].includes(state.status) || !Array.isArray(references) || !references.length ||
      references.length !== state.report.calendarDigests.length)
    fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
  const startYear = yearOf(nextDay(state.report.submittedAt)), calendars = [];
  for (let i = 0; i < references.length; i++) {
    const ref = references[i];
    SV.fields(ref, ['year', 'versionId', 'revision']);
    if (ref.year !== startYear + i || ref.year > 9998) fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
    const versionId = SV.id(ref.versionId), revision = SV.version(ref.revision);
    const { calendar, approvedAt } = await approved(c, ref.year, versionId, state.report.submittedAt);
    const [[event]] = await c.query(`SELECT CAST(version_id AS CHAR) AS versionId,
DATE_FORMAT(changed_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS changedAt
FROM points_mall_calendar_selection_events WHERE calendar_year=? AND revision=? FOR SHARE`, [ref.year, revision]);
    const changedAt = event && P.fromSql(event.changedAt);
    if (!event || event.versionId !== versionId || !changedAt || changedAt < approvedAt || changedAt > state.report.submittedAt)
      fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
    const recorded = state.report.calendarDigests[i];
    if (recorded.year !== ref.year || recorded.digest !== Version.calendarDigest(calendar))
      fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
    calendars.push(calendar);
  }
  if (Calendar.reviewDeadline(state.report.submittedAt, calendars) !== state.report.reviewDueAt)
    fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
  if (calendars.length > 1) {
    try { Calendar.reviewDeadline(state.report.submittedAt, calendars.slice(0, -1)); }
    catch (error) {
      if (error.code === 'POINTS_CALENDAR_INCOMPLETE') return true;
      throw error;
    }
    fail('POINTS_CALENDAR_SNAPSHOT_INVALID');
  }
  return true;
}
module.exports = { submit, verify };
