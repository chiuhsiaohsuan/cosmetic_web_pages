'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/point-campaigns');
const PR = require('../services/points-rewards');

const now = new Date('2026-12-31T04:00:00.000Z');
const body = (over = {}) => ({ name: ' 年終回饋 ', campaignTag: '年終', autoIssue: 'none', points: '300', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-01-31T15:59:59.000Z', ...over });
const row = (over = {}) => ({ id: '3', name: '年終回饋', campaign_tag: '年終', auto_issue: 'none', points: 300, starts_at: '2026-12-01T00:00:00.000000Z',
  ends_at: '2027-01-31T15:59:59.000000Z', is_enabled: 1, version: '2', ...over });
/** A pool whose connection answers by the first matching pattern; everything is logged. */
function pool(handlers) {
  const log = [];
  const query = async (sql, args) => {
    log.push({ sql, args });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(sql, args);
    throw Error('unexpected SQL: ' + sql.slice(0, 100));
  };
  const c = { query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} };
  return { log, query, getConnection: async () => c };
}

test('點數活動 input: name, way of giving, 1–100,000 points, period or 不限時間, optional tag', () => {
  const v = S.input(body());
  assert.equal(v.name, '年終回饋');
  assert.equal(v.points, 300);
  assert.equal(v.campaignTag, '年終');
  assert.equal(v.isEnabled, true);
  assert.equal(S.input(body({ noEnd: true, endsAt: undefined })).endsAt.toISOString(), S.OPEN_END);
  for (const bad of [{ name: '' }, { autoIssue: 'birthday' }, { points: 0 }, { points: 100001 }, { points: '1.5' }, { points: '' }, { endsAt: '2026-11-01T00:00:00.000Z' }, { startsAt: 'x' }])
    assert.throws(() => S.input(body(bad)), (e) => e.code === 'POINT_CAMPAIGN_INPUT_INVALID', JSON.stringify(bad));
});

test('建立與修改: one enabled 推薦好友 campaign of a kind per period; the way of giving is locked once used; version guarded', async () => {
  let other = null;
  const p = pool([
    [/SELECT name FROM point_campaigns WHERE auto_issue=\?/, () => [other ? [other] : []]],
    [/^INSERT INTO point_campaigns/, () => [{ insertId: 7 }]],
    [/FROM point_campaigns p WHERE p.id=\? AND p.deleted_at IS NULL FOR UPDATE/, () => [[row()]]],
    [/COUNT\(\*\) AS n FROM point_campaign_grants/, () => [[{ n: 2 }]]],
    [/COUNT\(\*\) AS n FROM surveys/, () => [[{ n: 0 }]]],
    [/^UPDATE point_campaigns SET name/, (_s, a) => [{ affectedRows: a[a.length - 1] === '2' ? 1 : 0 }]],
  ]);
  assert.deepEqual(await S.create(p, 1, body()), { id: '7' });
  assert.deepEqual(p.log.find((x) => /^INSERT INTO point_campaigns/.test(x.sql)).args.slice(0, 4), ['年終回饋', '年終', 'none', 300]);
  // 手動發放 / 問卷獎勵 may overlap; a second 推薦好友・推薦人 may not.
  other = { name: '推薦送 300' };
  await S.create(p, 1, body({ autoIssue: 'event' }));
  await assert.rejects(S.create(p, 1, body({ autoIssue: 'referral_reward' })), (e) => e.code === 'POINT_CAMPAIGN_AUTO_TAKEN' && /推薦好友・推薦人/.test(e.message));
  await S.create(p, 1, body({ autoIssue: 'referral_reward', isEnabled: false }));
  await assert.rejects(S.create(p, 1, body({ autoIssue: 'review_text' })), (e) => e.code === 'POINT_CAMPAIGN_AUTO_TAKEN' && /商品評論・心得/.test(e.message));
  other = null;
  assert.deepEqual(await S.update(p, '3', body({ version: '2', points: 500 })), { id: '3' });
  await assert.rejects(S.update(p, '3', body({ version: '1' })), (e) => e.code === 'POINT_CAMPAIGN_VERSION');
  await assert.rejects(S.update(p, '3', body({ version: '2', autoIssue: 'event' })), (e) => e.code === 'POINT_CAMPAIGN_KIND_LOCKED');
});

test('刪除: only a switched-off campaign not used by a 問卷; the grants stay', async () => {
  let current = row({ is_enabled: 0 }), survey = null;
  const p = pool([
    [/SELECT is_enabled,CAST\(version AS CHAR\) AS version FROM point_campaigns/, () => [current ? [{ is_enabled: current.is_enabled, version: current.version }] : []]],
    [/SELECT title FROM surveys WHERE reward_point_campaign_id/, () => [survey ? [survey] : []]],
    [/^UPDATE point_campaigns SET deleted_at/, () => [{ affectedRows: 1 }]],
  ]);
  survey = { title: '講座回饋' };
  await assert.rejects(S.remove(p, '3', '2'), (e) => e.code === 'POINT_CAMPAIGN_IN_USE' && /講座回饋/.test(e.message));
  survey = null;
  assert.deepEqual(await S.remove(p, '3', '2'), { deleted: true });
  await assert.rejects(S.remove(p, '3', '1'), (e) => e.code === 'POINT_CAMPAIGN_VERSION');
  current = row();
  await assert.rejects(S.remove(p, '3', '2'), (e) => e.code === 'POINT_CAMPAIGN_ENABLED');
  current = null;
  await assert.rejects(S.remove(p, '3', '2'), (e) => e.status === 404);
});

test('手動發放: by e-mail, once per member per campaign, named in the notice; only a running 手動發放 campaign', async () => {
  const real = PR.grant, grants = [], keys = new Set();
  PR.grant = async (_c, g) => { grants.push(g); return { status: 'posted' }; };
  let campaign = row();
  const p = pool([
    [/FROM point_campaigns p WHERE p.id=\? AND p.deleted_at IS NULL/, () => [[campaign]]],
    [/FROM users u WHERE u.email_canonical IN/, () => [[{ id: 6, email: 'a@example.test' }, { id: 8, email: 'b@example.test' }]]],
    [/^INSERT INTO point_campaign_grants/, (_s, a) => { if (keys.has(a[2])) throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' }); keys.add(a[2]); return [{ insertId: keys.size }]; }],
  ]);
  try {
    const r = await S.issue(p, 1, '3', { emails: 'A@example.test, b@example.test\nnobody@example.test' }, now);
    assert.deepEqual(r, { given: 2, already: 0, notFound: ['nobody@example.test'] });
    assert.deepEqual(grants[0], { userId: 6, points: 300, kind: 'manual', ref: 'manual:3:6', now, label: '年終回饋' });
    assert.deepEqual(p.log.find((x) => /^INSERT INTO point_campaign_grants/.test(x.sql)).args, ['3', 6, 'manual:3:6', 'manual', 300, 1, '2026-12-31 04:00:00.000']);
    assert.deepEqual(await S.issue(p, 1, '3', { emails: 'a@example.test b@example.test' }, now), { given: 0, already: 2, notFound: [] });
    assert.equal(grants.length, 2);
    await assert.rejects(S.issue(p, 1, '3', { emails: '' }, now), (e) => e.code === 'POINT_CAMPAIGN_INPUT_INVALID');
    campaign = row({ auto_issue: 'event' });
    await assert.rejects(S.issue(p, 1, '3', { emails: 'a@example.test' }, now), (e) => e.code === 'POINT_CAMPAIGN_NOT_MANUAL');
    campaign = row({ is_enabled: 0 });
    await assert.rejects(S.issue(p, 1, '3', { emails: 'a@example.test' }, now), (e) => e.code === 'POINT_CAMPAIGN_DISABLED');
    campaign = row({ ends_at: '2026-12-30T00:00:00.000000Z' });
    await assert.rejects(S.issue(p, 1, '3', { emails: 'a@example.test' }, now), (e) => e.code === 'POINT_CAMPAIGN_OUT_OF_PERIOD');
  } finally { PR.grant = real; }
});

test('列表與發放紀錄; before 094 the list says not ready and the lookups give nothing', async () => {
  const p = pool([
    [/FROM point_campaigns p\nLEFT JOIN/, () => [[{ ...row(), granted: 4, granted_points: 1200 }]]],
    [/FROM point_campaign_grants g JOIN users u/, () => [[{ source: 'manual', points: 300, created_at: '2026-12-31T04:00:00.000000Z', email: 'a@example.test', name: '小美' }]]],
    [/COUNT\(\*\) AS n,COALESCE\(SUM\(points\),0\) AS points FROM point_campaign_grants/, () => [[{ n: 4, points: 1200 }]]],
    [/FROM point_campaigns p WHERE p.auto_issue='event'/, () => [[row({ auto_issue: 'event' })]]],
  ]);
  const list = await S.adminList(p);
  assert.equal(list.ready, true);
  assert.deepEqual(list.items[0], { id: '3', name: '年終回饋', campaignTag: '年終', autoIssue: 'none', points: 300, startsAt: '2026-12-01T00:00:00.000Z',
    endsAt: '2027-01-31T15:59:59.000Z', noEnd: false, isEnabled: true, version: '2', granted: 4, grantedPoints: 1200 });
  const g = await S.grants(p, '3', '1');
  assert.deepEqual(g, { page: 1, more: false, granted: 4, grantedPoints: 1200, items: [{ source: 'manual', points: 300, createdAt: '2026-12-31T04:00:00.000Z', email: 'a@example.test', name: '小美' }] });
  assert.deepEqual(await S.eventOptions(p, now), [{ id: '3', name: '年終回饋', points: 300, endsAt: '2027-01-31T15:59:59.000Z' }]);
  for (const code of ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR']) {
    const old = pool([[/./, () => { throw Object.assign(Error('old'), { code }); }]]);
    assert.deepEqual(await S.adminList(old), { ready: false, items: [] });
    assert.equal(await S.autoCampaign(old, 'referral_reward', now), null);
    assert.equal(await S.eventCampaign(old, '3', now), null);
    assert.equal(await S.eventOptions(old, now), null);
    await assert.rejects(S.create(old, 1, body()), (e) => e.code === 'POINT_CAMPAIGNS_NOT_READY' && e.status === 503);
  }
  // Before 095 the 商品評論 kinds are not in the column's list.
  const before095 = pool([[/SELECT name FROM point_campaigns/, () => [[]]], [/./, () => { throw Object.assign(Error('truncated'), { code: 'WARN_DATA_TRUNCATED' }); }]]);
  await assert.rejects(S.create(before095, 1, body({ autoIssue: 'review_rating' })), (e) => e.status === 503 && /095/.test(e.message));
  const down = pool([[/./, () => { throw Object.assign(Error('down'), { code: 'ECONNRESET' }); }]]);
  await assert.rejects(S.adminList(down), (e) => e.code === 'ECONNRESET');
});

test('問卷獎勵 for a 問卷: only an enabled event campaign, and with a time only while it runs', async () => {
  let r = row({ auto_issue: 'event' });
  const p = pool([[/FROM point_campaigns p WHERE p.id=\? AND p.auto_issue='event'/, () => [r ? [r] : []]]]);
  assert.equal((await S.eventCampaign(p, '3', now)).id, '3');
  assert.equal(await S.eventCampaign(p, 'x', now), null);
  r = row({ auto_issue: 'event', starts_at: '2027-01-01T00:00:00.000000Z' });
  assert.equal(await S.eventCampaign(p, '3', now), null);
  assert.equal((await S.eventCampaign(p, '3')).id, '3');
  r = null;
  assert.equal(await S.eventCampaign(p, '3', now), null);
});
