'use strict';
const { fail } = require('./orders');
const templates = ['general', 'skincare', 'gift', 'treatment', 'supplement'];
function parse(raw) {
  if (raw === undefined) return undefined;
  let v;
  try {
    v = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    fail('商品內容格式錯誤');
  }
  if (
    !v ||
    Array.isArray(v) ||
    v.version !== 1 ||
    !templates.includes(v.template) ||
    typeof v.showSkinTypes !== 'boolean' ||
    !Array.isArray(v.attributes) ||
    v.attributes.length > 12 ||
    !Array.isArray(v.sections) ||
    v.sections.length > 16
  )
    fail('商品內容格式或版本錯誤');
  if (
    Object.keys(v).some(
      (k) => !['version', 'template', 'showSkinTypes', 'attributes', 'sections'].includes(k),
    )
  )
    fail('商品內容含不支援欄位');
  for (const a of v.attributes)
    if (
      !a ||
      typeof a.label !== 'string' ||
      !a.label.trim() ||
      a.label.length > 60 ||
      typeof a.value !== 'string' ||
      a.value.length > 2000 ||
      Object.keys(a).some((k) => !['label', 'value'].includes(k))
    )
      fail('基本資訊名稱或內容無效');
  for (const s of v.sections)
    if (
      !s ||
      typeof s.title !== 'string' ||
      !s.title.trim() ||
      s.title.length > 80 ||
      typeof s.body !== 'string' ||
      s.body.length > 8000 ||
      Object.keys(s).some((k) => !['title', 'body'].includes(k))
    )
      fail('商品內容標題或文字無效');
  if (Buffer.byteLength(JSON.stringify(v), 'utf8') > 60000) fail('商品內容總長度超過限制');
  return v;
}
async function save(c, id, value) {
  if (value === undefined) return;
  try {
    await c.query('UPDATE products SET content_layout=? WHERE id=?', [JSON.stringify(value), id]);
  } catch (e) {
    if (e.code === 'ER_BAD_FIELD_ERROR') fail('商品彈性內容尚未完成資料庫準備，未儲存變更', 503);
    throw e;
  }
}
module.exports = { parse, save };
