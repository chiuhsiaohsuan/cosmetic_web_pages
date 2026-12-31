'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../services/member-analysis');

function fake(handlers) {
  const log = [];
  return { log, query: async (sql, args) => {
    log.push(sql);
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 90));
  } };
}
const now = new Date('2026-12-28T04:00:00.000Z');
const gone = (code = 'ER_BAD_FIELD_ERROR') => () => { throw Object.assign(Error('no'), { code }); };

test('the last 12 Taipei months, oldest first', () => {
  const m = A.months(now);
  assert.equal(m.length, 12);
  assert.deepEqual([m[0], m[11]], ['2026-01', '2026-12']);
  assert.equal(A.months(new Date('2026-12-31T17:00:00Z'))[11], '2027-01'); // already January in Taipei
});

test('會員分析: totals, registrations, 等級, 得知管道, 職業, age, 生日月份, 縣市, LINE, 最近消費 and 得知管道 → 消費', async () => {
  const pool = fake([
    [/SUM\(u.status='active'\) AS active/, () => [[{ members: 10, active: 9 }]]],
    [/DATE_FORMAT\(u.registered_at/, () => [[{ month: '2026-12', n: 3 }, { month: '2026-11', n: 1 }]]],
    [/u.tier AS k/, () => [[{ k: 'white', n: 7 }, { k: 'blue', n: 2 }, { k: 'red', n: 1 }]]],
    [/SELECT u.signup_source AS k,COUNT\(\*\) AS n/, () => [[{ k: 'friend', n: 2 }, { k: 'social', n: 1 }, { k: null, n: 7 }]]],
    [/TRIM\(u.occupation\) AS k/, () => [[{ k: '護理師', n: 2 }, { k: '設計師', n: 1 }]]],
    [/SELECT COUNT\(\*\) AS n FROM users u WHERE .* AND u.occupation IS NOT NULL/, () => [[{ n: 3 }]]],
    [/TIMESTAMPDIFF\(YEAR/, () => [[{ age: 19, n: 1 }, { age: 25, n: 2 }, { age: 29, n: 1 }, { age: 61, n: 1 }]]],
    [/MONTH\(u.birthday\)/, () => [[{ m: 1, n: 2 }, { m: 12, n: 3 }]]],
    [/JOIN member_addresses a/, () => [[{ k: '臺北市', n: 3 }, { k: '新北市', n: 2 }]]],
    [/FROM line_bindings b/, () => [[{ bound: 4, reachable: 3 }]]],
    [/DATEDIFF\(UTC_TIMESTAMP\(\),MAX\(o.paid_at\)\)/, () => [[{ id: 1, days: 3 }, { id: 2, days: 45 }, { id: 3, days: 400 }]]],
    [/COUNT\(s.id\) AS buyers/, () => [[{ k: 'friend', members: 2, buyers: 2, orders: 3, revenue: '4500.00' }, { k: null, members: 7, buyers: 1, orders: 1, revenue: '800.00' }]]],
    [/FROM stored_value_accounts a JOIN users u/, () => [[{ principal: 8400, bonus: 1500, idle: 12 }, { principal: 5000, bonus: 0, idle: 200 }, { principal: 1000, bonus: 100, idle: null }]]],
  ]);
  const r = await A.report(pool, { now });
  assert.deepEqual(r.storedValue, { holders: 3, principal: 14400, bonus: 1600, average: 5333,
    idle: [{ label: '30 天內', count: 1 }, { label: '31–90 天', count: 0 }, { label: '91–180 天', count: 0 }, { label: '超過 180 天', count: 1 }, { label: '儲值後尚未使用', count: 1 }] });
  assert.deepEqual(r.totals, { members: 10, active: 9, buyers: 3, buyerRate: 30, newThisMonth: 3, lineBound: 4, lineReachable: 3 });
  assert.deepEqual(r.registrations.months.slice(-2), [{ month: '2026-11', count: 1 }, { month: '2026-12', count: 3 }]);
  assert.equal(r.registrations.before, 6);
  assert.deepEqual(r.tiers.map((t) => [t.label, t.count, t.share]), [['白鑽', 7, 70], ['藍鑽', 2, 20], ['紅鑽', 1, 10]]);
  assert.deepEqual(r.sources.map((s) => s.count), [2, 1, 0, 0, 7]);
  assert.deepEqual(r.occupations, { top: [{ label: '護理師', count: 2 }, { label: '設計師', count: 1 }], answered: 3, unanswered: 7 });
  assert.deepEqual(r.ages.map((a) => a.count), [1, 3, 0, 0, 0, 1, 5]);
  assert.deepEqual([r.birthMonths[0].count, r.birthMonths[11].count], [2, 3]);
  assert.deepEqual(r.counties, { top: [{ label: '臺北市', count: 3 }, { label: '新北市', count: 2 }], unknown: 5 });
  assert.deepEqual(r.recency.map((x) => x.count), [1, 1, 0, 0, 1, 7]);
  assert.deepEqual(r.bySource.map((s) => [s.label, s.members, s.buyers, s.revenue, s.perMember]), [['親友介紹', 2, 2, 4500, 2250], ['未填寫', 7, 1, 800, 114]]);
});

test('before 084 / 086 / 088 / 091 those parts are null and the rest still shows', async () => {
  const pool = fake([
    [/SUM\(u.status='active'\) AS active/, () => [[{ members: 2, active: 2 }]]],
    [/registered_at|u.tier AS k|signup_source|occupation/, gone()],
    [/TIMESTAMPDIFF\(YEAR/, () => [[]]],
    [/MONTH\(u.birthday\)/, () => [[]]],
    [/JOIN member_addresses a/, () => [[]]],
    [/FROM line_bindings b/, gone('ER_NO_SUCH_TABLE')],
    [/stored_value_/, gone('ER_NO_SUCH_TABLE')],
    [/DATEDIFF/, () => [[]]],
  ]);
  const r = await A.report(pool, { now });
  assert.equal(r.storedValue, null);
  assert.equal(r.registrations, null);
  assert.equal(r.tiers, null);
  assert.equal(r.sources, null);
  assert.equal(r.occupations, null);
  assert.deepEqual(r.bySource, []);
  assert.equal(r.totals.lineBound, 0);
  assert.equal(r.recency.at(-1).count, 2);
  assert.equal(r.ages.at(-1).count, 2);
});
