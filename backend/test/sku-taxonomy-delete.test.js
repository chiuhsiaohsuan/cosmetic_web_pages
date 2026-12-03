'use strict';
// Admin taxonomy delete: only empty parent categories / unused categories can be removed; anything in use is refused
// with 409 and nothing is deleted. The schema contract check is stubbed; this tests the route rules only.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/sku-schema-contract');
S.assertSchema = async () => {};
const { createSkuTaxonomyRouter } = require('../routes/sku-taxonomy');

function harness({ children = 0, families = 0, products = 0, version = '3', fkError = false } = {}) {
  const deletes = [];
  const conn = {
    async query(sql, args) {
      if (/^SET TRANSACTION/.test(sql)) return [[]];
      if (/SELECT CAST\(version AS CHAR\)/.test(sql)) return [[{ version }]];
      if (/FROM product_categories WHERE group_id/.test(sql)) return [[{ n: children }]];
      if (/FROM product_families WHERE category_id/.test(sql)) return [[{ n: families }]];
      if (/FROM products WHERE category_id/.test(sql)) return [[{ n: products }]];
      if (/^DELETE/.test(sql)) {
        if (fkError) throw Object.assign(Error('fk'), { code: 'ER_ROW_IS_REFERENCED_2' });
        deletes.push({ sql, args });
        return [{ affectedRows: args[1] === version ? 1 : 0 }];
      }
      throw Error('unexpected sql ' + sql);
    },
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
  };
  const router = createSkuTaxonomyRouter({
    pool: { getConnection: async () => conn },
    verifyToken: (_q, _s, next) => next(),
    verifyAdmin: (_q, _s, next) => next(),
    env: { SKU_CATALOG_READ_ENABLED: 'true', SKU_ADMIN_WRITE_ENABLED: 'true' },
    executionApproved: true,
  });
  const del = (path, body) => new Promise((resolve, reject) => {
    const req = { method: 'DELETE', url: path, path, body, headers: {}, user: { id: 1 } };
    const res = { statusCode: 200, set() { return this; }, status(n) { this.statusCode = n; return this; },
      json(value) { this.body = value; resolve(this); return this; } };
    router.handle(req, res, (err) => reject(err || Error('no route ' + path)));
  });
  return { deletes, del };
}

test('an empty parent category is deleted', async () => {
  const h = harness();
  const res = await h.del('/groups/12', { expectedVersion: '3' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: '12', deleted: true });
  assert.equal(h.deletes.length, 1);
});

test('a parent category that still has categories is refused', async () => {
  const h = harness({ children: 2 });
  const res = await h.del('/groups/12', { expectedVersion: '3' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'SKU_TAXONOMY_IN_USE');
  assert.equal(h.deletes.length, 0);
});

test('a category used by a product family or legacy product is refused', async () => {
  for (const used of [{ families: 1 }, { products: 1 }]) {
    const h = harness(used);
    const res = await h.del('/categories/21', { expectedVersion: '3' });
    assert.equal(res.statusCode, 409);
    assert.equal(h.deletes.length, 0);
  }
});

test('an unused category is deleted; a stale version is a conflict', async () => {
  assert.equal((await harness().del('/categories/21', { expectedVersion: '3' })).statusCode, 200);
  const stale = await harness().del('/categories/21', { expectedVersion: '2' });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.code, 'SKU_TAXONOMY_VERSION_CONFLICT');
});

test('a foreign-key refusal from the database becomes a 409, not a 503', async () => {
  const res = await harness({ fkError: true }).del('/categories/21', { expectedVersion: '3' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'SKU_TAXONOMY_IN_USE');
});

test('the taxonomy list returns 啟用 / 顯示 flags as true/false (MySQL gives 1/0), so an unchanged edit saves', async () => {
  const conn = {
    async query(sql) {
      if (/^SET TRANSACTION/.test(sql)) return [[]];
      if (/FROM business_divisions/.test(sql)) return [[{ id: '1', code: 'beauty', name: '美妝', sort_order: 0, is_active: 1, show_in_nav: 0, version: '1' }]];
      if (/FROM product_category_groups/.test(sql)) return [[{ id: '2', division_id: '1', name: '保養系列', slug: 'skincare', sort_order: 0, is_active: 0, show_in_nav: 1, version: '1' }]];
      if (/FROM product_categories/.test(sql)) return [[{ id: '3', division_id: '1', group_id: '2', name: '時間賽道系列', slug: 'time-track', sort_order: 30, is_active: 1, show_in_nav: 1, version: '1' }]];
      throw Error('unexpected sql ' + sql);
    },
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
  };
  const router = createSkuTaxonomyRouter({
    pool: { getConnection: async () => conn }, verifyToken: (_q, _s, next) => next(), verifyAdmin: (_q, _s, next) => next(),
    env: { SKU_CATALOG_READ_ENABLED: 'true', SKU_ADMIN_WRITE_ENABLED: 'true' }, executionApproved: true,
  });
  const res = await new Promise((resolve, reject) => {
    const req = { method: 'GET', url: '/', path: '/', headers: {}, user: { id: 1 } };
    const out = { statusCode: 200, set() { return this; }, status(n) { this.statusCode = n; return this; }, json(v) { this.body = v; resolve(this); return this; } };
    router.handle(req, out, (err) => reject(err || Error('no route')));
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual([res.body.divisions[0].is_active, res.body.divisions[0].show_in_nav], [true, false]);
  assert.deepEqual([res.body.groups[0].is_active, res.body.groups[0].show_in_nav], [false, true]);
  assert.deepEqual([res.body.categories[0].is_active, res.body.categories[0].show_in_nav], [true, true]);
});
