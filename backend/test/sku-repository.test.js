'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  R = require('../services/sku-repository'),
  V = require('../services/sku-validation'),
  T = require('../services/sku-transaction-outcome'),
  S = require('../services/sku-schema-contract'),
  A = require('../services/sku-assets'),
  G = require('../services/sku-legacy-guard');
const { fixture, body, sku } = require('./sku-memory.cjs');
const context = (key = 'sku-synthetic-request-0001') => ({
  actor: '7',
  key,
  now: new Date('2026-10-27T00:00:00Z'),
});
const run = (f, fn) => T.run(f.pool, fn);
const create = (f, key) => run(f, (c) => R.create(c, body(), context(key)));
test('SKU canonical options normalize key order, NFC, numeric strings and unit case without converting units', () => {
  const a = V.spec({ schemaVersion: 1, capacity: { value: '030.00', unit: 'mL' } }),
    b = V.spec({ capacity: { unit: 'ml', value: '30' }, schemaVersion: 1 });
  assert.equal(a.key, b.key);
  assert.notEqual(a.key, V.spec({ schemaVersion: 1, capacity: { value: '0.03', unit: 'L' } }).key);
  assert.throws(() => V.spec(JSON.parse('{"schemaVersion":1,"__proto__":{}}')));
  assert.throws(() => V.spec({ schemaVersion: 1, items: [] }));
});
test('SKU IDs distinguish signed INT SKU from lossless BIGINT family and reject unsafe numbers', () => {
  assert.equal(V.id('9007199254740993'), '9007199254740993');
  for (const value of ['9007199254740993', '2147483648', 7, '0', '01'])
    assert.throws(() => V.id(value, 'sku'));
  assert.throws(() => V.id(9007199254740993));
});
test('SKU prices preserve cents and explicit zero/null while rejecting invalid, inverted, stock, and service input', () => {
  assert.equal(
    V.create({ ...body(), skus: [{ ...sku(), memberPrice: null }] }).skus[0].memberPrice,
    null,
  );
  assert.equal(V.money('0.00'), '0.00');
  assert.equal(V.money('12.5'), '12.50');
  assert.equal(V.money('12.50'), '12.50');
  assert.equal(V.money(1200), '1200.00');
  for (const bad of ['NaN', '-1.00', '12.501']) assert.throws(() => V.money(bad));
  assert.throws(() => V.create({ ...body(), skus: [{ ...sku(), memberPrice: '9999.00' }] }));
  assert.throws(() => V.create({ ...body(), stock: 10 }));
  for (const kind of ['appointment_service', 'service_package', 'service'])
    assert.throws(() => V.create({ ...body(), productKind: kind }));
});
test('SQL repository creates one draft family/two inactive SKUs with the original INT identity and zero stocks', async () => {
  const f = fixture(),
    r = await create(f);
  assert.equal(r.familyId, '9007199254740993');
  assert.deepEqual(
    r.skus.map((x) => x.skuId),
    ['701', '702'],
  );
  assert.ok(
    r.skus.every((x) => x.stock === 0 && x.stockVersion === '0' && x.status === 'inactive'),
  );
  assert.equal(f.state.audits.length, 1);
  assert.equal(f.state.movements.length, 0);
  assert.ok(f.calls.some((x) => x.sql.includes('CAST(LAST_INSERT_ID() AS CHAR)')));
});
test('family read reports whether delivery has been approved from the shipping profile', async () => {
  const f = fixture(),
    r = await create(f);
  assert.equal(r.deliveryApproved, false);
  f.state.families[0].fulfillment_profile = JSON.stringify({ kind: 'shipping', temperature: 'ambient', policyVersion: 'p1' });
  assert.equal((await T.run(f.pool, (c) => R.get(c, r.familyId))).deliveryApproved, true);
  f.state.families[0].fulfillment_profile = { kind: 'pickup' };
  assert.equal((await T.run(f.pool, (c) => R.get(c, r.familyId))).deliveryApproved, false);
});
test('same normalized request key replays, changed contents conflict, and simultaneous retries do not duplicate', async () => {
  const f = fixture();
  const results = await Promise.all([create(f), create(f, 'SKU-SYNTHETIC-REQUEST-0001')]);
  assert.equal(f.state.families.length, 1);
  assert.equal(f.state.products.length, 2);
  assert.equal(results[1].replayed, true);
  await assert.rejects(
    run(f, (c) => R.create(c, { ...body(), name: 'changed' }, context())),
    { code: 'SKU_IDEMPOTENCY_CONFLICT' },
  );
});
for (const point of [
  'INSERT INTO product_families',
  'INSERT INTO products',
  'INSERT INTO catalog_admin_audit',
  'UPDATE order_requests',
])
  test('Mock fault rollback preserves family/SKU/assets/request atomically: ' + point, async () => {
    const f = fixture(),
      before = JSON.stringify(f.state);
    f.failSql = new RegExp(point);
    await assert.rejects(create(f), { outcome: 'rolled_back' });
    assert.equal(JSON.stringify(f.state), before);
  });
test('lost COMMIT ACK retains committed state, never retries and owner lookup proves the original result', async () => {
  const f = fixture();
  f.unknown = true;
  await assert.rejects(create(f), { code: 'SKU_COMMIT_UNKNOWN', retryAllowed: false });
  assert.equal(f.commitCalls, 1);
  assert.equal(f.state.families.length, 1);
  assert.equal((await run(f, (c) => R.lookup(c, '7', context().key))).status, 'committed');
  assert.equal((await run(f, (c) => R.lookup(c, '8', context().key))).status, 'not_found');
});
test('schema proof accepts DECIMAL money and rejects the obsolete INT price contract', async () => {
  const f = fixture();
  await run(f, S.assertSchema);
  f.wrongPriceType = true;
  await assert.rejects(run(f, S.assertSchema), { code: 'SKU_SCHEMA_NOT_READY' });
  f.wrongPriceType = false;
  f.schemaMissing = true;
  await assert.rejects(run(f, S.assertSchema), { code: 'SKU_SCHEMA_NOT_READY' });
});
test('metadata and stock versions are independent; old metadata cannot reset the changed stock', async () => {
  const f = fixture(),
    r = await create(f);
  await run(f, (c) =>
    R.stock(
      c,
      '701',
      { delta: 4, expectedStockVersion: '0', reason: '合成配置' },
      context('sku-stock-request-00001'),
    ),
  );
  const result = await run(f, (c) =>
    R.patchFamily(
      c,
      r.familyId,
      { name: '新名稱', description: '', mainAssetId: '101', expectedVersion: '1' },
      context('sku-family-request-00001'),
    ),
  );
  assert.equal(result.skus[0].stock, 4);
  assert.equal(result.skus[0].stockVersion, '1');
  assert.equal(result.skus[0].skuVersion, '2');
  assert.equal(result.version, '2');
  assert.equal(f.state.movements.length, 1);
  await assert.rejects(
    run(f, (c) =>
      R.stock(
        c,
        '701',
        { delta: 1, expectedStockVersion: '0', reason: '舊版本' },
        context('sku-stock-request-00002'),
      ),
    ),
    { code: 'SKU_VERSION_CONFLICT' },
  );
});
test('SKU price change requires both versions; stale, borrowed SKU, stock injection and duplicates fail', async () => {
  const f = fixture(),
    r = await create(f);
  const patch = { ...sku(), expectedSkuVersion: '1', expectedFamilyVersion: '1' };
  delete patch.initialStock;
  const ok = await run(f, (c) =>
    R.patchSku(
      c,
      r.familyId,
      '701',
      { ...patch, regularPrice: '1000.00', memberPrice: '900.00' },
      context('sku-price-request-00001'),
    ),
  );
  assert.equal(ok.skus[0].regularPrice, '1000.00');
  assert.equal(ok.version, '2');
  await assert.rejects(
    run(f, (c) => R.patchSku(c, r.familyId, '701', patch, context('sku-price-request-00002'))),
    { code: 'SKU_VERSION_CONFLICT' },
  );
  await assert.rejects(
    run(f, (c) =>
      R.patchSku(
        c,
        r.familyId,
        '999',
        { ...patch, expectedFamilyVersion: '2' },
        context('sku-price-request-00003'),
      ),
    ),
    { code: 'SKU_NOT_FOUND' },
  );
  await assert.rejects(
    run(f, (c) =>
      R.patchSku(
        c,
        r.familyId,
        '701',
        { ...patch, stock: 100 },
        context('sku-price-request-00004'),
      ),
    ),
    { code: 'SKU_INPUT_INVALID' },
  );
});
test('new SKU extends the same family and changes metadata version only', async () => {
  const f = fixture(),
    r = await create(f);
  const x = await run(f, (c) =>
    R.addSku(
      c,
      r.familyId,
      { expectedFamilyVersion: '1', sku: sku('SYN-50', '50ml', '50') },
      context('sku-add-request-00001'),
    ),
  );
  assert.equal(x.skus.length, 3);
  assert.equal(x.version, '2');
  assert.ok(x.skus.every((x) => x.stock === 0 && x.stockVersion === '0'));
});
test('staged assets belong to the uploader, unknown upload commit preserves the stage for lookup', async () => {
  const f = fixture();
  f.state.assets[0].created_by = '8';
  await assert.rejects(create(f), { code: 'SKU_ASSET_FORBIDDEN' });
  f.unknown = true;
  await assert.rejects(
    run(f, (c) =>
      A.stage(
        c,
        {
          storedPath: 'products/synthetic.png',
          mime: 'image/png',
          bytes: 10,
          sha256: 'a'.repeat(64),
        },
        context('sku-upload-request-0001'),
      ),
    ),
    { code: 'SKU_COMMIT_UNKNOWN' },
  );
  assert.ok(f.state.assets.some((x) => x.stored_path === 'products/synthetic.png'));
});
test('legacy mapped/service products and metadata smuggling are rejected independently of browser state', async () => {
  for (const p of [
    { family_id: '123' },
    { sku_version: '1' },
    { product_kind: 'appointment_service' },
    { productKind: 'service_package' },
  ])
    assert.throws(() => G.product(p));
  assert.doesNotThrow(() => G.product({ stock: 5 }));
  assert.throws(() => G.payload({ familyId: '1' }));
  await assert.rejects(G.taxonomy({ query: async () => [[{ id: '1' }]] }, '1'), {
    code: 'SKU_LEGACY_WRITER_BLOCKED',
  });
  await assert.doesNotReject(
    G.taxonomy(
      {
        query: async () => {
          throw Object.assign(Error(), { code: 'ER_NO_SUCH_TABLE' });
        },
      },
      '1',
    ),
  );
  await assert.rejects(
    G.taxonomy(
      {
        query: async () => {
          throw Object.assign(Error(), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
        },
      },
      '1',
    ),
  );
});
test('service stocks cannot be used as appointment capacity or member package uses', async () => {
  const f = fixture(),
    r = await create(f);
  f.state.families[0].product_kind = 'appointment_service';
  await assert.rejects(
    run(f, (c) =>
      R.stock(
        c,
        '701',
        { delta: 3, expectedStockVersion: '0', reason: 'not capacity' },
        context('sku-stock-service-00001'),
      ),
    ),
    { code: 'SKU_SERVICE_STOCK_FORBIDDEN' },
  );
  assert.equal(f.state.products[0].stock, 0);
});

test('partial family edits preserve omitted fields and shared image references without deleting assets', async () => {
  const f = fixture(),
    r = await create(f);
  const result = await run(f, (c) =>
    R.patchFamily(
      c,
      r.familyId,
      { name: 'Only rename', expectedVersion: '1' },
      context('sku-partial-family-0001'),
    ),
  );
  assert.equal(result.description, body().description);
  assert.equal(result.mainAssetId, '101');
  assert.ok(result.skus.every((s) => s.stock === 0));
  assert.equal(f.state.assets.length, 1);
  assert.ok(!f.calls.some((x) => /^DELETE/.test(x.sql)));
});

test('full SKU reorder checks ownership/completeness/versions; replay does not reorder twice', async () => {
  const f = fixture(),
    r = await create(f),
    input = { expectedVersion: '1', skuIds: ['702', '701'] };
  for (const skuIds of [['701'], ['701', '999'], ['701', '701']])
    await assert.rejects(
      run(f, (c) =>
        R.reorder(c, r.familyId, { ...input, skuIds }, context('sku-order-invalid-0001')),
      ),
    );
  const result = await run(f, (c) =>
    R.reorder(c, r.familyId, input, context('sku-order-valid-0001')),
  );
  assert.deepEqual(
    result.skus.map((s) => s.skuId),
    ['702', '701'],
  );
  assert.equal(result.version, '2');
  assert.ok(result.skus.every((s) => s.skuVersion === '2' && s.stockVersion === '0'));
  assert.equal(
    (await run(f, (c) => R.reorder(c, r.familyId, input, context('sku-order-valid-0001'))))
      .replayed,
    true,
  );
});
test('Family detail media order persists asset references without deleting shared assets', async () => {
  const f = fixture();
  const created = await create(f);
  const first = await run(f, (c) =>
    R.setFamilyMedia(c, created.familyId, { expectedVersion: '1', assetIds: ['101'] }, context('family-media-order-0001')),
  );
  await run(f, (c) =>
    A.stage(c, {
      storedPath: 'products/detail-asset.png',
      mime: 'image/png',
      bytes: 4,
      sha256: 'a'.repeat(64),
    }, { actor: '7', key: 'family-media-upload-0001', now: context().now }),
  );
  const reordered = await run(f, (c) =>
    R.setFamilyMedia(c, created.familyId, { expectedVersion: first.version, assetIds: ['102', '101'] }, context('family-media-order-0002')),
  );
  assert.deepEqual(reordered.mediaAssetIds, ['102', '101']);
  assert.equal(reordered.version, '3');
  assert.equal(f.state.assets.length, 2);
  assert.equal(f.state.media.length, 2);
  assert.equal(f.state.audits.at(-1)[1], 'family_media_reorder');
});

test('admin list count remains a string and IDs use numeric database order across BIGINT boundary', async () => {
  const f = fixture();
  await create(f);
  await run(f, (c) =>
    R.create(
      c,
      { ...body(), skus: [sku('SECOND', 'single', '5')] },
      context('sku-second-create-0001'),
    ),
  );
  const result = await run(f, (c) => R.list(c, { page: '1', limit: '1' }));
  assert.equal(result.total, '2');
  assert.equal(result.items[0].familyId, '9007199254740994');
  assert.equal(result.items.length, 1);
  await assert.rejects(run(f, (c) => R.list(c, { q: 'test', admin: 'true' })));
});

test('committed request with missing result is unresolved, never re-executed', async () => {
  const f = fixture();
  await create(f);
  f.state.requests[0].result_json = null;
  await assert.rejects(create(f), { code: 'SKU_REQUEST_UNRESOLVED', retryAllowed: false });
  assert.equal(f.state.families.length, 1);
});
test('family list filters by product kind and rejects unknown kinds', async () => {
  const f = fixture();
  await create(f);
  await run(f, (c) => R.list(c, { productKind: 'service' }));
  const count = f.calls.find((x) => x.sql.startsWith('SELECT CAST(COUNT(*) AS CHAR) AS total FROM product_families f') && x.sql.includes('f.product_kind=?'));
  assert.ok(count, 'kind filter applied to the count query');
  assert.ok(count.a.includes('service'));
  await assert.rejects(run(f, (c) => R.list(c, { productKind: 'gift' })), { code: 'SKU_INPUT_INVALID' });
});
test('product page layout v2 accepts text and one gallery block, and rejects anything else', () => {
  const ok = V.contentLayout({ version: 2, attributes: [{ label: ' 適合膚質 ', value: '乾性、敏弱' }],
    sections: [{ title: '產品特色', kind: 'gallery' }, { title: '使用說明', kind: 'text', body: '早晚使用' }] });
  assert.equal(ok.attributes[0].label, '適合膚質');
  assert.equal(V.contentLayout(null), null);
  for (const bad of [
    { version: 1, attributes: [], sections: [] },
    { version: 2, attributes: [], sections: [{ title: 'A', kind: 'gallery' }, { title: 'B', kind: 'gallery' }] },
    { version: 2, attributes: [], sections: [{ title: 'A', kind: 'html', body: '<b>' }] },
    { version: 2, attributes: [], sections: [{ title: 'A', kind: 'text', body: 'x', extra: 1 }] },
    { version: 2, attributes: [{ label: '', value: 'x' }], sections: [] },
  ]) assert.throws(() => V.contentLayout(bad), { code: 'SKU_CONTENT_INVALID' });
  assert.deepEqual(Object.keys(V.familyPatch({ expectedVersion: '3', contentLayout: null })).sort(), ['contentLayout', 'expectedVersion']);
});

test('product page layout keeps 首頁熱門 and 適合膚質 flags in a fixed order and rejects unknown skin types', () => {
  const ok = V.contentLayout({ version: 2, attributes: [], sections: [], featured: true, skinTypes: ['sensitive', 'dry'] });
  assert.deepEqual(ok, { version: 2, attributes: [], sections: [], featured: true, skinTypes: ['dry', 'sensitive'] });
  assert.deepEqual(V.contentLayout({ version: 2, attributes: [], sections: [], featured: false, skinTypes: [] }), { version: 2, attributes: [], sections: [] });
  for (const bad of [
    { version: 2, attributes: [], sections: [], featured: 'yes' },
    { version: 2, attributes: [], sections: [], skinTypes: ['dry', 'dry'] },
    { version: 2, attributes: [], sections: [], skinTypes: ['乾性'] },
    { version: 2, attributes: [], sections: [], skinTypes: 'dry' },
  ]) assert.throws(() => V.contentLayout(bad), { code: 'SKU_CONTENT_INVALID' });
});
test('moving a product to another category updates the family and every SKU row together', async () => {
  const f = fixture(),
    r = await create(f, 'sku-synthetic-create-move-01');
  const move = (b, key = 'sku-synthetic-move-0000001') => run(f, (c) => R.moveCategory(c, r.familyId, b, context(key)));
  const moved = await move({ expectedVersion: '1', divisionId: '2', categoryId: '2' });
  assert.deepEqual([moved.divisionId, moved.categoryId, moved.version], ['2', '2', '2']);
  assert.ok(f.state.products.every((p) => p.category_id === '2' && p.category === '食品分類' && p.sku_version === '2'));
  assert.equal(f.state.audits.at(-1)[1], 'family_category');
  // The same request replays instead of moving twice; a stale version is refused.
  assert.equal((await move({ expectedVersion: '1', divisionId: '2', categoryId: '2' })).replayed, true);
  assert.equal(f.state.families[0].version, '2');
  await assert.rejects(move({ expectedVersion: '1', divisionId: '1', categoryId: '1' }, 'sku-synthetic-move-0000002'), { code: 'SKU_VERSION_CONFLICT' });
  // Same category, treatment category, inactive category and mismatched division are refused without changes.
  await assert.rejects(move({ expectedVersion: '2', divisionId: '2', categoryId: '2' }, 'sku-synthetic-move-0000003'), { code: 'SKU_INPUT_INVALID' });
  await assert.rejects(move({ expectedVersion: '2', divisionId: '3', categoryId: '3' }, 'sku-synthetic-move-0000004'), { code: 'SKU_CATEGORY_KIND_MISMATCH', message: '一般商品不能移到療程分類' });
  await assert.rejects(move({ expectedVersion: '2', divisionId: '1', categoryId: '4' }, 'sku-synthetic-move-0000005'), { code: 'SKU_CATEGORY_CHANGED' });
  await assert.rejects(move({ expectedVersion: '2', divisionId: '1', categoryId: '2' }, 'sku-synthetic-move-0000006'), { code: 'SKU_CATEGORY_CHANGED' });
  await assert.rejects(move({ expectedVersion: '2', divisionId: '1', categoryId: '1', name: 'x' }, 'sku-synthetic-move-0000007'));
  assert.deepEqual([f.state.families[0].category_id, f.state.families[0].version], ['2', '2']);
  assert.ok(f.state.products.every((p) => p.category_id === '2' && p.sku_version === '2'));
});
test('treatments move only among treatment categories', async () => {
  const f = fixture(),
    r = await create(f, 'sku-synthetic-create-move-02');
  Object.assign(f.state.families[0], { product_kind: 'service', division_id: '3', category_id: '3' });
  f.state.categories[5] = { group_id: '3', division_id: '3', is_active: 1, name: '療程分類二' };
  const move = (b, key) => run(f, (c) => R.moveCategory(c, r.familyId, b, context(key)));
  await assert.rejects(move({ expectedVersion: '1', divisionId: '1', categoryId: '1' }, 'sku-synthetic-move-0000011'), { code: 'SKU_CATEGORY_KIND_MISMATCH', message: '療程只能移到療程的分類' });
  const moved = await move({ expectedVersion: '1', divisionId: '3', categoryId: '5' }, 'sku-synthetic-move-0000012');
  assert.deepEqual([moved.divisionId, moved.categoryId], ['3', '5']);
  assert.ok(f.state.products.every((p) => p.category_id === '5' && p.category === '療程分類二'));
});
