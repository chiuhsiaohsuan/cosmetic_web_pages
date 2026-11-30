'use strict';
const crypto = require('node:crypto');
const MAX64 = 18446744073709551615n;
function fail(code, message, status = 400) {
  throw Object.assign(Error(message), { code, status });
}
function id(value, kind = 'family') {
  if (
    typeof value !== 'string' ||
    !/[1-9][0-9]*/.test(value) ||
    !/^[1-9][0-9]*$/.test(value) ||
    value.length > 20 ||
    BigInt(value) > (kind === 'sku' || kind === 'actor' ? 2147483647n : MAX64)
  )
    fail('SKU_ID_INVALID', '識別碼型別或範圍不正確');
  return value;
}
const version = (value) => id(value);
function integer(value, min = 0, max = 2147483647) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail('SKU_INTEGER_INVALID', '數量必須為有效整數');
  return value;
}
function money(value) {
  try { const M = require('./money'); return M.formatCents(M.parseMoneyToCents(value)); }
  catch { fail('SKU_MONEY_INVALID', 'Invalid money precision or range'); }
}
function text(value, max) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    fail('SKU_TEXT_INVALID', '文字內容不正確');
  return value.trim().normalize('NFC');
}
function fields(value, allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    fail('SKU_INPUT_INVALID', '包含不支援欄位');
}
function normalized(value, depth = 0) {
  if (depth > 6) fail('SKU_SPEC_INVALID', '規格層級過深');
  if (typeof value === 'string') return text(value, 160);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0)
      fail('SKU_SPEC_INVALID', '規格數值請使用明確單位及十進位字串');
    return value;
  }
  if (typeof value === 'boolean' || value === null) return value;
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    fail('SKU_SPEC_INVALID', '規格必須使用物件');
  const out = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (
      !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) ||
      ['constructor', 'prototype', '__proto__'].includes(key)
    )
      fail('SKU_SPEC_INVALID', '不支援的規格鍵');
    out[key] = normalized(value[key], depth + 1);
    if (key === 'unit' && typeof out[key] === 'string') out[key] = out[key].toLowerCase();
    if (key === 'value' && typeof out[key] === 'string' && /^\d+(\.\d+)?$/.test(out[key])) {
      const [whole, fraction = ''] = out[key].split('.');
      out[key] =
        BigInt(whole).toString() +
        (fraction.replace(/0+$/, '') ? '.' + fraction.replace(/0+$/, '') : '');
    }
  }
  return out;
}
function spec(value) {
  const options = normalized(value);
  if (
    !options ||
    typeof options !== 'object' ||
    options.schemaVersion !== 1 ||
    Object.keys(options).length < 2
  )
    fail('SKU_SPEC_INVALID', '缺少規格版本或選項');
  const canonical = JSON.stringify(options);
  if (Buffer.byteLength(canonical) > 4096) fail('SKU_SPEC_INVALID', '規格內容過長');
  return { options, key: crypto.createHash('sha256').update(canonical).digest('hex') };
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const result = Object.create(null);
    for (const k of Object.keys(value).sort()) result[k] = stable(value[k]);
    return result;
  }
  return value;
}
const digest = (value) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
function requestKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{16,100}$/.test(value))
    fail('SKU_REQUEST_KEY_INVALID', '缺少有效 Idempotency-Key');
  return value.toLowerCase();
}
function sku(body, creating = false, { allowActive = false } = {}) {
  fields(body, [
    'code',
    'label',
    'options',
    'regularPrice',
    'memberPrice',
    'status',
    'imageAssetId',
    ...(creating
      ? ['initialStock', 'stockReason']
      : ['expectedSkuVersion', 'expectedFamilyVersion']),
  ]);
  const code = text(body.code, 64).toUpperCase();
  if (!/^[-A-Z0-9_]+$/.test(code)) fail('SKU_CODE_INVALID', '規格代碼格式不正確');
  const prices = {
    regularPrice: money(body.regularPrice),
    memberPrice: body.memberPrice === null ? null : money(body.memberPrice),
  };
  if(require('./commerce-policy').enabled()){require('./commerce-policy').integerMoney(prices.regularPrice);if(prices.memberPrice!==null)require('./commerce-policy').integerMoney(prices.memberPrice);}
  if (prices.memberPrice !== null && moneyCents(prices.memberPrice) > moneyCents(prices.regularPrice))
    fail('SKU_MEMBER_PRICE_INVALID', '會員價不可高於一般價');
  if (body.status !== 'inactive' && !(allowActive && body.status === 'active'))
    fail('SKU_ACTIVATION_NOT_OPEN', '正式規格啟用尚未開放', 409);
  if (creating && (body.initialStock ?? 0) !== 0)
    fail('SKU_INITIAL_STOCK_NOT_OPEN', '新規格先以零庫存建立，庫存需另行授權調整', 409);
  const specification = spec(body.options);
  return {
    code,
    label: text(body.label, 80),
    ...prices,
    status: body.status,
    imageAssetId: body.imageAssetId == null ? null : id(body.imageAssetId, 'asset'),
    ...specification,
    ...(creating
      ? {}
      : {
          expectedSkuVersion: version(body.expectedSkuVersion),
          expectedFamilyVersion: version(body.expectedFamilyVersion),
        }),
  };
}
function moneyCents(value) { return require('./money').parseMoneyToCents(value); }

function create(body) {
  fields(body, [
    'name',
    'description',
    'divisionId',
    'categoryId',
    'mainAssetId',
    'slug',
    'status',
    'productKind',
    'skus',
  ]);
  if (body.productKind !== 'fixed_physical')
    fail('SKU_SERVICE_MODEL_NOT_READY', '服務與套票目前僅提供設計及隔離展示', 409);
  if (body.status !== 'draft') fail('SKU_ACTIVATION_NOT_OPEN', '新主檔必須先建立草稿', 409);
  if (!Array.isArray(body.skus) || body.skus.length < 1 || body.skus.length > 30)
    fail('SKU_INPUT_INVALID', '規格數量須為1至30');
  const skus = body.skus.map((s) => sku(s, true));
  if (
    new Set(skus.map((s) => s.code)).size !== skus.length ||
    new Set(skus.map((s) => s.key)).size !== skus.length ||
    new Set(skus.map((s) => s.label.toLowerCase())).size !== skus.length
  )
    fail('SKU_DUPLICATE_SPEC', '規格代碼、名稱或選項重複', 409);
  const description = body.description ?? '';
  if (typeof description !== 'string' || description.length > 5000)
    fail('SKU_INPUT_INVALID', '商品介紹過長');
  const slug = body.slug == null ? null : text(body.slug, 120);
  if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) fail('SKU_INPUT_INVALID', 'slug格式不正確');
  return {
    name: text(body.name, 100),
    description,
    divisionId: id(body.divisionId),
    categoryId: id(body.categoryId),
    mainAssetId: id(body.mainAssetId, 'asset'),
    slug,
    status: 'draft',
    productKind: 'fixed_physical',
    skus,
  };
}
/**
 * Product page content (version 2): optional basic-info rows and ordered content blocks shown as tabs.
 * A block is text, or "gallery" (the family's introduction images). null clears the layout.
 */
function contentLayout(value) {
  if (value === null) return null;
  const keys = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k));
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 2 || !keys(value, ['version', 'attributes', 'sections', 'featured', 'skinTypes']) ||
      !Array.isArray(value.attributes) || value.attributes.length > 12 || !Array.isArray(value.sections) || value.sections.length > 10)
    fail('SKU_CONTENT_INVALID', '商品頁內容格式不正確');
  const attributes = value.attributes.map((a) => {
    if (!a || typeof a !== 'object' || !keys(a, ['label', 'value']) || typeof a.label !== 'string' || !a.label.trim() || a.label.length > 30 ||
        typeof a.value !== 'string' || !a.value.trim() || a.value.length > 300) fail('SKU_CONTENT_INVALID', '基本資訊的名稱或內容不正確');
    return { label: a.label.trim(), value: a.value.trim() };
  });
  const sections = value.sections.map((s) => {
    if (!s || typeof s !== 'object' || typeof s.title !== 'string' || !s.title.trim() || s.title.length > 30 || !['text', 'gallery'].includes(s.kind))
      fail('SKU_CONTENT_INVALID', '內容區塊的標題或類型不正確');
    if (s.kind === 'gallery') { if (!keys(s, ['title', 'kind'])) fail('SKU_CONTENT_INVALID', '圖片區塊格式不正確'); return { title: s.title.trim(), kind: 'gallery' }; }
    if (!keys(s, ['title', 'kind', 'body']) || typeof s.body !== 'string' || s.body.length > 8000) fail('SKU_CONTENT_INVALID', '文字區塊內容過長');
    return { title: s.title.trim(), kind: 'text', body: s.body };
  });
  if (sections.filter((s) => s.kind === 'gallery').length > 1) fail('SKU_CONTENT_INVALID', '圖片區塊最多一個');
  if (value.featured !== undefined && typeof value.featured !== 'boolean') fail('SKU_CONTENT_INVALID', '熱門商品設定不正確');
  const skins = value.skinTypes ?? [];
  if (!Array.isArray(skins) || skins.some((s) => !SKIN_TYPES.includes(s)) || new Set(skins).size !== skins.length)
    fail('SKU_CONTENT_INVALID', '適合膚質設定不正確');
  return { version: 2, attributes, sections,
    ...(value.featured ? { featured: true } : {}),
    ...(skins.length ? { skinTypes: SKIN_TYPES.filter((s) => skins.includes(s)) } : {}) };
}
/** Skin types matching the storefront skin test results (乾性、油性、敏弱、中性、混合). */
const SKIN_TYPES = ['dry', 'oily', 'sensitive', 'normal', 'combination'];
function familyPatch(body) {
  fields(body, ['name', 'description', 'mainAssetId', 'contentLayout', 'expectedVersion']);
  if (!['name', 'description', 'mainAssetId', 'contentLayout'].some((k) => Object.hasOwn(body, k)))
    fail('SKU_INPUT_INVALID', '請提供要修改的內容');
  const out = { expectedVersion: version(body.expectedVersion) };
  if (Object.hasOwn(body, 'name')) out.name = text(body.name, 100);
  if (Object.hasOwn(body, 'description')) {
    if (typeof body.description !== 'string' || body.description.length > 5000)
      fail('SKU_INPUT_INVALID', '商品介紹過長');
    out.description = body.description;
  }
  if (Object.hasOwn(body, 'mainAssetId')) out.mainAssetId = id(body.mainAssetId, 'asset');
  if (Object.hasOwn(body, 'contentLayout')) out.contentLayout = contentLayout(body.contentLayout);
  return out;
}
function stock(body) {
  fields(body, ['expectedStockVersion', 'delta', 'reason']);
  if (
    typeof body.expectedStockVersion !== 'string' ||
    !/^(0|[1-9][0-9]*)$/.test(body.expectedStockVersion) ||
    BigInt(body.expectedStockVersion) > MAX64
  )
    fail('SKU_VERSION_INVALID', '庫存版本不正確');
  return {
    expectedStockVersion: body.expectedStockVersion,
    delta: integer(body.delta, -2147483647) || fail('SKU_INPUT_INVALID', '庫存調整不可為零'),
    reason: text(body.reason, 200),
  };
}
function increment(value) {
  if (BigInt(value) >= MAX64) fail('SKU_VERSION_EXHAUSTED', '版本已達上限', 409);
  return (BigInt(value) + 1n).toString();
}
module.exports = {
  contentLayout,
  SKIN_TYPES,
  fail,
  id,
  version,
  integer,
  money,
  text,
  fields,
  spec,
  digest,
  requestKey,
  sku,
  create,
  familyPatch,
  stock,
  increment,
};
