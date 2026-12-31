'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../services/referrals');

const coupon = { id: '3', name: '好友禮', valid_days: 30, discount_type: 'amount', amount_off: 100, percent_off_bps: null, max_discount: null, min_amount: 500 };

test('a code is made once and only from the safe alphabet', async () => {
  const codes = new Map();
  const c = { query: async (sql, a) => {
    if (sql.startsWith('SELECT code')) return [[codes.has(a[0]) ? { code: codes.get(a[0]) } : undefined].filter(Boolean)];
    if (sql.startsWith('INSERT INTO member_referral_codes')) { codes.set(a[0], a[1]); return [{}]; }
    throw Error(sql);
  } };
  const code = await R.codeFor(c, 7);
  assert.match(code, R.CODE);
  assert.equal(await R.codeFor(c, 7), code);
  assert.equal(R.normalise(' abcd2345 '), 'ABCD2345');
  assert.equal(R.normalise('ABCD0123'), null); // 0 and 1 are never used
});

test('registering with a code links the member once and gives the welcome coupon; own or unknown codes are ignored', async () => {
  const sql = [];
  const pool = { query: async (q, a) => {
    sql.push([q, a]);
    if (q.startsWith('SELECT user_id FROM member_referral_codes')) return [[a[0] === 'ABCD2345' ? { user_id: 5 } : undefined].filter(Boolean)];
    if (q.startsWith('INSERT INTO member_referrals')) { if (sql.filter(([x]) => x.startsWith('INSERT INTO member_referrals')).length > 1) throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' }); return [{}]; }
    if (/FROM coupons c WHERE c.kind='member' AND c.auto_issue=\?/.test(q)) return [[a[0] === 'referral_welcome' ? coupon : undefined].filter(Boolean)];
    if (q.startsWith('INSERT INTO member_coupons')) return [{ insertId: 11 }];
    if (q.startsWith('INSERT INTO commerce_notifications') || /commerce_notifications/.test(q)) return [{ insertId: 1, affectedRows: 1 }];
    return [[]];
  } };
  assert.equal(await R.attach(pool, 9, 'abcd2345'), true);
  const given = sql.find(([q]) => q.startsWith('INSERT INTO member_coupons'));
  assert.equal(given[1][1], 9);
  assert.equal(given[1][2], 'referral_welcome:9');
  assert.equal(await R.attach(pool, 9, 'ABCD2345'), false); // already linked
  assert.equal(await R.attach(pool, 5, 'ABCD2345'), false); // own code
  assert.equal(await R.attach(pool, 9, 'ZZZZ2345'), false); // unknown
  assert.equal(await R.attach(pool, 9, 'bad'), false);
  // Before 075: ignored, registration goes on.
  assert.equal(await R.attach({ query: async () => { throw Object.assign(Error('no'), { code: 'ER_NO_SUCH_TABLE' }); } }, 9, 'ABCD2345'), false);
});

test('the referrer gets one coupon per friend once the friend completes an order, only while a reward coupon runs', async () => {
  let running = false, rewarded = false;
  const given = [];
  const c = { query: async (q, a) => {
    if (/FROM coupons c WHERE c.kind='member' AND c.auto_issue=\?/.test(q)) return [[running && a[0] === 'referral_reward' ? coupon : undefined].filter(Boolean)];
    // Before 094 the site account has no grant on point_campaigns: MySQL says 「SELECT command denied」.
    if (/FROM point_campaigns p WHERE p.auto_issue=/.test(q)) throw Object.assign(Error('denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
    if (q.startsWith('SELECT r.referee_id')) return [rewarded ? [] : [{ referee_id: 9, referrer_id: 5, order_id: 40 }]];
    if (q.startsWith('UPDATE member_referrals')) { const ok = !rewarded; rewarded = true; return [{ affectedRows: ok ? 1 : 0 }]; }
    if (q.startsWith('INSERT INTO member_coupons')) { given.push(a); return [{ insertId: 12 }]; }
    return [{ insertId: 1, affectedRows: 1 }];
  } };
  assert.equal(await R.rewardDue(c), 0);
  running = true;
  assert.equal(await R.rewardDue(c), 1);
  assert.equal(given[0][1], 5);
  assert.equal(given[0][2], 'referral_reward:9');
  assert.equal(await R.rewardDue(c), 0);
});

test('點數活動 (094): once the friend completes an order, the running 推薦好友 campaigns give the referrer and the friend points (with or without a coupon)', async () => {
  const PR = require('../services/points-rewards');
  const real = PR.grant, grants = [], rows = [];
  PR.grant = async (_c, g) => { grants.push(g); return { status: 'posted' }; };
  const campaign = (id, kind, points) => ({ id, name: kind, campaign_tag: null, auto_issue: kind, points, starts_at: '2026-12-01T00:00:00.000000Z', ends_at: '9999-12-31T23:59:59.000000Z', is_enabled: 1, version: '1' });
  let rewarded = false;
  const c = { query: async (q, a) => {
    if (/FROM coupons c WHERE c.kind='member' AND c.auto_issue=\?/.test(q)) return [[]];
    if (/FROM point_campaigns p WHERE p.auto_issue=\?/.test(q)) return [[a[0] === 'referral_reward' ? campaign('3', 'referral_reward', 300) : campaign('4', 'referral_welcome', 100)]];
    if (q.startsWith('SELECT r.referee_id')) return [rewarded ? [] : [{ referee_id: 9, referrer_id: 5, order_id: 40 }]];
    if (q.startsWith('UPDATE member_referrals')) { const ok = !rewarded; rewarded = true; return [{ affectedRows: ok ? 1 : 0 }]; }
    if (/SELECT id FROM users WHERE id=\?/.test(q)) return [[{ id: 9 }]];
    if (q.startsWith('INSERT INTO point_campaign_grants')) { rows.push(a); return [{ insertId: rows.length }]; }
    throw Error('unexpected ' + q);
  } };
  const now = new Date('2026-12-31T04:00:00Z');
  try {
    assert.equal(await R.rewardDue(c, { now }), 1);
    assert.deepEqual(grants, [
      { userId: 5, points: 300, kind: 'referral', ref: 'referral:9', now, label: undefined },
      { userId: 9, points: 100, kind: 'referral_welcome', ref: 'referral_welcome:9', now, label: undefined },
    ]);
    assert.deepEqual(rows.map((x) => x.slice(0, 5)), [['3', 5, 'referral:9', 'referral_reward', 300], ['4', 9, 'referral_welcome:9', 'referral_welcome', 100]]);
    assert.equal(await R.rewardDue(c, { now }), 0);
    assert.equal(grants.length, 2);
  } finally { PR.grant = real; }
});
