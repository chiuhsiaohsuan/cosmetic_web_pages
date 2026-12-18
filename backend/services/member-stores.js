'use strict';
/**
 * 常用超商取貨門市 (schema 073): a member's saved pickup stores, picked on the 綠界 store map from 會員中心.
 * The pickup name and mobile follow 綠界物流's rules, so a saved store can be used at checkout as it is.
 * At most MAX per member; `version` stops an edit from overwriting a change made elsewhere.
 */
const E = require('./ecpay-logistics');
const MAX = 10;
function fail(message, status = 400, code = 'STORE_ADDRESS_INVALID') { throw Object.assign(Error(message), { status, code }); }
const missing = (e) => e?.code === 'ER_NO_SUCH_TABLE';
const unavailable = () => fail('常用超商門市尚未開放', 503, 'STORE_ADDRESS_UNAVAILABLE');
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim() : '').slice(0, max);
const rowId = (v) => (/^[1-9][0-9]{0,18}$/.test(String(v ?? '')) ? String(v) : fail('找不到這個門市', 404, 'STORE_ADDRESS_NOT_FOUND'));
const FIELDS = ['recipientName', 'phone', 'service', 'storeId', 'storeName', 'storeAddress'];

function view(r) {
  return { id: String(r.id), version: Number(r.version), recipientName: r.recipient_name, phone: r.phone, service: r.service,
    storeId: r.store_id, storeName: r.store_name, storeAddress: r.store_address };
}
/** The checked fields of a request body (only the known keys, plus expectedVersion on an edit). */
function input(body, { edit = false } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const extra = Object.keys(b).filter((k) => !FIELDS.includes(k) && !(edit && k === 'expectedVersion'));
  if (extra.length) fail('門市資料格式不正確');
  const a = {
    recipientName: clean(b.recipientName, 50), phone: clean(b.phone, 24).replace(/[\s-]/g, ''),
    service: String(b.service ?? ''), storeId: String(b.storeId ?? ''), storeName: clean(b.storeName, 100), storeAddress: clean(b.storeAddress, 200),
  };
  if (!E.validName(a.recipientName)) fail('取件人姓名須為 2～5 個中文字或 4～10 個英文字母（物流規定，不可含數字或符號）');
  if (!E.validCellphone(a.phone)) fail('取件人手機須為 09 開頭的 10 碼數字（物流規定）');
  if (!E.STORE_SUBTYPES.includes(a.service) || !E.validStoreId(a.storeId) || !a.storeName) fail('請從超商門市地圖選擇門市');
  if (edit && !(Number.isSafeInteger(b.expectedVersion) && b.expectedVersion > 0)) fail('門市資料版本不正確');
  return a;
}

async function list(c, userId) {
  try {
    const [rows] = await c.query('SELECT * FROM member_store_addresses WHERE user_id=? ORDER BY id', [userId]);
    return rows.map(view);
  } catch (e) { if (missing(e)) unavailable(); throw e; }
}

/** Saves a new store; the same store with the same name and mobile again (a double click) returns the saved one. */
async function create(pool, userId, body) {
  const a = input(body);
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    // One member's saves run one at a time (the count below stays true).
    await c.query('SELECT id FROM users WHERE id=? FOR UPDATE', [userId]);
    const [rows] = await c.query('SELECT * FROM member_store_addresses WHERE user_id=? ORDER BY id FOR UPDATE', [userId]);
    const same = rows.find((r) => r.service === a.service && r.store_id === a.storeId && r.recipient_name === a.recipientName && r.phone === a.phone);
    if (same) { await c.commit(); return view(same); }
    if (rows.length >= MAX) fail(`常用超商門市最多 ${MAX} 筆，請先刪除不需要的門市`, 409, 'STORE_ADDRESS_LIMIT');
    const [r] = await c.query(`INSERT INTO member_store_addresses(user_id,recipient_name,phone,service,store_id,store_name,store_address,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [userId, a.recipientName, a.phone, a.service, a.storeId, a.storeName, a.storeAddress]);
    const [[saved]] = await c.query('SELECT * FROM member_store_addresses WHERE id=?', [r.insertId]);
    await c.commit();
    return view(saved);
  } catch (e) {
    await c.rollback().catch(() => {});
    if (missing(e)) unavailable();
    throw e;
  } finally { c.release(); }
}

async function update(c, userId, id, body) {
  const key = rowId(id), a = input(body, { edit: true });
  try {
    const [r] = await c.query(`UPDATE member_store_addresses SET recipient_name=?,phone=?,service=?,store_id=?,store_name=?,store_address=?,
version=version+1,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND id=? AND version=?`,
      [a.recipientName, a.phone, a.service, a.storeId, a.storeName, a.storeAddress, userId, key, body.expectedVersion]);
    if (!r.affectedRows) await gone(c, userId, key);
    const [[saved]] = await c.query('SELECT * FROM member_store_addresses WHERE user_id=? AND id=?', [userId, key]);
    return view(saved);
  } catch (e) { if (missing(e)) unavailable(); throw e; }
}

async function remove(c, userId, id, body) {
  const key = rowId(id), version = body?.expectedVersion;
  if (!(Number.isSafeInteger(version) && version > 0)) fail('門市資料版本不正確');
  try {
    const [r] = await c.query('DELETE FROM member_store_addresses WHERE user_id=? AND id=? AND version=?', [userId, key, version]);
    if (!r.affectedRows) await gone(c, userId, key);
    return { id: key, deleted: true };
  } catch (e) { if (missing(e)) unavailable(); throw e; }
}
/** Why a versioned write changed nothing: the row is gone (404) or was changed elsewhere (409). */
async function gone(c, userId, key) {
  const [[r]] = await c.query('SELECT id FROM member_store_addresses WHERE user_id=? AND id=?', [userId, key]);
  if (!r) fail('找不到這個門市', 404, 'STORE_ADDRESS_NOT_FOUND');
  fail('門市資料已在其他畫面變更，請重新開啟頁面核對', 409, 'STORE_ADDRESS_VERSION');
}

module.exports = { MAX, list, create, update, remove, input };
