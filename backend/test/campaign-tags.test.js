'use strict';
// 活動標籤與刪除 (schema 064) for 行銷活動 and 優惠券.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../services/campaign-tags');
const P = require('../services/promotions');
const C = require('../services/coupons');

const old = (e = 'ER_BAD_FIELD_ERROR') => async (sql) => { if (/campaign_tag|deleted_at|gift_name/.test(sql)) throw Object.assign(Error('Unknown column'), { code: e }); return [[]]; };

test('a tag is optional, trimmed, 20 characters at most and never markup', () => {
  const invalid = (m) => { throw Object.assign(Error(m), { code: 'X' }); };
  assert.equal(T.tag(undefined, invalid), null);
  assert.equal(T.tag('   ', invalid), null);
  assert.equal(T.tag('  聖誕  優惠 ', invalid), '聖誕 優惠');
  assert.equal(T.tag('一二三四五六七八九十一二三四五六七八九十', invalid).length, 20);
  assert.throws(() => T.tag('一二三四五六七八九十一二三四五六七八九十一', invalid), /20 字/);
  assert.throws(() => T.tag('<b>', invalid), /< >/);
  assert.throws(() => T.tag(5, invalid), /格式/);
  const base = { name: '開幕慶', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-31T23:59:59+08:00', enabled: true, kind: 'threshold', minAmount: 1000, freeShipping: true };
  assert.equal(P.input({ ...base, campaignTag: ' 開幕慶 ' }).campaignTag, '開幕慶');
  assert.equal(P.input(base).campaignTag, null);
  const coupon = { name: '聖誕券', code: 'XMAS2026', audience: 'all', discountType: 'amount', amountOff: 100, startsAt: '2026-12-10T00:00:00.000Z', endsAt: '2026-12-31T00:00:00.000Z' };
  assert.equal(C.input({ ...coupon, campaignTag: '聖誕優惠' }, 'code').campaignTag, '聖誕優惠');
  assert.throws(() => C.input({ ...coupon, campaignTag: 'x'.repeat(21) }, 'code'), { code: 'COUPON_INPUT_INVALID' });
});

test('before 064: lists work without tags, saving a tag or deleting says the database is old', async () => {
  T._reset();
  P._reset();
  const seen = [];
  const promos = { query: async (sql, args) => { seen.push(sql); return old()(sql, args); } };
  assert.deepEqual(await P.list(promos), []);
  assert.ok(seen.every((q) => !/deleted_at IS NULL|,campaign_tag FROM/.test(q)));
  await assert.rejects(P.remove(promos, '3', '2'), { code: 'PROMOTION_SCHEMA_MISSING', status: 503 });
  const base = { name: '開幕慶', audience: 'all', startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-31T23:59:59+08:00', enabled: true, kind: 'threshold', minAmount: 1000, freeShipping: true };
  await assert.rejects(P.create(promos, { ...base, campaignTag: '開幕慶' }), { code: 'PROMOTION_SCHEMA_MISSING', status: 503 });
  // Without a tag a promotion is still saved the old way.
  const writes = [];
  const saving = { query: async (sql, args) => { if (/campaign_tag|deleted_at|gift_name/.test(sql)) throw Object.assign(Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' });
    if (/^INSERT INTO promotions/.test(sql)) { writes.push([sql, args]); return [{ insertId: 9 }]; }
    if (/FROM promotions WHERE 1=1 AND id=/.test(sql)) return [[{ id: '9', name: '開幕慶', kind: 'threshold', starts_at: base.startsAt, ends_at: base.endsAt, updated_at: base.startsAt, is_enabled: 1, version: '1' }]];
    return [[]]; } };
  const made = await P.create(saving, base);
  assert.equal(made.campaignTag, '');
  assert.ok(!/campaign_tag/.test(writes[0][0]));
  assert.equal(writes[0][1].length, 19);
  const coupons = { query: old(), getConnection: async () => ({ query: old(), beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} }) };
  assert.deepEqual(await C.adminList(coupons), { items: [] });
  await assert.rejects(C.remove(coupons, '3', '2'), { code: 'COUPON_SCHEMA_MISSING', status: 503 });
  const coupon = { kind: 'code', name: '聖誕券', code: 'XMAS2026', audience: 'all', discountType: 'amount', amountOff: 100, startsAt: '2026-12-10T00:00:00.000Z', endsAt: '2026-12-31T00:00:00.000Z' };
  await assert.rejects(C.create(coupons, { ...coupon, campaignTag: '聖誕優惠' }), { code: 'COUPON_SCHEMA_MISSING' });
  T._reset();
});

function after064(table, rows) {
  const calls = [];
  const db = {
    calls,
    query: async (sql, args = []) => {
      calls.push([sql, args]);
      if (/LIMIT 0$/.test(sql)) return [[]];
      if (sql.startsWith(`UPDATE ${table} SET deleted_at`)) {
        const r = rows[args[0]];
        if (!r || r.deleted || r.enabled || r.version !== args[1]) return [{ affectedRows: 0 }];
        r.deleted = true; r.version = String(Number(r.version) + 1);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT is_enabled')) { const r = rows[args[0]]; return [[r && !r.deleted ? { is_enabled: r.enabled ? 1 : 0, version: r.version } : undefined]]; }
      return [[]];
    },
  };
  return db;
}

test('only a switched-off promotion or coupon can be deleted, and only at the version shown', async () => {
  T._reset();
  for (const [table, S, prefix] of [['promotions', P, 'PROMOTION'], ['coupons', C, 'COUPON']]) {
    const rows = { 1: { enabled: true, version: '4' }, 2: { enabled: false, version: '7' } };
    const db = after064(table, rows);
    await assert.rejects(S.remove(db, '1', '4'), { code: `${prefix}_ENABLED`, status: 409 }, table);
    await assert.rejects(S.remove(db, '2', '6'), { status: 409, message: /重新整理/ }, table);
    await assert.rejects(S.remove(db, '8', '1'), { status: 404 }, table);
    assert.deepEqual(await S.remove(db, '2', '7'), { deleted: true });
    assert.ok(rows[2].deleted);
    await assert.rejects(S.remove(db, '2', '8'), { status: 404 }, 'deleted once');
    // The row is kept (soft delete): no DELETE statement ever runs.
    assert.ok(db.calls.every(([q]) => !/^DELETE/i.test(q)));
    await assert.rejects(S.remove(db, 'x', '1'), (e) => e.status === 400 || e.status === 404, table);
  }
  T._reset();
});

test('after 064 the admin lists hide deleted rows and carry the tag; saving writes it', async () => {
  T._reset();
  const seen = [];
  const db = { query: async (sql, args) => { seen.push([sql, args]);
    if (/FROM promotions WHERE deleted_at IS NULL ORDER BY/.test(sql)) return [[{ id: '5', name: '聖誕', campaign_tag: '聖誕優惠', kind: 'threshold', starts_at: '2026-12-20T00:00:00Z', ends_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-11T00:00:00Z', is_enabled: 1, version: '1' }]];
    return [[]]; } };
  const [p] = await P.list(db);
  assert.equal(p.campaignTag, '聖誕優惠');
  assert.ok(seen.some(([q]) => /,campaign_tag FROM promotions WHERE deleted_at IS NULL/.test(q)));
  const listed = [];
  const cdb = { query: async (sql) => { listed.push(sql); if (/LIMIT 0$/.test(sql)) return [[]];
    return [[{ id: '3', name: '生日券', campaign_tag: '會員禮', kind: 'member', auto_issue: 'birthday', audience: 'members', discount_type: 'amount', amount_off: 100, starts_at: '2026-01-01T00:00:00Z', ends_at: '2027-01-01T00:00:00Z', is_enabled: 1, version: '1' }]]; } };
  const { items } = await C.adminList(cdb);
  assert.equal(items[0].campaignTag, '會員禮');
  assert.match(listed.at(-1), /c\.campaign_tag,[\s\S]*WHERE c\.deleted_at IS NULL/);
  // Writing: the tag goes first.
  const writes = [];
  const conn = { query: async (sql, args) => { if (/^INSERT INTO coupons/.test(sql)) { writes.push([sql, args]); return [{ insertId: 11 }]; } return [[]]; },
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} };
  await C.create({ getConnection: async () => conn, query: conn.query }, { kind: 'code', name: '聖誕券', code: 'XMAS2026', audience: 'all', discountType: 'amount', amountOff: 100, startsAt: '2026-12-10T00:00:00.000Z', endsAt: '2026-12-31T00:00:00.000Z', campaignTag: '聖誕優惠' });
  assert.match(writes[0][0], /^INSERT INTO coupons\(campaign_tag,(scope,)?name,/);
  assert.equal(writes[0][1][0], '聖誕優惠');
  T._reset();
});

test('both editors suggest the tags in use on promotions and coupons; none before 064', async () => {
  T._reset();
  assert.deepEqual(await T.inUse({ query: old() }), []);
  T._reset();
  const seen = [];
  const db = { query: async (sql) => { seen.push(sql); if (/LIMIT 0$/.test(sql)) return [[]]; return [[{ tag: '聖誕優惠' }, { tag: '開幕慶' }, { tag: '聖誕優惠' }]]; } };
  assert.deepEqual(await T.inUse(db), ['開幕慶', '聖誕優惠'].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  assert.match(seen.at(-1), /promotions[\s\S]*deleted_at IS NULL[\s\S]*UNION[\s\S]*coupons[\s\S]*deleted_at IS NULL/);
  T._reset();
});
