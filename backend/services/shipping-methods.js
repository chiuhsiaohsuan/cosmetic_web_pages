'use strict';
// Admin-managed shipping methods (table shipping_methods, schema 050).
// Checkout reads active methods per channel; orders snapshot code/label/destination/fee, so edits here
// never change existing orders. Methods are deactivated, never deleted.
const CHANNEL_COLUMN = Object.freeze({ general: 'for_general', points_mall: 'for_points_mall' });
const CODE = /^[a-z][a-z0-9_]{1,31}$/;
const MAX_FEE = 100000;

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }
const money = (n) => `${n}.00`;

function toMethod(r) {
  return {
    code: r.code, label: r.label, destination: r.destination, fee: money(Number(r.fee)), ecpaySubtype: r.ecpay_subtype ?? null,
    forGeneral: Number(r.for_general) === 1, forPointsMall: Number(r.for_points_mall) === 1,
    active: Number(r.is_active) === 1, sortOrder: Number(r.sort_order), version: String(r.version),
  };
}
// The shape checkout code and the front ends already use for a delivery option. ecpay: the 綠界物流 service when
// it is switched on (store methods then pick the store on ECPay's map).
// The key is left out when there is none, so shapes (and digests) of other methods stay as before.
const publicShape = (m) => ({ code: m.code, label: m.label, fee: m.fee, destination: m.destination,
  ...(m.ecpaySubtype && require('./ecpay-logistics').config().enabled ? { ecpay: m.ecpaySubtype } : {}) });
const SUBTYPE_FOR = { store: ['UNIMARTC2C', 'FAMIC2C', 'HILIFEC2C'], address: ['TCAT', 'POST'] };
// Before schema 061 the column does not exist: fall back to reading without it.
let hasSubtype = null;
async function columns(c) {
  if (hasSubtype === null) {
    try { await c.query('SELECT ecpay_subtype FROM shipping_methods LIMIT 0'); hasSubtype = true; }
    catch (e) { if (e.code !== 'ER_BAD_FIELD_ERROR') throw e; hasSubtype = false; }
  }
  return `code,label,destination,${hasSubtype ? 'ecpay_subtype,' : ''}fee,for_general,for_points_mall,is_active,sort_order,CAST(version AS CHAR) AS version`;
}

function channelColumn(channel) {
  if (!Object.hasOwn(CHANNEL_COLUMN, channel)) fail('SHIPPING_CHANNEL_INVALID', '配送適用範圍不正確');
  return CHANNEL_COLUMN[channel];
}

async function list(c, { channel = null, activeOnly = true } = {}) {
  const where = [];
  if (activeOnly) where.push('is_active=1');
  if (channel) where.push(`${channelColumn(channel)}=1`);
  const [rows] = await c.query(`SELECT ${await columns(c)}
FROM shipping_methods${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY sort_order,id`);
  return rows.map(toMethod);
}

// An active method usable for the channel, or null. Unknown/inactive codes are never guessed.
async function find(c, code, channel, { lock = false } = {}) {
  if (typeof code !== 'string' || !CODE.test(code)) return null;
  const [[r]] = await c.query(`SELECT ${await columns(c)}
FROM shipping_methods WHERE code=? AND is_active=1 AND ${channelColumn(channel)}=1${lock ? ' FOR SHARE' : ''}`, [code]);
  return r ? toMethod(r) : null;
}

// Sources injected into checkout: production reads the table; the static source keeps the original
// hard-coded points-mall options for isolated tests and the legacy runtime.
function databaseSource(channel) {
  channelColumn(channel);
  return Object.freeze({
    kind: 'database',
    async find(c, code) { const m = await find(c, code, channel, { lock: true }); return m && publicShape(m); },
    async list(c) { return (await list(c, { channel })).map(publicShape); },
  });
}
function staticSource(options) {
  const all = options.map((o) => Object.freeze({ code: o.code, label: o.label, fee: o.fee, destination: o.destination }));
  return Object.freeze({
    kind: 'static',
    async find(_c, code) { return all.find((o) => o.code === code) || null; },
    async list() { return [...all]; },
  });
}

// ---------- admin maintenance ----------
function bool(v, name) { if (typeof v !== 'boolean') fail('SHIPPING_METHOD_INVALID', `${name}格式不正確`); return v ? 1 : 0; }
function input(body, { create }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('SHIPPING_METHOD_INVALID', '資料格式不正確');
  const allowed = create
    ? ['code', 'label', 'destination', 'fee', 'forGeneral', 'forPointsMall', 'active', 'sortOrder', 'ecpaySubtype']
    : ['label', 'fee', 'forGeneral', 'forPointsMall', 'active', 'sortOrder', 'expectedVersion', 'ecpaySubtype'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) fail('SHIPPING_METHOD_INVALID', `不支援的欄位：${k}`);
  const out = {};
  if (create) {
    if (typeof body.code !== 'string' || !CODE.test(body.code))
      fail('SHIPPING_METHOD_CODE_INVALID', '代碼須為 2～32 字的英文小寫、數字或底線，並以英文字母開頭');
    if (!['address', 'store'].includes(body.destination)) fail('SHIPPING_METHOD_INVALID', '請選擇寄送到地址或超商取貨');
    out.code = body.code; out.destination = body.destination;
  } else if (typeof body.expectedVersion !== 'string' || !/^[1-9]\d{0,18}$/.test(body.expectedVersion)) {
    fail('SHIPPING_METHOD_INVALID', '缺少版本資訊，請重新整理後再試');
  }
  if (typeof body.label !== 'string' || !body.label.trim() || body.label.trim().length > 50 || /[\u0000-\u001f\u007f]/.test(body.label))
    fail('SHIPPING_METHOD_INVALID', '名稱須為 1～50 字');
  if (!Number.isInteger(body.fee) || body.fee < 0 || body.fee > MAX_FEE) fail('SHIPPING_METHOD_FEE_INVALID', `運費須為 0～${MAX_FEE} 的整數`);
  if (!Number.isInteger(body.sortOrder) || body.sortOrder < 0 || body.sortOrder > 9999) fail('SHIPPING_METHOD_INVALID', '排序須為 0～9999 的整數');
  // 綠界物流: optional; must match the destination (store pickup ↔ C2C store services, address ↔ 黑貓 / 郵局).
  if (body.ecpaySubtype !== undefined && body.ecpaySubtype !== null && (typeof body.ecpaySubtype !== 'string' || !Object.values(SUBTYPE_FOR).flat().includes(body.ecpaySubtype)))
    fail('SHIPPING_METHOD_INVALID', '綠界物流服務不正確');
  if (body.ecpaySubtype !== undefined) out.ecpaySubtype = body.ecpaySubtype;
  return { ...out, label: body.label.trim(), fee: body.fee, sortOrder: body.sortOrder,
    forGeneral: bool(body.forGeneral, '一般商品'), forPointsMall: bool(body.forPointsMall, '點數商城'), active: bool(body.active, '開放狀態') };
}

async function create(c, body) {
  const m = input(body, { create: true });
  if (m.ecpaySubtype && !SUBTYPE_FOR[m.destination].includes(m.ecpaySubtype)) fail('SHIPPING_METHOD_INVALID', m.destination === 'store' ? '超商取貨只能串接 7-ELEVEN、全家或萊爾富' : '寄送到地址只能串接黑貓或中華郵政');
  if (m.ecpaySubtype && !(await columns(c)).includes('ecpay_subtype')) fail('SHIPPING_METHOD_INVALID', '資料庫尚未更新（061），暫時不能串接綠界物流', 503);
  try {
    const withSubtype = m.ecpaySubtype !== undefined && m.ecpaySubtype !== null;
    await c.query(`INSERT INTO shipping_methods(code,label,destination,${withSubtype ? 'ecpay_subtype,' : ''}fee,for_general,for_points_mall,is_active,sort_order,version,created_at,updated_at)
VALUES(?,?,?,${withSubtype ? '?,' : ''}?,?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
      [m.code, m.label, m.destination, ...(withSubtype ? [m.ecpaySubtype] : []), m.fee, m.forGeneral, m.forPointsMall, m.active, m.sortOrder]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') fail('SHIPPING_METHOD_CODE_TAKEN', '此代碼已存在', 409);
    throw e;
  }
  return (await list(c, { activeOnly: false })).find((x) => x.code === m.code);
}

async function update(c, code, body) {
  if (typeof code !== 'string' || !CODE.test(code)) fail('SHIPPING_METHOD_NOT_FOUND', '找不到配送方式', 404);
  const m = input(body, { create: false });
  // 綠界物流 is only written when the request names it (null unlinks); older clients leave it unchanged.
  const setSubtype = m.ecpaySubtype !== undefined;
  if (setSubtype) {
    if (!(await columns(c)).includes('ecpay_subtype')) { if (m.ecpaySubtype !== null) fail('SHIPPING_METHOD_INVALID', '資料庫尚未更新（061），暫時不能串接綠界物流', 503); }
    else if (m.ecpaySubtype !== null) {
      const [[row]] = await c.query('SELECT destination FROM shipping_methods WHERE code=?', [code]);
      if (row && !SUBTYPE_FOR[row.destination].includes(m.ecpaySubtype)) fail('SHIPPING_METHOD_INVALID', row.destination === 'store' ? '超商取貨只能串接 7-ELEVEN、全家或萊爾富' : '寄送到地址只能串接黑貓或中華郵政');
    }
  }
  const subtypeSql = setSubtype && (await columns(c)).includes('ecpay_subtype');
  const [r] = await c.query(`UPDATE shipping_methods SET label=?,fee=?,for_general=?,for_points_mall=?,is_active=?,sort_order=?,${subtypeSql ? 'ecpay_subtype=?,' : ''}
version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE code=? AND version=?`,
  [m.label, m.fee, m.forGeneral, m.forPointsMall, m.active, m.sortOrder, ...(subtypeSql ? [m.ecpaySubtype] : []), code, body.expectedVersion]);
  if (r.affectedRows !== 1) {
    const [[exists]] = await c.query('SELECT 1 AS ok FROM shipping_methods WHERE code=?', [code]);
    if (!exists) fail('SHIPPING_METHOD_NOT_FOUND', '找不到配送方式', 404);
    fail('SHIPPING_METHOD_VERSION_CONFLICT', '資料已被其他人修改，請重新整理後再試', 409);
  }
  return (await list(c, { activeOnly: false })).find((x) => x.code === code);
}

module.exports = { SUBTYPE_FOR, list, find, create, update, databaseSource, staticSource, publicShape, CODE, MAX_FEE };
