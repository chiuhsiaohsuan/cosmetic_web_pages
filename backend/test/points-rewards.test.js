'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const PR = require('../services/points-rewards');
const N = require('../services/commerce-notifications');

function fake() {
  const ledger = new Map(), log = [];
  const c = { async query(sql, p) {
    log.push({ sql, p });
    if (/^INSERT INTO points_accounts/.test(sql)) return [{}];
    if (/FROM points_accounts WHERE user_id=\? FOR UPDATE/.test(sql)) return [[{ user_id: p[0] }]];
    if (/FROM points_transactions WHERE idem_key=\?/.test(sql)) { const r = ledger.get(p[0]); return [r ? [r] : []]; }
    if (/^INSERT INTO points_lots/.test(sql)) return [{ insertId: 70 }];
    if (/FROM points_lots WHERE source_type='admin_grant' AND source_ref=\?/.test(sql)) return [[{ lotId: '70' }]];
    if (/^INSERT INTO points_transactions/.test(sql)) { ledger.set(p[6], { id: '900', requestHash: p[7] }); return [{}]; }
    if (/^UPDATE points_accounts SET available_points/.test(sql)) return [{}];
    throw Error('unexpected ' + sql);
  } };
  return { c, log };
}

test('獎勵點數: one lot usable at once for 12 months, one adjust row, the balance and a notice; never twice for the same event', async () => {
  const { c, log } = fake();
  const notices = [], real = N.enqueue;
  N.enqueue = async (_c, n) => { notices.push(n); };
  const now = new Date('2026-12-31T04:00:00.000Z');
  try {
    const r = await PR.grant(c, { userId: 6, points: 200, kind: 'survey', ref: 'survey:77', now });
    assert.equal(r.status, 'posted');
    const lot = log.find((x) => /^INSERT INTO points_lots/.test(x.sql)).p;
    assert.deepEqual(lot, [6, 'reward:survey:77', 200, '2026-12-31 04:00:00.000', '2026-12-31 04:00:00.000', '2027-12-31 16:00:00.000', '2026-12-31 04:00:00.000']);
    const txn = log.find((x) => /^INSERT INTO points_transactions/.test(x.sql)).p;
    assert.deepEqual([txn[0], txn[1], txn[2], txn[3], txn[4], txn[8]], [6, 'adjust', 0, 200, '70', 'reward:survey']);
    assert.deepEqual(log.find((x) => /^UPDATE points_accounts SET available_points/.test(x.sql)).p, [200, 6]);
    assert.deepEqual(notices, [{ userId: 6, kind: 'points_reward', eventKey: 'reward:survey:77', details: { points: 200, reason: '問卷獎勵' } }]);
    assert.equal((await PR.grant(c, { userId: 6, points: 200, kind: 'survey', ref: 'survey:77', now })).status, 'replayed');
    assert.equal(log.filter((x) => /^INSERT INTO points_lots/.test(x.sql)).length, 1);
    await assert.rejects(PR.grant(c, { userId: 6, points: 300, kind: 'survey', ref: 'survey:77', now }), { code: 'POINTS_IDEMPOTENCY_CONFLICT' });
    for (const bad of [{ points: 0 }, { points: 100001 }, { points: 1.5 }, { kind: 'other' }, { ref: 'bad ref' }, { userId: 0 }])
      await assert.rejects(PR.grant(c, { userId: 6, points: 10, kind: 'survey', ref: 'survey:1', now, ...bad }), { code: 'POINTS_REWARD_INVALID' });
  } finally { N.enqueue = real; }
  assert.equal(N.notificationText('points_reward', { points: 1200, reason: '推薦好友獎勵' }), '您獲得推薦好友獎勵 1,200 點，已可使用，可至會員中心「我的點數」查看。');
  assert.equal(N.notificationText('points_reward', { points: 200, reason: '「年終回饋」' }), '您獲得「年終回饋」200 點，已可使用，可至會員中心「我的點數」查看。');
});
