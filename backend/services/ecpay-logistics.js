'use strict';
/**
 * 綠界物流 (ECPay logistics, the form-post API with an MD5 CheckMacValue): C2C store pickup at 7-ELEVEN 交貨便,
 * 全家店到店 and 萊爾富店到店, and home delivery by 黑貓宅急便 or 中華郵政. Orders paid before booking (bank transfer, online
 * payment) are created without cash on pickup (IsCollection=N); a 超商取貨付款 order (payment_method cash_on_delivery,
 * store pickup only) has the store collect the whole order total (IsCollection=Y, CollectionAmount = GoodsAmount).
 *
 * Configuration (all in the API's environment, never in the repository):
 *   ECPAY_LOGISTICS_ENABLED=true            closed unless exactly "true" and everything below is valid
 *   ECPAY_LOGISTICS_ENV=stage|production    stage uses logistics-stage.ecpay.com.tw
 *   ECPAY_LOGISTICS_MERCHANT_ID / _HASH_KEY / _HASH_IV
 *   ECPAY_LOGISTICS_API_BASE                https origin of this API as ECPay reaches it (status notices, store map)
 *   ECPAY_SENDER_NAME, ECPAY_SENDER_CELLPHONE, ECPAY_SENDER_ZIP, ECPAY_SENDER_ADDRESS
 *   ECPAY_GOODS_NAME                        what the label says is inside (default 保養品)
 * OK超商 C2C ended on 2026-07-01 and is not offered.
 */
const crypto = require('node:crypto');

const STORE_SUBTYPES = Object.freeze(['UNIMARTC2C', 'FAMIC2C', 'HILIFEC2C']);
const HOME_SUBTYPES = Object.freeze(['TCAT', 'POST']);
const SUBTYPES = Object.freeze([...STORE_SUBTYPES, ...HOME_SUBTYPES]);
const CARRIER = Object.freeze({
  UNIMARTC2C: { name: '7-ELEVEN 交貨便', trackingUrl: 'https://eservice.7-11.com.tw/e-tracking/search.aspx' },
  FAMIC2C: { name: '全家店到店', trackingUrl: 'https://fmec.famiport.com.tw/FP_Entrance/QueryBox' },
  HILIFEC2C: { name: '萊爾富店到店', trackingUrl: 'https://www.hilife.com.tw/serviceInfo_search.aspx' },
  TCAT: { name: '黑貓宅急便', trackingUrl: 'https://www.t-cat.com.tw/Inquire/Trace.aspx' },
  POST: { name: '中華郵政', trackingUrl: 'https://postserv.post.gov.tw/pstmail/main_mail.html' },
});
const HOSTS = Object.freeze({ stage: 'https://logistics-stage.ecpay.com.tw', production: 'https://logistics.ecpay.com.tw' });
const PRINT_PATH = Object.freeze({
  UNIMARTC2C: '/Express/PrintUniMartC2COrderInfo',
  FAMIC2C: '/Express/PrintFAMIC2COrderInfo',
  HILIFEC2C: '/Express/PrintHILIFEC2COrderInfo',
  TCAT: '/helper/printTradeDocument',
  POST: '/helper/printTradeDocument',
});
const isStore = (subtype) => STORE_SUBTYPES.includes(subtype);

function fail(code, message, status = 400) { throw Object.assign(Error(message), { code, status }); }

// ---------- names, phones, addresses (ECPay's rules) ----------
// Names: 4–10 width units, a Chinese (full-width) character counts 2; Chinese or English letters only.
const nameWidth = (s) => [...s].reduce((n, ch) => n + (/[⺀-￯]/.test(ch) ? 2 : 1), 0);
function validName(s) {
  return typeof s === 'string' && /^[\p{Script=Han}A-Za-z ]+$/u.test(s) && s.trim() === s && nameWidth(s) >= 4 && nameWidth(s) <= 10;
}
const validCellphone = (s) => typeof s === 'string' && /^09\d{8}$/.test(s);
const validStoreId = (s) => typeof s === 'string' && /^[A-Za-z0-9]{1,9}$/.test(s);
const NAME_RULE = '收件人姓名須為 2～5 個中文字或 4～10 個英文字母（物流規定，不可含數字或符號）';
const PHONE_RULE = '收件人手機須為 09 開頭的 10 碼數字（物流規定）';

// The recipient rules a method with 綠界物流 adds to checkout; the general rules still apply first.
function checkRecipient(subtype, r) {
  if (!SUBTYPES.includes(subtype)) return;
  if (!validName(r.name)) fail('LOGISTICS_RECIPIENT_INVALID', NAME_RULE);
  const phone = String(r.phone || '').replace(/[\s-]/g, '');
  if (!validCellphone(phone)) fail('LOGISTICS_RECIPIENT_INVALID', PHONE_RULE);
  if (isStore(subtype)) {
    if (!validStoreId(r.storeId)) fail('LOGISTICS_STORE_REQUIRED', '請用「選擇門市」從超商地圖選取取貨門市');
  } else {
    const address = `${r.city || ''}${r.district || ''}${r.address || ''}`;
    if (address.length <= 6 || address.length > 60) fail('LOGISTICS_RECIPIENT_INVALID', '收件地址須為 7～60 個字（物流規定）');
  }
}

// ---------- configuration ----------
function config(env = process.env) {
  if (env.ECPAY_LOGISTICS_ENABLED !== 'true') return { enabled: false, reason: '綠界物流尚未啟用' };
  const mode = env.ECPAY_LOGISTICS_ENV === 'production' ? 'production' : env.ECPAY_LOGISTICS_ENV === 'stage' ? 'stage' : null;
  const missing = [];
  if (!mode) missing.push('ECPAY_LOGISTICS_ENV');
  if (!/^\d{4,10}$/.test(env.ECPAY_LOGISTICS_MERCHANT_ID || '')) missing.push('ECPAY_LOGISTICS_MERCHANT_ID');
  if (!/^[A-Za-z0-9]{8,64}$/.test(env.ECPAY_LOGISTICS_HASH_KEY || '')) missing.push('ECPAY_LOGISTICS_HASH_KEY');
  if (!/^[A-Za-z0-9]{8,64}$/.test(env.ECPAY_LOGISTICS_HASH_IV || '')) missing.push('ECPAY_LOGISTICS_HASH_IV');
  let apiBase = null;
  try {
    const u = new URL(env.ECPAY_LOGISTICS_API_BASE || '');
    if ((u.protocol === 'https:' || (mode === 'stage' && u.protocol === 'http:')) && !u.username && !u.password && u.pathname === '/' && !u.search) apiBase = u.origin;
  } catch {}
  if (!apiBase) missing.push('ECPAY_LOGISTICS_API_BASE');
  const sender = {
    name: env.ECPAY_SENDER_NAME || '', cellphone: env.ECPAY_SENDER_CELLPHONE || '',
    zip: env.ECPAY_SENDER_ZIP || '', address: env.ECPAY_SENDER_ADDRESS || '',
  };
  if (!validName(sender.name)) missing.push('ECPAY_SENDER_NAME');
  if (!validCellphone(sender.cellphone)) missing.push('ECPAY_SENDER_CELLPHONE');
  if (!/^\d{3,6}$/.test(sender.zip)) missing.push('ECPAY_SENDER_ZIP');
  if (sender.address.length <= 6 || sender.address.length > 60) missing.push('ECPAY_SENDER_ADDRESS');
  const goodsName = env.ECPAY_GOODS_NAME || '保養品';
  if (goodsName.length > 25 || /[\^'`!@#%&*+\\"<>|_[\]]/.test(goodsName)) missing.push('ECPAY_GOODS_NAME');
  if (missing.length) return { enabled: false, reason: '綠界物流設定不完整：' + missing.join(', ') };
  return Object.freeze({
    enabled: true, mode, host: HOSTS[mode], merchantId: env.ECPAY_LOGISTICS_MERCHANT_ID,
    hashKey: env.ECPAY_LOGISTICS_HASH_KEY, hashIv: env.ECPAY_LOGISTICS_HASH_IV, apiBase, sender: Object.freeze(sender), goodsName,
  });
}
function requireConfig(env) {
  const c = config(env);
  if (!c.enabled) fail('LOGISTICS_DISABLED', c.reason, 503);
  return c;
}

// ---------- CheckMacValue (MD5, .NET UrlEncode, lower case) ----------
function macValue(params, hashKey, hashIv) {
  const keys = Object.keys(params).filter((k) => k !== 'CheckMacValue')
    .sort((a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
  const raw = `HashKey=${hashKey}&${keys.map((k) => `${k}=${params[k] ?? ''}`).join('&')}&HashIV=${hashIv}`;
  // encodeURIComponent keeps - _ . ! * ( ) ~ ' ; .NET's UrlEncode keeps the first six and writes a space as "+".
  const encoded = encodeURIComponent(raw).replace(/%20/g, '+').replace(/~/g, '%7e').replace(/'/g, '%27').toLowerCase();
  return crypto.createHash('md5').update(encoded).digest('hex').toUpperCase();
}
function signed(cfg, params) { return { ...params, CheckMacValue: macValue(params, cfg.hashKey, cfg.hashIv) }; }
function verify(cfg, params) {
  const given = typeof params?.CheckMacValue === 'string' ? params.CheckMacValue.toUpperCase() : '';
  if (!/^[0-9A-F]{32}$/.test(given)) return false;
  const expected = macValue(params, cfg.hashKey, cfg.hashIv);
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// ---------- time ----------
const pad = (n) => String(n).padStart(2, '0');
// ECPay's clock is Taiwan time (UTC+8), written yyyy/MM/dd HH:mm:ss.
function taipeiStamp(date = new Date()) {
  const t = new Date(date.getTime() + 8 * 3600e3);
  return `${t.getUTCFullYear()}/${pad(t.getUTCMonth() + 1)}/${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}
// "2026/12/09 14:03:00" (Taiwan) → "2026-12-09 06:03:00.000" (UTC, for DATETIME columns), or null.
function utcFromTaipei(value) {
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - 8 * 3600e3);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.000`;
}

// ---------- requests ----------
const parsePairs = (text) => Object.fromEntries(new URLSearchParams(text));
async function post(cfg, path, params, fetchImpl = fetch) {
  const res = await fetchImpl(cfg.host + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
    body: new URLSearchParams(signed(cfg, params)).toString(),
    signal: AbortSignal.timeout(20000),
  });
  const text = (await res.text()).trim();
  // ECPay answers a refused request with "0|reason", sometimes with HTTP 500: the caller reads the reason.
  if (!res.ok && !text.startsWith('0|')) fail('LOGISTICS_PROVIDER_ERROR', `綠界物流暫時無法連線（HTTP ${res.status}），請稍後再試`, 502);
  return text;
}

// A unique MerchantTradeNo (≤ 20, letters and digits): order id + time, so a second booking for the same order differs.
const tradeNo = (orderId, now = Date.now()) => `CY${orderId}T${now.toString(36).toUpperCase()}`.slice(0, 20);

/**
 * Book the parcel. `parcel`: { orderId, subtype, goodsAmount (whole NT$), collection (store pickup: the store collects
 * goodsAmount from the shopper), receiverName, receiverCellphone,
 * storeId | (zip, address), weightKg (POST), specification (TCAT: '0001'…'0004'), distance (TCAT: '00'|'01'|'02') }.
 * Returns ECPay's fields (AllPayLogisticsID, CVSPaymentNo, CVSValidationNo, BookingNote, RtnCode, RtnMsg …).
 */
async function createParcel(cfg, parcel, { fetchImpl, now = new Date() } = {}) {
  const { subtype } = parcel;
  if (!SUBTYPES.includes(subtype)) fail('LOGISTICS_SUBTYPE_INVALID', '此配送方式沒有串接綠界物流');
  const amount = Number(parcel.goodsAmount);
  if (!Number.isInteger(amount) || amount < 1) fail('LOGISTICS_AMOUNT_INVALID', '商品金額須至少 NT$1');
  if (amount > 20000) fail('LOGISTICS_AMOUNT_INVALID', '綠界物流的商品金額上限為 NT$20,000，請改用人工出貨');
  if (parcel.collection && !isStore(subtype)) fail('LOGISTICS_COLLECTION_INVALID', '取貨付款只限超商取貨');
  if (!validName(parcel.receiverName)) fail('LOGISTICS_RECIPIENT_INVALID', NAME_RULE);
  if (!validCellphone(parcel.receiverCellphone)) fail('LOGISTICS_RECIPIENT_INVALID', PHONE_RULE);
  const merchantTradeNo = parcel.merchantTradeNo || tradeNo(parcel.orderId, now.getTime());
  const base = {
    MerchantID: cfg.merchantId, MerchantTradeNo: merchantTradeNo, MerchantTradeDate: taipeiStamp(now),
    LogisticsType: isStore(subtype) ? 'CVS' : 'HOME', LogisticsSubType: subtype,
    GoodsAmount: String(amount), IsCollection: parcel.collection ? 'Y' : 'N', ...(parcel.collection ? { CollectionAmount: String(amount) } : {}),
    GoodsName: cfg.goodsName,
    SenderName: cfg.sender.name, SenderCellPhone: cfg.sender.cellphone,
    ReceiverName: parcel.receiverName, ReceiverCellPhone: parcel.receiverCellphone,
    ServerReplyURL: cfg.apiBase + '/api/logistics/ecpay/notify',
  };
  let params;
  if (isStore(subtype)) {
    if (!validStoreId(parcel.storeId)) fail('LOGISTICS_STORE_REQUIRED', '缺少取貨門市代碼');
    params = { ...base, ReceiverStoreID: parcel.storeId };
  } else {
    if (!/^\d{3,6}$/.test(String(parcel.zip || ''))) fail('LOGISTICS_RECIPIENT_INVALID', '收件地址缺少郵遞區號');
    const address = String(parcel.address || '');
    if (address.length <= 6 || address.length > 60) fail('LOGISTICS_RECIPIENT_INVALID', '收件地址須為 7～60 個字（物流規定）');
    params = { ...base, SenderZipCode: cfg.sender.zip, SenderAddress: cfg.sender.address, ReceiverZipCode: String(parcel.zip), ReceiverAddress: address, Temperature: '0001' };
    if (subtype === 'POST') {
      const kg = Number(parcel.weightKg);
      if (!(kg > 0 && kg <= 20)) fail('LOGISTICS_WEIGHT_INVALID', '中華郵政須填寫包裹重量（0～20 公斤）');
      params.GoodsWeight = String(Math.round(kg * 1000) / 1000);
    } else {
      params.Specification = ['0001', '0002', '0003', '0004'].includes(parcel.specification) ? parcel.specification : '0001';
      params.Distance = ['00', '01', '02'].includes(parcel.distance) ? parcel.distance : '00';
      params.ScheduledPickupTime = '4';
      params.ScheduledDeliveryTime = '4';
    }
  }
  const text = await post(cfg, '/Express/Create', params, fetchImpl);
  const bar = text.indexOf('|');
  if (text.slice(0, bar) !== '1') {
    const message = (bar >= 0 ? text.slice(bar + 1) : text).replace(/<[^>]*>/g, '').trim().slice(0, 150) || '未知錯誤';
    fail('LOGISTICS_CREATE_REJECTED', `綠界物流拒絕建立：${message}`, 409);
  }
  const fields = parsePairs(text.slice(bar + 1));
  if (fields.CheckMacValue && !verify(cfg, fields)) fail('LOGISTICS_PROVIDER_ERROR', '綠界回覆的檢查碼不符，請到綠界後台確認此筆是否已建立', 502);
  if (!fields.AllPayLogisticsID) fail('LOGISTICS_PROVIDER_ERROR', '綠界沒有回覆物流編號，請到綠界後台確認此筆是否已建立', 502);
  return { ...fields, MerchantTradeNo: fields.MerchantTradeNo || merchantTradeNo };
}

// The latest status of one parcel (QueryLogisticsTradeInfo V5), by { logisticsId } or { merchantTradeNo }.
// Returns { code, fields }; code is null when ECPay has no such parcel.
async function queryParcel(cfg, { logisticsId, merchantTradeNo }, { fetchImpl, now = Date.now() } = {}) {
  const params = { MerchantID: cfg.merchantId, TimeStamp: String(Math.floor(now / 1000)) };
  if (logisticsId) params.AllPayLogisticsID = logisticsId; else params.MerchantTradeNo = merchantTradeNo;
  const text = await post(cfg, '/Helper/QueryLogisticsTradeInfo/V5', params, fetchImpl);
  if (text.startsWith('0|')) {
    if (/找不到/.test(text)) return { code: null, fields: {} };
    fail('LOGISTICS_PROVIDER_ERROR', `綠界查詢失敗：${text.slice(2, 120)}`, 502);
  }
  const fields = parsePairs(text);
  if (!fields.LogisticsStatus) fail('LOGISTICS_PROVIDER_ERROR', '綠界沒有回覆物流狀態', 502);
  if (fields.CheckMacValue && !verify(cfg, fields)) fail('LOGISTICS_PROVIDER_ERROR', '綠界回覆的檢查碼不符', 502);
  const code = Number(fields.LogisticsStatus);
  if (!Number.isInteger(code)) fail('LOGISTICS_PROVIDER_ERROR', '綠界沒有回覆物流狀態', 502);
  return { code, fields };
}

// A signed form the admin's browser posts to ECPay to open the shipping label (labels are not fetched by the API).
function printForm(cfg, row) { return printBatch(cfg, [row]); }
// Several labels on one page: ECPay takes the numbers separated by commas (the same count in every field); one carrier
// per page: ECPay's stage printed 黑貓 + 郵局 together with the 郵局 label missing, so each carrier is printed on its own.
const PRINT_GROUP = Object.freeze({ UNIMARTC2C: 'UNIMARTC2C', FAMIC2C: 'FAMIC2C', HILIFEC2C: 'HILIFEC2C', TCAT: 'TCAT', POST: 'POST' });
const MAX_PRINT = 20;
function printBatch(cfg, rows) {
  if (!rows.length || rows.length > MAX_PRINT) fail('LOGISTICS_PRINT_INVALID', `一次可列印 1～${MAX_PRINT} 張託運單`);
  const group = PRINT_GROUP[rows[0].subtype];
  if (rows.some((r) => PRINT_GROUP[r.subtype] !== group || !r.logistics_id)) fail('LOGISTICS_PRINT_MIXED', '一次只能列印同一家物流的託運單（7-ELEVEN、全家、萊爾富、黑貓、郵局分開列印）');
  const join = (pick) => rows.map(pick).join(',');
  const params = { MerchantID: cfg.merchantId, AllPayLogisticsID: join((r) => r.logistics_id) };
  if (isStore(rows[0].subtype)) params.CVSPaymentNo = join((r) => r.cvs_payment_no || '');
  if (rows[0].subtype === 'UNIMARTC2C') params.CVSValidationNo = join((r) => r.cvs_validation_no || '');
  return { action: cfg.host + PRINT_PATH[rows[0].subtype], fields: signed(cfg, params) };
}

// The pickup store closed: ECPay moves a booked C2C parcel to another store (7-ELEVEN and 全家 only, per ECPay's
// documentation; 萊爾富 is changed in ECPay's back office).
const STORE_UPDATE_SUBTYPES = Object.freeze(['UNIMARTC2C', 'FAMIC2C']);
async function updateStore(cfg, row, storeId, { fetchImpl } = {}) {
  if (!STORE_UPDATE_SUBTYPES.includes(row.subtype)) fail('LOGISTICS_STORE_UPDATE_UNSUPPORTED', '萊爾富的取件門市請到綠界後台更新', 409);
  if (!row.logistics_id || !row.cvs_payment_no) fail('LOGISTICS_NOT_BOOKED', '請先建立物流單', 409);
  if (!validStoreId(storeId)) fail('LOGISTICS_STORE_REQUIRED', '請用「選擇門市」從超商地圖選取取貨門市');
  const params = { MerchantID: cfg.merchantId, AllPayLogisticsID: row.logistics_id, CVSPaymentNo: row.cvs_payment_no,
    StoreType: '01', ReceiverStoreID: storeId };
  if (row.subtype === 'UNIMARTC2C') params.CVSValidationNo = row.cvs_validation_no || '';
  const text = await post(cfg, '/Express/UpdateStoreInfo', params, fetchImpl);
  if (!text.startsWith('1|')) {
    const bar = text.indexOf('|');
    fail('LOGISTICS_STORE_UPDATE_REJECTED', `綠界沒有接受新的取件門市：${(bar >= 0 ? text.slice(bar + 1) : text).replace(/<[^>]*>/g, '').trim().slice(0, 120) || '未知錯誤'}`, 409);
  }
}

// The store map: an auto-submitting form to ECPay; ECPay posts the chosen store back to map-reply.
// extra: sent back by ECPay as ExtraData (which page the shopper returns to), e.g. "o123" for order 123.
function mapForm(cfg, subtype, { mobile = false, now = Date.now(), extra = '' } = {}) {
  if (!isStore(subtype)) fail('LOGISTICS_SUBTYPE_INVALID', '此配送方式不是超商取貨');
  const params = {
    MerchantID: cfg.merchantId, MerchantTradeNo: `MAP${now.toString(36).toUpperCase()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`.slice(0, 20),
    LogisticsType: 'CVS', LogisticsSubType: subtype, IsCollection: 'N',
    ServerReplyURL: cfg.apiBase + '/api/logistics/ecpay/map-reply', Device: mobile ? '1' : '0',
    ...(extra ? { ExtraData: extra } : {}),
  };
  return { action: cfg.host + '/Express/map', fields: params };
}
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
function autoSubmitPage({ action, fields }, title = '前往綠界…') {
  const inputs = Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`).join('');
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>`
    + `<body><form id="f" method="post" action="${escapeHtml(action)}">${inputs}<noscript><button type="submit">繼續</button></noscript></form>`
    + `<p style="font-family:sans-serif;text-align:center;margin-top:3rem">${escapeHtml(title)}</p><script nonce="ecpay">document.getElementById('f').submit()</script></body></html>`;
}

// ---------- status codes (綠界物流貨態代碼表, logistics_status) ----------
// What a code means for the order: shipped (handed to the carrier), arriving (at the pickup store / out for delivery),
// delivered (picked up / delivered), returned, problem (needs the shop's attention). Other codes are kept as a note.
const CODES = {
  shipped: [2068, 3032, 2030, 3024, 2041, 2001, 2024, 3001, 3013, 3014, 3015, 3301, 3313],
  arriving: [2063, 2073, 2098, 3018, 3029, 3006, 3120, 3121, 3011, 3012, 3118, 3119, 3302, 3312, 3314],
  delivered: [2067, 3022, 3003, 3307, 3308, 3309],
  returned: [2065, 2074, 2076, 2078, 2072, 2070, 2075, 2077, 2096, 2099, 3019, 3020, 3021, 3023, 3025, 3031, 2055, 2097,
    3123, 5004, 5005, 5008, 3306, 3310, 3311, 3315],
  problem: [2016, 2026, 2028, 2032, 2033, 2036, 2037, 2042, 2048, 2049, 2050, 2060, 2061, 2094, 2101, 2103, 2104, 4444,
    7006, 7007, 7008, 7009, 7010, 7011, 7013, 7016, 7017, 7018, 7019, 7020, 7032, 7034, 7035, 7036, 7038, 5001, 5002, 5003,
    5006, 5007, 3002, 3008, 3117, 7001, 7002, 7003, 7025, 7026, 3303, 3305, 7300, 7301, 7302, 9999],
};
const KIND = new Map(Object.entries(CODES).flatMap(([kind, list]) => list.map((code) => [code, kind])));
const SHIPMENT_STATUS = Object.freeze({ shipped: '運送中', arriving: '配送中', delivered: '已送達', returned: '退回', problem: '配送異常' });
const kindOf = (code) => KIND.get(Number(code)) || null;
// Store problems that only a new store fixes (the shop books the parcel again for another store).
const NEEDS_NEW_STORE = new Set([2016, 2026, 2028, 2037, 2049, 2050, 2101, 2103, 2104, 7011]);

module.exports = {
  STORE_SUBTYPES, HOME_SUBTYPES, SUBTYPES, CARRIER, isStore, validName, validCellphone, validStoreId, nameWidth,
  checkRecipient, config, requireConfig, macValue, signed, verify, taipeiStamp, utcFromTaipei, tradeNo,
  createParcel, queryParcel, printForm, printBatch, PRINT_GROUP, MAX_PRINT, updateStore, STORE_UPDATE_SUBTYPES, mapForm, autoSubmitPage, kindOf, SHIPMENT_STATUS, NEEDS_NEW_STORE, CODES,
};
