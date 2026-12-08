'use strict';
/**
 * The site map, built when it is read: the fixed pages plus every product on sale, every treatment on sale and every
 * article, so new or removed items show up without regenerating a file. The storefront's robots.txt points here.
 * A part that cannot be read (feature off, database busy) is left out; the rest is still served.
 */
const express = require('express');
const Catalog = require('../services/sku-public-catalog');
const PAGES = require('../../shared/sitemap-pages.json').pages;

const SITE = 'https://chengyi-group.com.tw';
const escapeXml = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]);
function entry(loc, priority, changefreq, lastmod = null) {
  return ['  <url>', `    <loc>${escapeXml(loc)}</loc>`, lastmod ? `    <lastmod>${lastmod}</lastmod>` : null,
    `    <changefreq>${changefreq}</changefreq>`, `    <priority>${priority}</priority>`, '  </url>'].filter(Boolean).join('\n');
}
const day = (value) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); };

function createSitemapRouter({
  pool,
  readEnabled = () => false,
  servicesEnabled = () => false,
  families = (c) => Catalog.publicFamilyIds(c),
  services = (c) => require('../services/commerce-services').publicCatalog(c),
  articles = async (c) => (await c.query('SELECT id,date FROM articles ORDER BY date DESC'))[0],
}) {
  const router = express.Router();
  const part = async (label, enabled, read) => {
    if (!enabled) return [];
    const c = await pool.getConnection().catch(() => null);
    if (!c) return [];
    try { return await read(c); } catch (e) { console.error(`sitemap ${label} skipped:`, e.code || e.message); return []; } finally { c.release(); }
  };
  router.get('/', async (_req, res) => {
    const [ids, treatments, posts] = await Promise.all([
      part('products', readEnabled(), families),
      part('treatments', servicesEnabled(), services),
      part('articles', true, articles),
    ]);
    const urls = [
      ...PAGES.map((p) => entry(SITE + p.path, p.priority, p.changefreq)),
      ...ids.map((id) => entry(`${SITE}/products/family/${encodeURIComponent(id)}`, '0.8', 'weekly')),
      ...treatments.filter((s) => s.id).map((s) => entry(`${SITE}/services/${encodeURIComponent(s.id)}`, '0.8', 'weekly')),
      ...posts.filter((a) => a.id).map((a) => entry(`${SITE}/blog/${encodeURIComponent(a.id)}`, '0.7', 'weekly', a.date ? day(a.date) : null)),
    ];
    res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' })
      .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  });
  return router;
}

module.exports = { createSitemapRouter };
