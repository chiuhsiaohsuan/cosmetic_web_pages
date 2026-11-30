'use strict';
// Unmounted transaction units. The caller must verify schema, wrap each unit in a transaction
// and idempotency guard, provide a server clock, and preserve unknown COMMIT outcomes.
const Version = require('./points-mall-calendar-version');
const SV = require('./sku-validation');
const V = require('./member-validation');
const P = require('./commerce-policy');
const R = require('./points-repository');

function fail(code, status = 409) { throw Object.assign(Error(code), { code, status }); }
function checkedActor(actor) {
  SV.fields(actor, ['id', 'authVersion']);
  return { id: SV.id(actor.id, 'actor'), authVersion: SV.integer(actor.authVersion) };
}
async function lockAdmin(c, actor) {
  const [[user]] = await c.query('SELECT role,status,is_deleted,auth_version FROM users WHERE id=? FOR UPDATE', [actor.id]);
  if (!user || user.role !== 'admin' || user.status !== 'active' || ![0, '0'].includes(user.is_deleted) ||
      !/^(0|[1-9]\d*)$/.test(String(user.auth_version)) ||
      !Number.isSafeInteger(Number(user.auth_version)) || Number(user.auth_version) !== actor.authVersion)
    fail('POINTS_CALENDAR_FORBIDDEN', 403);
}
function sourceUrl(value) {
  const text = V.text(value, 1, 2048, '來源網址');
  let url;
  try { url = new URL(text); } catch { fail('POINTS_CALENDAR_SOURCE_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.href.length > 2048)
    fail('POINTS_CALENDAR_SOURCE_INVALID');
  return url.href;
}
function digest(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('POINTS_CALENDAR_VERSION_INVALID');
  return value;
}
async function lockYear(c, year, create = false) {
  if (create) await c.query(
    'INSERT INTO points_mall_calendar_years(calendar_year) VALUES(?) ON DUPLICATE KEY UPDATE calendar_year=calendar_year', [year]);
  const [[row]] = await c.query('SELECT calendar_year FROM points_mall_calendar_years WHERE calendar_year=? FOR UPDATE', [year]);
  if (!row || Number(row.calendar_year) !== year) fail('POINTS_CALENDAR_YEAR_NOT_FOUND');
}
const versionColumns = `CAST(v.id AS CHAR) AS id,v.calendar_year AS year,v.raw_csv AS rawCsv,
v.source_url AS sourceUrl,v.source_sha256 AS sourceDigest,v.calendar_sha256 AS calendarDigest,
DATE_FORMAT(v.imported_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS importedAt`;
async function findYear(c, versionId) {
  const [[row]] = await c.query('SELECT calendar_year AS year FROM points_mall_calendar_versions WHERE id=?', [versionId]);
  if (!row || !Number.isInteger(Number(row.year)) || Number(row.year) < 2000 || Number(row.year) > 9998)
    fail('POINTS_CALENDAR_VERSION_NOT_FOUND');
  return Number(row.year);
}
async function loadVersion(c, versionId, year) {
  const [[row]] = await c.query(`SELECT ${versionColumns} FROM points_mall_calendar_versions v WHERE v.id=? AND v.calendar_year=? FOR UPDATE`,
    [versionId, year]);
  if (!row || row.id !== versionId || Number(row.year) !== year) fail('POINTS_CALENDAR_VERSION_NOT_FOUND');
  const candidate = Version.prepare(row.rawCsv, year);
  if (candidate.sourceDigest !== row.sourceDigest || candidate.calendarDigest !== row.calendarDigest)
    fail('POINTS_CALENDAR_VERSION_MISMATCH');
  sourceUrl(row.sourceUrl);
  return row;
}
function nowSql(now) { return P.sqlDate(now); }
function notBefore(now, prior) {
  if (P.utc(now).getTime() < P.utc(P.fromSql(prior)).getTime()) fail('POINTS_CALENDAR_TIME_INVALID');
}
async function importVersion(c, actor, input, now) {
  actor = checkedActor(actor);
  SV.fields(input, ['year', 'rawCsv', 'sourceUrl']);
  const candidate = Version.prepare(input.rawCsv, input.year), url = sourceUrl(input.sourceUrl), at = nowSql(now);
  await lockAdmin(c, actor);
  await lockYear(c, candidate.year, true);
  const [result] = await c.query(`INSERT INTO points_mall_calendar_versions
(calendar_year,raw_csv,source_url,source_sha256,calendar_sha256,imported_by,imported_at) VALUES(?,?,?,?,?,?,?)`,
    [candidate.year, candidate.rawCsv, url, candidate.sourceDigest, candidate.calendarDigest, actor.id, at]);
  if (result.affectedRows !== 1) fail('POINTS_CALENDAR_WRITE_UNCONFIRMED', 503);
  const [[inserted]] = await c.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
  return { versionId: SV.id(inserted?.id), year: candidate.year,
    sourceDigest: candidate.sourceDigest, calendarDigest: candidate.calendarDigest };
}
async function approve(c, actor, input, now) {
  actor = checkedActor(actor);
  SV.fields(input, ['versionId', 'sourceDigest', 'calendarDigest', 'sourceConfirmed']);
  const versionId = SV.id(input.versionId), sourceDigest = digest(input.sourceDigest), calendarDigest = digest(input.calendarDigest);
  if (input.sourceConfirmed !== true) fail('POINTS_CALENDAR_SOURCE_CONFIRMATION_REQUIRED');
  const at = nowSql(now);
  await lockAdmin(c, actor);
  const year = await findYear(c, versionId);
  await lockYear(c, year);
  const row = await loadVersion(c, versionId, year);
  notBefore(now, row.importedAt);
  if (row.sourceDigest !== sourceDigest || row.calendarDigest !== calendarDigest)
    fail('POINTS_CALENDAR_CONFIRMATION_CHANGED');
  const [[prior]] = await c.query('SELECT version_id FROM points_mall_calendar_approvals WHERE version_id=? FOR UPDATE', [versionId]);
  if (prior) fail('POINTS_CALENDAR_ALREADY_APPROVED');
  const [result] = await c.query('INSERT INTO points_mall_calendar_approvals(version_id,calendar_year,approved_by,approved_at) VALUES(?,?,?,?)',
    [versionId, year, actor.id, at]);
  if (result.affectedRows !== 1) fail('POINTS_CALENDAR_WRITE_UNCONFIRMED', 503);
  return { versionId, year, approvedBy: actor.id, approvedAt: P.utc(now).toISOString() };
}
async function select(c, actor, input, now, requestKey) {
  actor = checkedActor(actor);
  SV.fields(input, ['versionId', 'expectedRevision']);
  const versionId = SV.id(input.versionId), key = SV.requestKey(requestKey);
  const expected = input.expectedRevision === '0' ? '0' : SV.version(input.expectedRevision);
  const at = nowSql(now);
  await lockAdmin(c, actor);
  const year = await findYear(c, versionId);
  await lockYear(c, year);
  const row = await loadVersion(c, versionId, year);
  const [[approval]] = await c.query(`SELECT CAST(approved_by AS CHAR) AS approvedBy,
DATE_FORMAT(approved_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS approvedAt
FROM points_mall_calendar_approvals WHERE version_id=? AND calendar_year=? FOR UPDATE`, [versionId, year]);
  if (!approval) fail('POINTS_CALENDAR_NOT_APPROVED');
  const approvedAt = P.fromSql(approval.approvedAt);
  Version.restore({ ...row, year, approvedBy: approval.approvedBy, approvedAt });
  notBefore(approvedAt, row.importedAt);
  notBefore(now, approvedAt);
  const [[current]] = await c.query(`SELECT CAST(version_id AS CHAR) AS versionId,CAST(revision AS CHAR) AS revision,
DATE_FORMAT(updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt
FROM points_mall_calendar_selections WHERE calendar_year=? FOR UPDATE`, [year]);
  if ((current?.revision ?? '0') !== expected) fail('POINTS_CALENDAR_SELECTION_CHANGED');
  if (current?.versionId === versionId) fail('POINTS_CALENDAR_ALREADY_SELECTED');
  if (current) notBefore(now, current.updatedAt);
  const revision = SV.increment(expected);
  let result;
  if (current) {
    [result] = await c.query('UPDATE points_mall_calendar_selections SET version_id=?,revision=?,updated_by=?,updated_at=? WHERE calendar_year=? AND revision=?',
      [versionId, revision, actor.id, at, year, expected]);
  } else {
    [result] = await c.query('INSERT INTO points_mall_calendar_selections(calendar_year,version_id,revision,updated_by,updated_at) VALUES(?,?,?,?,?)',
      [year, versionId, revision, actor.id, at]);
  }
  if (result.affectedRows !== 1) fail('POINTS_CALENDAR_SELECTION_CHANGED');
  const eventKey = R.sha256(JSON.stringify(['points-mall-calendar-select', actor.id, key]));
  const [event] = await c.query('INSERT INTO points_mall_calendar_selection_events(calendar_year,revision,version_id,actor_id,request_key,changed_at) VALUES(?,?,?,?,?,?)',
    [year, revision, versionId, actor.id, eventKey, at]);
  if (event.affectedRows !== 1) fail('POINTS_CALENDAR_WRITE_UNCONFIRMED', 503);
  return { year, versionId, revision };
}
module.exports = { importVersion, approve, select };
