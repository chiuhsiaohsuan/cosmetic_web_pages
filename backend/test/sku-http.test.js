'use strict';
// Real Express/JWT/auth/CSRF, terminal SQL Mock and task-owned temporary upload directory.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  cookies = require('cookie-parser'),
  jwt = require('jsonwebtoken'),
  fs = require('node:fs/promises'),
  syncFs = require('node:fs'),
  path = require('node:path'),
  sharp = require('sharp');
const { fixture, body, sku } = require('./sku-memory.cjs');
const root = path.resolve(__dirname, '../../tmp');
syncFs.mkdirSync(root, { recursive: true });
const uploadRoot = syncFs.mkdtempSync(path.join(root, 'sku-d2a-uploads-'));
process.env.UPLOAD_ROOT = uploadRoot;
const dbId = require.resolve('../db');
require.cache[dbId] = {
  id: dbId,
  filename: dbId,
  loaded: true,
  exports: {
    query() {
      throw Error('real DB forbidden');
    },
  },
};
const { createVerifyToken } = require('../middleware/verifyToken'),
  verifyAdmin = require('../middleware/verifyAdmin'),
  csrf = require('../middleware/csrf'),
  { createSkuAdminRouter } = require('../routes/sku-catalog');
const secret = 'synthetic-sku-http-only-secret',
  tokenFor = (id, role = 'admin') => jwt.sign({ id, role, auth_version: 1 }, secret),
  csrfValue = 'a'.repeat(64),
  prefix = '/api/v2/admin/catalog';
const env = {
  SKU_ADMIN_WRITE_ENABLED: 'true',
  SKU_CATALOG_READ_ENABLED: 'true',
  SKU_INVENTORY_ADJUST_ENABLED: 'true',
};
async function app(t, options = {}) {
  const f = fixture(),
    app = express();
  const database = {
    query(_sql, args, cb) {
      cb(null, [
        {
          status: 'active',
          is_deleted: 0,
          role: Number(args[0]) === 9 ? 'member' : 'admin',
          auth_version: 1,
        },
      ]);
    },
  };
  app.use(express.json(), cookies(), csrf);
  app.use('/uploads', express.static(uploadRoot));
  app.use(
    prefix,
    createSkuAdminRouter({
      pool: f.pool,
      verifyToken: createVerifyToken({ database, enabled: () => true, secret: () => secret }),
      verifyAdmin,
      env: options.env ?? env,
      executionApproved: options.approved ?? true,
      canAdjustStock: (u) => u.id === 7,
      now: () => new Date('2026-10-27T00:00:00Z'),
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(
    () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      }),
  );
  async function request(method, url, b, options = {}) {
    const headers = {
      Cookie:
        (options.id === null
          ? ''
          : 'token=' + tokenFor(options.id ?? 7, options.claimRole) + '; ') +
        'csrf=' +
        csrfValue,
      ...(options.csrf === false ? {} : { 'X-CSRF-Token': csrfValue }),
      'Idempotency-Key': options.key || 'sku-http-request-000001',
    };
    if (!(b instanceof FormData)) headers['Content-Type'] = 'application/json';
    const res = await fetch('http://127.0.0.1:' + server.address().port + prefix + url, {
      method,
      headers,
      body: b === undefined ? undefined : b instanceof FormData ? b : JSON.stringify(b),
    });
    return { status: res.status, body: await res.json() };
  }
  return { f, request, origin: 'http://127.0.0.1:' + server.address().port };
}
test.after(async () => {
  assert.ok(
    uploadRoot.startsWith(root + path.sep) &&
      path.basename(uploadRoot).startsWith('sku-d2a-uploads-'),
  );
  await fs.rm(uploadRoot, { recursive: true, force: true });
  const privateRoot = uploadRoot + '.sku-private';
  assert.ok(
    privateRoot.startsWith(root + path.sep) &&
      path.basename(privateRoot).startsWith('sku-d2a-uploads-'),
  );
  await fs.rm(privateRoot, { recursive: true, force: true });
});
test('SKU admin uses real JWT/database role and CSRF, never client userId/admin claims', async (t) => {
  const { f, request } = await app(t);
  assert.equal((await request('POST', '/families', body(), { id: null })).status, 401);
  assert.equal(
    (await request('POST', '/families', body(), { id: 9, claimRole: 'admin' })).status,
    403,
  );
  assert.equal((await request('POST', '/families', body(), { csrf: false })).status, 403);
  assert.equal(f.connections, 0);
  assert.equal((await request('POST', '/families', { ...body(), actor: 8 })).status, 400);
});
test('all flags default OFF; even true flags cannot bypass sealed production execution approval', async (t) => {
  const a = await app(t, { env: {} });
  assert.equal((await a.request('POST', '/families', body())).body.code, 'SKU_DISABLED');
  assert.equal(a.f.connections, 0);
  const b = await app(t, { approved: false });
  assert.equal(
    (await b.request('POST', '/families?demo=true', body())).body.code,
    'SKU_EXECUTION_NOT_APPROVED',
  );
  assert.equal(b.f.connections, 0);
});
test('enabled Mock rejects absent schema and obsolete INT price schema rather than partial data', async (t) => {
  const { f, request } = await app(t);
  for (const mode of ['schemaMissing', 'wrongPriceType']) {
    f[mode] = true;
    const response = await request('POST', '/families', body());
    assert.equal(response.status, 503);
    assert.equal(response.body.code, 'SKU_SCHEMA_NOT_READY');
    assert.equal(f.state.families.length, 0);
    f[mode] = false;
  }
});
test('HTTP family and SKU DTO preserve BIGINT strings; replay works and stale prices conflict', async (t) => {
  const { request } = await app(t);
  const first = await request('POST', '/families', body());
  assert.equal(first.status, 200);
  const id = first.body.familyId;
  assert.equal(id, '9007199254740993');
  assert.equal(
    (await request('POST', '/families', body(), { key: 'SKU-HTTP-REQUEST-000001' })).body.replayed,
    true,
  );
  const patch = {
    ...sku(),
    regularPrice: '1000.00',
    memberPrice: '900.00',
    expectedFamilyVersion: '1',
    expectedSkuVersion: '1',
  };
  delete patch.initialStock;
  assert.equal(
    (
      await request('PATCH', '/families/' + id + '/skus/701', patch, {
        key: 'sku-http-patch-000001',
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await request('PATCH', '/families/' + id + '/skus/701', patch, {
        key: 'sku-http-patch-000002',
      })
    ).status,
    409,
  );
  const dto = await request('GET', '/families/' + id);
  assert.equal(dto.body.skus[0].stockVersion, '0');
  assert.equal(dto.body.skus[0].regularPrice, '1000.00');
});
test('unknown commit does not retry; request lookup is owner-scoped and not_found is not permission to retry', async (t) => {
  const { f, request } = await app(t);
  f.unknown = true;
  const r = await request('POST', '/families', body());
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'SKU_COMMIT_UNKNOWN');
  assert.equal(r.body.retryAllowed, false);
  assert.equal(f.commitCalls, 1);
  assert.equal(
    (await request('GET', '/requests/sku-http-request-000001')).body.status,
    'committed',
  );
  const other = await request('GET', '/requests/sku-http-request-000001', undefined, { id: 8 });
  assert.deepEqual(other.body, { status: 'not_found', retryAllowed: false });
});

test('admin list, partial metadata and reorder HTTP contracts keep stock untouched', async (t) => {
  const { request } = await app(t);
  const created = await request('POST', '/families', body()),
    id = created.body.familyId;
  const list = await request('GET', '/families?page=1&limit=20');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, '1');
  assert.equal(
    (
      await request(
        'PATCH',
        '/families/' + id,
        { name: 'Rename', expectedVersion: '1' },
        { key: 'sku-http-rename-00001' },
      )
    ).status,
    200,
  );
  const sorted = await request(
    'PUT',
    '/families/' + id + '/sku-order',
    { expectedVersion: '2', skuIds: ['702', '701'] },
    { key: 'sku-http-sort-000001' },
  );
  assert.equal(sorted.status, 200);
  assert.deepEqual(
    sorted.body.skus.map((x) => x.skuId),
    ['702', '701'],
  );
  assert.ok(sorted.body.skus.every((x) => x.stock === 0 && x.stockVersion === '0'));
});

test('an existing request without a result is unresolved over HTTP and never treated as a successful retry', async (t) => {
  const { f, request } = await app(t);
  await request('POST', '/families', body());
  f.state.requests[0].result_json = null;
  const blocked = await request('POST', '/families', body());
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.code, 'SKU_REQUEST_UNRESOLVED');
  assert.equal(blocked.body.retryAllowed, false);
  assert.deepEqual((await request('GET', '/requests/sku-http-request-000001')).body, {
    status: 'unresolved',
    retryAllowed: false,
  });
  assert.equal(f.state.families.length, 1);
});
test('stock adjustment has independent permission, key namespace, version and unknown lookup path', async (t) => {
  const { f, request } = await app(t);
  await request('POST', '/families', body());
  const change = { delta: 2, reason: '合成配置', expectedStockVersion: '0' };
  assert.equal(
    (await request('POST', '/skus/701/stock-adjustments', change, { id: 8 })).status,
    403,
  );
  f.unknown = true;
  const r = await request('POST', '/skus/701/stock-adjustments', change, {
    key: 'sku-stock-http-00001',
  });
  assert.equal(r.body.code, 'SKU_COMMIT_UNKNOWN');
  assert.ok(r.body.lookupPath.endsWith('?inventory=true'));
  assert.equal(
    (await request('GET', '/requests/sku-stock-http-00001?inventory=true')).body.result.after,
    2,
  );
  assert.equal(f.state.families[0].version, '1');
});
test('service kinds/metadata stock/positive initial stocks/activation remain rejected', async (t) => {
  const { f, request } = await app(t);
  for (const productKind of ['appointment_service', 'service_package', 'manual_review'])
    assert.equal(
      (
        await request(
          'POST',
          '/families',
          { ...body(), productKind },
          { key: 'sku-kind-' + productKind.replaceAll('_', '-') + '-000001' },
        )
      ).status,
      409,
    );
  assert.equal(
    (await request('POST', '/families', { ...body(), skus: [{ ...sku(), initialStock: 4 }] }))
      .status,
    409,
  );
  assert.equal((await request('POST', '/families', { ...body(), status: 'active' })).status, 409);
  assert.equal(f.state.families.length, 0);
});
test('real upload pipeline keeps unknown staged images private, authorizes preview and cleans only proven-unused files', async (t) => {
  const { f, request, origin } = await app(t);
  const buffer = await sharp({
    create: { width: 2, height: 2, channels: 3, background: '#dde5da' },
  })
    .png()
    .toBuffer();
  const form = () => {
    const data = new FormData();
    data.append('image', new Blob([buffer], { type: 'image/png' }), 'fixture.png');
    return data;
  };
  const names = async () => {
    await new Promise((r) => setTimeout(r, 30));
    return fs.readdir(path.join(uploadRoot + '.sku-private', 'products')).catch(() => []);
  };
  f.unknown = true;
  const unknown = await request('POST', '/assets', form(), { key: 'sku-image-http-00001' });
  assert.equal(unknown.body.code, 'SKU_COMMIT_UNKNOWN');
  assert.equal((await names()).length, 1);
  const lookup = await request('GET', '/requests/sku-image-http-00001');
  assert.equal(lookup.body.result.status, 'staged');
  const file = lookup.body.result;
  assert.equal((await fetch(origin + '/uploads/' + file.storedPath)).status, 404);
  assert.equal((await fetch(origin + prefix + '/assets/' + file.assetId)).status, 401);
  assert.equal(
    (
      await fetch(origin + prefix + '/assets/' + file.assetId, {
        headers: { Cookie: 'token=' + tokenFor(8) },
      })
    ).status,
    404,
  );
  const preview = await fetch(origin + prefix + '/assets/' + file.assetId, {
    headers: { Cookie: 'token=' + tokenFor(7) },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  assert.match(preview.headers.get('content-type'), /image\/png/);
  assert.equal((await preview.arrayBuffer()).byteLength, buffer.byteLength);
  assert.equal((await fs.readdir(path.join(uploadRoot, 'products')).catch(() => [])).length, 0);
  assert.equal(
    (await request('POST', '/assets', form(), { key: 'sku-image-http-00001' })).body.replayed,
    true,
  );
  assert.equal((await names()).length, 1);
  f.failSql = /INSERT INTO product_media_assets/;
  assert.equal(
    (await request('POST', '/assets', form(), { key: 'sku-image-http-00002' })).body.outcome,
    'rolled_back',
  );
  assert.equal((await names()).length, 1);
});

test('PUT /families/:id/category moves a product and explains a refused move', async (t) => {
  const { request } = await app(t);
  const id = (await request('POST', '/families', body())).body.familyId;
  const moved = await request('PUT', '/families/' + id + '/category', { expectedVersion: '1', divisionId: '2', categoryId: '2' }, { key: 'sku-http-move-0000001' });
  assert.equal(moved.status, 200);
  assert.deepEqual([moved.body.divisionId, moved.body.categoryId, moved.body.version], ['2', '2', '2']);
  const refused = await request('PUT', '/families/' + id + '/category', { expectedVersion: '2', divisionId: '3', categoryId: '3' }, { key: 'sku-http-move-0000002' });
  assert.deepEqual([refused.status, refused.body.code, refused.body.message], [409, 'SKU_CATEGORY_KIND_MISMATCH', '一般商品不能移到療程分類']);
});
