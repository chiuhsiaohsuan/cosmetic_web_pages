const fs = require('fs');
const path = require('path');

const BASE_URL = 'https://chengyi-group.com.tw';
const OUTPUT = path.join(process.cwd(), 'public', 'sitemap.xml');

// Builds stay offline unless SITEMAP_API_BASE_URL (e.g. https://api.chengyi-group.com.tw/api) is set.
// Without it, an existing public/sitemap.xml is kept; if none exists a static-only sitemap is written.
// `--static` forces a static-only sitemap (no API calls).
const API_BASE_URL = process.env.SITEMAP_API_BASE_URL;
const STATIC_ONLY = process.argv.includes('--static');

// Public, indexable pages only. Member, cart, checkout, admin, login and LIFF pages are excluded.
const STATIC_PAGES = [
  ['/', '1.0', 'weekly'],
  ['/about', '0.8', 'monthly'],
  ['/about/team', '0.6', 'monthly'],
  ['/about/vision', '0.7', 'monthly'],
  ['/about/location', '0.6', 'monthly'],
  ['/news', '0.8', 'weekly'],
  ['/products', '0.9', 'weekly'],
  ['/products/beauty', '0.8', 'weekly'],
  ['/products/food', '0.8', 'weekly'],
  ['/products/agriculture', '0.8', 'weekly'],
  ['/offers', '0.8', 'daily'],
  ['/services', '0.9', 'weekly'],
  ['/blog', '0.8', 'weekly'],
  ['/analysis', '0.7', 'monthly'],
  ['/privacy-policy', '0.3', 'yearly'],
];

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function createUrl(loc, priority = '0.8', changefreq = 'weekly', lastmod = null) {
  return [
    '  <url>',
    `    <loc>${escapeXml(loc)}</loc>`,
    lastmod ? `    <lastmod>${escapeXml(lastmod)}</lastmod>` : null,
    `    <changefreq>${changefreq}</changefreq>`,
    `    <priority>${priority}</priority>`,
    '  </url>',
  ].filter(Boolean).join('\n');
}

// A closed feature (403/404/503) is skipped with a warning; any other failure stops the build.
async function getOptional(url, label) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if ([403, 404, 503].includes(response.status)) {
    console.warn(`略過 ${label}：API 回應 ${response.status}（功能未開啟）`);
    return null;
  }
  if (!response.ok) throw new Error(`API 取得失敗: ${url} (${response.status})`);
  return response.json();
}

async function familyIds() {
  const ids = [];
  let cursor = null;
  for (let page = 0; page < 100; page++) {
    const query = new URLSearchParams({ limit: '40', ...(cursor ? { cursor } : {}) });
    const body = await getOptional(`${API_BASE_URL}/v2/catalog/families?${query}`, '商品');
    if (!body) return ids;
    for (const item of body.items || []) if (item.familyId) ids.push(String(item.familyId));
    cursor = body.nextCursor;
    if (!cursor) return ids;
  }
  throw new Error('商品分頁超過 100 頁，停止產生 sitemap');
}

function isoDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().split('T')[0];
}

async function dynamicUrls() {
  const urls = [];
  const families = await familyIds();
  for (const id of families) urls.push(createUrl(`${BASE_URL}/products/family/${encodeURIComponent(id)}`, '0.8', 'weekly'));

  const services = (await getOptional(`${API_BASE_URL}/commerce/services`, '療程'))?.items || [];
  for (const s of services) if (s.id) urls.push(createUrl(`${BASE_URL}/services/${encodeURIComponent(s.id)}`, '0.8', 'weekly'));

  const articles = (await getOptional(`${API_BASE_URL}/articles`, '文章')) || [];
  for (const a of articles) if (a.id) urls.push(createUrl(`${BASE_URL}/blog/${encodeURIComponent(a.id)}`, '0.7', 'weekly', a.date ? isoDate(a.date) : null));

  console.log(`取得 ${families.length} 個商品、${services.length} 個療程、${articles.length} 篇文章`);
  return urls;
}

async function generateSitemap() {
  if (!API_BASE_URL && !STATIC_ONLY && fs.existsSync(OUTPUT)) {
    console.log('SITEMAP_API_BASE_URL is not set; keeping the existing sitemap.xml.');
    return;
  }
  const useApi = Boolean(API_BASE_URL) && !STATIC_ONLY;
  const urls = STATIC_PAGES.map(([p, priority, freq]) => createUrl(BASE_URL + p, priority, freq));
  if (useApi) urls.push(...(await dynamicUrls()));

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  fs.writeFileSync(OUTPUT, xml, 'utf8');
  console.log(`Sitemap 產生完成（${useApi ? '含動態內容' : '僅靜態頁面'}）：共 ${urls.length} 個網址`);
}

generateSitemap().catch((error) => {
  console.error('Sitemap 產生失敗：');
  console.error(error);
  process.exit(1);
});
