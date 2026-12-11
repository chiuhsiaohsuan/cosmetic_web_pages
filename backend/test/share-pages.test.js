'use strict';
// 分享頁: each page carries its own preview tags (escaped), then sends people on to the website.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createShareRouter } = require('../routes/share');

const cards = {
  5: { id: '5', name: '玫瑰保濕精華液 <限定>', description: '  玫瑰精油調配，\n滋潤不黏膩。 ', main_asset_id: '77' },
  6: { id: '6', name: '護手霜', description: '', main_asset_id: '78' },
};
const mix = { id: 12, name: '精華任選 2 件', kind: 'mix_match', minQuantity: 2, scope: 'list', familyIds: ['9', '6'],
  reward: { type: 'percent', percentOffBps: 1500 }, targets: [{ type: 'category', id: '1', name: '精華液' }] };
const bundle = { id: 13, name: '保濕組', kind: 'bundle', setPrice: '1500.00' };

async function serve(t, options = {}) {
  const app = express();
  const pool = { async getConnection() { return { release() {} }; } };
  app.use('/api/share', createShareRouter({ pool, env: { FRONTEND_URL: 'https://shop.example.test' }, readEnabled: () => true,
    combos: async () => [mix, bundle], card: async (_c, id) => cards[id] || null, ...options }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => server.close());
  return async (path) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    return { status: res.status, type: res.headers.get('content-type'), html: await res.text() };
  };
}
const tag = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];

test('a product share page carries its own title, description and picture, and redirects to the product page', async (t) => {
  const get = await serve(t);
  const r = await get('/api/share/products/5');
  assert.equal(r.status, 200);
  assert.match(r.type, /^text\/html/);
  assert.equal(tag(r.html, 'og:title'), '玫瑰保濕精華液 &lt;限定&gt;｜承檍');
  assert.equal(tag(r.html, 'og:description'), '玫瑰精油調配， 滋潤不黏膩。');
  assert.equal(tag(r.html, 'og:type'), 'product');
  assert.equal(tag(r.html, 'og:image'), `http://127.0.0.1:${r.html.match(/127\.0\.0\.1:(\d+)/)[1]}/api/v2/catalog/assets/77`);
  assert.match(tag(r.html, 'og:url'), /\/api\/share\/products\/5$/);
  assert.equal(tag(r.html, 'robots'), 'noindex');
  assert.ok(r.html.includes('location.replace("https://shop.example.test/products/family/5")'));
  assert.ok(!r.html.includes('<限定>'));
  // No description: a short line with the name.
  assert.equal(tag((await get('/api/share/products/6')).html, 'og:description'), '在承檍線上商店選購「護手霜」。');
});

test('products not on sale, or a closed catalogue, fall back to the home page preview and still redirect', async (t) => {
  const get = await serve(t);
  const r = await get('/api/share/products/404');
  assert.equal(r.status, 404);
  assert.equal(tag(r.html, 'og:title'), '承檍生技｜美妝・保養・美容');
  assert.equal(tag(r.html, 'og:image'), 'https://shop.example.test/logo.png');
  assert.ok(r.html.includes('location.replace("https://shop.example.test/products/family/404")'));
  const closed = await serve(t, { readEnabled: () => false });
  assert.equal((await closed('/api/share/products/5')).status, 404);
  const weird = await get('/api/share/products/%3Cscript%3E');
  assert.ok(!weird.html.includes('<script>alert') && weird.html.includes('/products/family/%3Cscript%3E'));
});

test('offer share pages describe the running 優惠組合 in the storefront wording', async (t) => {
  const get = await serve(t);
  const all = await get('/api/share/offers');
  assert.equal(tag(all.html, 'og:title'), '優惠組合｜承檍');
  assert.equal(tag(all.html, 'og:description'), '目前優惠：保濕組。組合價整組加入購物車，結帳時自動折抵。'); // 組合價 only (065)
  const one = await get('/api/share/offers/12');
  assert.equal(tag(one.html, 'og:title'), '精華任選 2 件｜承檍');
  assert.equal(tag(one.html, 'og:description'), '任選 2 件 85 折（精華液）。挑選符合的商品，每 2 件自動成一組，結帳時折抵。');
  assert.match(tag(one.html, 'og:image'), /\/api\/v2\/catalog\/assets\/78$/); // family 9 is not on sale, 6 is
  assert.ok(one.html.includes('location.replace("https://shop.example.test/offers/12")'));
  // 組合價 has no page of its own; ended offers go to /offers.
  const ended = await get('/api/share/offers/13');
  assert.equal(ended.status, 404);
  assert.ok(ended.html.includes('location.replace("https://shop.example.test/offers")'));
});

test('活動專區 share page: named as on the storefront, lists the running 搭配優惠, 滿額優惠 and 點數贈點', async (t) => {
  const get = await serve(t, { events: async () => [{ id: '3', name: '滿千免運' }], eventsTitle: async () => '本月活動' });
  const r = await get('/api/share/events');
  assert.equal(r.status, 200);
  assert.equal(tag(r.html, 'og:title'), '本月活動｜承檍');
  assert.equal(tag(r.html, 'og:description'), '目前活動：精華任選 2 件、滿千免運。符合條件時結帳自動套用。'); // 組合價 stay on 優惠組合
  assert.ok(r.html.includes('location.replace("https://shop.example.test/events")'));
  const plain = await (await serve(t, { events: async () => [], eventsTitle: async () => null, combos: async () => [] }))('/api/share/events');
  assert.equal(tag(plain.html, 'og:title'), '活動專區｜承檍');
  assert.equal(tag(plain.html, 'og:description'), '符合條件時結帳自動套用。');
});

test('a failing lookup still serves a page that redirects', async (t) => {
  const get = await serve(t, { combos: async () => { throw Error('db down'); }, card: async () => { throw Error('db down'); } });
  const r = await get('/api/share/offers/12');
  assert.equal(r.status, 200);
  assert.ok(r.html.includes('location.replace("https://shop.example.test/offers/12")'));
  assert.equal((await get('/api/share/products/5')).status, 200);
});
