'use strict';
// 事業部 page copy (053): the eyebrow / intro under a division name are edited in 後台 › 商品分類 and shown on the
// storefront. Until 053 is applied the lists still work (no copy) and saving the copy says so instead of failing.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/sku-schema-contract');
S.assertSchema = async () => {};
const { createSkuTaxonomyRouter } = require('../routes/sku-taxonomy');
const R = require('../services/sku-public-catalog');
const { fixture } = require('./sku-public-memory.cjs');

const noColumn = () => Object.assign(Error("Unknown column 'eyebrow'"), { code: 'ER_BAD_FIELD_ERROR', errno: 1054 });

function harness({ before053 = false } = {}) {
  const copies = [];
  const conn = {
    async query(sql, args) {
      if (/^SET TRANSACTION/.test(sql)) return [[]];
      if (/SELECT CAST\(version AS CHAR\)/.test(sql)) return [[{ version: '3' }]];
      if (/^UPDATE business_divisions SET name=/.test(sql)) return [{ affectedRows: 1 }];
      if (/^UPDATE business_divisions SET (eyebrow|intro)/.test(sql)) {
        if (before053) throw noColumn();
        copies.push({ sql, args });
        return [{ affectedRows: 1 }];
      }
      if (/FROM business_divisions/.test(sql)) {
        if (before053 && /eyebrow,intro/.test(sql)) throw noColumn();
        return [[{ id: '1', code: 'beauty', name: '美妝', eyebrow: before053 ? null : 'BEAUTY & CARE', intro: before053 ? null : '從每日保養開始。', sort_order: 0, is_active: 1, show_in_nav: 1, version: '3' }]];
      }
      if (/FROM product_category_groups|FROM product_categories/.test(sql)) return [[]];
      throw Error('unexpected sql ' + sql);
    },
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
  };
  const router = createSkuTaxonomyRouter({
    pool: { getConnection: async () => conn }, verifyToken: (_q, _s, next) => next(), verifyAdmin: (_q, _s, next) => next(),
    env: { SKU_CATALOG_READ_ENABLED: 'true', SKU_ADMIN_WRITE_ENABLED: 'true' }, executionApproved: true,
  });
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const req = { method, url: path, path, body, headers: {}, user: { id: 1 } };
    const res = { statusCode: 200, set() { return this; }, status(n) { this.statusCode = n; return this; },
      json(value) { this.body = value; resolve(this); return this; } };
    router.handle(req, res, (err) => reject(err || Error('no route ' + path)));
  });
  return { copies, call };
}
const edit = (extra) => ({ expectedVersion: '3', name: '美妝', sortOrder: 0, isActive: true, showInNav: true, ...extra });

test('the admin list includes each division eyebrow and intro', async () => {
  const res = await harness().call('GET', '/');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.divisions[0].eyebrow, 'BEAUTY & CARE');
  assert.equal(res.body.divisions[0].intro, '從每日保養開始。');
});

test('saving a division stores the eyebrow and intro; an emptied field becomes "not shown"', async () => {
  const h = harness();
  const res = await h.call('PATCH', '/divisions/1', edit({ eyebrow: '  BEAUTY  ', intro: '' }));
  assert.equal(res.statusCode, 200);
  assert.equal(h.copies.length, 1);
  assert.deepEqual(h.copies[0].args, ['BEAUTY', null, '1']);
});

test('an edit that does not send the copy leaves it as it is', async () => {
  const h = harness();
  assert.equal((await h.call('PATCH', '/divisions/1', edit({}))).statusCode, 200);
  assert.equal(h.copies.length, 0);
});

test('overlong copy is refused', async () => {
  const res = await harness().call('PATCH', '/divisions/1', edit({ intro: '字'.repeat(201) }));
  assert.equal(res.statusCode, 400);
});

test('before 053 the list still loads without copy, and saving copy explains why it cannot', async () => {
  const h = harness({ before053: true });
  const list = await h.call('GET', '/');
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.divisions[0].eyebrow, null);
  const save = await h.call('PATCH', '/divisions/1', edit({ intro: '新副標' }));
  assert.equal(save.statusCode, 503);
  assert.match(save.body.message, /053/);
});

test('the storefront division list carries the copy (empty text when none)', async () => {
  const f = fixture();
  f.state.divisions[0].eyebrow = 'BEAUTY & CARE';
  f.state.divisions[0].intro = '從每日保養開始。';
  let r = await R.divisions({ query: f.query });
  assert.equal(r.items[0].eyebrow, 'BEAUTY & CARE');
  assert.equal(r.items[0].intro, '從每日保養開始。');
  f.state.divisions[0].eyebrow = null;
  f.state.divisions[0].intro = null;
  r = await R.divisions({ query: f.query });
  assert.equal(r.items[0].eyebrow, '');
  assert.equal(r.items[0].intro, '');
});
