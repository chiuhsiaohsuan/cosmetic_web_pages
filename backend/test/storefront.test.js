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
  assert.deepEqual(await S.publicContent(missing), { tags: [], links: [], banners: [], sideCards: [] });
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
