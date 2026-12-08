'use strict';
/**
 * 分享頁 (share previews). The storefront is a static site, and LINE / Facebook read only the served HTML, so their
 * previews always showed the home page. The share buttons link here instead: each page carries the product's or the
 * offer's own title, description and picture, and sends people on to the real page on the website.
 */
const express = require('express');
const Catalog = require('../services/sku-public-catalog');

const DEFAULT_SITE = 'https://chengyi-group.com.tw';
const escape = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const plain = (s, max = 110) => {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};
const nt = (money) => 'NT$ ' + Math.round(Number(money)).toLocaleString('en-US');
/** The same wording as the storefront's 優惠組合 cards (src/app/shared/promotion-combos.ts). */
function comboHeadline(c) {
  if (c.kind === 'bundle') return `組合價 ${nt(c.setPrice)}`;
  const r = c.reward;
  if (r.type === 'percent') { const zhe = 100 - r.percentOffBps / 100; return `任選 ${c.minQuantity} 件 ${zhe % 10 === 0 ? zhe / 10 : zhe} 折`; }
  if (r.type === 'amount') return `任選 ${c.minQuantity} 件折 ${nt(r.amount)}`;
  return `任選 ${c.minQuantity} 件 ${nt(r.setPrice)}`;
}
function comboRange(c) {
  return c.scope === 'all' ? '全館一般商品' : (c.targets || []).map((t) => t.name).join('、') || '指定商品';
}

/** One share page: preview tags for the crawlers, then straight on to the website for people. */
function page({ title, fullTitle, description, image, shareUrl, target, type = 'website' }) {
  const full = fullTitle || `${title}｜承檍`;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(full)}</title>
<meta name="robots" content="noindex">
<meta name="description" content="${escape(description)}">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="承檍">
<meta property="og:title" content="${escape(full)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${escape(shareUrl)}">
<meta property="og:image" content="${escape(image)}">
<meta name="twitter:card" content="summary_large_image">
<script>location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')});</script>
</head>
<body style="font-family:sans-serif;text-align:center;padding:48px 16px">
<p>${escape(title)}</p>
<p><a href="${escape(target)}">前往承檍網站查看</a></p>
</body>
</html>`;
}

function createShareRouter({ pool, env = process.env, readEnabled = () => false,
  combos = () => require('../services/promotion-engine').publicCombos(pool), card = (c, id) => Catalog.shareCard(c, id) }) {
  const router = express.Router();
  const site = () => (/^https?:\/\/[^/\s]+$/.test(String(env.FRONTEND_URL || '')) ? env.FRONTEND_URL : DEFAULT_SITE);
  /** Pictures and the share link itself are served by this API host (https except on the local machine). */
  const apiBase = (req) => {
    const host = String(req.get('host') || '');
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return null;
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    return `${local ? req.protocol : 'https'}://${host}`;
  };
  const send = (req, res, status, p) => {
    const api = apiBase(req);
    res.status(status).set({ 'Cache-Control': 'public, max-age=300', 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' })
      .send(page({ ...p, shareUrl: (api || site()) + req.baseUrl + req.path, image: p.assetId && api ? `${api}/api/v2/catalog/assets/${p.assetId}` : site() + '/logo.png' }));
  };
  // The home page's own title and description (src/index.html).
  const fallback = { title: '承檍生技', fullTitle: '承檍生技｜美妝・保養・美容', description: '承檍生技提供智慧肌膚檢測、美容保養、產品資訊與專業美容內容，幫助你找到適合自己的肌膚管理方式。' };
  const withConnection = async (fn) => {
    const c = await pool.getConnection();
    try { return await fn(c); } finally { c.release(); }
  };

  router.get('/products/:familyId', async (req, res) => {
    const target = `${site()}/products/family/${encodeURIComponent(req.params.familyId)}`;
    try {
      const f = readEnabled() ? await withConnection((c) => card(c, req.params.familyId)) : null;
      if (!f) return send(req, res, 404, { ...fallback, target });
      send(req, res, 200, { title: f.name, description: plain(f.description) || `在承檍線上商店選購「${f.name}」。`, assetId: f.main_asset_id, target, type: 'product' });
    } catch (e) {
      console.error('share page failed:', e.code || e.message);
      send(req, res, 200, { ...fallback, target });
    }
  });

  router.get('/offers', async (req, res) => {
    const target = `${site()}/offers`;
    try {
      const running = await combos();
      const names = running.map((c) => c.name);
      const lead = names.length ? `目前優惠：${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}。` : '';
      send(req, res, 200, { title: '優惠組合', description: lead + '組合價整組加入購物車，任選優惠湊滿件數，結帳時自動折抵。', target });
    } catch (e) {
      console.error('share page failed:', e.code || e.message);
      send(req, res, 200, { ...fallback, target });
    }
  });

  router.get('/offers/:id', async (req, res) => {
    const target = `${site()}/offers/${encodeURIComponent(req.params.id)}`;
    try {
      const combo = (await combos()).find((c) => String(c.id) === req.params.id && c.kind === 'mix_match');
      if (!combo) return send(req, res, 404, { ...fallback, target: `${site()}/offers` });
      // The picture of the first covered product on sale, as on the offer page.
      let assetId = null;
      if (readEnabled())
        for (const id of (combo.familyIds || []).slice(0, 5)) {
          const f = await withConnection((c) => card(c, id));
          if (f) { assetId = f.main_asset_id; break; }
        }
      send(req, res, 200, { title: combo.name, assetId, target,
        description: `${comboHeadline(combo)}（${comboRange(combo)}）。挑選符合的商品，每 ${combo.minQuantity} 件自動成一組，結帳時折抵。` });
    } catch (e) {
      console.error('share page failed:', e.code || e.message);
      send(req, res, 200, { ...fallback, target });
    }
  });
  return router;
}

module.exports = { createShareRouter, page, comboHeadline };
