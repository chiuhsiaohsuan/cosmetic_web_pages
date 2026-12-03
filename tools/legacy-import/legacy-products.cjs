#!/usr/bin/env node
'use strict';
/*
 * 舊版商品匯入（2026-12-03 決定）：舊版 27 項商品 → 新版 21 個商品（family）、27 個規格（SKU）。
 *
 *   node tools/legacy-import/legacy-products.cjs plan   <匯出資料夾> [--out plan.json]
 *   node tools/legacy-import/legacy-products.cjs import <匯出資料夾> --site https://<API 網域> --email <管理員 Email>
 *
 * plan   只讀匯出資料夾：核對 SHA256SUMS、套用核准的決定與文案修正，印出（並可寫出）建檔計畫，不連線。
 * import 透過新版後台 API 建檔（與後台編輯畫面相同的驗證）。密碼於執行時隱藏輸入，不寫入任何檔案。
 *        可重複執行：同分類下已有同名商品就不再建立，只補上缺少的內容（商品頁內容、相簿、初始庫存）。
 *
 * 決定（網站負責人 2026-12-03 核准）：
 *  - 母分類「保養系列」；舊版 BOCHiNG 植萃沙龍 A、B 系列合併為「BOCHiNG 植萃沙龍系列」。
 *  - 同一商品不同容量合併為同一商品的不同規格；單入、多入及組合商品各自建檔。
 *  - 一般售價沿用舊版、會員價等於一般售價、每個規格初始庫存 10、全部未上架（商品 draft、規格 inactive）。
 *  - 任一舊版規格為熱門 → 商品設為熱門；適合膚質沿用舊版。
 *  - 商品名稱不含容量（基本資訊「容量」欄位會顯示），多入組及組合例外。
 *  - 產品特色：合併商品共用的圖片只放一次，接著依容量由小到大放各規格專屬圖片；各規格主圖用舊版主圖。
 *  - 產品規格保留原始成分與內容，容量一段改列全部可選容量；保存方式、使用說明、注意事項沿用原文。
 *  - 文案只套用核准的 11 項修正（第 11 項「藍銅胜肽精華」維持 30mL，無需修改）。
 *  - 商品與規格 ID、商品編號由新版系統產生（編號留空 → 與後台相同的 P{時間碼}-{序號}）。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DIVISION_CODE = 'beauty';
const GROUP = { name: '保養系列', slug: 'skincare' };
const CATEGORIES = {
  boching: { name: 'BOCHiNG 植萃沙龍系列', slug: 'boching-botanical-salon' },
  principessa: { name: 'PRINCIPESSA肌因賦活系列', slug: 'principessa-revitalizing' },
  timetrack: { name: '137時間賽道系列', slug: 'time-track' },
};
// Legacy product ids per new product, smallest capacity first.
const FAMILIES = [
  { cat: 'boching', name: 'A醇緊緻精華乳', legacy: [1] },
  { cat: 'boching', name: 'B5亮膚精萃', legacy: [2] },
  { cat: 'boching', name: '水嫩精華', legacy: [3, 20] },
  { cat: 'boching', name: '水鑽石精華', legacy: [4] },
  { cat: 'boching', name: '水鑽石精華 (小資體驗分享組)', legacy: [6] },
  { cat: 'boching', name: '水鑽石精華 (10入)', legacy: [7] },
  { cat: 'boching', name: '白鑽石(4組)', legacy: [5] },
  { cat: 'boching', name: '潔膚露', legacy: [8, 17] },
  { cat: 'boching', name: '柔膚露', legacy: [9, 18] },
  { cat: 'boching', name: 'E 精華', legacy: [10, 19] },
  { cat: 'boching', name: '保濕露', legacy: [11] },
  { cat: 'boching', name: '保濕露 30g-5瓶組', legacy: [16] },
  { cat: 'boching', name: '高效賦活乳霜', legacy: [12, 21] },
  { cat: 'boching', name: '全效精華油', legacy: [13] },
  { cat: 'boching', name: '藍銅胜肽精華', legacy: [14, 22] },
  { cat: 'boching', name: '美妍防護霜', legacy: [15] },
  { cat: 'principessa', name: '輕透無痕光采霜(膚色)', legacy: [24] },
  { cat: 'principessa', name: '純原水肌精', legacy: [25] },
  { cat: 'timetrack', name: '時間賽道-3D撫紋精華乳', legacy: [26] },
  { cat: 'timetrack', name: '時間賽道-7D美白精華乳', legacy: [27] },
  { cat: 'timetrack', name: 'PDRN 肌光外泌體精華', legacy: [35] },
];
// Pack / set labels (the capacity line alone would not tell them apart).
const LABELS = { 5: '4組', 6: '80ml x 5入', 7: '80ml x 10支', 16: '30g x 5瓶' };
const SKIN = { 乾性: 'dry', 油性: 'oily', 敏弱: 'sensitive', 中性: 'normal', 混合: 'combination' };
const STOCK = 10;

// Approved copy fixes: [legacy ids, field, find, replace]. Every find must occur, or the plan stops.
const FIXES = [
  [[2], 'specification', 'Centella Asiatica Leaf Extract Extract', 'Centella Asiatica Leaf Extract'],
  [[4, 6, 7], 'usage', '塗抺', '塗抹'],
  [[5], 'specification', '0.２ g', '0.2 g'],
  [[5], 'specification', '３mL', '3mL'],
  [[5], 'specification', '４入', '4入', { all: true }],
  [[5], 'specification', '﹝ 容量﹞', '﹝容量﹞'],
  [[5], 'specification', '乙基維他命C 、', '乙基維他命C、'],
  [[9, 18], 'usage', '擦拭;再', '擦拭；再'],
  [[10, 19], 'specification', 'Aesculus Hippocastanum (Horse) Chestnut Seed Extract', 'Aesculus Hippocastanum (Horse Chestnut) Seed Extract'],
  [[11, 16], 'specification', 'Deionic water', 'Water'],
  [[11, 16], 'specification', 'Aloe Barbadnesis', 'Aloe Barbadensis'],
  [[11, 16], 'specification', 'Cucumis Sativus(Cucumber) fruit', 'Cucumis Sativus (Cucumber) fruit'],
  [[11, 16], 'specification', '、', ', ', { all: true, line: /^Water[、,]/ }],
  [[24], 'specification', 'Ceramidel I III VI', 'Ceramide I、III、VI'],
  [[24], 'specification', '化學 性UVA', '化學性UVA'],
  [[25], 'usage', '頸部肌。', '頸部肌膚。'],
  [[26], 'usage', '按摩至吸完全', '按摩至完全吸收'],
  [[26], 'specification', '巔峰;極速', '巔峰；極速'],
  [[26], 'specification', '跡象， 強韌', '跡象，強韌'],
  [[35], 'specification', 'Ethylhexyl Glycerin', 'Ethylhexylglycerin'],
];

const fail = (msg) => { const e = new Error(msg); e.userFacing = true; throw e; };
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function verifyChecksums(dir) {
  const lines = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split(/\r?\n/).filter(Boolean);
  let n = 0;
  for (const line of lines) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/);
    if (!m) fail('SHA256SUMS 格式不正確：' + line.slice(0, 80));
    const file = path.resolve(dir, m[2]);
    if (!file.startsWith(path.resolve(dir) + path.sep)) fail('SHA256SUMS 指向資料夾外的檔案：' + m[2]);
    if (sha(file) !== m[1]) fail('SHA-256 不符：' + m[2]);
    n++;
  }
  return n;
}

function applyFixes(products) {
  const by = new Map(products.map((p) => [p.legacy_product_id, p]));
  for (const [ids, field, find, replace, opt = {}] of FIXES)
    for (const id of ids) {
      const p = by.get(id);
      if (!p) fail('找不到舊版商品 #' + id);
      const text = p[field];
      if (opt.line) {
        let hit = false;
        p[field] = text.split('\n').map((l) => (opt.line.test(l) && l.includes(find) ? ((hit = true), l.split(find).join(replace)) : l)).join('\n');
        if (!hit) fail(`文案修正找不到原文：#${id} ${field}「${find}」`);
      } else {
        if (!text.includes(find)) fail(`文案修正找不到原文：#${id} ${field}「${find}」`);
        p[field] = opt.all ? text.split(find).join(replace) : text.replace(find, replace);
      }
    }
}

/** The capacity text after the 容量 heading (﹝容量﹞ or 【容量】, same line or the lines after). */
function capacity(spec) {
  const m = spec.match(/[﹝【]\s*容量\s*[﹞】]([\s\S]*)$/);
  if (!m) return null;
  return m[1].split('\n').map((s) => s.trim()).filter(Boolean).join('、') || null;
}
/** 產品規格 with the 容量 block listing every capacity of the product. */
function specWithCapacities(spec, caps) {
  return spec.replace(/([﹝【]\s*容量\s*[﹞】])[\s\S]*$/, (_, head) => head + '\n' + caps.join(' / '));
}

function buildPlan(dir) {
  const checked = verifyChecksums(dir);
  const products = JSON.parse(fs.readFileSync(path.join(dir, 'product-data.json'), 'utf8'));
  applyFixes(products);
  const by = new Map(products.map((p) => [p.legacy_product_id, p]));
  const used = new Set();
  const families = FAMILIES.map((f) => {
    const legacy = f.legacy.map((id) => { if (!by.has(id)) fail('找不到舊版商品 #' + id); if (used.has(id)) fail('舊版商品重複使用 #' + id); used.add(id); return by.get(id); });
    const skus = legacy.map((p) => {
      const cap = capacity(p.specification);
      const label = LABELS[p.legacy_product_id] || cap;
      if (!label || label.length > 80) fail('無法判斷規格名稱 #' + p.legacy_product_id);
      if (!Number.isInteger(p.legacy_price) || p.legacy_price <= 0) fail('售價不正確 #' + p.legacy_product_id);
      return { legacyId: p.legacy_product_id, legacyName: p.name, label, capacity: cap, price: p.legacy_price, image: p.main_image, hot: !!p.legacy_is_hot };
    });
    const first = legacy[0];
    for (const p of legacy.slice(1))
      for (const k of ['storage', 'usage', 'notice'])
        if (p[k] !== first[k]) fail(`合併商品「${f.name}」的${k}不一致（#${first.legacy_product_id} / #${p.legacy_product_id}）`);
    // Gallery: images every SKU shares (first SKU's order), then each SKU's own (smallest capacity first).
    const hashes = legacy.map((p) => p.feature_images.slice().sort((a, b) => a.sort_order - b.sort_order).map((i) => ({ file: i.image_path, hash: sha(path.join(dir, i.image_path)) })));
    const everywhere = (h) => hashes.every((list) => list.some((i) => i.hash === h));
    const gallery = [], seen = new Set();
    for (const i of hashes[0]) if (everywhere(i.hash) && !seen.has(i.hash)) { seen.add(i.hash); gallery.push({ ...i, shared: legacy.length > 1 }); }
    hashes.forEach((list, n) => { for (const i of list) if (!seen.has(i.hash)) { seen.add(i.hash); gallery.push({ ...i, shared: false, forSku: skus[n].label }); } });
    if (gallery.length > 10) fail(`「${f.name}」相簿超過 10 張`);
    const skin = [...new Set(legacy.flatMap((p) => p.skin_types || []))].map((s) => { if (!SKIN[s]) fail('未知膚質：' + s); return SKIN[s]; });
    const caps = skus.map((s) => s.label);
    // Packs show the pack (e.g. 30g x 5瓶); 白鑽石(4組) keeps its two-part capacity text.
    const pack = LABELS[skus[0].legacyId] && skus[0].legacyId !== 5;
    const capacityValue = legacy.length > 1 ? caps.join(' / ') : pack ? skus[0].label : skus[0].capacity || skus[0].label;
    const layout = {
      version: 2,
      attributes: [{ label: '容量', value: capacityValue }],
      sections: [
        { title: '產品特色', kind: 'gallery' },
        { title: '產品規格', kind: 'text', body: legacy.length > 1 ? specWithCapacities(first.specification, caps) : first.specification },
        { title: '保存方式', kind: 'text', body: first.storage },
        { title: '使用說明', kind: 'text', body: first.usage },
        { title: '注意事項', kind: 'text', body: first.notice },
      ],
      ...(skus.some((s) => s.hot) ? { featured: true } : {}),
      ...(skin.length ? { skinTypes: ['dry', 'oily', 'sensitive', 'normal', 'combination'].filter((s) => skin.includes(s)) } : {}),
    };
    if (layout.attributes[0].value.length > 300) fail(`「${f.name}」容量文字過長`);
    for (const s of layout.sections) if (s.body && s.body.length > 8000) fail(`「${f.name}」${s.title}過長`);
    return { category: f.cat, name: f.name, mainImage: skus[0].image, skus, gallery, layout };
  });
  const missing = products.filter((p) => !used.has(p.legacy_product_id)).map((p) => '#' + p.legacy_product_id);
  if (missing.length) fail('舊版商品未納入計畫：' + missing.join(', '));
  return { checked, families };
}

function printPlan(plan) {
  console.log(`SHA-256 核對通過：${plan.checked} 個檔案`);
  console.log(`新版商品 ${plan.families.length} 個、規格 ${plan.families.reduce((n, f) => n + f.skus.length, 0)} 個（每個規格庫存 ${STOCK}、未上架）`);
  for (const f of plan.families) {
    const flags = [f.layout.featured ? '熱門' : '', (f.layout.skinTypes || []).join('/')].filter(Boolean).join('・');
    console.log(`\n[${CATEGORIES[f.category].name}] ${f.name}  ${flags}`);
    for (const s of f.skus) console.log(`   規格 ${s.label}  NT$ ${s.price}  ← 舊版 #${s.legacyId} ${s.legacyName}`);
    console.log(`   容量：${f.layout.attributes[0].value}`);
    console.log(`   相簿 ${f.gallery.length} 張：` + f.gallery.map((g) => (g.shared ? '共用' : g.forSku ? g.forSku + '專屬' : '') + path.basename(g.file)).join('、'));
  }
}

// ---------------- import (HTTP, same API as the admin screens) ----------------
function client(site) {
  const base = site.replace(/\/+$/, '') + '/api';
  const jar = new Map();
  let csrf = '';
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const keep = (res) => {
    for (const line of res.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  };
  async function call(method, url, body, { form = false } = {}) {
    const headers = { Cookie: cookieHeader(), Accept: 'application/json' };
    if (method !== 'GET') { headers['X-CSRF-Token'] = csrf; headers['Idempotency-Key'] = crypto.randomUUID(); }
    if (body !== undefined && !form) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
    keep(res);
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = { message: text.slice(0, 200) }; }
    if (!res.ok) fail(`${method} ${url} → HTTP ${res.status} ${data?.code || ''} ${data?.message || ''}`.trim());
    return data;
  }
  return {
    async login(email, password) {
      const r = await fetch(base + '/csrf-token', { headers: { Accept: 'application/json' } });
      keep(r);
      csrf = (await r.json()).token;
      await call('POST', '/login', { email, password, rememberMe: false });
      const me = await call('GET', '/me');
      if (me?.user?.role !== 'admin') fail('此帳號不是管理員');
      return me.user;
    },
    get: (url) => call('GET', url),
    post: (url, body) => call('POST', url, body),
    patch: (url, body) => call('PATCH', url, body),
    put: (url, body) => call('PUT', url, body),
    upload: (url, form) => call('POST', url, form, { form: true }),
  };
}

function askPassword(prompt) {
  if (process.env.LEGACY_IMPORT_PASSWORD) return Promise.resolve(process.env.LEGACY_IMPORT_PASSWORD); // rehearsal automation only
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    let value = '';
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') { stdin.setRawMode?.(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); resolve(value); }
      else if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130); }
      else if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
      else value += ch;
    };
    stdin.on('data', onData);
  });
}

async function runImport(dir, plan, { site, email }) {
  const api = client(site);
  const user = await api.login(email, await askPassword(`管理員 ${email} 的密碼（不會顯示）：`));
  console.log(`已登入：${user.name}（管理員）`);
  const C = '/v2/admin/catalog';

  // Taxonomy: 美妝 division → 保養系列 → three series (created when missing).
  let tax = await api.get(C + '/taxonomy');
  const division = tax.divisions.find((d) => d.code === DIVISION_CODE);
  if (!division) fail('找不到美妝業務分區（code=beauty），請先在後台建立');
  let group = tax.groups.find((g) => g.division_id === division.id && g.name === GROUP.name);
  if (!group) {
    const r = await api.post(C + '/taxonomy/groups', { divisionId: division.id, name: GROUP.name, slug: GROUP.slug, sortOrder: 10, isActive: true, showInNav: true });
    console.log(`建立母分類：${GROUP.name}`);
    group = { id: r.id };
  }
  tax = await api.get(C + '/taxonomy');
  const categoryIds = {};
  let order = 10;
  for (const [key, c] of Object.entries(CATEGORIES)) {
    let row = tax.categories.find((x) => x.group_id === group.id && x.name === c.name);
    if (!row) {
      const r = await api.post(C + '/taxonomy/categories', { divisionId: division.id, groupId: group.id, name: c.name, slug: c.slug, sortOrder: order, isActive: true, showInNav: true });
      console.log(`建立分類：${c.name}`);
      row = { id: r.id };
    }
    categoryIds[key] = row.id;
    order += 10;
  }

  async function familiesIn(categoryId) {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const r = await api.get(`${C}/families?categoryId=${encodeURIComponent(categoryId)}&limit=40&page=${page}`);
      all.push(...r.items);
      if (all.length >= Number(r.total) || !r.items.length) return all;
    }
    fail('分類內商品過多，無法比對');
  }

  const assets = new Map(); // file hash → asset id (one upload per distinct image)
  async function asset(file) {
    const full = path.join(dir, file), hash = sha(full);
    if (assets.has(hash)) return assets.get(hash);
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(full)], { type }), path.basename(file));
    const r = await api.upload(C + '/assets', form);
    assets.set(hash, r.assetId);
    return r.assetId;
  }

  let created = 0, completed = 0, n = 0;
  for (const f of plan.families) {
    n++;
    const categoryId = categoryIds[f.category];
    // List the whole category and match the name here (a Chinese `q` search fails on backends before 2026-12-03).
    const found = (await familiesIn(categoryId)).filter((x) => x.name === f.name);
    if (found.length > 1) fail(`「${f.name}」在分類中有 ${found.length} 筆同名商品，請先在後台整理`);
    let family = found[0] ? await api.get(`${C}/families/${found[0].familyId}`) : null;
    if (!family) {
      // Same rule as the admin editor: a blank product number becomes P{time code}-{row}, one time code per save.
      const stamp = Date.now().toString(36).toUpperCase();
      const skus = [];
      for (const [i, s] of f.skus.entries())
        skus.push({ code: `P${stamp}-${i + 1}`, label: s.label, options: { schemaVersion: 1, variant: s.label }, regularPrice: s.price.toFixed(2),
          memberPrice: s.price.toFixed(2), status: 'inactive', imageAssetId: await asset(s.image), initialStock: 0 });
      family = await api.post(C + '/families', { name: f.name, description: '', divisionId: division.id, categoryId, mainAssetId: await asset(f.mainImage), status: 'draft', productKind: 'fixed_physical', skus });
      created++;
      console.log(`(${n}/${plan.families.length}) 建立：${f.name}（${family.skus.map((s) => s.label + ' ' + s.code).join('、')}）`);
    } else console.log(`(${n}/${plan.families.length}) 已存在，檢查缺漏：${f.name}`);

    let fixed = false;
    for (const s of f.skus) {
      const sku = family.skus.find((x) => x.label === s.label);
      if (!sku) fail(`「${f.name}」缺少規格 ${s.label}，請在後台確認`);
      if (sku.stock === 0) {
        await api.post(`${C}/skus/${sku.skuId}/stock-adjustments`, { expectedStockVersion: sku.stockVersion, delta: STOCK, reason: '舊版商品匯入初始庫存' });
        fixed = true;
      }
    }
    family = await api.get(`${C}/families/${family.familyId}`);
    if (!(family.mediaAssetIds || []).length && f.gallery.length) {
      const ids = [];
      for (const g of f.gallery) ids.push(await asset(g.file));
      family = await api.put(`${C}/families/${family.familyId}/media`, { expectedVersion: family.version, assetIds: ids });
      fixed = true;
    }
    if (!family.contentLayout) {
      family = await api.patch(`${C}/families/${family.familyId}`, { expectedVersion: family.version, contentLayout: f.layout });
      fixed = true;
    }
    if (fixed && found[0]) completed++;
  }
  console.log(`\n完成：新建 ${created} 個商品，補齊 ${completed} 個既有商品；上傳圖片 ${assets.size} 張。全部維持未上架。`);
}

async function main() {
  const [cmd, dir, ...rest] = process.argv.slice(2);
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  if (!['plan', 'import'].includes(cmd) || !dir) {
    console.log('用法：\n  node tools/legacy-import/legacy-products.cjs plan <匯出資料夾> [--out plan.json]\n  node tools/legacy-import/legacy-products.cjs import <匯出資料夾> --site https://<API 網域> --email <管理員 Email>');
    process.exit(2);
  }
  const plan = buildPlan(path.resolve(dir));
  if (cmd === 'plan') {
    printPlan(plan);
    if (opt('--out')) { fs.writeFileSync(opt('--out'), JSON.stringify(plan, null, 2)); console.log('\n計畫已寫入 ' + opt('--out')); }
    return;
  }
  const site = opt('--site'), email = opt('--email');
  if (!site || !/^https?:\/\//.test(site) || !email) fail('import 需要 --site https://<API 網域> 與 --email <管理員 Email>');
  await runImport(path.resolve(dir), plan, { site, email });
}

main().catch((e) => { console.error((e.userFacing ? '停止：' : '錯誤：') + e.message); process.exit(1); });
