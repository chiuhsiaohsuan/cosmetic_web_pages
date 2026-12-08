'use strict';
// API site map: fixed pages + products, treatments and articles read on request; an unreadable part is left out.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createSitemapRouter } = require('../routes/sitemap');
const PAGES = require('../../shared/sitemap-pages.json').pages;

async function serve(t, options) {
  const app = express();
  const pool = { async getConnection() { return { release() {} }; } };
  app.use('/api/sitemap.xml', createSitemapRouter({ pool, readEnabled: () => true, servicesEnabled: () => true,
    families: async () => ['21', '3'], services: async () => [{ id: '28' }, { id: '' }],
    articles: async () => [{ id: 7, date: new Date('2026-12-01T08:00:00Z') }, { id: 8, date: null }], ...options }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/sitemap.xml`);
  return { status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), xml: await res.text() };
}
const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

test('lists the fixed pages, products, treatments and articles on request', async (t) => {
  const r = await serve(t);
  assert.equal(r.status, 200);
  assert.match(r.type, /^application\/xml/);
  assert.equal(r.cache, 'public, max-age=3600');
  assert.ok(r.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  const all = locs(r.xml);
  assert.deepEqual(all.slice(0, PAGES.length), PAGES.map((p) => 'https://chengyi-group.com.tw' + p.path));
  assert.deepEqual(all.slice(PAGES.length), [
    'https://chengyi-group.com.tw/products/family/21', 'https://chengyi-group.com.tw/products/family/3',
    'https://chengyi-group.com.tw/services/28',
    'https://chengyi-group.com.tw/blog/7', 'https://chengyi-group.com.tw/blog/8',
  ]);
  assert.ok(r.xml.includes('<loc>https://chengyi-group.com.tw/blog/7</loc>\n    <lastmod>2026-12-01</lastmod>'));
});

test('a closed feature or a failing read leaves that part out and still serves the rest', async (t) => {
  const r = await serve(t, { readEnabled: () => false, services: async () => { throw Object.assign(Error('down'), { code: 'ER_X' }); } });
  const all = locs(r.xml);
  assert.equal(r.status, 200);
  assert.equal(all.filter((u) => u.includes('/products/family/')).length, 0);
  assert.equal(all.filter((u) => u.includes('/services/')).length, 0);
  assert.equal(all.filter((u) => u.includes('/blog/')).length, 2);
  assert.equal(all.length, PAGES.length + 2);
});
