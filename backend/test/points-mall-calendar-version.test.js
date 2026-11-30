'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Version = require('../services/points-mall-calendar-version');
const Calendar = require('../services/points-mall-review-calendar');
const Payment = require('../services/points-mall-payment-policy');

function csv(year) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let at = Date.UTC(year, 0, 1); at < Date.UTC(year + 1, 0, 1); at += 86400000) {
    const date = new Date(at), day = date.getUTCDay();
    rows.push(`${date.toISOString().slice(0, 10).replaceAll('-', '')},${weekdays[day]},${day === 0 || day === 6 ? 2 : 0},`);
  }
  return rows.join('\n');
}
const approved = candidate => ({ ...candidate, approvedBy: '1', approvedAt: '2026-01-01T00:00:00.000Z' });

test('approved stored version can be restored and used for a stable payment snapshot', () => {
  const candidate = Version.prepare(csv(2026), 2026);
  const calendar = Version.restore(approved(candidate));
  assert.equal(Calendar.reviewDeadline('2026-11-13T06:00:00.000Z', [calendar]), '2026-11-17T15:59:59.000Z');
  const state = Payment.initial('post', '2026-11-13T04:00:00.000Z');
  const review = Payment.submit(state, { amount: '80.00', transferredAt: '2026-11-13T05:00:00.000Z', accountLast5: '00123' },
    '2026-11-13T06:00:00.000Z', [calendar]);
  assert.deepEqual(review.report.calendarDigests, [{ year: 2026, digest: candidate.calendarDigest }]);
});

test('raw bytes and parsed workday changes are each bound to the approved version', () => {
  const candidate = Version.prepare(csv(2026), 2026), record = approved(candidate);
  for (const tampered of [
    { ...record, rawCsv: record.rawCsv + '\n' },
    { ...record, rawCsv: record.rawCsv.replace('20260101,四,0,', '20260101,四,2,') },
    { ...record, sourceDigest: '0'.repeat(64) },
    { ...record, calendarDigest: '0'.repeat(64) },
    { ...record, year: 2027 },
    { ...record, approvedBy: undefined },
    { ...record, approvedAt: null },
  ]) assert.throws(() => Version.restore(tampered));
  assert.throws(() => Version.prepare(csv(2026).replace('20260101,四,0,', '20260101,四,0,\ud800'), 2026),
    { code: 'POINTS_CALENDAR_VERSION_INVALID' });
});

test('calendar migration remains a guarded unresolved review template', () => {
  const fs = require('node:fs'), path = require('node:path');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '034_points_mall_calendar.proposed.sql'), 'utf8');
  const executable = sql.split(/\r?\n/).filter(line => !line.trimStart().startsWith('--')).join('\n').trimStart();
  assert.match(executable, /^SIGNAL SQLSTATE '45000'/);
  assert.match(executable, /\{\{USER_ID_TYPE\}\}/);
  assert.doesNotMatch(executable, /\b(?:INSERT|ALTER|GRANT)\b/i);
});
