const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os');
const express = require('express'),
  sharp = require('sharp'),
  cookieParser = require('cookie-parser');
let root, server, origin, rows, snapshot, mode, queryCount, releases;
const query = async (sql, args = []) => {
  queryCount++;
  if (mode === 'missing') throw Object.assign(Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
  if (sql.startsWith('SELECT CAST(id'))
    return [
      [...rows]
        .filter((x) => !sql.includes('WHERE is_active') || x.is_active)
        .sort((a, b) => a.sort_order - b.sort_order || Number(a.id) - Number(b.id)),
    ];
  if (sql.includes('FOR UPDATE'))
    return [rows.filter((r) => r.id === args[0]).map((r) => ({ ...r }))];
  if (sql.startsWith('INSERT')) {
    rows.push({
      id: '6',
      image_path: args[0],
      alt_text: args[1],
      sort_order: args[2],
      is_active: args[3],
      version: 1,
    });
    return [{ insertId: 6 }];
  }
  if (sql.includes('LAST_INSERT_ID')) return [[{ id: '6' }]];
  if (mode === 'sql-error') throw Error('synthetic failure');
  if (sql.startsWith('UPDATE home_banners SET sort_order=')) {
    if (mode === 'reorder-fail' && args[2] === '1') throw Error('synthetic partial failure');
    const row = rows.find((r) => r.id === args[2]);
    row.sort_order = args[0];
    row.version++;
    row.updated_by = args[1];
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('UPDATE')) {
    Object.assign(
      rows.find((r) => r.id === args[5]),
      {
        image_path: args[0],
        alt_text: args[1],
        sort_order: args[2],
        is_active: args[3],
        version: 2,
      },
    );
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('DELETE')) {
    rows = rows.filter((r) => r.id !== args[0]);
    return [{ affectedRows: 1 }];
  }
  throw Error('Unexpected SQL: ' + sql);
};
test.before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'home-banners-'));
  process.env.UPLOAD_ROOT = root;
  const pool = {
    query,
    getConnection: async () => ({
      query,
      beginTransaction: async () => {
        snapshot = structuredClone(rows);
      },
      commit: async () => {
        if (mode === 'unknown') throw Error('lost acknowledgement');
      },
      rollback: async () => {
        rows = snapshot;
      },
      release() {
        releases++;
      },
    }),
  };
  const auth = (req, res, next) => {
    if (!req.get('X-Test-Role')) return res.sendStatus(401);
    req.user = { id: 9 };
    next();
  };
  const admin = (req, res, next) =>
    req.get('X-Test-Role') === 'admin' ? next() : res.sendStatus(403);
  const routers = require('../routes/homeBanners').createHomeBannerRouters({
    pool,
    verifyToken: auth,
    verifyAdmin: admin,
  });
  const app = express();
  app.use(express.json(), cookieParser(), require('../middleware/csrf'));
  app.use('/api/home-banners', routers.publicRouter);
  app.use('/api/admin/home-banners', routers.admin);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.beforeEach(() => {
  rows = [
    {
      id: '1',
      image_path: '2026海報(1).png',
      alt_text: 'current',
      sort_order: 10,
      is_active: 1,
      version: 1,
    },
    {
      id: '2',
      image_path: '2026海報(2).png',
      alt_text: 'draft',
      sort_order: 0,
      is_active: 0,
      version: 1,
    },
  ];
  mode = 'normal';
  queryCount = 0;
  releases = 0;
});
test.after(async () => {
  await new Promise((r) => server.close(r));
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('home-banners-'));
  await fs.rm(root, { recursive: true, force: true });
});
async function request(method = 'GET', url = '/api/admin/home-banners', data, options = {}) {
  const csrf = 'a'.repeat(64),
    headers = {
      ...(options.role === null ? {} : { 'X-Test-Role': options.role || 'admin' }),
      Cookie: 'csrf=' + csrf,
      ...(!options.noCsrf ? { 'X-CSRF-Token': csrf } : {}),
    };
  let body;
  if (options.image) {
    body = new FormData();
    for (const [k, v] of Object.entries(data || {})) body.set(k, String(v));
    body.set(
      'image',
      new Blob(
        [
          options.bytes ||
            (await sharp({ create: { width: options.width || 8, height: 4, channels: 3, background: '#31533c' } })
              .png()
              .toBuffer()),
        ],
        { type: options.mime || 'image/png' },
      ),
      'test.png',
    );
  } else if (data) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(data);
  }
  const r = await fetch(origin + url, { method, headers, body });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const payload = (extra = {}) => ({
  alt: 'New banner',
  sortOrder: 5,
  active: true,
  version: 1,
  ...extra,
});
const stored = async () => {
  try {
    return await fs.readdir(path.join(root, 'home-banners'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
};
test('public list only returns active banners with stable sort order; admin sees drafts', async () => {
  assert.deepEqual(
    (await request('GET', '/api/home-banners', null, { role: null })).body.items.map((x) => x.id),
    ['1'],
  );
  assert.deepEqual(
    (await request()).body.items.map((x) => x.id),
    ['2', '1'],
  );
  rows.forEach((r) => (r.is_active = 0));
  assert.deepEqual((await request('GET', '/api/home-banners')).body.items, []);
});
test('admin authentication and authorization precede SQL and image parsing', async () => {
  assert.equal((await request('GET', undefined, null, { role: null })).status, 401);
  assert.equal(
    (await request('POST', undefined, payload(), { role: 'member', image: true })).status,
    403,
  );
  assert.equal(queryCount, 0);
});
test('CSRF protects mutations before SQL', async () => {
  assert.equal((await request('POST', undefined, payload(), { noCsrf: true })).status, 403);
  assert.equal(queryCount, 0);
});
test('upload creates reencoded image and metadata together', async () => {
  const r = await request('POST', undefined, payload(), { image: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.id, '6');
  assert.match(rows.at(-1).image_path, /^home-banners\/[a-f0-9-]+\.webp$/);
  assert.equal(rows.at(-1).sort_order, 5);
  const saved = await sharp(await fs.readFile(path.join(root, rows.at(-1).image_path))).metadata();
  assert.equal(saved.format, 'webp');
  assert.equal(saved.width, 8);
  assert.equal(releases, 1);
});
test('large banner upload is shrunk to 1920 on its longest side, keeping its shape', async () => {
  const r = await request('POST', undefined, payload(), { image: true, width: 3840 });
  assert.equal(r.status, 201);
  const saved = await sharp(await fs.readFile(path.join(root, rows.at(-1).image_path))).metadata();
  assert.deepEqual([saved.format, saved.width, saved.height], ['webp', 1920, 2]);
});
test('editing order and unpublishing preserves image without trusting client paths', async () => {
  const r = await request(
    'PUT',
    '/api/admin/home-banners/1',
    payload({ active: false, image_path: '../forged.png' }),
  );
  assert.equal(r.status, 200);
  assert.equal(rows[0].image_path, '2026海報(1).png');
  assert.equal(rows[0].is_active, false);
  assert.equal(rows[0].version, 2);
});
test('stale version and missing row do not overwrite data', async () => {
  assert.equal(
    (await request('PUT', '/api/admin/home-banners/1', payload({ version: 7 }))).status,
    409,
  );
  assert.equal((await request('PUT', '/api/admin/home-banners/99', payload())).status, 404);
  assert.equal(rows[0].alt_text, 'current');
});
test('delete requires version and removes only selected banner', async () => {
  assert.equal((await request('DELETE', '/api/admin/home-banners/1', {})).status, 400);
  assert.equal((await request('DELETE', '/api/admin/home-banners/1', { version: 1 })).status, 200);
  assert.deepEqual(
    rows.map((r) => r.id),
    ['2'],
  );
});
test('invalid fields and missing image cannot create a banner', async () => {
  for (const data of [
    payload({ alt: '' }),
    payload({ sortOrder: -1 }),
    payload({ sortOrder: 1.2 }),
    payload({ active: 'yes' }),
    payload({ alt: 'a'.repeat(151) }),
  ])
    assert.equal((await request('POST', undefined, data)).status, 400);
  assert.equal((await request('POST', undefined, payload())).status, 400);
  assert.equal(rows.length, 2);
});
test('malformed and SVG images are rejected before SQL', async () => {
  assert.equal(
    (await request('POST', undefined, payload(), { image: true, bytes: Buffer.from('not png') }))
      .status,
    400,
  );
  assert.equal(
    (
      await request('POST', undefined, payload(), {
        image: true,
        mime: 'image/svg+xml',
        bytes: Buffer.from('<svg/>'),
      })
    ).status,
    400,
  );
  assert.equal(queryCount, 0);
});
test('known SQL failure rolls back and cleans new upload', async () => {
  const before = await stored();
  mode = 'sql-error';
  assert.equal(
    (await request('PUT', '/api/admin/home-banners/1', payload(), { image: true })).status,
    500,
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(await stored(), before);
  assert.equal(rows[0].image_path, '2026海報(1).png');
  assert.equal(releases, 1);
});
test('COMMIT UNKNOWN keeps uploaded file and does not retry', async () => {
  mode = 'unknown';
  const r = await request('POST', undefined, payload(), { image: true });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'COMMIT_UNKNOWN');
  assert.equal(rows.length, 3);
  assert.ok((await stored()).includes(path.basename(rows[2].image_path)));
  assert.equal(releases, 1);
});
test('unprovisioned schema returns explicit 503 and no fabricated admin data', async () => {
  mode = 'missing';
  const r = await request();
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'BANNER_SCHEMA_NOT_READY');
  assert.equal(r.body.items, undefined);
});
test('replacement removes the previous managed image only after successful commit', async () => {
  assert.equal((await request('POST', undefined, payload(), { image: true })).status, 201);
  const previous = rows.find((r) => r.id === '6').image_path;
  assert.equal(
    (await request('PUT', '/api/admin/home-banners/6', payload(), { image: true })).status,
    200,
  );
  const current = rows.find((r) => r.id === '6').image_path;
  assert.notEqual(current, previous);
  await fs.access(path.join(root, current));
  await assert.rejects(fs.access(path.join(root, previous)), { code: 'ENOENT' });
});
test('oversize image is rejected before database writes', async () => {
  const r = await request('POST', undefined, payload(), {
    image: true,
    bytes: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  assert.equal(r.status, 413);
  assert.equal(queryCount, 0);
});
const orderBody = () => ({
  items: [
    { id: '2', version: 1 },
    { id: '1', version: 1 },
  ],
});
test('batch reorder updates all positions and versions in one transaction without changing images or visibility', async () => {
  const r = await request('PUT', '/api/admin/home-banners/reorder', orderBody());
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.items, [
    { id: '2', sortOrder: 10, version: 2 },
    { id: '1', sortOrder: 20, version: 2 },
  ]);
  assert.equal(rows[0].image_path, '2026海報(1).png');
  assert.equal(rows[1].is_active, 0);
  assert.equal(rows[0].updated_by, 9);
  assert.equal(releases, 1);
  assert.deepEqual(
    (await request()).body.items.map((r) => r.id),
    ['2', '1'],
  );
});
test('failure after first reorder update rolls back the entire batch', async () => {
  mode = 'reorder-fail';
  const before = structuredClone(rows);
  assert.equal((await request('PUT', '/api/admin/home-banners/reorder', orderBody())).status, 500);
  assert.deepEqual(rows, before);
  assert.equal(releases, 1);
});
test('reorder rejects duplicates, partial lists, and stale versions', async () => {
  const before = structuredClone(rows);
  for (const [data, status] of [
    [{ items: [] }, 400],
    [
      {
        items: [
          { id: '1', version: 1 },
          { id: '1', version: 1 },
        ],
      },
      400,
    ],
    [{ items: [{ id: '1', version: 1 }] }, 409],
    [
      {
        items: [
          { id: '2', version: 7 },
          { id: '1', version: 1 },
        ],
      },
      409,
    ],
    [{ items: [null] }, 400],
  ]) {
    assert.equal((await request('PUT', '/api/admin/home-banners/reorder', data)).status, status);
    assert.deepEqual(rows, before);
  }
});
test('reorder cannot bypass admin authentication or CSRF', async () => {
  for (const [options, status] of [
    [{ role: null }, 401],
    [{ role: 'member' }, 403],
    [{ noCsrf: true }, 403],
  ])
    assert.equal(
      (await request('PUT', '/api/admin/home-banners/reorder', orderBody(), options)).status,
      status,
    );
  assert.equal(queryCount, 0);
});
test('unknown reorder commit is never retried and remains queryable', async () => {
  mode = 'unknown';
  const r = await request('PUT', '/api/admin/home-banners/reorder', orderBody());
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'COMMIT_UNKNOWN');
  assert.equal(queryCount, 3);
  assert.equal(rows[0].version, 2);
  assert.equal(releases, 1);
  mode = 'normal';
  assert.deepEqual(
    (await request()).body.items.map((r) => r.id),
    ['2', '1'],
  );
});
test('後台 flags a large picture uploaded before compression, so it can be uploaded again', async () => {
  await fs.mkdir(path.join(root, 'home-banners'), { recursive: true });
  await fs.writeFile(path.join(root, 'home-banners', 'old-big.png'), Buffer.alloc(1500 * 1024));
  await fs.writeFile(path.join(root, 'home-banners', 'old-small.png'), Buffer.alloc(700 * 1024));
  await fs.writeFile(path.join(root, 'home-banners', 'new.webp'), Buffer.alloc(1500 * 1024));
  rows.push(
    { id: '3', image_path: 'home-banners/old-big.png', alt_text: 'big', sort_order: 20, is_active: 1, version: 1 },
    { id: '4', image_path: 'home-banners/old-small.png', alt_text: 'small', sort_order: 30, is_active: 1, version: 1 },
    { id: '5', image_path: 'home-banners/new.webp', alt_text: 'webp', sort_order: 40, is_active: 1, version: 1 },
  );
  const items = (await request()).body.items;
  assert.deepEqual(items.map((x) => [x.id, x.largeBytes]), [['2', null], ['1', null], ['3', 1500 * 1024], ['4', null], ['5', null]]);
  const shown = (await request('GET', '/api/home-banners', null, { role: null })).body.items;
  assert.ok(shown.every((x) => !('largeBytes' in x)), 'the public list says nothing about files');
});
