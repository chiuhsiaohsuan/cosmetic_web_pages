'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const Tool = require('../tools/points-mall-calendar-init.cjs');
test('official 2026/2027 calendars match the reviewed MANIFEST and pass the checkout parser', () => {
  const r = Tool.verify();
  assert.deepEqual(r.verified.map(y => y.year), [2026, 2027]);
  for (const y of [2026, 2027]) {
    const d = Tool.describe(y);
    assert.equal(d.days, 365); assert.equal(d.workdays + d.offDays, 365);
    assert.match(d.sourceUrl, /^https:\/\/www\.dgpa\.gov\.tw\//);
  }
});
test('cross-year review deadline skips the 2027 New Year holiday and the weekend', () => {
  assert.deepEqual(Tool.crossYearCheck(), { submittedAt: '2026-12-31T01:00:00.000Z', reviewDeadline: '2027-01-05T15:59:59.000Z' });
});
