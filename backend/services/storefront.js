'use strict';
// 前台展示 (schema 056): 商品標籤, which products carry them and which one a card shows, and display blocks
// (公告列 / 側邊小卡片 / 快速選購 links). Display only: nothing here changes prices, stock or orders.
const ID = /^[1-9]\d{0,18}$/;
const TONES = ['green', 'gold', 'neutral', 'ink', 'sage', 'rose', 'blush', 'terracotta', 'blue', 'plum']; // 057
const SHAPES = ['ribbon', 'label', 'pill', 'outline']; // 057
const PLACEMENTS = ['banner', 'side_card', 'quick_link'];
const MAX_TAGS_PER_PRODUCT = 10;
// 059: built-in icons a 側邊小卡片 may show (the storefront draws them), uploaded pictures, and 選購指南 sections.
const ICONS = ['chat', 'truck', 'gift', 'leaf', 'flower', 'sparkle', 'drop', 'clock', 'calendar', 'phone', 'mail', 'pin', 'store', 'tag', 'percent',
  'heart', 'star', 'shield', 'box', 'cup'];
const IMAGE = /^storefront\/[0-9a-f-]{36}\.(png|jpg|webp)$/;
const SOURCES = ['tags', 'division', 'links', 'mixes']; // mixes: the running 搭配優惠 (065)
const MAX_SECTIONS = 30;
const fsp = require('node:fs/promises');
const uploads = require('./uploads');

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }
const invalid = (message) => fail('STOREFRONT_INVALID', message);
// Before 056 the tables are missing; before 057 the shape column is. The storefront then shows no tags.
const missing = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
const MAX_BULK = 200;
const sqlTime = (d) => d.toISOString().replace('T', ' ').replace('Z', '');
const iso = (v) => (v ? new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z')).toISOString() : null);

function text(v, max, label, { required = false } = {}) {
  if (v === undefined || v === null || v === '') { if (required) invalid(`請填寫${label}`); return null; }
  if (typeof v !== 'string' || v.trim().length > max || /[\u0000-\u001f\u007f<>]/.test(v)) invalid(`${label}須為 ${max} 字以內，不可包含 < >`);
  const t = v.trim();
  if (required && !t) invalid(`請填寫${label}`);
  return t || null;
}
function fields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('資料格式不正確');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) invalid(`不支援的欄位：${k}`);
}
const bool = (v, label) => { if (typeof v !== 'boolean') invalid(`${label}格式不正確`); return v ? 1 : 0; };
const sort = (v) => { if (!Number.isInteger(v) || v < 0 || v > 9999) invalid('排序須為 0～9999 的整數'); return v; };
const version = (v) => { if (typeof v !== 'string' || !ID.test(v)) invalid('缺少版本資訊，請重新整理後再試'); return v; };
async function transaction(pool, work) {
  if (typeof pool.getConnection !== 'function') return work(pool);
  const c = await pool.getConnection();
  try { await c.beginTransaction(); const r = await work(c); await c.commit(); return r; }
  catch (e) { try { await c.rollback(); } catch { /* keep the original error */ } throw e; }
  finally { c.release(); }
}

// ---------- 商品標籤 ----------
const toTag = (r) => ({ id: String(r.id), name: r.name, tone: r.tone, shape: r.shape, sortOrder: Number(r.sort_order), showInNav: Number(r.show_in_nav) === 1,
  active: Number(r.is_active) === 1, version: String(r.version), productCount: Number(r.product_count ?? 0) });
async function listTags(c) {
  const [rows] = await c.query(`SELECT t.id,t.name,t.tone,t.shape,t.sort_order,t.show_in_nav,t.is_active,CAST(t.version AS CHAR) AS version,
(SELECT COUNT(*) FROM product_tag_items i WHERE i.tag_id=t.id) AS product_count FROM product_tags t ORDER BY t.sort_order,t.id`);
  return rows.map(toTag);
}
function tagInput(body, update) {
  fields(body, ['name', 'tone', 'shape', 'sortOrder', 'showInNav', 'active', ...(update ? ['expectedVersion'] : [])]);
  if (!TONES.includes(body.tone)) invalid('請選擇標籤顏色');
  const shape = body.shape === undefined ? 'ribbon' : body.shape;
  if (!SHAPES.includes(shape)) invalid('請選擇標籤樣式');
  return { name: text(body.name, 20, '標籤名稱', { required: true }), tone: body.tone, shape, sortOrder: sort(body.sortOrder),
    showInNav: bool(body.showInNav, '快速選購目錄'), active: bool(body.active, '啟用狀態') };
}
async function createTag(c, body) {
  const t = tagInput(body, false);
  try {
    const [r] = await c.query('INSERT INTO product_tags(name,tone,shape,sort_order,show_in_nav,is_active,version,created_at,updated_at) VALUES(?,?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))',
      [t.name, t.tone, t.shape, t.sortOrder, t.showInNav, t.active]);
    return (await listTags(c)).find((x) => x.id === String(r.insertId));
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') fail('STOREFRONT_TAG_TAKEN', '已有同名的標籤', 409); throw e; }
}
async function updateTag(c, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到標籤', 404);
  const t = tagInput(body, true);
  let r;
  try {
    [r] = await c.query('UPDATE product_tags SET name=?,tone=?,shape=?,sort_order=?,show_in_nav=?,is_active=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?',
      [t.name, t.tone, t.shape, t.sortOrder, t.showInNav, t.active, id, version(body.expectedVersion)]);
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') fail('STOREFRONT_TAG_TAKEN', '已有同名的標籤', 409); throw e; }
  if (r.affectedRows !== 1) {
    const [[exists]] = await c.query('SELECT 1 AS ok FROM product_tags WHERE id=?', [id]);
    if (!exists) fail('STOREFRONT_NOT_FOUND', '找不到標籤', 404);
    fail('STOREFRONT_VERSION_CONFLICT', '標籤已被修改，請重新整理後再試', 409);
  }
  return (await listTags(c)).find((x) => x.id === id);
}

// ---------- 商品貼標籤 ----------
/** General products (any status, so tags can be set before listing) with their tags and the one shown on the card. */
async function listProductTags(c, { q = '', page = 1 } = {}) {
  if (typeof q !== 'string' || q.length > 50) invalid('搜尋文字過長');
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) invalid('頁數不正確');
  const where = "f.product_kind='fixed_physical'" + (q.trim() ? " AND f.name LIKE ? ESCAPE '!'" : '');
  const args = q.trim() ? ['%' + q.trim().replace(/[!%_]/g, (x) => '!' + x) + '%'] : [];
  const [[{ total }]] = await c.query(`SELECT COUNT(*) AS total FROM product_families f WHERE ${where}`, args);
  const [rows] = await c.query(`SELECT CAST(f.id AS CHAR) AS id,f.name,f.status,CAST(d.tag_id AS CHAR) AS display_tag_id FROM product_families f
LEFT JOIN product_family_display_tags d ON d.family_id=f.id WHERE ${where} ORDER BY f.name,f.id LIMIT 30 OFFSET ?`, [...args, (page - 1) * 30]);
  const ids = rows.map((r) => r.id);
  const [items] = ids.length ? await c.query('SELECT CAST(tag_id AS CHAR) AS tag_id,CAST(family_id AS CHAR) AS family_id FROM product_tag_items WHERE family_id IN (?)', [ids]) : [[]];
  return { total: Number(total), items: rows.map((r) => ({ familyId: r.id, name: r.name, status: r.status, displayTagId: r.display_tag_id || null,
    tagIds: items.filter((i) => i.family_id === r.id).map((i) => i.tag_id).sort((a, b) => Number(a) - Number(b)) })) };
}
async function setProductTags(pool, familyId, body) {
  if (typeof familyId !== 'string' || !ID.test(familyId)) fail('STOREFRONT_NOT_FOUND', '找不到商品', 404);
  fields(body, ['tagIds', 'displayTagId']);
  if (!Array.isArray(body.tagIds) || body.tagIds.length > MAX_TAGS_PER_PRODUCT || body.tagIds.some((x) => typeof x !== 'string' || !ID.test(x)))
    invalid(`每個商品最多 ${MAX_TAGS_PER_PRODUCT} 個標籤`);
  const tagIds = [...new Set(body.tagIds)];
  const display = body.displayTagId === null || body.displayTagId === undefined || body.displayTagId === '' ? null : body.displayTagId;
  if (display !== null && !tagIds.includes(display)) invalid('卡片顯示的標籤必須是這個商品的標籤之一');
  return transaction(pool, async (c) => {
    const [[f]] = await c.query("SELECT id FROM product_families WHERE id=? AND product_kind='fixed_physical' FOR UPDATE", [familyId]);
    if (!f) fail('STOREFRONT_NOT_FOUND', '找不到商品（療程不使用商品標籤）', 404);
    if (tagIds.length) {
      const [found] = await c.query('SELECT id FROM product_tags WHERE id IN (?)', [tagIds]);
      if (found.length !== tagIds.length) invalid('有標籤不存在，請重新整理後再試');
    }
    await c.query('DELETE FROM product_family_display_tags WHERE family_id=?', [familyId]);
    await c.query('DELETE FROM product_tag_items WHERE family_id=?', [familyId]);
    if (tagIds.length) await c.query('INSERT INTO product_tag_items(tag_id,family_id) VALUES ?', [tagIds.map((t) => [t, familyId])]);
    if (display) await c.query('INSERT INTO product_family_display_tags(family_id,tag_id) VALUES(?,?)', [familyId, display]);
    return { familyId, tagIds: tagIds.sort((a, b) => Number(a) - Number(b)), displayTagId: display };
  });
}

/**
 * 批次套用: add one tag to many products, or take it off them. A product that gets the tag and shows no tag yet shows
 * this one on its card; taking a tag off also stops showing it. Products keep their other tags.
 */
async function bulkProductTag(pool, tagId, body) {
  if (typeof tagId !== 'string' || !ID.test(tagId)) fail('STOREFRONT_NOT_FOUND', '找不到標籤', 404);
  fields(body, ['action', 'familyIds']);
  if (body.action !== 'add' && body.action !== 'remove') invalid('請選擇加上或移除標籤');
  if (!Array.isArray(body.familyIds) || !body.familyIds.length || body.familyIds.length > MAX_BULK || body.familyIds.some((x) => typeof x !== 'string' || !ID.test(x)))
    invalid(`請選擇 1～${MAX_BULK} 項商品`);
  const ids = [...new Set(body.familyIds)];
  return transaction(pool, async (c) => {
    const [[tag]] = await c.query('SELECT id FROM product_tags WHERE id=? FOR UPDATE', [tagId]);
    if (!tag) fail('STOREFRONT_NOT_FOUND', '找不到標籤', 404);
    const [families] = await c.query("SELECT CAST(id AS CHAR) AS id FROM product_families WHERE id IN (?) AND product_kind='fixed_physical' FOR UPDATE", [ids]);
    if (families.length !== ids.length) invalid('有商品不存在或是療程，請重新整理後再試');
    if (body.action === 'remove') {
      await c.query('DELETE FROM product_family_display_tags WHERE tag_id=? AND family_id IN (?)', [tagId, ids]);
      const [r] = await c.query('DELETE FROM product_tag_items WHERE tag_id=? AND family_id IN (?)', [tagId, ids]);
      // A product that showed this tag now shows its first remaining tag (if it has one).
      const [next] = await c.query(`SELECT CAST(i.family_id AS CHAR) AS family_id,CAST(MIN(t.id) AS CHAR) AS tag_id FROM product_tag_items i JOIN product_tags t ON t.id=i.tag_id
WHERE i.family_id IN (?) AND NOT EXISTS (SELECT 1 FROM product_family_display_tags d WHERE d.family_id=i.family_id)
AND t.sort_order=(SELECT MIN(t2.sort_order) FROM product_tag_items i2 JOIN product_tags t2 ON t2.id=i2.tag_id WHERE i2.family_id=i.family_id)
GROUP BY i.family_id`, [ids]);
      if (next.length) await c.query('INSERT INTO product_family_display_tags(family_id,tag_id) VALUES ?', [next.map((x) => [x.family_id, x.tag_id])]);
      return { changed: r.affectedRows, shown: next.length };
    }
    const [counts] = await c.query(`SELECT CAST(family_id AS CHAR) AS id,COUNT(*) AS n,SUM(tag_id=?) AS has FROM product_tag_items WHERE family_id IN (?) GROUP BY family_id`, [tagId, ids]);
    const full = counts.filter((x) => Number(x.has) === 0 && Number(x.n) >= MAX_TAGS_PER_PRODUCT);
    if (full.length) invalid(`有 ${full.length} 項商品已有 ${MAX_TAGS_PER_PRODUCT} 個標籤，請先移除其他標籤`);
    const adding = ids.filter((id) => !counts.some((x) => x.id === id && Number(x.has) > 0));
    if (adding.length) await c.query('INSERT INTO product_tag_items(tag_id,family_id) VALUES ?', [adding.map((f) => [tagId, f])]);
    const [shown] = await c.query('SELECT CAST(family_id AS CHAR) AS id FROM product_family_display_tags WHERE family_id IN (?)', [ids]);
    const show = ids.filter((id) => !shown.some((x) => x.id === id));
    if (show.length) await c.query('INSERT INTO product_family_display_tags(family_id,tag_id) VALUES ?', [show.map((f) => [f, tagId])]);
    return { changed: adding.length, shown: show.length };
  });
}

// ---------- 公告列 / 側邊小卡片 / 快速選購連結 ----------
const toBlock = (r) => ({ id: String(r.id), placement: r.placement, kicker: r.kicker || '', title: r.title, body: r.body || '', linkUrl: r.link_url || '',
  linkLabel: r.link_label || '', icon: r.icon || '', image: r.image_path ? '/uploads/' + r.image_path : '', sectionId: r.section_id ? String(r.section_id) : null,
  sortOrder: Number(r.sort_order), active: Number(r.is_active) === 1, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), version: String(r.version) });
const BLOCK_COLUMNS = `CAST(id AS CHAR) AS id,placement,kicker,title,body,link_url,link_label,sort_order,is_active,CAST(version AS CHAR) AS version,
DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS starts_at,DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at`;
const MEDIA_COLUMNS = ',icon,image_path,CAST(section_id AS CHAR) AS section_id'; // 059
/** Blocks with their icon, picture and section; before 059 without them (the storefront keeps working). */
async function selectBlocks(c, tail, args = []) {
  try { return (await c.query(`SELECT ${BLOCK_COLUMNS}${MEDIA_COLUMNS} FROM storefront_blocks ${tail}`, args))[0]; }
  catch (e) { if (e.code !== 'ER_BAD_FIELD_ERROR') throw e; }
  return (await c.query(`SELECT ${BLOCK_COLUMNS} FROM storefront_blocks ${tail}`, args))[0];
}
async function listBlocks(c) {
  return (await selectBlocks(c, 'ORDER BY placement,sort_order,id')).map(toBlock);
}
function link(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 255 || /[\s<>"']/.test(v) || !/^(\/[^/]|https:\/\/[^/])/.test(v)) invalid('連結須為站內路徑（例如 /blog）或 https:// 開頭的網址');
  return v;
}
function when(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v)) || !/(Z|[+-]\d{2}:\d{2})$/.test(v)) invalid(`${label}格式不正確`);
  return new Date(v);
}
/** The picture of a 小卡片: an uploaded file under /uploads/storefront/ ('' = none). */
function imagePath(v) {
  if (v === undefined || v === null || v === '') return null;
  const p = typeof v === 'string' ? v.replace(/^\/uploads\//, '') : '';
  if (!IMAGE.test(p)) invalid('小卡片圖片格式不正確，請重新上傳');
  return p;
}
function blockInput(body, update) {
  fields(body, ['placement', 'kicker', 'title', 'body', 'linkUrl', 'linkLabel', 'icon', 'image', 'sectionId', 'sortOrder', 'active', 'startsAt', 'endsAt', ...(update ? ['expectedVersion'] : [])]);
  if (!PLACEMENTS.includes(body.placement)) invalid('請選擇顯示位置');
  const b = { placement: body.placement, kicker: text(body.kicker, 12, '小標'), title: text(body.title, 40, '標題', { required: true }), body: text(body.body, 80, '內文'),
    linkUrl: link(body.linkUrl), linkLabel: text(body.linkLabel, 20, '連結文字'), sortOrder: sort(body.sortOrder), active: bool(body.active, '啟用狀態'),
    startsAt: when(body.startsAt, '開始時間'), endsAt: when(body.endsAt, '結束時間'), icon: null, image: null, sectionId: null };
  if (b.placement === 'quick_link' && !b.linkUrl) invalid('快速選購的連結請填寫網址');
  if (b.startsAt && b.endsAt && b.endsAt <= b.startsAt) invalid('結束時間須晚於開始時間');
  if (b.placement === 'side_card') {
    if (body.icon !== undefined && body.icon !== null && body.icon !== '') {
      if (!ICONS.includes(body.icon)) invalid('請選擇小卡片圖示');
      b.icon = body.icon;
    }
    b.image = imagePath(body.image);
    if (b.icon && b.image) invalid('小卡片請選擇圖示或圖片其中一種');
  }
  if (b.placement === 'quick_link' && body.sectionId !== undefined && body.sectionId !== null && body.sectionId !== '') {
    if (typeof body.sectionId !== 'string' || !ID.test(body.sectionId)) invalid('目錄區塊格式不正確');
    b.sectionId = body.sectionId;
  }
  return b;
}
const blockArgs = (b) => [b.placement, b.kicker, b.title, b.body, b.linkUrl, b.linkLabel, b.sortOrder, b.active, b.startsAt && sqlTime(b.startsAt), b.endsAt && sqlTime(b.endsAt)];
/** 059 columns are written only when used, so plain blocks still save before 059 is applied. */
const uses059 = (b) => !!(b.icon || b.image || b.sectionId);
async function checkBlockRefs(c, b) {
  if (b.image) {
    const file = uploads.resolveStored(b.image);
    if (!file || !(await fsp.stat(file).then((x) => x.isFile(), () => false))) invalid('找不到小卡片圖片，請重新上傳');
  }
  if (b.sectionId) {
    const [[sec]] = await c.query("SELECT 1 AS ok FROM storefront_catalog_sections WHERE id=? AND source='links'", [b.sectionId]);
    if (!sec) invalid('請選擇「自訂連結」類型的目錄區塊');
  }
}
async function columns059(c) {
  try { await c.query('SELECT icon FROM storefront_blocks LIMIT 0'); return true; }
  catch (e) { if (e.code === 'ER_BAD_FIELD_ERROR') return false; throw e; }
}
async function createBlock(c, body) {
  const b = blockInput(body, false);
  await checkBlockRefs(c, b);
  const media = uses059(b) || (await columns059(c));
  const [r] = await c.query(media
    ? `INSERT INTO storefront_blocks(placement,kicker,title,body,link_url,link_label,sort_order,is_active,starts_at,ends_at,icon,image_path,section_id,version,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`
    : `INSERT INTO storefront_blocks(placement,kicker,title,body,link_url,link_label,sort_order,is_active,starts_at,ends_at,version,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, media ? [...blockArgs(b), b.icon, b.image, b.sectionId] : blockArgs(b));
  return (await listBlocks(c)).find((x) => x.id === String(r.insertId));
}
/** Returns { item, oldImages }: a picture replaced or taken off is deleted after the change is saved. */
async function updateBlock(c, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到這個項目', 404);
  const b = blockInput(body, true);
  await checkBlockRefs(c, b);
  const media = uses059(b) || (await columns059(c));
  const before = media ? (await selectBlocks(c, 'WHERE id=?', [id]))[0] : null;
  const [r] = await c.query(`UPDATE storefront_blocks SET placement=?,kicker=?,title=?,body=?,link_url=?,link_label=?,sort_order=?,is_active=?,starts_at=?,ends_at=?,
${media ? 'icon=?,image_path=?,section_id=?,' : ''}version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?`,
  [...blockArgs(b), ...(media ? [b.icon, b.image, b.sectionId] : []), id, version(body.expectedVersion)]);
  if (r.affectedRows !== 1) {
    const [[exists]] = await c.query('SELECT 1 AS ok FROM storefront_blocks WHERE id=?', [id]);
    if (!exists) fail('STOREFRONT_NOT_FOUND', '找不到這個項目', 404);
    fail('STOREFRONT_VERSION_CONFLICT', '內容已被修改，請重新整理後再試', 409);
  }
  const old = before?.image_path && before.image_path !== b.image ? [before.image_path] : [];
  return { item: (await listBlocks(c)).find((x) => x.id === id), oldImages: old };
}
async function deleteBlock(c, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到這個項目', 404);
  fields(body, ['expectedVersion']);
  const [before] = await selectBlocks(c, 'WHERE id=?', [id]);
  const [r] = await c.query('DELETE FROM storefront_blocks WHERE id=? AND version=?', [id, version(body.expectedVersion)]);
  if (r.affectedRows !== 1) fail('STOREFRONT_VERSION_CONFLICT', '內容已被修改或刪除，請重新整理後再試', 409);
  return { deleted: true, oldImages: before?.image_path ? [before.image_path] : [] };
}

// ---------- 選購指南 sections (059) ----------
const toSection = (r) => ({ id: String(r.id), title: r.title, source: r.source, divisionId: r.division_id ? String(r.division_id) : null,
  sortOrder: Number(r.sort_order), startOpen: Number(r.start_open) === 1, active: Number(r.is_active) === 1, version: String(r.version) });
const SECTION_COLUMNS = 'CAST(id AS CHAR) AS id,title,source,CAST(division_id AS CHAR) AS division_id,sort_order,start_open,is_active,CAST(version AS CHAR) AS version';
async function listSections(c) {
  const [rows] = await c.query(`SELECT ${SECTION_COLUMNS} FROM storefront_catalog_sections ORDER BY sort_order,id`);
  return rows.map(toSection);
}
/** 065 lets a section list the running 搭配優惠 (source 'mixes'). Probed once it is there. */
let mixesReady = false;
async function hasMixesSource(c) {
  if (mixesReady) return true;
  const [[r]] = await c.query("SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='storefront_catalog_sections' AND COLUMN_NAME='source'");
  mixesReady = !!r && String(r.t).includes("'mixes'");
  return mixesReady;
}
async function sectionInput(c, body, update) {
  fields(body, ['title', 'source', 'divisionId', 'sortOrder', 'startOpen', 'active', ...(update ? ['expectedVersion'] : [])]);
  if (!SOURCES.includes(body.source)) invalid('請選擇區塊內容');
  const s = { title: text(body.title, 20, '區塊標題', { required: true }), source: body.source, divisionId: null, sortOrder: sort(body.sortOrder),
    startOpen: bool(body.startOpen, '預設展開'), active: bool(body.active, '啟用狀態') };
  if (s.source === 'division') {
    if (typeof body.divisionId !== 'string' || !ID.test(body.divisionId)) invalid('請選擇事業部');
    const [[d]] = await c.query("SELECT 1 AS ok FROM business_divisions WHERE id=? AND code<>'treatment'", [body.divisionId]);
    if (!d) invalid('找不到這個事業部');
    s.divisionId = body.divisionId;
  }
  if (s.source === 'mixes' && !(await hasMixesSource(c))) fail('STOREFRONT_SCHEMA_MISSING', '資料庫尚未套用 065（選購指南的搭配優惠區塊）', 503);
  return s;
}
async function createSection(c, body) {
  const s = await sectionInput(c, body, false);
  const [[{ n }]] = await c.query('SELECT COUNT(*) AS n FROM storefront_catalog_sections');
  if (Number(n) >= MAX_SECTIONS) invalid(`選購指南最多 ${MAX_SECTIONS} 個區塊`);
  const [r] = await c.query(`INSERT INTO storefront_catalog_sections(title,source,division_id,sort_order,start_open,is_active,version,created_at,updated_at)
VALUES(?,?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [s.title, s.source, s.divisionId, s.sortOrder, s.startOpen, s.active]);
  return (await listSections(c)).find((x) => x.id === String(r.insertId));
}
async function updateSection(pool, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到這個區塊', 404);
  return transaction(pool, async (c) => {
    const s = await sectionInput(c, body, true);
    const [[cur]] = await c.query('SELECT source FROM storefront_catalog_sections WHERE id=? FOR UPDATE', [id]);
    if (!cur) fail('STOREFRONT_NOT_FOUND', '找不到這個區塊', 404);
    // A links section that becomes another kind hands its links to 「更多」.
    if (cur.source === 'links' && s.source !== 'links') await c.query('UPDATE storefront_blocks SET section_id=NULL WHERE section_id=?', [id]);
    const [r] = await c.query(`UPDATE storefront_catalog_sections SET title=?,source=?,division_id=?,sort_order=?,start_open=?,is_active=?,version=version+1,
updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?`, [s.title, s.source, s.divisionId, s.sortOrder, s.startOpen, s.active, id, version(body.expectedVersion)]);
    if (r.affectedRows !== 1) fail('STOREFRONT_VERSION_CONFLICT', '區塊已被修改，請重新整理後再試', 409);
    return (await listSections(c)).find((x) => x.id === id);
  });
}
async function deleteSection(pool, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到這個區塊', 404);
  fields(body, ['expectedVersion']);
  return transaction(pool, async (c) => {
    const [[cur]] = await c.query('SELECT 1 AS ok FROM storefront_catalog_sections WHERE id=? AND version=? FOR UPDATE', [id, version(body.expectedVersion)]);
    if (!cur) fail('STOREFRONT_VERSION_CONFLICT', '區塊已被修改或刪除，請重新整理後再試', 409);
    await c.query('UPDATE storefront_blocks SET section_id=NULL WHERE section_id=?', [id]);
    await c.query('DELETE FROM storefront_catalog_sections WHERE id=?', [id]);
    return { deleted: true };
  });
}
/**
 * 拖曳排序: the full list of section ids in their new order, saved at once (order numbers 10, 20, 30 …). The list must
 * name every section exactly once, so a page that missed someone else's change is refused instead of guessing.
 */
async function orderSections(pool, body) {
  fields(body, ['ids']);
  if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > MAX_SECTIONS || body.ids.some((x) => typeof x !== 'string' || !ID.test(x))
    || new Set(body.ids).size !== body.ids.length) invalid('區塊順序格式不正確');
  return transaction(pool, async (c) => {
    const [rows] = await c.query('SELECT CAST(id AS CHAR) AS id FROM storefront_catalog_sections FOR UPDATE');
    if (rows.length !== body.ids.length || rows.some((r) => !body.ids.includes(r.id)))
      fail('STOREFRONT_VERSION_CONFLICT', '目錄區塊已被修改，請重新整理後再排序', 409);
    for (const [i, id] of body.ids.entries())
      await c.query('UPDATE storefront_catalog_sections SET sort_order=?,version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND sort_order<>?', [(i + 1) * 10, id, (i + 1) * 10]);
    return { items: await listSections(c) };
  });
}
/**
 * 改為自訂目錄: write the guide as it is built automatically now (精選, one section per 事業部, 更多 with the existing
 * links) so the admin edits from there. Refused once sections exist.
 */
async function customizeCatalog(pool) {
  return transaction(pool, async (c) => {
    const [[{ n }]] = await c.query('SELECT COUNT(*) AS n FROM storefront_catalog_sections FOR UPDATE');
    if (Number(n) > 0) fail('STOREFRONT_CATALOG_CUSTOM', '選購指南已是自訂目錄，請重新整理', 409);
    const [divisions] = await c.query("SELECT CAST(id AS CHAR) AS id,name FROM business_divisions WHERE code<>'treatment' AND is_active=1 ORDER BY sort_order,id");
    const rows = [['精選', 'tags', null], ...((await hasMixesSource(c)) ? [['搭配優惠', 'mixes', null]] : []), ...divisions.map((d) => [String(d.name).slice(0, 20), 'division', d.id]), ['更多', 'links', null]];
    for (const [i, [title, source, divisionId]] of rows.entries())
      await c.query(`INSERT INTO storefront_catalog_sections(title,source,division_id,sort_order,start_open,is_active,version,created_at,updated_at)
VALUES(?,?,?,?,1,1,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [title, source, divisionId, (i + 1) * 10]);
    const [[more]] = await c.query("SELECT id FROM storefront_catalog_sections WHERE source='links' ORDER BY id DESC LIMIT 1");
    await c.query("UPDATE storefront_blocks SET section_id=? WHERE placement='quick_link' AND section_id IS NULL", [more.id]);
    return { items: await listSections(c) };
  });
}
/** 恢復自動目錄: remove every section; links stay (under 「更多」). */
async function resetCatalog(pool) {
  return transaction(pool, async (c) => {
    await c.query('UPDATE storefront_blocks SET section_id=NULL WHERE section_id IS NOT NULL');
    await c.query('DELETE FROM storefront_catalog_sections');
    return { items: [] };
  });
}

// ---------- storefront (public) ----------
/** What the storefront shows now: 快速選購 tags and links, 公告列 lines and 側邊小卡片. Before 056: nothing. */
async function publicContent(c, now = new Date()) {
  const at = sqlTime(now);
  try {
    const [tags] = await c.query(`SELECT CAST(t.id AS CHAR) AS id,t.name,t.tone,t.shape FROM product_tags t WHERE t.is_active=1 AND t.show_in_nav=1
AND EXISTS (SELECT 1 FROM product_tag_items i JOIN product_families f ON f.id=i.family_id WHERE i.tag_id=t.id AND f.status='active') ORDER BY t.sort_order,t.id`);
    const blocks = await selectBlocks(c, 'WHERE is_active=1 AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>?) ORDER BY sort_order,id', [at, at]);
    const shown = blocks.map(toBlock).map(({ version: _v, active: _a, startsAt: _s, ...b }) => b);
    // 選購指南 set by hand (059): the active sections in order; null = built automatically.
    let catalog = null;
    try {
      const [rows] = await c.query(`SELECT ${SECTION_COLUMNS} FROM storefront_catalog_sections ORDER BY sort_order,id`);
      if (rows.length) catalog = rows.map(toSection).filter((x) => x.active).map(({ version: _v, active: _a, sortOrder: _o, ...x }) => x);
    } catch (e) { if (!missing(e)) throw e; }
    return { tags: tags.map((t) => ({ id: t.id, name: t.name, tone: t.tone, shape: t.shape })), links: shown.filter((b) => b.placement === 'quick_link'),
      banners: shown.filter((b) => b.placement === 'banner'), sideCards: shown.filter((b) => b.placement === 'side_card'), catalog };
  } catch (e) {
    if (missing(e)) return { tags: [], links: [], banners: [], sideCards: [], catalog: null };
    throw e;
  }
}
/** Tags of the given products, for the public catalog: { familyId → { shown, ids } }. Before 056: none. */
async function tagsForFamilies(c, familyIds) {
  const result = new Map();
  if (!familyIds.length) return result;
  try {
    const [rows] = await c.query(`SELECT CAST(i.family_id AS CHAR) AS family_id,CAST(t.id AS CHAR) AS id,t.name,t.tone,t.shape,(d.tag_id IS NOT NULL) AS shown
FROM product_tag_items i JOIN product_tags t ON t.id=i.tag_id AND t.is_active=1
LEFT JOIN product_family_display_tags d ON d.family_id=i.family_id AND d.tag_id=i.tag_id WHERE i.family_id IN (?) ORDER BY t.sort_order,t.id`, [familyIds]);
    for (const r of rows) {
      const e = result.get(r.family_id) || { shown: null, ids: [] };
      e.ids.push(r.id);
      if (Number(r.shown) === 1) e.shown = { id: r.id, name: r.name, tone: r.tone, shape: r.shape };
      result.set(r.family_id, e);
    }
  } catch (e) { if (!missing(e)) throw e; }
  return result;
}

// ---------- 商品排序: 置頂商品 (060) ----------
const MAX_PINS = 60;
const NO_060 = '資料庫尚未套用 060（商品排序）';
const missing060 = (e) => e && e.code === 'ER_NO_SUCH_TABLE' && /product_family_pins/.test(e.message || e.sqlMessage || '');
/** The pinned products in order, with what the admin needs to recognise them. Before 060: { ready: false }. */
async function listPins(c) {
  try {
    const [rows] = await c.query(`SELECT CAST(p.family_id AS CHAR) AS family_id,f.name,f.status FROM product_family_pins p
JOIN product_families f ON f.id=p.family_id ORDER BY p.sort_order,p.family_id`);
    return { ready: true, items: rows.map((r) => ({ familyId: r.family_id, name: r.name, status: r.status })) };
  } catch (e) { if (missing060(e)) return { ready: false, items: [] }; throw e; }
}
/** Saves the whole 置頂 list at once (order = array order); general products only. */
async function setPins(pool, body) {
  fields(body, ['familyIds']);
  const ids = body.familyIds;
  if (!Array.isArray(ids) || ids.length > MAX_PINS || ids.some((x) => typeof x !== 'string' || !ID.test(x))) invalid(`置頂商品最多 ${MAX_PINS} 項`);
  if (new Set(ids).size !== ids.length) invalid('置頂商品不可重複');
  try {
    return await transaction(pool, async (c) => {
      if (ids.length) {
        const [found] = await c.query("SELECT CAST(id AS CHAR) AS id FROM product_families WHERE id IN (?) AND product_kind='fixed_physical'", [ids]);
        if (found.length !== ids.length) fail('STOREFRONT_NOT_FOUND', '有商品不存在或不是一般商品，請重新整理後再試', 404);
      }
      await c.query('DELETE FROM product_family_pins');
      if (ids.length) await c.query('INSERT INTO product_family_pins(family_id,sort_order) VALUES ?', [ids.map((id, i) => [id, (i + 1) * 10])]);
      return listPins(c);
    });
  } catch (e) { if (missing060(e)) fail('STOREFRONT_SCHEMA_PENDING', NO_060, 503); throw e; }
}

/** Unused 小卡片 pictures are kept this long: a newer one may still be in an open editor, not saved yet. */
const SWEEP_MIN_AGE_MS = 24 * 3600 * 1000;
/**
 * Deletes 小卡片 pictures (059) that no card uses and that are older than a day: uploads whose card was never saved, or
 * left behind when a delete failed. Before 059 there is nothing to sweep. Returns the stored paths it removed.
 */
async function sweepImages(c, { dir, remove, now = Date.now(), minAgeMs = SWEEP_MIN_AGE_MS }) {
  let names;
  try { names = await fsp.readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const stored = names.map((n) => 'storefront/' + n).filter((p) => IMAGE.test(p));
  if (!stored.length) return [];
  let used;
  try {
    const [rows] = await c.query('SELECT image_path FROM storefront_blocks WHERE image_path IS NOT NULL');
    used = new Set(rows.map((r) => r.image_path));
  } catch (e) { if (missing(e)) return []; throw e; }
  const old = [];
  for (const p of stored) {
    if (used.has(p)) continue;
    const st = await fsp.stat(require('node:path').join(dir, p.slice('storefront/'.length))).catch(() => null);
    if (st && now - st.mtimeMs >= minAgeMs) old.push(p);
  }
  if (old.length) await remove(old);
  return old;
}

const _reset = () => { mixesReady = false; };
module.exports = { _reset, listPins, setPins, MAX_PINS, sweepImages, SWEEP_MIN_AGE_MS, listTags, createTag, updateTag, listProductTags, setProductTags, bulkProductTag, listBlocks, createBlock, updateBlock, deleteBlock, publicContent, tagsForFamilies,
  listSections, createSection, updateSection, deleteSection, orderSections, customizeCatalog, resetCatalog, TONES, SHAPES, PLACEMENTS, ICONS };
