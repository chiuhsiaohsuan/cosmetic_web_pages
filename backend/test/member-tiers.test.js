'use strict';
// 會員等級 (schema 084): upgrade on completion, refund step-down, yearly review, reminders, settings and the no-084 path.
const test = require('node:test');
const assert = require('node:assert/strict');
const Tiers = require('../services/member-tiers');

const SETTINGS = [{ tier: 'blue', min_spend: 10000, free_shipping_min: 800, version: '1' }, { tier: 'red', min_spend: 30000, free_shipping_min: 0, version: '1' }];
const utc = (d) => (d == null ? null : new Date(d).toISOString().replace('Z', '000Z'));

/** A fake connection: one member, a 12-month spend per call, and a record of every write. */
function fake({ tier = 'white', since = null, until = null, spends = [0], settings = SETTINGS, completed = null, due = [], rich = [], ending = [], sent = false, missing = false } = {}) {
  const writes = [], user = { id: 7, role: 'member', status: 'active', is_deleted: 0, tier, since: utc(since), until: utc(until) };
  const windows = [];
  let n = 0;
  const c = {
    user, writes, windows,
    async query(sql, args = []) {
      if (missing && /member_tier_settings|tier/.test(sql)) throw Object.assign(new Error('no 084'), { code: 'ER_NO_SUCH_TABLE' });
      if (/^(SAVEPOINT|RELEASE|ROLLBACK)/.test(sql)) return [{}];
      if (sql.startsWith('SELECT tier,min_spend')) return [settings];
      if (sql.startsWith('SELECT id,role,status,is_deleted,tier')) return [[{ ...user }]];
      if (sql.startsWith('SELECT COALESCE(SUM(t.goods_paid')) { windows.push(args.slice(1)); return [[{ n: spends[Math.min(n++, spends.length - 1)] }]]; }
      if (sql.includes("AS completed FROM commerce_order_terms")) return [[completed ? { completed: utc(completed) } : undefined]];
      if (sql.startsWith('SELECT id FROM users')) return [due.map((id) => ({ id }))];
      if (sql.startsWith('SELECT o.user_id AS id,SUM')) return [rich];
      if (sql.startsWith('SELECT id,tier,')) return [ending.map((r) => ({ ...r, until: utc(r.until) }))];
      if (sql.startsWith('SELECT 1 AS x FROM commerce_notifications')) return [[sent ? { x: 1 } : undefined]];
      if (/^\s*SELECT/i.test(sql)) return [[]];
      writes.push({ sql, args });
      if (sql.startsWith('UPDATE users SET tier=?')) Object.assign(user, { tier: args[0] });
      return [{ affectedRows: 1 }];
    },
  };
  return c;
}
const userUpdate = (c) => c.writes.find((w) => w.sql.startsWith('UPDATE users SET tier=?'));
const event = (c) => c.writes.find((w) => w.sql.startsWith('INSERT INTO member_tier_events'));
const notice = (c) => c.writes.find((w) => w.sql.startsWith('INSERT INTO commerce_notifications'));

test('addMonths keeps the day, or the month end when it has fewer days', () => {
  assert.equal(Tiers.addMonths(new Date('2026-01-31T10:00:00Z'), 1).toISOString(), '2026-02-28T10:00:00.000Z');
  assert.equal(Tiers.addMonths(new Date('2027-02-28T00:00:00Z'), -12).toISOString(), '2026-02-28T00:00:00.000Z');
  assert.equal(Tiers.addMonths(new Date('2026-12-27T08:00:00Z'), 12).toISOString(), '2027-12-27T08:00:00.000Z');
});

test('qualify and reaches follow the thresholds and the tier order', () => {
  const s = { blue: { minSpend: 10000 }, red: { minSpend: 30000 } };
  assert.deepEqual([0, 9999, 10000, 29999, 30000].map((v) => Tiers.qualify(s, v)), ['white', 'white', 'blue', 'blue', 'red']);
  assert.equal(Tiers.qualify(null, 99999), 'white');
  assert.equal(Tiers.reaches('red', 'blue'), true);
  assert.equal(Tiers.reaches('blue', 'red'), false);
  assert.equal(Tiers.reaches(undefined, 'white'), true);
});

test('a completed order that brings 12 months to 藍鑽 upgrades at once, keeps it 12 months and notifies', async () => {
  const now = new Date('2026-12-27T08:00:00Z'), c = fake({ spends: [12000] });
  const r = await Tiers.afterCompletion(c, 7, now);
  assert.deepEqual(r, { from: 'white', to: 'blue', reason: 'upgrade' });
  assert.deepEqual(userUpdate(c).args, ['blue', '2026-12-27 08:00:00.000', '2027-12-27 08:00:00.000', 7]);
  assert.deepEqual(event(c).args.slice(1, 5), ['white', 'blue', 'upgrade', 12000]);
  assert.match(notice(c).args[1], /^tier:7:20261227080000:blue$/);
  assert.equal(notice(c).args[2], 'tier_upgraded');
  assert.deepEqual(c.windows[0], ['2025-12-27 08:00:00.000', '2026-12-27 08:00:00.000'], 'the last 12 months');
});

test('no change when the spend does not pass the current tier; straight to 紅鑽 when it reaches it', async () => {
  const blue = fake({ tier: 'blue', since: '2026-06-01T00:00:00Z', until: '2027-06-01T00:00:00Z', spends: [25000] });
  assert.equal(await Tiers.afterCompletion(blue, 7, new Date('2026-12-27T00:00:00Z')), null);
  assert.equal(blue.writes.length, 0);
  const jump = fake({ spends: [31000] });
  assert.equal((await Tiers.afterCompletion(jump, 7, new Date('2026-12-27T00:00:00Z'))).to, 'red');
});

test('before 084 every step is a no-op and the buyer counts as 白鑽', async () => {
  const c = fake({ missing: true, spends: [99999] });
  assert.equal(await Tiers.afterCompletion(c, 7), null);
  assert.equal(await Tiers.afterRefund(c, 7, 1), null);
  assert.deepEqual(await Tiers.review(c), { reviewed: 0, upgraded: 0, reminded: 0 });
  assert.equal(await Tiers.viewerTier(c, 7), 'white');
  assert.equal(c.writes.length, 0);
});

test('a refund of an order the tier rests on lowers the member when that window no longer reaches it', async () => {
  const since = '2026-10-01T00:00:00Z', until = '2027-10-01T00:00:00Z';
  const c = fake({ tier: 'blue', since, until, completed: '2026-09-15T00:00:00Z', spends: [8000] });
  const r = await Tiers.afterRefund(c, 7, 55, new Date('2026-12-27T00:00:00Z'));
  assert.deepEqual(r, { from: 'blue', to: 'white', reason: 'refund' });
  assert.deepEqual(userUpdate(c).args, ['white', null, null, 7]);
  assert.deepEqual(c.windows[0], ['2025-10-01 00:00:00.000', '2026-10-01 00:00:00.000'], 'the window the tier was reached in');
  assert.equal(notice(c).args[2], 'tier_downgraded');
  // 紅鑽 → 藍鑽 keeps the same review date.
  const red = fake({ tier: 'red', since, until, completed: '2026-09-15T00:00:00Z', spends: [15000] });
  await Tiers.afterRefund(red, 7, 55, new Date('2026-12-27T00:00:00Z'));
  assert.deepEqual(userUpdate(red).args, ['blue', '2026-10-01 00:00:00.000', '2027-10-01 00:00:00.000', 7]);
});

test('a refund of an order outside that window, or one that still leaves the tier reached, changes nothing', async () => {
  const base = { tier: 'blue', since: '2026-10-01T00:00:00Z', until: '2027-10-01T00:00:00Z' };
  const later = fake({ ...base, completed: '2026-11-01T00:00:00Z', spends: [0] });
  assert.equal(await Tiers.afterRefund(later, 7, 55), null);
  const still = fake({ ...base, completed: '2026-09-01T00:00:00Z', spends: [10500] });
  assert.equal(await Tiers.afterRefund(still, 7, 55), null);
  assert.equal(later.writes.length + still.writes.length, 0);
});

test('a failing tier step never fails the order transaction: it rolls back to its savepoint', async () => {
  const c = fake({ spends: [12000] });
  const query = c.query;
  const seen = [];
  c.query = async (sql, args) => { seen.push(sql.split(' ')[0]); if (sql.startsWith('UPDATE users SET tier=?')) throw Object.assign(new Error('lock'), { code: 'ER_LOCK_WAIT_TIMEOUT' }); return query(sql, args); };
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(await Tiers.afterCompletion(c, 7), null); } finally { console.warn = warn; }
  assert.equal(seen[0], 'SAVEPOINT');
  assert.equal(seen.at(-1), 'ROLLBACK');
});

test('yearly review renews, lowers or raises a due member and keeps the tier 12 more months', async () => {
  const now = new Date('2026-12-27T00:00:00Z'), due = { tier: 'blue', since: '2025-12-20T00:00:00Z', until: '2026-12-20T00:00:00Z', due: [7] };
  for (const [amount, to, reason, kind] of [[12000, 'blue', 'renew', 'tier_renewed'], [3000, 'white', 'downgrade', 'tier_downgraded'], [40000, 'red', 'upgrade', 'tier_upgraded']]) {
    const c = fake({ ...due, spends: [amount] });
    assert.equal((await Tiers.review(c, { now })).reviewed, 1);
    assert.deepEqual(userUpdate(c).args, to === 'white' ? ['white', null, null, 7] : [to, '2026-12-27 00:00:00.000', '2027-12-27 00:00:00.000', 7]);
    assert.equal(event(c).args[3], reason);
    assert.equal(notice(c).args[2], kind);
  }
});

test('review catches up missed upgrades and reminds once 30 days before the review date', async () => {
  const now = new Date('2026-12-27T00:00:00Z');
  const up = fake({ rich: [{ id: 7, n: 15000 }], spends: [15000] });
  assert.equal((await Tiers.review(up, { now })).upgraded, 1);
  assert.equal(userUpdate(up).args[0], 'blue');
  const remind = fake({ ending: [{ id: 7, tier: 'blue', until: '2027-01-10T00:00:00Z' }] });
  assert.equal((await Tiers.review(remind, { now })).reminded, 1);
  assert.equal(notice(remind).args[1], 'tier:7:20270110:expiring');
  assert.equal(notice(remind).args[2], 'tier_expiring');
  const again = fake({ ending: [{ id: 7, tier: 'blue', until: '2027-01-10T00:00:00Z' }], sent: true });
  assert.equal((await Tiers.review(again, { now })).reminded, 0);
});

function pool(c) {
  return Object.assign(c, { async getConnection() { return Object.assign(c, { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} }); } });
}

test('settings: 紅鑽 must need more than 藍鑽, both versions are checked, an empty 免運門檻 means none', async () => {
  const p = pool(fake());
  const body = (blue, red) => ({ tiers: [{ tier: 'blue', minSpend: blue, freeShippingMin: '', version: '1' }, { tier: 'red', minSpend: red, freeShippingMin: 0, version: '1' }] });
  await assert.rejects(Tiers.saveSettings(p, 1, body(30000, 30000)), { message: '紅鑽消費門檻須高於藍鑽' });
  await assert.rejects(Tiers.saveSettings(p, 1, body(0, 30000)), { code: 'TIER_INVALID' });
  await assert.rejects(Tiers.saveSettings(p, 1, { tiers: [] }), { message: '請填寫藍鑽與紅鑽的門檻' });
  await Tiers.saveSettings(p, 1, body(12000, 36000));
  const updates = p.writes.filter((w) => w.sql.startsWith('UPDATE member_tier_settings'));
  assert.deepEqual(updates.map((w) => w.args), [[12000, null, 1, 'blue', '1'], [36000, 0, 1, 'red', '1']]);
});

test('後台 manual change: kept 12 months with the note; 白鑽 has no dates; the same tier is refused', async () => {
  const now = new Date('2026-12-27T00:00:00Z');
  const p = pool(fake({ spends: [500] }));
  assert.deepEqual(await Tiers.setManual(p, 1, '7', { tier: 'red', note: 'VIP 客戶' }, now), { tier: 'red', name: '紅鑽會員', until: '2027-12-27T00:00:00.000Z' });
  assert.deepEqual(event(p).args.slice(1, 7), ['white', 'red', 'manual', 500, 1, 'VIP 客戶']);
  await assert.rejects(Tiers.setManual(p, 1, '7', { tier: 'red' }, now), { code: 'TIER_UNCHANGED' });
  assert.equal((await Tiers.setManual(p, 1, '7', { tier: 'white' }, now)).until, null);
  await assert.rejects(Tiers.setManual(p, 1, '7', { tier: 'gold' }), { message: '請選擇會員等級' });
  await assert.rejects(Tiers.setManual(p, 1, 'x', { tier: 'red' }), { message: '會員編號不正確' });
});
