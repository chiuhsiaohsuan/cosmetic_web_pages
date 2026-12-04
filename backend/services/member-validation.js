'use strict';
const crypto = require('node:crypto');
const { version: DATA_VERSION, areas } = require('./data/taiwan-postal-areas.json');
function fail(code, message, status = 400) {
  throw Object.assign(new Error(message), { code, status });
}
function fields(body, allowed) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => !allowed.includes(k))
  )
    fail('INVALID_FIELDS', '欄位不正確或包含不允許修改的資料');
}
function text(value, min, max, label) {
  if (
    typeof value !== 'string' ||
    value.trim().length < min ||
    value.length > max ||
    /[\x00-\x1f\x7f<>]/u.test(value)
  )
    fail('INVALID_VALUE', `${label}格式不正確`);
  return value.trim();
}
function phone(value) {
  const p = text(value, 8, 24, '電話').replace(/[\s()-]/g, '');
  if (!/^(09\d{8}|0[2-8]\d{7,8}(?:#\d{1,6})?)$/.test(p)) fail('INVALID_PHONE', '電話格式不正確');
  return p;
}
function profile(body) {
  fields(body, ['name', 'phone', 'birthday']);
  const result = { name: text(body.name, 1, 50, '姓名'), phone: phone(body.phone) };
  // Older pages send only name and phone: the stored birthday is then left as it is.
  if (Object.hasOwn(body, 'birthday')) result.birthday = birthday(body.birthday);
  return result;
}
/** 生日: 'YYYY-MM-DD' (a real date from 1900-01-01 to today, Taipei time), or '' / null to clear it. */
function birthday(value, at = Date.now()) {
  if (value === null || value === '') return null;
  const today = new Date(at + 8 * 3600e3).toISOString().slice(0, 10);
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(value + 'T00:00:00Z')) ||
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value ||
    value < '1900-01-01' ||
    value > today
  )
    fail('INVALID_BIRTHDAY', '生日格式不正確');
  return value;
}
function address(body, update = false) {
  fields(body, [
    'recipientName',
    'phone',
    'county',
    'district',
    'detail',
    'postalCode',
    'dataVersion',
    ...(update ? ['expectedVersion'] : []),
  ]);
  const result = {
    recipientName: text(body.recipientName, 1, 50, '姓名'),
    phone: phone(body.phone),
    county: text(body.county, 2, 12, '縣市'),
    district: text(body.district, 1, 12, '鄉鎮市區'),
    detail: text(body.detail, 3, 150, '詳細地址'),
    postalCode: text(body.postalCode, 3, 3, '郵遞區號'),
    dataVersion: body.dataVersion,
  };
  if (body.dataVersion !== DATA_VERSION)
    fail('ADDRESS_DATA_VERSION', '地址資料版本不符，請重新核對', 409);
  if (
    !areas.some(
      (a) =>
        a.county === result.county &&
        a.district === result.district &&
        a.postalCode === result.postalCode,
    )
  )
    fail('INVALID_REGION', '縣市、鄉鎮市區與郵遞區號不相符');
  if (update) version(body.expectedVersion);
  return result;
}
function version(v) {
  if (!Number.isSafeInteger(v) || v < 1) fail('INVALID_VERSION', '缺少有效的預期版本');
  return v;
}
function id(v) {
  const n = Number(v);
  if (!/^[1-9]\d*$/.test(String(v)) || !Number.isSafeInteger(n)) fail('INVALID_ID', '無效識別碼');
  return n;
}
function requestKey(v) {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(v))
    fail('INVALID_REQUEST_KEY', '缺少有效 Idempotency-Key');
  return v;
}
function email(v) {
  const e = require('./email-policy').normalizeEmail(v);
  if (!e) fail('INVALID_EMAIL', 'Email 格式不正確或超過 254 字元');
  return e;
}
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fullAddress = (a) => `${a.postalCode} ${a.county}${a.district}${a.detail}`;
module.exports = {
  fail,
  fields,
  text,
  phone,
  profile,
  birthday,
  address,
  version,
  id,
  requestKey,
  email,
  hash,
  fullAddress,
  DATA_VERSION,
};
