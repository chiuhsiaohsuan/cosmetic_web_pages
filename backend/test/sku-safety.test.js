'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('../services/sku-repository'),
  T = require('../services/sku-transaction-outcome'),
  V = require('../services/sku-validation'),
  C = require('../services/sku-capabilities'),
  G = require('../services/sku-legacy-guard');
const { fixture, body, sku } = require('./sku-memory.cjs');
const ctx = (key) => ({ actor: '7', key, now: new Date('2026-10-27T00:00:00Z') }),
  run = (f, fn) => T.run(f.pool, fn),
  create = (f) => run(f, (c) => R.create(c, body(), ctx('sku-safety-create-0001')));

test('two Mock connections with the same stock version permit one adjustment and preserve exact audit versions', async () => {
  const f = fixture();
  await create(f);
  const input = { delta: 3, expectedStockVersion: '0', reason: '合成調整' };
  const results = await Promise.allSettled(
    ['sku-adjust-parallel-0001', 'sku-adjust-parallel-0002'].map((key) =>
      run(f, (c) => R.stock(c, '701', input, ctx(key))),
    ),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'SKU_VERSION_CONFLICT');
  const result = results.find((r) => r.status === 'fulfilled').value;
  assert.equal(result.stockVersion, '1');
  assert.equal(result.movementId, '1');
  assert.equal(f.state.products[0].stock, 3);
  const audit = f.state.audits.at(-1);
  assert.equal(audit[5], '0');
  assert.equal(audit[6], '1');
  assert.notEqual(audit[8], V.digest('1'));
});

for (const point of [
  'INSERT INTO sku_inventory_movements',
  'INSERT INTO catalog_admin_audit',
  'UPDATE order_requests',
])
  test(
    'stock fault restores inventory, versions, movement, audit and result: ' + point,
    async () => {
      const f = fixture();
      await create(f);
      const before = JSON.stringify(f.state);
      f.failSql = new RegExp(point);
      await assert.rejects(
        run(f, (c) =>
          R.stock(
            c,
            '701',
            { delta: 4, expectedStockVersion: '0', reason: '故障注入' },
            ctx('sku-stock-fault-0001'),
          ),
        ),
        { outcome: 'rolled_back' },
      );
      assert.equal(JSON.stringify(f.state), before);
    },
  );

test('DB uniqueness failure on a different label but the same canonical spec rolls back price and asset updates', async () => {
  const f = fixture(),
    r = await create(f),
    before = JSON.stringify(f.state);
  const input = {
    ...sku('CHANGED-CODE', '另一標籤', '30'),
    expectedSkuVersion: '1',
    expectedFamilyVersion: '1',
  };
  delete input.initialStock;
  await assert.rejects(
    run(f, (c) => R.patchSku(c, r.familyId, '702', input, ctx('sku-spec-collision-0001'))),
    { code: 'ER_DUP_ENTRY', outcome: 'rolled_back' },
  );
  assert.equal(JSON.stringify(f.state), before);
});

test('an attached image remains valid across families and later admin changes without deleting the shared file', async () => {
  const f = fixture(),
    first = await create(f);
  const second = await run(f, (c) =>
    R.create(
      c,
      { ...body(), skus: [sku('OTHER-CODE', 'single', '5')] },
      ctx('sku-shared-image-0001'),
    ),
  );
  assert.equal(first.mainAssetId, second.mainAssetId);
  const result = await run(f, (c) =>
    R.patchFamily(
      c,
      first.familyId,
      { expectedVersion: '1', name: '別位管理員修改' },
      { ...ctx('sku-shared-admin-0001'), actor: '8' },
    ),
  );
  assert.equal(result.mainAssetId, '101');
  assert.equal(f.state.assets.length, 1);
  assert.ok(!f.calls.some((x) => /^DELETE/.test(x.sql)));
});

test('read schema precision and data precision errors are distinct and never rounded away', async () => {
  const f = fixture(),
    r = await create(f);
  f.state.products[0].member_price = '1200.01';
  await assert.rejects(
    run(f, (c) => R.get(c, r.familyId)),
    { code: 'SKU_DATA_INVALID', status: 503 },
  );
});

test('write capability needs independent lookup availability and legacy taxonomy uses a current locking read', async () => {
  assert.throws(
    () =>
      C.requireCapability({ SKU_ADMIN_WRITE_ENABLED: 'true' }, 'write', {
        executionApproved: true,
      }),
    { code: 'SKU_LOOKUP_NOT_READY' },
  );
  let sql;
  await G.taxonomy(
    {
      query: async (q) => {
        sql = q;
        return [[]];
      },
    },
    '1',
  );
  assert.match(sql, /FOR SHARE$/);
});
