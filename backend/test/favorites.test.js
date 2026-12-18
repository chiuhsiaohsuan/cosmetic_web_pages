'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../services/favorites');

function fake({ active = ['10', '11'], count = 0 } = {}) {
  const rows = [];
  return {
    rows,
    async query(sql, p = []) {
      if (/^SELECT CAST\(family_id/.test(sql)) return [rows.filter((r) => r.user === p[0]).map((r) => ({ familyId: r.family }))];
      if (/^SELECT id FROM product_families/.test(sql)) return [active.includes(p[0]) ? [{ id: p[0] }] : []];
      if (/^SELECT COUNT/.test(sql)) return [[{ n: count }]];
      if (/^INSERT IGNORE/.test(sql)) { if (!rows.some((r) => r.user === p[0] && r.family === p[1])) rows.unshift({ user: p[0], family: p[1] }); return [{}]; }
      if (/^DELETE/.test(sql)) { const i = rows.findIndex((r) => r.user === p[0] && r.family === p[1]); if (i >= 0) rows.splice(i, 1); return [{}]; }
      throw Error('unexpected ' + sql);
    },
  };
}

test('收藏: add (twice is once), list newest first, remove; only products on sale; at most 200', async () => {
  const c = fake();
  assert.deepEqual(await F.add(c, 7, '10'), { familyId: '10', favorite: true });
  await F.add(c, 7, '10');
  await F.add(c, 7, '11');
  assert.deepEqual(await F.mine(c, 7), { familyIds: ['11', '10'] });
  assert.deepEqual(await F.remove(c, 7, '11'), { familyId: '11', favorite: false });
  assert.deepEqual(await F.mine(c, 7), { familyIds: ['10'] });
  await assert.rejects(F.add(c, 7, '99'), { status: 404 });
  await assert.rejects(F.add(c, 7, 'abc'), { status: 404 });
  await assert.rejects(F.add(fake({ count: F.MAX }), 7, '10'), { status: 409, code: 'FAVORITE_LIMIT' });
});

test('收藏 before schema 074: an empty list, and a save says it is not open yet', async () => {
  const c = { query: async () => { throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await F.mine(c, 7), { familyIds: [], unavailable: true });
  await assert.rejects(F.add(c, 7, '10'), { status: 503, code: 'FAVORITE_UNAVAILABLE' });
});
