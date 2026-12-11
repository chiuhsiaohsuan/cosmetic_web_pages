'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  fs = require('node:fs'),
  path = require('node:path');
const ownedRoot = fs.mkdtempSync(path.resolve(__dirname, '../../tmp/sku-d2b-public-'));
process.env.UPLOAD_ROOT = ownedRoot;
const R = require('../services/sku-public-catalog'),
  { createPublicCatalogRouter } = require('../routes/sku-public'),
  { fixture } = require('./sku-public-memory.cjs');
const settings = { codec: R.cursorCodec(Buffer.alloc(32, 7)), quantityPreviewLimit: 9 };
test.after(() => {
  for (const root of [ownedRoot, ownedRoot + '.sku-private']) {
    assert.ok(
      path.resolve(root).startsWith(path.resolve(__dirname, '../../tmp') + path.sep) &&
        path.basename(root).startsWith('sku-d2b-public-'),
    );
    fs.rmSync(root, { recursive: true, force: true });
  }
});
async function app(t, options = {}) {
  const f = fixture(),
    a = express();
  a.use(
    '/api/v2',
    createPublicCatalogRouter({
      pool: f.pool,
      env: { SKU_CATALOG_READ_ENABLED: 'true' },
      readApproved: options.approved ?? true,
      cursorKey: Buffer.alloc(32, 7),
      quantityPreviewLimit: 9,
    }),
  );
  const server = a.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(
    () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      }),
  );
  const get = (url) => fetch('http://127.0.0.1:' + server.address().port + '/api/v2' + url);
  return { f, get };
}
test('family list aggregates before LIMIT, batches SKU reads, keeps BIGINT strings and pairs prices from one SKU', async () => {
  const f = fixture();
  f.state.assets[1].status = 'attached';
  f.state.media.push({ family_id: f.state.families[0].id, asset_id: '102', sort_order: 0 });
  const p = await R.list({ query: f.query }, {}, settings);
  assert.equal(p.total, '1');
  assert.equal(p.items[0].familyId, '9007199254743001');
  assert.equal(p.items[0].variantCount, 2);
  assert.equal(p.items[0].priceSummary.basisSkuId, '901');
  assert.equal(p.items[0].priceSummary.regular.min, '1200.00');
  assert.equal(p.items[0].priceSummary.member.min, '1080.00');
  assert.equal(p.items[0].priceSummary.kind, 'from');
  assert.deepEqual(p.items[0].mediaUrls, ['/api/v2/catalog/assets/102']);
  assert.equal(f.calls.length, 7); // + the promotions running now and the products' 商品標籤
  assert.match(f.calls[1].sql, /GROUP BY f.id\) a.*ORDER BY.*LIMIT/s);
  assert.ok(!f.calls.some((x) => x.sql.includes('OFFSET')));
});
test('crossed minima produce two ranges without inventing a paired offer', async () => {
  const f = fixture();
  f.state.products[1].member_price = '900.00';
  const p = (await R.family({ query: f.query }, f.state.families[0].id, settings)).priceSummary;
  assert.equal(p.kind, 'range');
  assert.equal(p.paired, false);
  assert.equal(p.basisSkuId, null);
  assert.equal(p.regular.min, '1200.00');
  assert.equal(p.member.min, '900.00');
});
test('same price and single SKU have no redundant from suffix', async () => {
  const f = fixture();
  Object.assign(f.state.products[1], { price: '1200', member_price: '1080.00' });
  assert.equal(
    (await R.family({ query: f.query }, f.state.families[0].id, settings)).priceSummary.kind,
    'single',
  );
  f.state.products.pop();
  assert.equal(
    (await R.family({ query: f.query }, f.state.families[0].id, settings)).variantCount,
    1,
  );
});
test('out-of-stock low prices never become starting price; all sold out returns null money', async () => {
  const f = fixture();
  f.state.products[0].stock = 0;
  let r = await R.family({ query: f.query }, f.state.families[0].id, settings);
  assert.equal(r.priceSummary.regular.min, '4800.00');
  assert.equal(r.skus[0].maxQuantity, 0);
  f.state.products[1].stock = 0;
  r = await R.family({ query: f.query }, f.state.families[0].id, settings);
  assert.equal(r.priceSummary.kind, 'unavailable');
  assert.equal(r.priceSummary.regular, null);
});
test('inactive, private, unmapped taxonomy and unsupported services never appear as public families', async () => {
  for (const field of ['family', 'category', 'group', 'division', 'channel', 'kind']) {
    const f = fixture();
    if (field === 'family') f.state.families[0].status = 'draft';
    if (field === 'category') f.state.categories[0].is_active = 0;
    if (field === 'group') f.state.groups[0].is_active = 0;
    if (field === 'division') f.state.divisions[0].show_in_nav = 0;
    if (field === 'channel')
      f.state.products.forEach((p) => (p.catalog_visibility = 'points_only'));
    if (field === 'kind') f.state.families[0].product_kind = 'service';
    assert.equal((await R.list({ query: f.query }, {}, settings)).items.length, 0);
    await assert.rejects(R.family({ query: f.query }, f.state.families[0].id, settings), {
      status: 404,
    });
  }
});
test('bad prices fail closed instead of silently using another SKU or rounding', async () => {
  for (const value of [null, '-1', '12.501']) {
    const f = fixture();
    f.state.products[0].price = value;
    await assert.rejects(R.list({ query: f.query }, {}, settings), {
      code: 'SKU_CATALOG_DATA_INVALID',
      status: 503,
    });
  }
});
test('staged or nonpublic image IDs are insufficient; inactive SKU image does not leak', async () => {
  const f = fixture();
  await assert.rejects(R.publicAsset({ query: f.query }, '102'), { status: 404 });
  f.state.assets[1].status = 'attached';
  f.state.products[1].variant_asset_id = '102';
  f.state.products[1].status = 'inactive';
  await assert.rejects(R.publicAsset({ query: f.query }, '102'), { status: 404 });
  assert.equal(await R.publicAsset({ query: f.query }, '101'), 'products/public.png');
  f.state.families[0].status = 'draft';
  await assert.rejects(R.publicAsset({ query: f.query }, '101'), { status: 404 });
});
test('a staged variant image falls back to the public main asset without exposing private storedPath', async () => {
  const f = fixture();
  f.state.products[0].variant_asset_id = '102';
  const p = await R.family({ query: f.query }, f.state.families[0].id, settings);
  assert.equal(p.skus[0].imageUrl, '/api/v2/catalog/assets/101');
  assert.ok(!JSON.stringify(p).includes('stored_path'));
  assert.ok(p.skus.every((s) => !Object.hasOwn(s, 'stock') && s.checkoutAllowed === false));
});
test('exact SKU and legacy URL bridge retain identity; foreign/disabled SKUs do not fall back', async () => {
  const f = fixture(),
    c = { query: f.query },
    id = f.state.families[0].id;
  assert.equal((await R.exactSku(c, id, '902', settings)).sku.label, '200ml');
  assert.equal((await R.legacy(c, '902', settings)).selectedSkuId, '902');
  await assert.rejects(R.exactSku(c, id, '999', settings), { status: 404 });
  f.state.products[1].status = 'inactive';
  await assert.rejects(R.legacy(c, '902', settings), { status: 404 });
  f.state.products[0].family_id = null;
  assert.deepEqual(await R.legacy(c, '901', settings), { source: 'legacy', skuId: '901' });
});
test('search/filter/price cursor pagination has no duplicate family or string-ID ordering error', async () => {
  const f = fixture(),
    base = f.state.families[0],
    product = f.state.products[0];
  for (const n of [2, 3]) {
    const id = (BigInt(base.id) + BigInt(n)).toString();
    f.state.families.push({ ...base, id, name: 'Other ' + n });
    f.state.products.push({
      ...structuredClone(product),
      id: 910 + n,
      family_id: id,
      price: '1200',
      member_price: '1080.00',
    });
  }
  const c = { query: f.query },
    first = await R.list(c, { limit: '1', sort: 'price-asc' }, settings),
    second = await R.list(c, { limit: '1', sort: 'price-asc', cursor: first.nextCursor }, settings);
  assert.notEqual(first.items[0].familyId, second.items[0].familyId);
  assert.ok(BigInt(first.items[0].familyId) < BigInt(second.items[0].familyId));
  await assert.rejects(
    R.list(c, { limit: '1', sort: 'price-desc', cursor: first.nextCursor }, settings),
    { code: 'SKU_CURSOR_INVALID' },
  );
  await assert.rejects(
    R.list(c, { limit: '1', sort: 'price-asc', cursor: first.nextCursor + 'tamper' }, settings),
    { code: 'SKU_CURSOR_INVALID' },
  );
  const pages = await Promise.all(
    [1, 2, 3].map((page) => R.list(c, { limit: '1', sort: 'price-asc', page: String(page) }, settings)),
  );
  assert.deepEqual(
    pages.map((p) => p.items[0].familyId),
    [first.items[0].familyId, second.items[0].familyId, pages[2].items[0].familyId],
  );
  assert.equal(new Set(pages.map((p) => p.items[0].familyId)).size, 3);
  assert.equal((await R.list(c, { limit: '1', page: '4' }, settings)).items.length, 0);
  for (const bad of [{ page: '0' }, { page: '1.5' }, { page: 'x' }, { page: '2', cursor: first.nextCursor }])
    await assert.rejects(R.list(c, { limit: '1', sort: 'price-asc', ...bad }, settings), {
      code: 'SKU_QUERY_INVALID',
    });
  assert.equal((await R.list(c, { q: 'SYN-30' }, settings)).total, '3');
  assert.equal((await R.list(c, { q: 'missing' }, settings)).total, '0');
});
test('unapproved division/category and unknown query inputs are explicit errors', async () => {
  const f = fixture(),
    c = { query: f.query };
  await assert.rejects(R.list(c, { division: 'food' }, settings), {
    code: 'SKU_DIVISION_UNAVAILABLE',
  });
  await assert.rejects(R.list(c, { categoryId: '99' }, settings), {
    code: 'SKU_CATEGORY_UNAVAILABLE',
  });
  assert.throws(() => R.options({ member: true }));
  assert.throws(() => R.options({ division: 'invented' }));
});
test('HTTP public read approval cannot be enabled by env, URL, cookies or request bodies', async (t) => {
  const { f, get } = await app(t, { approved: false });
  const c = await get('/catalog/capabilities?demo=true');
  assert.deepEqual(await c.json(), {
    source: 'legacy',
    readEnabled: false,
    checkoutAllowed: false,
  });
  assert.equal((await get('/catalog/families?enabled=true')).status, 503);
  assert.equal(f.connections, 0);
});
test('HTTP missing schema is unavailable, not an empty successful catalog; no write routes exist', async (t) => {
  const { f, get } = await app(t);
  f.state.missingSchema = true;
  const r = await get('/catalog/families');
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'SKU_SCHEMA_NOT_READY');
  assert.equal((await get('/business-divisions')).status, 503);
  assert.ok(
    f.calls.some((x) => x.sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'),
  );
});
test('HTTP public images require an attached public reference and retain no-store', async (t) => {
  const { f, get } = await app(t);
  const privateRoot = ownedRoot + '.sku-private';
  fs.mkdirSync(path.join(privateRoot, 'products'), { recursive: true });
  fs.writeFileSync(
    path.join(privateRoot, 'products/public.png'),
    Buffer.from('89504e470d0a1a0a', 'hex'),
  );
  const image = await get('/catalog/assets/101');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('cache-control'), 'public, max-age=3600'); // same id, same file
  assert.equal((await get('/catalog/assets/102')).headers.get('cache-control'), 'no-store'); // a refusal is never cached
  assert.equal((await get('/catalog/assets/102')).status, 404);
  f.state.families[0].status = 'draft';
  assert.equal((await get('/catalog/assets/101')).status, 404);
});

test('detail projections never send raw BIGINT IDs through the driver', async () => {
  const f = fixture();
  await R.family({ query: f.query }, f.state.families[0].id, settings);
  assert.match(f.calls[0].sql, /^SELECT CAST\(a.family_id AS CHAR\) AS family_id/);
  assert.ok(!f.calls[0].sql.includes('SELECT a.*'));
  assert.equal(f.state.families[0].id, '9007199254743001');
});

test('HTTP families, exact SKUs, divisions and legacy identity use the same read-only contract', async (t) => {
  const { f, get } = await app(t);
  const id = f.state.families[0].id;
  for (const url of [
    '/catalog/families?division=beauty',
    '/catalog/families/' + id,
    '/catalog/families/' + id + '/skus/902',
    '/business-divisions',
    '/catalog/skus/902/family',
  ]) {
    const r = await get(url);
    assert.equal(r.status, 200, url);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.ok(!JSON.stringify(await r.json()).includes('stored_path'));
  }
  assert.equal((await get('/catalog/families/' + id + '/skus/999')).status, 404);
  const before = f.connections;
  const post = await fetch(
    (await get('/catalog/capabilities')).url.replace('/capabilities', '/families'),
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
  );
  assert.equal(post.status, 404);
  assert.equal(f.connections, before);
  assert.ok(f.calls.every((c) => !/^(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i.test(c.sql)));
});

test('quantity disclosure defaults to zero rather than inventing an approved stock or per-order policy', async () => {
  const f = fixture(),
    r = await R.family({ query: f.query }, f.state.families[0].id);
  assert.ok(
    r.skus.every(
      (s) => s.maxQuantity === 0 && !Object.hasOwn(s, 'stock') && s.checkoutAllowed === false,
    ),
  );
  assert.equal(r.availability, 'available');
});

test('explicit member zero and null prices stay distinct', async () => {
  const f = fixture();
  f.state.products[0].member_price = '0.00';
  f.state.products[1].member_price = null;
  const r = await R.family({ query: f.query }, f.state.families[0].id, settings);
  assert.equal(r.skus[0].memberPrice, '0.00');
  assert.equal(r.skus[1].memberPrice, null);
  assert.equal(r.priceSummary.member.min, '0.00');
});

test('LIKE wildcards are escaped and business filtering cannot be inferred from names', async () => {
  const f = fixture();
  await R.list({ query: f.query }, { q: '%_!', division: 'beauty' }, settings);
  const query = f.calls.find((c) => c.sql.includes('AS total'));
  assert.deepEqual(query.args, ['beauty', '%!%!_!!%', '%_!']); // name LIKE (escaped), product number exact
  assert.match(query.sql, /c.division_id=f.division_id/);
  assert.match(query.sql, /g.division_id=f.division_id/);
  assert.match(query.sql, /p.category_id=f.category_id/);
});

test('numeric family sorting and equal-price cursors distinguish IDs 9, 10 and values above MAX_SAFE_INTEGER', async () => {
  const f = fixture(),
    base = f.state.families[0],
    sku = f.state.products[0];
  for (const [id, skuId] of [
    ['9', 911],
    ['10', 912],
  ]) {
    f.state.families.push({ ...base, id });
    f.state.products.push({ ...structuredClone(sku), id: skuId, family_id: id });
  }
  const c = { query: f.query };
  assert.deepEqual(
    (await R.list(c, {}, settings)).items.map((f) => f.familyId),
    ['9007199254743001', '10', '9'],
  );
  const first = await R.list(c, { sort: 'price-asc', limit: '1' }, settings),
    second = await R.list(c, { sort: 'price-asc', limit: '1', cursor: first.nextCursor }, settings);
  assert.equal(first.items[0].familyId, '9');
  assert.equal(second.items[0].familyId, '10');
  assert.ok(f.calls.some((c) => c.sql.includes('family_id>CAST(? AS UNSIGNED)')));
});

test('home-page and skin-type filters read the product page flags; unknown values are rejected', async () => {
  const f = fixture();
  await R.list({ query: f.query }, { featured: '1', skinType: 'dry', division: 'beauty' }, settings);
  const query = f.calls.find((c) => c.sql.includes('AS total'));
  assert.match(query.sql, /JSON_EXTRACT\(f.content_layout,'\$.featured'\)=CAST\('true' AS JSON\)/);
  assert.match(query.sql, /JSON_CONTAINS\(f.content_layout,JSON_QUOTE\(\?\),'\$.skinTypes'\)/);
  assert.deepEqual(query.args, ['beauty', 'dry']);
  for (const bad of [{ featured: 'yes' }, { skinType: 'oily-ish' }])
    await assert.rejects(R.list({ query: f.query }, bad, settings), { code: 'SKU_QUERY_INVALID' });
});

test('shoppers find products by any part of the name, but by product number only in full', async () => {
  const f = fixture(),
    c = { query: f.query };
  const total = async (q) => (await R.list(c, { q }, settings)).total;
  assert.equal(await total('精華'), '1');
  assert.equal(await total('SYN-30'), '1');
  for (const q of ['3', 'SYN', 'SYN-3']) assert.equal(await total(q), '0', q);
  // Chinese text is never compared with the ASCII product_code column (MySQL collation error).
  await R.list(c, { q: '精華' }, settings);
  const chinese = f.calls.filter((x) => x.sql.includes('f.name LIKE')).at(-1);
  assert.ok(!chinese.sql.includes('product_code'));
});

test('行銷活動: every option carries the best promotion price for everyone and for members', async () => {
  const f = fixture();
  const at = (d) => new Date(Date.now() + d * 86400e3).toISOString().replace('T', ' ').replace('Z', '');
  const running = { is_enabled: 1, starts_at: at(-1), ends_at: at(5) };
  f.state.promotions.push(
    { ...running, id: '1', name: '全館 9 折', kind: 'percent_off', scope: 'all', audience: 'all', percent_off_bps: 1000, badge_text: '開幕慶' },
    { ...running, id: '2', name: '會員特價', kind: 'sale_price', scope: 'all', audience: 'members', prices: [{ sku_id: '901', price: 800 }] },
    { ...running, id: '3', name: '還沒開始', kind: 'percent_off', scope: 'all', audience: 'all', percent_off_bps: 5000, starts_at: at(1) },
    { ...running, id: '4', name: '停用', kind: 'percent_off', scope: 'all', audience: 'all', percent_off_bps: 5000, is_enabled: 0 },
  );
  const item = (await R.list({ query: f.query }, {}, settings)).items[0];
  const sku = item.skus.find((s) => s.skuId === '901');
  assert.equal(sku.regularPrice, '1200.00');
  assert.deepEqual(
    [sku.promotion.all.price, sku.promotion.all.percentOff, sku.promotion.all.badgeText, sku.promotion.all.membersOnly],
    ['1080.00', 10, '開幕慶', false],
  );
  assert.deepEqual([sku.promotion.members.price, sku.promotion.members.promotionId, sku.promotion.members.percentOff], ['800.00', '2', 33]);
  // Prices themselves are untouched: the buyer's unit is chosen at the cart from regular / member / these offers.
  assert.equal(item.priceSummary.regular.min, '1200.00');
});

test('行銷活動: no promotions table yet (054 not applied) means no promotions, not an error', async () => {
  const f = fixture();
  const query = async (sql, args) => {
    if (sql.includes('FROM promotions')) throw Object.assign(Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
    return f.query(sql, args);
  };
  const item = (await R.list({ query }, {}, settings)).items[0];
  assert.deepEqual(item.skus[0].promotion, { all: null, members: null });
});

test('前台展示: a product carries its shown 商品標籤, and the list can be filtered by tag', async () => {
  const f = fixture();
  const fam = f.state.families[0].id;
  f.state.tags.push({ id: '1', name: '開幕首選', tone: 'gold', is_active: 1 }, { id: '2', name: '聖誕送禮', tone: 'green', shape: 'pill', is_active: 1 }, { id: '3', name: '停用標籤', tone: 'neutral', is_active: 0 });
  f.state.tagItems.push({ tag_id: '1', family_id: fam }, { tag_id: '2', family_id: fam }, { tag_id: '3', family_id: fam });
  f.state.displayTags.push({ family_id: fam, tag_id: '2' });
  const item = (await R.list({ query: f.query }, {}, settings)).items[0];
  assert.deepEqual(item.tag, { id: '2', name: '聖誕送禮', tone: 'green', shape: 'pill' });
  assert.deepEqual(item.tagIds, ['1', '2']); // a switched-off tag is left out
  assert.equal((await R.list({ query: f.query }, { tag: '1' }, settings)).total, '1');
  assert.equal((await R.list({ query: f.query }, { tag: '3' }, settings)).total, '0');
  await assert.rejects(R.list({ query: f.query }, { tag: 'x' }, settings));
});

test('前台展示: before 056 products simply have no tags', async () => {
  const f = fixture();
  const query = async (sql, args) => {
    if (sql.includes('product_tag')) throw Object.assign(Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
    return f.query(sql, args);
  };
  const item = (await R.list({ query }, {}, settings)).items[0];
  assert.deepEqual([item.tag, item.tagIds], [null, []]);
});

test('搭配優惠 選購頁: the list takes a promotion id (combo) and checks it like other ids', () => {
  const C = require('../services/sku-public-catalog');
  assert.equal(C.options({ combo: '12' }).combo, '12');
  assert.throws(() => C.options({ combo: '1 OR 1=1' }));
  assert.throws(() => C.options({ combo: '0' }));
});

test('060 置頂商品: 預設排序 lists pinned products first in the admin\'s order, then the rest newest first, by page', async () => {
  const f = fixture(), base = f.state.families[0], product = f.state.products[0];
  for (let n = 1; n <= 4; n++) {
    const id = (BigInt(base.id) + BigInt(n)).toString();
    f.state.families.push({ ...base, id, name: 'Other ' + n });
    f.state.products.push({ ...structuredClone(product), id: 920 + n, family_id: id });
  }
  const c = { query: f.query }, ids = (r) => r.items.map((x) => x.familyId.slice(-1));
  // Before 060 (no table) and with no pins: newest first, as before.
  assert.deepEqual(ids(await R.list(c, { sort: 'default', limit: '10' }, settings)), ['5', '4', '3', '2', '1']); // ids end in 1 (base) to 5
  f.state.pins = [];
  const plain = ids(await R.list(c, { sort: 'default', limit: '10' }, settings));
  f.state.pins = [base.id, (BigInt(base.id) + 2n).toString(), '9999'];
  const all = await R.list(c, { sort: 'default', limit: '10' }, settings);
  assert.deepEqual(ids(all), ['1', '3', '5', '4', '2']); // pinned 1 then 3 (9999 is not a listed product), then newest first
  assert.equal(all.total, '5'); assert.equal(all.nextCursor, null);
  assert.equal(new Set(ids(all)).size, 5);
  // Pages split across the pinned head and the tail without gaps or repeats.
  const pages = [];
  for (const page of ['1', '2', '3']) pages.push(...(await R.list(c, { sort: 'default', limit: '2', page }, settings)).items.map((x) => x.familyId));
  assert.deepEqual(pages, all.items.map((x) => x.familyId));
  // A pinned product outside the filter is not shown; price sorts and cursor paging ignore pins.
  assert.deepEqual(ids(await R.list(c, { sort: 'price-asc', limit: '10' }, settings)).length, 5);
  assert.deepEqual(ids(await R.list(c, { limit: '10' }, settings)), plain);
});
