'use strict';
// 前台展示 (schema 056): 商品標籤, which products carry them and which one a card shows, and display blocks
// (公告列 / 側邊小卡片 / 快速選購 links). Display only: nothing here changes prices, stock or orders.
const ID = /^[1-9]\d{0,18}$/;
const TONES = ['green', 'gold', 'neutral', 'ink', 'sage', 'rose', 'blush', 'terracotta', 'blue', 'plum']; // 057
const SHAPES = ['ribbon', 'label', 'pill', 'outline']; // 057
const PLACEMENTS = ['banner', 'side_card', 'quick_link'];
const MAX_TAGS_PER_PRODUCT = 10;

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
  linkLabel: r.link_label || '', sortOrder: Number(r.sort_order), active: Number(r.is_active) === 1, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), version: String(r.version) });
const BLOCK_COLUMNS = `CAST(id AS CHAR) AS id,placement,kicker,title,body,link_url,link_label,sort_order,is_active,CAST(version AS CHAR) AS version,
DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS starts_at,DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS ends_at`;
async function listBlocks(c) {
  const [rows] = await c.query(`SELECT ${BLOCK_COLUMNS} FROM storefront_blocks ORDER BY placement,sort_order,id`);
  return rows.map(toBlock);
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
function blockInput(body, update) {
  fields(body, ['placement', 'kicker', 'title', 'body', 'linkUrl', 'linkLabel', 'sortOrder', 'active', 'startsAt', 'endsAt', ...(update ? ['expectedVersion'] : [])]);
  if (!PLACEMENTS.includes(body.placement)) invalid('請選擇顯示位置');
  const b = { placement: body.placement, kicker: text(body.kicker, 12, '小標'), title: text(body.title, 40, '標題', { required: true }), body: text(body.body, 80, '內文'),
    linkUrl: link(body.linkUrl), linkLabel: text(body.linkLabel, 20, '連結文字'), sortOrder: sort(body.sortOrder), active: bool(body.active, '啟用狀態'),
    startsAt: when(body.startsAt, '開始時間'), endsAt: when(body.endsAt, '結束時間') };
  if (b.placement === 'quick_link' && !b.linkUrl) invalid('快速選購的連結請填寫網址');
  if (b.startsAt && b.endsAt && b.endsAt <= b.startsAt) invalid('結束時間須晚於開始時間');
  return b;
}
const blockArgs = (b) => [b.placement, b.kicker, b.title, b.body, b.linkUrl, b.linkLabel, b.sortOrder, b.active, b.startsAt && sqlTime(b.startsAt), b.endsAt && sqlTime(b.endsAt)];
async function createBlock(c, body) {
  const b = blockInput(body, false);
  const [r] = await c.query(`INSERT INTO storefront_blocks(placement,kicker,title,body,link_url,link_label,sort_order,is_active,starts_at,ends_at,version,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, blockArgs(b));
  return (await listBlocks(c)).find((x) => x.id === String(r.insertId));
}
async function updateBlock(c, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到這個項目', 404);
  const b = blockInput(body, true);
  const [r] = await c.query(`UPDATE storefront_blocks SET placement=?,kicker=?,title=?,body=?,link_url=?,link_label=?,sort_order=?,is_active=?,starts_at=?,ends_at=?,
version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=? AND version=?`, [...blockArgs(b), id, version(body.expectedVersion)]);
  if (r.affectedRows !== 1) {
    const [[exists]] = await c.query('SELECT 1 AS ok FROM storefront_blocks WHERE id=?', [id]);
    if (!exists) fail('STOREFRONT_NOT_FOUND', '找不到這個項目', 404);
    fail('STOREFRONT_VERSION_CONFLICT', '內容已被修改，請重新整理後再試', 409);
  }
  return (await listBlocks(c)).find((x) => x.id === id);
}
async function deleteBlock(c, id, body) {
  if (typeof id !== 'string' || !ID.test(id)) fail('STOREFRONT_NOT_FOUND', '找不到這個項目', 404);
  fields(body, ['expectedVersion']);
  const [r] = await c.query('DELETE FROM storefront_blocks WHERE id=? AND version=?', [id, version(body.expectedVersion)]);
  if (r.affectedRows !== 1) fail('STOREFRONT_VERSION_CONFLICT', '內容已被修改或刪除，請重新整理後再試', 409);
  return { deleted: true };
}

// ---------- storefront (public) ----------
/** What the storefront shows now: 快速選購 tags and links, 公告列 lines and 側邊小卡片. Before 056: nothing. */
async function publicContent(c, now = new Date()) {
  const at = sqlTime(now);
  try {
    const [tags] = await c.query(`SELECT CAST(t.id AS CHAR) AS id,t.name,t.tone,t.shape FROM product_tags t WHERE t.is_active=1 AND t.show_in_nav=1
AND EXISTS (SELECT 1 FROM product_tag_items i JOIN product_families f ON f.id=i.family_id WHERE i.tag_id=t.id AND f.status='active') ORDER BY t.sort_order,t.id`);
    const [blocks] = await c.query(`SELECT ${BLOCK_COLUMNS} FROM storefront_blocks WHERE is_active=1 AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>?)
ORDER BY sort_order,id`, [at, at]);
    const shown = blocks.map(toBlock).map(({ version: _v, active: _a, startsAt: _s, ...b }) => b);
    return { tags: tags.map((t) => ({ id: t.id, name: t.name, tone: t.tone, shape: t.shape })), links: shown.filter((b) => b.placement === 'quick_link'),
      banners: shown.filter((b) => b.placement === 'banner'), sideCards: shown.filter((b) => b.placement === 'side_card') };
  } catch (e) {
    if (missing(e)) return { tags: [], links: [], banners: [], sideCards: [] };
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

module.exports = { listTags, createTag, updateTag, listProductTags, setProductTags, bulkProductTag, listBlocks, createBlock, updateBlock, deleteBlock, publicContent, tagsForFamilies, TONES, SHAPES, PLACEMENTS };
