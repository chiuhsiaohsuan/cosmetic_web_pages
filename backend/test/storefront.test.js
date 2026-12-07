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
