'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../services/storefront');

// Every bad input must be refused before any SQL runs.
const noDb = { query: async () => { throw Error('no SQL expected'); } };
const block = { placement: 'side_card', kicker: '專人協助', title: 'LINE 客服', body: '今天配送或明日急單', linkUrl: 'https://line.me/R/ti/p/@example', linkLabel: '加入好友', sortOrder: 1, active: true };

test('商品標籤 need a name, a tone and plain values', async () => {
  for (const bad of [
    { name: '', tone: 'green', sortOrder: 0, showInNav: true, active: true },
    { name: '一二三四五六七八九十一二三四五六七八九十一', tone: 'green', sortOrder: 0, showInNav: true, active: true }, // 21 chars
    { name: '開幕首選', tone: 'red', sortOrder: 0, showInNav: true, active: true },
    { name: '開幕首選', tone: 'gold', sortOrder: -1, showInNav: true, active: true },
    { name: '<b>', tone: 'gold', sortOrder: 0, showInNav: true, active: true },
    { name: '開幕首選', tone: 'gold', sortOrder: 0, showInNav: 'yes', active: true },
  ])
    await assert.rejects(S.createTag(noDb, bad), { code: 'STOREFRONT_INVALID' }, JSON.stringify(bad));
  await assert.rejects(S.updateTag(noDb, '1', { name: '開幕首選', tone: 'gold', sortOrder: 0, showInNav: true, active: true }), /版本/);
});

test('the tag shown on a card must be one of the product\'s tags', async () => {
  await assert.rejects(S.setProductTags(noDb, '7', { tagIds: ['1'], displayTagId: '2' }), /標籤之一/);
  await assert.rejects(S.setProductTags(noDb, '7', { tagIds: Array.from({ length: 11 }, (_, i) => String(i + 1)) }), /最多 10/);
  await assert.rejects(S.setProductTags(noDb, '7', { tagIds: ['x'] }), { code: 'STOREFRONT_INVALID' });
});

test('display blocks: links are site paths or https only; quick links need one; time windows make sense', async () => {
  for (const linkUrl of ['javascript:alert(1)', '//evil.example', 'http://plain.example', 'https://a b', '/ok"x'])
    await assert.rejects(S.createBlock(noDb, { ...block, linkUrl }), /連結/, linkUrl);
  await assert.rejects(S.createBlock(noDb, { ...block, placement: 'quick_link', linkUrl: '' }), /網址/);
  await assert.rejects(S.createBlock(noDb, { ...block, placement: 'popup' }), /顯示位置/);
  await assert.rejects(S.createBlock(noDb, { ...block, title: '' }), /標題/);
  await assert.rejects(S.createBlock(noDb, { ...block, startsAt: '2026-12-10T00:00:00+08:00', endsAt: '2026-12-09T00:00:00+08:00' }), /結束時間/);
  await assert.rejects(S.createBlock(noDb, { ...block, startsAt: '2026-12-10 00:00' }), /開始時間/); // no time zone
});

test('the storefront shows nothing (and never fails) before 056 is applied', async () => {
  const missing = { query: async () => { throw Object.assign(Error('missing'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await S.publicContent(missing), { tags: [], links: [], banners: [], sideCards: [], catalog: null });
  assert.deepEqual([...(await S.tagsForFamilies(missing, ['1']))], []);
});

test('057: ten colours and four styles; an old client without a style keeps the ribbon', async () => {
  assert.equal(S.TONES.length, 10);
  assert.deepEqual(S.SHAPES, ['ribbon', 'label', 'pill', 'outline']);
  await assert.rejects(S.createTag(noDb, { name: '開幕首選', tone: 'rose', shape: 'circle', sortOrder: 0, showInNav: true, active: true }), /樣式/);
  const sql = [];
  const db = { query: async (q, args) => { sql.push([q, args]); return q.startsWith('INSERT') ? [{ insertId: 5 }] : [[{ id: 5, name: '開幕首選', tone: 'rose', shape: 'ribbon', sort_order: 1, show_in_nav: 1, is_active: 1, version: '1' }]]; } };
  const t = await S.createTag(db, { name: '開幕首選', tone: 'rose', sortOrder: 1, showInNav: true, active: true });
  assert.equal(sql[0][1][2], 'ribbon');
  assert.equal(t.shape, 'ribbon');
});

test('批次套用: checks input first, adds the tag, and shows it only where no tag is shown yet', async () => {
  await assert.rejects(S.bulkProductTag(noDb, '1', { action: 'swap', familyIds: ['7'] }), /加上或移除/);
  await assert.rejects(S.bulkProductTag(noDb, '1', { action: 'add', familyIds: [] }), /1～200/);
  await assert.rejects(S.bulkProductTag(noDb, '1', { action: 'add', familyIds: ['x'] }), /1～200/);
  const sql = [];
  const db = { query: async (q, args) => {
    sql.push([q.replace(/\s+/g, ' '), args]);
    if (q.startsWith('SELECT id FROM product_tags')) return [[{ id: 1 }]];
    if (q.includes('FROM product_families')) return [[{ id: '7' }, { id: '8' }, { id: '9' }]];
    if (q.includes('GROUP BY family_id')) return [[{ id: '7', n: 1, has: 1 }, { id: '8', n: 2, has: 0 }]];
    if (q.includes('FROM product_family_display_tags')) return [[{ id: '8' }]];
    return [{ affectedRows: 1 }];
  } };
  assert.deepEqual(await S.bulkProductTag(db, '1', { action: 'add', familyIds: ['7', '8', '9', '9'] }), { changed: 2, shown: 2 });
  const inserts = sql.filter(([q]) => q.startsWith('INSERT'));
  assert.deepEqual(inserts[0][1][0], [['1', '8'], ['1', '9']]); // 7 already had it
  assert.deepEqual(inserts[1][1][0], [['7', '1'], ['9', '1']]); // 8 keeps the tag it shows
  const full = { query: async (q) => (q.includes('GROUP BY') ? [[{ id: '7', n: 10, has: 0 }]] : q.includes('product_families') ? [[{ id: '7' }]] : [[{ id: 1 }]]) };
  await assert.rejects(S.bulkProductTag(full, '1', { action: 'add', familyIds: ['7'] }), /已有 10 個標籤/);
});

test('the storefront shows no tags (and never fails) before 057 is applied', async () => {
  const old = { query: async () => { throw Object.assign(Error('Unknown column shape'), { code: 'ER_BAD_FIELD_ERROR' }); } };
  assert.deepEqual([...(await S.tagsForFamilies(old, ['1']))], []);
});

test('批次移除: products that showed the tag show their first remaining tag', async () => {
  const sql = [];
  const db = { query: async (q, args) => {
    sql.push([q.replace(/\s+/g, ' '), args]);
    if (q.startsWith('SELECT id FROM product_tags')) return [[{ id: 2 }]];
    if (q.includes('FROM product_families')) return [[{ id: '7' }, { id: '8' }]];
    if (q.includes('FROM product_tag_items i JOIN product_tags t')) return [[{ family_id: '7', tag_id: '1' }]];
    return [{ affectedRows: 2 }];
  } };
  assert.deepEqual(await S.bulkProductTag(db, '2', { action: 'remove', familyIds: ['7', '8'] }), { changed: 2, shown: 1 });
  assert.deepEqual(sql.at(-1)[1][0], [['7', '1']]);
});

test('059: 小卡片 take one built-in icon or one uploaded picture; only links belong to a 選購指南 section', async () => {
  await assert.rejects(S.createBlock(noDb, { ...block, icon: 'skull' }), /圖示/);
  await assert.rejects(S.createBlock(noDb, { ...block, image: '/uploads/products/x.png' }), /圖片/);
  await assert.rejects(S.createBlock(noDb, { ...block, image: '/uploads/storefront/../../etc.png' }), /圖片/);
  await assert.rejects(S.createBlock(noDb, { ...block, icon: 'gift', image: '/uploads/storefront/0b7d6b3e-7b8a-4d3c-9a1e-2f1c6a0d9e11.png' }), /其中一種/);
  await assert.rejects(S.createBlock(noDb, { ...block, placement: 'quick_link', sectionId: 'x' }), /目錄區塊/);
  // A picture that was never uploaded is refused (checked against the files before any SQL).
  await assert.rejects(S.createBlock(noDb, { ...block, image: '/uploads/storefront/0b7d6b3e-7b8a-4d3c-9a1e-2f1c6a0d9e11.png' }), /重新上傳/);
  // An icon is saved with the 059 columns; on a banner the icon is ignored (only 小卡片 show one).
  const sql = [];
  const db = { query: async (q, args) => { sql.push([q, args]); return q.startsWith('INSERT') ? [{ insertId: 9 }] : [[{ id: 9, placement: 'side_card', title: 'LINE 客服', icon: 'chat', sort_order: 1, is_active: 1, version: '1' }]]; } };
  const b = await S.createBlock(db, { ...block, icon: 'chat' });
  assert.match(sql[0][0], /icon,image_path,section_id/);
  assert.deepEqual(sql[0][1].slice(-3), ['chat', null, null]);
  assert.equal(b.icon, 'chat');
  sql.length = 0;
  await S.createBlock(db, { ...block, placement: 'banner', icon: 'chat' });
  assert.ok(sql.some(([q]) => /SELECT icon FROM storefront_blocks LIMIT 0/.test(q))); // plain block: probes for 059 columns
  assert.deepEqual(sql.find(([q]) => q.startsWith('INSERT'))[1].slice(-3), [null, null, null]);
});

test('059: plain blocks still save, and the storefront still reads them, before 059 is applied', async () => {
  const sql = [];
  const old = { query: async (q, args) => {
    sql.push(q);
    if (/icon|storefront_catalog_sections/.test(q)) throw Object.assign(Error('Unknown column icon'), { code: /sections/.test(q) ? 'ER_NO_SUCH_TABLE' : 'ER_BAD_FIELD_ERROR' });
    if (q.startsWith('INSERT')) return [{ insertId: 3 }];
    if (/FROM product_tags/.test(q)) return [[]];
    return [[{ id: 3, placement: 'banner', title: '開幕慶', sort_order: 1, is_active: 1, version: '1' }]];
  } };
  const b = await S.createBlock(old, { ...block, placement: 'banner' });
  assert.equal(b.title, '開幕慶');
  assert.doesNotMatch(sql.find((q) => q.startsWith('INSERT')), /icon/);
  const content = await S.publicContent(old);
  assert.equal(content.banners.length, 1);
  assert.equal(content.catalog, null);
});

test('059: 選購指南 sections need a title and a 事業部 for division sections; deleting one hands its links to 「更多」', async () => {
  await assert.rejects(S.createSection(noDb, { title: '', source: 'tags', sortOrder: 1, startOpen: true, active: true }), /區塊標題/);
  await assert.rejects(S.createSection(noDb, { title: '精選', source: 'popup', sortOrder: 1, startOpen: true, active: true }), /區塊內容/);
  await assert.rejects(S.createSection(noDb, { title: '保養', source: 'division', sortOrder: 1, startOpen: true, active: true }), /事業部/);
  const sql = [];
  const db = { query: async (q, args) => { sql.push([q, args]); return /SELECT 1 AS ok/.test(q) ? [[{ ok: 1 }]] : [{ affectedRows: 1 }]; } };
  assert.deepEqual(await S.deleteSection(db, '4', { expectedVersion: '2' }), { deleted: true });
  assert.match(sql[1][0], /UPDATE storefront_blocks SET section_id=NULL WHERE section_id=\?/);
  assert.match(sql[2][0], /DELETE FROM storefront_catalog_sections/);
});

test('拖曳排序: every section once, saved together as 10, 20, 30 …; a stale list is refused', async () => {
  await assert.rejects(S.orderSections(noDb, { ids: [] }), /順序/);
  await assert.rejects(S.orderSections(noDb, { ids: ['1', '1'] }), /順序/);
  const sql = [];
  const db = { query: async (q, args) => { sql.push([q, args]); return /FOR UPDATE/.test(q) ? [[{ id: '1' }, { id: '2' }, { id: '3' }]] : /^SELECT/.test(q) ? [[]] : [{ affectedRows: 1 }]; } };
  await S.orderSections(db, { ids: ['3', '1', '2'] });
  assert.deepEqual(sql.filter(([q]) => q.startsWith('UPDATE')).map(([, a]) => [a[1], a[0]]), [['3', 10], ['1', 20], ['2', 30]]);
  await assert.rejects(S.orderSections(db, { ids: ['3', '1'] }), { code: 'STOREFRONT_VERSION_CONFLICT' });
});

test('059: unused 小卡片 pictures older than a day are swept; used, newer and foreign files stay', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-sweep-'));
  try {
    const name = (n) => `0000000${n}-0000-4000-8000-000000000000.png`;
    for (const n of [1, 2, 3]) fs.writeFileSync(path.join(dir, name(n)), 'x');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const day = 24 * 3600 * 1000, now = Date.now() + day + 1000;
    fs.utimesSync(path.join(dir, name(3)), new Date(), new Date(Date.now() + day)); // uploaded "just now" against the clock below
    const removed = [];
    const db = { query: async (q) => { assert.match(q, /SELECT image_path FROM storefront_blocks/); return [[{ image_path: 'storefront/' + name(1) }]]; } };
    const gone = await S.sweepImages(db, { dir, now, remove: async (list) => removed.push(...list) });
    assert.deepEqual(gone, ['storefront/' + name(2)]);
    assert.deepEqual(removed, gone);
    // Before 059 (no image_path column) and with no folder yet, nothing happens.
    const old = { query: async () => { throw Object.assign(Error('x'), { code: 'ER_BAD_FIELD_ERROR' }); } };
    assert.deepEqual(await S.sweepImages(old, { dir, now, remove: async () => assert.fail('no delete before 059') }), []);
    assert.deepEqual(await S.sweepImages(noDb, { dir: path.join(dir, 'none'), now, remove: async () => assert.fail() }), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('060 置頂商品: the whole list is saved at once, in order; bad input and products that are not general goods are refused', async () => {
  await assert.rejects(S.setPins(noDb, { familyIds: ['1', '1'] }), /不可重複/);
  await assert.rejects(S.setPins(noDb, { familyIds: ['x'] }), { code: 'STOREFRONT_INVALID' });
  await assert.rejects(S.setPins(noDb, { familyIds: Array.from({ length: S.MAX_PINS + 1 }, (_, i) => String(i + 1)) }), { code: 'STOREFRONT_INVALID' });
  await assert.rejects(S.setPins(noDb, { familyIds: [], extra: 1 }));
  const sql = [];
  const db = { query: async (q, args) => {
    sql.push([q, args]);
    if (q.startsWith('SELECT CAST(id AS CHAR) AS id FROM product_families')) return [args[0].filter((id) => id !== '404').map((id) => ({ id }))];
    if (q.includes('FROM product_family_pins p')) return [[{ family_id: '7', name: 'B', status: 'active' }, { family_id: '3', name: 'A', status: 'active' }]];
    return [{ affectedRows: 1 }];
  } };
  const r = await S.setPins(db, { familyIds: ['7', '3'] });
  assert.deepEqual(r.items.map((x) => x.familyId), ['7', '3']);
  assert.deepEqual(sql.find(([q]) => q.startsWith('INSERT'))[1], [[['7', 10], ['3', 20]]]);
  await assert.rejects(S.setPins(db, { familyIds: ['7', '404'] }), { code: 'STOREFRONT_NOT_FOUND' });
  // Before 060: listing says so, saving explains what is missing.
  const old = { query: async () => { throw Object.assign(Error("Table 'cosmetic_v2.product_family_pins' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await S.listPins(old), { ready: false, items: [] });
  await assert.rejects(S.setPins(old, { familyIds: [] }), { code: 'STOREFRONT_SCHEMA_PENDING', status: 503 });
});

test('065: a 選購指南 section may list the running 搭配優惠; before 065 it says the database is old', async () => {
  const body = { title: '活動專區', source: 'mixes', sortOrder: 20, startOpen: true, active: true };
  const db = (type) => ({ sql: [], async query(q, args) {
    this.sql.push(q);
    if (q.includes('information_schema.COLUMNS')) return [[{ t: type }]];
    if (q.includes('COUNT(*)')) return [[{ n: 0 }]];
    if (q.startsWith('INSERT')) return [{ insertId: 9 }];
    return [[{ id: '9', title: '活動專區', source: 'mixes', division_id: null, sort_order: 20, start_open: 1, is_active: 1, version: '1' }]];
  } });
  S._reset();
  await assert.rejects(S.createSection(db("enum('tags','division','links')"), body), { code: 'STOREFRONT_SCHEMA_MISSING', status: 503 });
  const ok = db("enum('tags','division','links','mixes')");
  await S.createSection(ok, body);
  assert.ok(ok.sql.some((q) => q.startsWith('INSERT INTO storefront_catalog_sections')));
  // 改為自訂目錄 adds a 「搭配優惠」 section after 精選.
  const inserts = [];
  const c = { async query(q, args) {
    if (q.includes('COUNT(*)')) return [[{ n: 0 }]];
    if (q.includes('FROM business_divisions')) return [[{ id: '2', name: '美妝' }]];
    if (q.includes("source='links' ORDER BY")) return [[{ id: '4' }]];
    if (q.startsWith('INSERT INTO storefront_catalog_sections')) { inserts.push(args.slice(0, 2)); return [{ insertId: inserts.length }]; }
    return [[]];
  } };
  await S.customizeCatalog(c);
  assert.deepEqual(inserts, [['精選', 'tags'], ['搭配優惠', 'mixes'], ['美妝', 'division'], ['更多', 'links']]);
  S._reset();
});
