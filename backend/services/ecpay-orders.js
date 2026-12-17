'use strict';
/**
 * 綠界物流 for orders (schema 061): what checkout records, booking the parcel from the admin order page, the label,
 * refreshing the status, and ECPay's status notices. A booked parcel fills the order's shipment (carrier, number,
 * tracking page); when ECPay reports that the carrier has the parcel the order is dispatched automatically (same rules
 * as the admin's 確認出貨), and later statuses (到店 / 已取件 / 退回 / 異常) update the shipment and tell the member.
 */
const E = require('./ecpay-logistics');

function fail(message, status = 400, code = 'LOGISTICS_INVALID') { throw Object.assign(Error(message), { status, code }); }

// ---------- checkout ----------
async function recordAtCheckout(c, orderId, subtype, a) {
  const store = E.isStore(subtype);
  await c.query(
    `INSERT INTO order_logistics(order_id,subtype,receiver_name,receiver_phone,store_id,store_name,store_address,zip,address)
VALUES(?,?,?,?,?,?,?,?,?)`,
    [orderId, subtype, a.name, String(a.phone).replace(/[\s-]/g, ''),
      store ? a.storeId : null, store ? a.storeName : null, store ? a.storeAddress : null,
      store ? null : a.postalCode, store ? null : `${a.city}${a.district}${a.address}`],
  );
}

// ---------- reading ----------
const DATES = ['status_at', 'booked_at', 'requested_store_at', 'store_changed_at'].map((k) => `DATE_FORMAT(${k},'%Y-%m-%d %H:%i:%s.%f') AS ${k}`).join(',');
async function row(c, orderId, { lock = false } = {}) {
  try {
    const [[r]] = await c.query(`SELECT *,${DATES} FROM order_logistics WHERE order_id=?${lock ? ' FOR UPDATE' : ''}`, [orderId]);
    return r || null;
  } catch (e) { if (e.code === 'ER_NO_SUCH_TABLE') return null; throw e; } // before schema 061
}
const iso = (v) => (v ? String(v).replace(' ', 'T').replace(/(\.\d{3})\d*$/, '$1') + 'Z' : null);
const trackingNumber = (r) => (r.subtype === 'UNIMARTC2C' ? `${r.cvs_payment_no || ''}${r.cvs_validation_no || ''}`
  : E.isStore(r.subtype) ? r.cvs_payment_no || '' : r.booking_note || r.logistics_id || '');
// The pickup store closed (ECPay's status) and the store has not been changed since.
function needsNewStore(r) {
  return !!r.logistics_id && E.isStore(r.subtype) && r.status_code != null && E.NEEDS_NEW_STORE.has(Number(r.status_code)) &&
    (!r.store_changed_at || String(r.store_changed_at) < String(r.status_at || ''));
}
// What the order pages show. Members see the store / status (and, when the store closed, that a new one is needed);
// the admin also sees ECPay's numbers and the last error.
function view(r, { admin = false } = {}) {
  if (!r) return null;
  const kind = r.status_code == null ? null : E.kindOf(r.status_code);
  const needs = needsNewStore(r);
  const out = {
    service: r.subtype, carrier: E.CARRIER[r.subtype].name, storePickup: E.isStore(r.subtype),
    store: E.isStore(r.subtype) ? { id: r.store_id, name: r.store_name, address: r.store_address } : null,
    booked: !!r.logistics_id, trackingNumber: r.logistics_id ? trackingNumber(r) : '',
    status: r.status_message || (r.logistics_id ? '已建立物流單，等待交寄' : ''), statusKind: kind, statusAt: iso(r.status_at),
    needsNewStore: needs,
    requestedStore: needs && r.requested_store_id ? { id: r.requested_store_id, name: r.requested_store_name, address: r.requested_store_address } : null,
  };
  if (!admin) return out;
  return { ...out, receiverName: r.receiver_name, receiverPhone: r.receiver_phone, zip: r.zip, address: r.address,
    logisticsId: r.logistics_id, merchantTradeNo: r.merchant_trade_no, statusCode: r.status_code, bookedAt: iso(r.booked_at),
    lastError: r.last_error === NOT_FOUND ? null : r.last_error, notFound: r.last_error === NOT_FOUND, storeChangedAt: iso(r.store_changed_at), storeUpdateByApi: E.STORE_UPDATE_SUBTYPES.includes(r.subtype),
    // A closed store is fixed by moving the parcel to the new store, not by booking a second parcel.
    canBook: !r.logistics_id || ((kind === 'problem' || kind === 'returned') && !needs), version: String(r.version) };
}

// ---------- booking (admin) ----------
const ORDER_OPEN = new Set(['已成立', '已出貨']);
function bookingInput(body, r) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const allowed = ['expectedVersion', 'receiverName', 'receiverPhone', 'storeId', 'storeName', 'storeAddress', 'zip', 'address', 'weightKg', 'specification', 'distance'];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) fail(`不支援的欄位：${k}`);
  if (b.expectedVersion !== String(r.version)) fail('物流資料已被更新，請重新整理後再試', 409, 'LOGISTICS_VERSION_CONFLICT');
  const text = (v, max) => (v === undefined ? undefined : typeof v === 'string' && v.trim().length <= max ? v.trim() : fail('物流欄位格式錯誤'));
  return {
    receiverName: text(b.receiverName, 50), receiverPhone: text(b.receiverPhone, 20),
    storeId: text(b.storeId, 16), storeName: text(b.storeName, 100), storeAddress: text(b.storeAddress, 200),
    zip: text(b.zip, 6), address: text(b.address, 255),
    weightKg: b.weightKg === undefined ? undefined : Number(b.weightKg), specification: text(b.specification, 4), distance: text(b.distance, 2),
  };
}
const OFFSHORE = /^(澎湖縣|金門縣|連江縣)/;
const county = (s) => String(s || '').replace(/^台/, '臺').slice(0, 3);
function defaultDistance(cfg, address) {
  if (OFFSHORE.test(String(address || '').replace(/^台/, '臺'))) return '02';
  return county(cfg.sender.address) === county(address) ? '00' : '01';
}

async function transaction(pool, work) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const out = await work(c);
    await c.commit();
    return out;
  } catch (e) { try { await c.rollback(); } catch {} throw e; } finally { c.release(); }
}
async function lockOrder(c, orderId) {
  const [[o]] = await c.query('SELECT * FROM orders WHERE id=? FOR UPDATE', [orderId]);
  if (!o) fail('找不到訂單', 404, 'ORDER_NOT_FOUND');
  return o;
}
// 點數商城單獨兌換的訂單 ship only when the points and the stock have been taken and the shipping fee is confirmed (or
// not needed): the same rule as the points mall's 確認出貨. Plain reads (the site account may only read these tables).
async function pointsShippable(c, o) {
  const [[r]] = await c.query('SELECT payment_state,debit_txn_id FROM points_redemption_orders WHERE order_id=?', [o.id]);
  const [[h]] = await c.query("SELECT COUNT(*) AS n,SUM(state='consumed') AS done FROM points_mall_stock_holds WHERE order_id=?", [o.id]);
  return !!r && ['paid', 'paid_online', 'no_payment_required'].includes(r.payment_state) && r.debit_txn_id != null &&
    Number(h?.n) > 0 && Number(h.n) === Number(h.done);
}
// What ECPay is told the parcel is worth: the order total, or for a redemption (paid with points) the goods' list prices.
async function declaredValue(c, o) {
  if (o.payment_method !== 'points') return Math.max(1, Math.round(Number(o.total_amount)));
  const [[v]] = await c.query('SELECT COALESCE(SUM(quantity*regular_price_snapshot),0) AS value FROM order_items WHERE order_id=?', [o.id]);
  return Math.max(1, Math.round(Number(v.value)));
}
// A redemption reported as handed over: 已出貨, like the points mall's 確認出貨 (which sends no notices either).
async function dispatchPoints(c, o, s) {
  const [[stamp]] = await c.query("SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%d %H:%i:%s.%f') AS at");
  await c.query(`UPDATE shipments SET logistics_status='運送中',shipped_at=?,shipped_at_basis='UTC',status_updated_at=?,status_updated_at_basis='UTC',
source='ecpay' WHERE id=? AND shipped_at IS NULL`, [stamp.at, stamp.at, s.id]);
  await c.query(`UPDATE orders SET order_status='已出貨',shipped_at=?,shipped_at_basis='UTC'
WHERE id=? AND payment_method='points' AND order_status='已成立' AND shipped_at IS NULL`, [stamp.at, o.id]);
  await tell(c, o, 'redemption_dispatched', `redemption:${o.id}:dispatched`);
}
// In-app (and, when approved, LINE) notices about a parcel. Redemptions have their own kinds: they open the
// redemption page, not 我的訂單.
async function tell(c, o, kind, eventKey) {
  if (!o.user_id) return;
  const { enqueueNotification } = require('./in-app-notifications');
  await enqueueNotification(c, { userId: o.user_id, kind, reference: String(o.id), eventKey });
}
/**
 * Mixed checkout (schema 051): the points redemption linked to a general order travels in the same parcel. When the
 * general order is dispatched by ECPay the redemption is dispatched too, with the same carrier and parcel number (only
 * once its points and stock have been taken; until then the shop ships it from the points mall as before), and later
 * statuses follow. A redemption the shop shipped by hand with another parcel number is left alone.
 */
async function followLinked(c, o, status, statusAt) {
  if (o.payment_method === 'points') return;
  let link;
  try { [[link]] = await c.query('SELECT redemption_order_id AS id FROM points_mall_order_links WHERE cash_order_id=?', [o.id]); }
  catch (e) { if (e.code === 'ER_NO_SUCH_TABLE') return; throw e; } // before schema 051
  if (!link) return;
  const ro = await lockOrder(c, link.id);
  if (ro.payment_method !== 'points' || ro.order_status === '已取消') return;
  const cash = await lockShipment(c, o.id);
  let rs = await lockShipment(c, ro.id);
  if (!cash?.shipped_at) return;
  if (!rs?.shipped_at) {
    if (ro.order_status !== '已成立' || !(await pointsShippable(c, ro))) return;
    const [[stamp]] = await c.query("SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%d %H:%i:%s.%f') AS at");
    const same = [cash.carrier_name, cash.carrier_code, cash.tracking_number, cash.tracking_url];
    if (rs) await c.query(`UPDATE shipments SET carrier_name=?,carrier_code=?,tracking_number=?,tracking_url=?,logistics_status='運送中',shipped_at=?,
shipped_at_basis='UTC',status_updated_at=?,status_updated_at_basis='UTC',source='ecpay' WHERE id=? AND shipped_at IS NULL`, [...same, stamp.at, stamp.at, rs.id]);
    else await c.query(`INSERT INTO shipments (order_id,carrier_name,carrier_code,tracking_number,tracking_url,logistics_status,source,shipped_at,shipped_at_basis,
status_updated_at,status_updated_at_basis) VALUES (?,?,?,?,?,'運送中','ecpay',?,'UTC',?,'UTC')`, [ro.id, ...same, stamp.at, stamp.at]);
    await c.query(`UPDATE orders SET order_status='已出貨',shipped_at=?,shipped_at_basis='UTC'
WHERE id=? AND payment_method='points' AND order_status='已成立' AND shipped_at IS NULL`, [stamp.at, ro.id]);
    rs = await lockShipment(c, ro.id);
  }
  if (!status || !rs || rs.tracking_number !== cash.tracking_number) return;
  await c.query(`UPDATE shipments SET logistics_status=?,delivered_at_basis=CASE WHEN ?='已送達' AND delivered_at IS NULL THEN 'UTC' ELSE delivered_at_basis END,
delivered_at=CASE WHEN ?='已送達' THEN COALESCE(delivered_at,?) ELSE delivered_at END,status_updated_at=?,status_updated_at_basis='UTC',source='ecpay' WHERE id=?`,
  [status, status, status, statusAt, statusAt, rs.id]);
}
async function lockShipment(c, orderId) {
  const [[s]] = await c.query('SELECT * FROM shipments WHERE order_id=? ORDER BY id LIMIT 1 FOR UPDATE', [orderId]);
  return s || null;
}

/**
 * Book the parcel with ECPay. Step 1 (transaction): checks, receiver edits, a new MerchantTradeNo. Step 2: ECPay.
 * Step 3 (transaction): the numbers, the shipment. If ECPay's answer never arrives, the trade number stays and the next
 * attempt asks ECPay about it first, so a parcel is never booked twice for one attempt.
 */
async function book(pool, orderId, body, { env = process.env, fetchImpl, now = () => new Date() } = {}) {
  const cfg = E.requireConfig(env);
  const prepared = await transaction(pool, async (c) => {
    const o = await lockOrder(c, orderId);
    const r = await row(c, orderId, { lock: true });
    if (!r) fail('這筆訂單不是用綠界物流的配送方式下單', 409, 'LOGISTICS_NOT_LINKED');
    const input = bookingInput(body, r);
    if (o.order_status === '已取消') fail('已取消的訂單不能建立物流單', 409);
    if (o.payment_method === 'points') {
      if (env.POINTS_MALL_FULFILLMENT_ENABLED !== 'true') fail('點數商城出貨功能尚未開放', 409);
      if (o.order_status === '已成立' && !(await pointsShippable(c, o))) fail('兌換單須完成扣點，且運費已核帳（或免運），才能建立物流單', 409);
    } else if (o.payment_method !== 'cash_on_delivery' && o.payment_status !== '已付款') fail('請先確認收款，再建立物流單', 409);
    if (!ORDER_OPEN.has(o.order_status)) fail('訂單須為已成立才能建立物流單', 409);
    if (require('./commerce-policy').enabled()) await require('./commerce-orders').assertPhysicalFulfillment(c, orderId);
    const kind = r.status_code == null ? null : E.kindOf(r.status_code);
    if (r.logistics_id && kind !== 'problem' && kind !== 'returned') fail('這筆訂單已建立物流單', 409, 'LOGISTICS_ALREADY_BOOKED');
    if (needsNewStore(r)) fail('取件門市已關轉：請更換取件門市（由會員重新選擇），不需要重新建立物流單', 409, 'LOGISTICS_STORE_CLOSED');
    if (o.order_status === '已出貨' && !r.logistics_id) fail('訂單已用人工方式出貨，不能再建立綠界物流單', 409);
    const next = {
      receiver_name: input.receiverName ?? r.receiver_name, receiver_phone: (input.receiverPhone ?? r.receiver_phone).replace(/[\s-]/g, ''),
      store_id: input.storeId ?? r.store_id, store_name: input.storeName ?? r.store_name, store_address: input.storeAddress ?? r.store_address,
      zip: input.zip ?? r.zip, address: input.address ?? r.address,
    };
    if (E.isStore(r.subtype)) { if (!next.store_name || !next.store_address) fail('請填寫門市名稱與地址'); }
    const pending = r.merchant_trade_no && !r.logistics_id ? r.merchant_trade_no : null;
    const tradeNo = pending || E.tradeNo(orderId, now().getTime());
    await c.query(`UPDATE order_logistics SET receiver_name=?,receiver_phone=?,store_id=?,store_name=?,store_address=?,zip=?,address=?,
merchant_trade_no=?,last_error=NULL,version=version+1 WHERE order_id=?`,
    [next.receiver_name, next.receiver_phone, E.isStore(r.subtype) ? next.store_id : null, E.isStore(r.subtype) ? next.store_name : null,
      E.isStore(r.subtype) ? next.store_address : null, E.isStore(r.subtype) ? null : next.zip, E.isStore(r.subtype) ? null : next.address, tradeNo, orderId]);
    // 超商取貨付款: the store collects the order total (the amount the order still owes), so it is the declared value.
    const collection = o.payment_method === 'cash_on_delivery';
    if (collection && !E.isStore(r.subtype)) fail('取貨付款只限超商取貨', 409, 'LOGISTICS_COLLECTION_INVALID');
    if (collection && o.payment_status !== '未付款') fail('這筆取貨付款訂單的付款狀態不是未付款，請先確認', 409);
    return { r: { ...r, ...next }, tradeNo, pending, amount: await declaredValue(c, o), input, collection };
  });
  const { r, tradeNo, amount, input } = prepared;
  let fields;
  try {
    // An earlier attempt whose answer was lost: adopt the parcel if ECPay has it.
    if (prepared.pending) fields = await findByTradeNo(cfg, tradeNo, fetchImpl);
    fields ||= await E.createParcel(cfg, {
      orderId, subtype: r.subtype, merchantTradeNo: tradeNo, goodsAmount: amount, collection: prepared.collection,
      receiverName: r.receiver_name, receiverCellphone: r.receiver_phone, storeId: r.store_id, zip: r.zip, address: r.address,
      weightKg: input.weightKg, specification: input.specification, distance: input.distance || (E.isStore(r.subtype) ? undefined : defaultDistance(cfg, r.address)),
    }, { fetchImpl, now: now() });
  } catch (e) {
    const known = e.code === 'LOGISTICS_CREATE_REJECTED' || (e.status && e.status < 500);
    // Rejected: the trade number is unused, so the next attempt takes a new one. Unknown: keep it to ask ECPay next time.
    await pool.query(`UPDATE order_logistics SET last_error=?,${known ? 'merchant_trade_no=NULL,' : ''}version=version+1 WHERE order_id=? AND merchant_trade_no=?`,
      [String(known ? e.message : '綠界的回覆沒有收到，請再按一次「建立物流單」，系統會先向綠界確認').slice(0, 200), orderId, tradeNo]);
    throw known ? e : Object.assign(Error('綠界的回覆沒有收到，請稍後再按一次「建立物流單」，系統會先向綠界確認，不會重複建立'), { status: 502, code: 'LOGISTICS_UNKNOWN' });
  }
  return transaction(pool, async (c) => {
    const o = await lockOrder(c, orderId);
    await row(c, orderId, { lock: true });
    const code = Number(fields.RtnCode);
    await c.query(`UPDATE order_logistics SET logistics_id=?,cvs_payment_no=?,cvs_validation_no=?,booking_note=?,status_code=?,status_message=?,
status_at=UTC_TIMESTAMP(3),booked_at=UTC_TIMESTAMP(3),last_error=NULL,version=version+1 WHERE order_id=?`,
    [fields.AllPayLogisticsID, fields.CVSPaymentNo || null, fields.CVSValidationNo || null, fields.BookingNote || null,
      Number.isInteger(code) ? code : null, String(fields.RtnMsg || '已建立物流單').slice(0, 200), orderId]);
    const fresh = await row(c, orderId);
    const carrier = E.CARRIER[r.subtype];
    const s = await lockShipment(c, orderId);
    const values = [carrier.name, r.subtype, trackingNumber(fresh), carrier.trackingUrl];
    if (s) await c.query("UPDATE shipments SET carrier_name=?,carrier_code=?,tracking_number=?,tracking_url=?,status_updated_at=UTC_TIMESTAMP(3),status_updated_at_basis='UTC',source='ecpay' WHERE id=?", [...values, s.id]);
    else await c.query("INSERT INTO shipments (order_id,carrier_name,carrier_code,tracking_number,tracking_url,logistics_status,source,status_updated_at,status_updated_at_basis) VALUES (?,?,?,?,?,'待交寄','ecpay',UTC_TIMESTAMP(3),'UTC')", [orderId, ...values]);
    void o;
    return view(fresh, { admin: true });
  });
}
async function findByTradeNo(cfg, tradeNo, fetchImpl) {
  // Not found → null (book it now); a transport problem throws, so the trade number is kept for the next attempt.
  const { code, fields } = await E.queryParcel(cfg, { merchantTradeNo: tradeNo }, { fetchImpl });
  return code !== null && fields.AllPayLogisticsID ? { ...fields, RtnCode: fields.LogisticsStatus, RtnMsg: '已建立物流單' } : null;
}

// The label: a signed form the admin's browser posts to ECPay.
async function printForm(pool, orderId, { env = process.env } = {}) {
  const cfg = E.requireConfig(env);
  const r = await row(pool, orderId);
  if (!r?.logistics_id) fail('請先建立物流單', 409, 'LOGISTICS_NOT_BOOKED');
  return E.printForm(cfg, r);
}

// 超商取貨付款 (payment_method cash_on_delivery): picked up → the store collected the total, the order is paid;
// returned unclaimed → the order is cancelled and its stock put back (sku-orders.cancel, systemReturn).
async function followCollection(c, o, kind, statusAt) {
  if (o.payment_method !== 'cash_on_delivery' || o.payment_status !== '未付款') return null;
  if (kind === 'delivered') return (await require('./commerce-orders').markCollected(c, o.id, statusAt)) ? 'collected' : null;
  // 已成立 too: the drop-off notice may never have arrived, but a returned parcel was certainly sent.
  if (kind !== 'returned' || !['已成立', '已出貨'].includes(o.order_status) || !o.user_id) return null;
  await require('./sku-orders').cancel(c, String(o.user_id), String(o.id), { reason: require('./payment-settings').COD_RETURN_REASON },
    { key: 'cod-parcel-returned-order-' + o.id, systemReturn: true, notificationEnv: { COMMERCE_RELEASE_ENABLED: 'true', IN_APP_NOTIFICATIONS_ENABLED: 'true' } });
  return 'cancelled';
}

/**
 * 代收對帳 (admin): 超商取貨付款 orders paid at pickup between two Taipei dates (inclusive, at most 92 days), with the
 * 綠界 logistics number to match ECPay's payout statement. paid_at is the pickup time ECPay reported (UTC).
 */
async function codCollections(pool, { from, to } = {}) {
  const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) ? v : fail('請選擇正確的日期（YYYY-MM-DD）'));
  const start = new Date(Date.parse(day(from) + 'T00:00:00+08:00')), end = new Date(Date.parse(day(to) + 'T00:00:00+08:00') + 86400e3);
  if (end <= start) fail('結束日期須在開始日期之後');
  if (end - start > 92 * 86400e3) fail('一次最多查詢 92 天');
  const sql = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
  const [rows] = await pool.query(`SELECT CAST(o.id AS CHAR) AS orderId,o.receiver_name AS receiverName,o.total_amount AS amount,
DATE_FORMAT(o.paid_at,'%Y-%m-%dT%H:%i:%s.000Z') AS collectedAt,l.subtype,l.logistics_id AS logisticsId,l.store_name AS storeName,
CONCAT(COALESCE(l.cvs_payment_no,''),COALESCE(l.cvs_validation_no,'')) AS trackingNumber
FROM orders o LEFT JOIN order_logistics l ON l.order_id=o.id
WHERE o.payment_method='cash_on_delivery' AND o.payment_status='已付款' AND o.paid_at>=? AND o.paid_at<? ORDER BY o.paid_at,o.id LIMIT 2000`, [sql(start), sql(end)]);
  const items = rows.map((r) => ({ ...r, amount: Math.round(Number(r.amount)), carrier: E.CARRIER[r.subtype]?.name ?? null }));
  return { from, to, count: items.length, total: items.reduce((s, r) => s + r.amount, 0), items };
}

/**
 * 代收對帳 checked against ECPay: each collected parcel of the period is asked about (QueryLogisticsTradeInfo V5, one
 * at a time, at most RECONCILE_MAX), comparing ECPay's CollectionAmount with the order total and reporting what ECPay
 * paid out (CollectionAllocateDate / CollectionAllocateAmount, fee CollectionChargeFee). ECPay has no statement API for
 * logistics collections (developers.ecpay.com.tw 7418, read 2026-12-16): an allocation of 0 with no date = not paid out yet.
 * Read only: nothing in the database changes.
 */
const RECONCILE_MAX = 60;
async function codReconcile(pool, query = {}, { env = process.env, fetchImpl, now = Date.now } = {}) {
  const cfg = E.requireConfig(env);
  const report = await codCollections(pool, query);
  const int = (v) => (v === undefined || v === '' ? null : Number(v));
  const items = [];
  for (const r of report.items.slice(0, RECONCILE_MAX)) {
    const base = { orderId: r.orderId, amount: r.amount, collectionAmount: null, allocateAmount: null, allocateDate: null, chargeFee: null };
    if (!r.logisticsId) { items.push({ ...base, state: 'missing' }); continue; }
    try {
      const { code, fields } = await E.queryParcel(cfg, { logisticsId: r.logisticsId }, { fetchImpl, now: now() });
      if (code === null) { items.push({ ...base, state: 'missing' }); continue; }
      const got = { collectionAmount: int(fields.CollectionAmount), allocateAmount: int(fields.CollectionAllocateAmount),
        allocateDate: fields.CollectionAllocateDate ? String(fields.CollectionAllocateDate).replace(/\//g, '-') : null, chargeFee: int(fields.CollectionChargeFee) };
      const state = got.collectionAmount !== r.amount ? 'mismatch' : got.allocateDate ? 'allocated' : 'pending';
      items.push({ ...base, ...got, state });
    } catch (e) { items.push({ ...base, state: 'error', message: e.status ? String(e.message).slice(0, 120) : '無法連線綠界' }); }
  }
  const sum = (k, f = () => true) => items.filter(f).reduce((s, i) => s + (i[k] || 0), 0);
  const count = (state) => items.filter((i) => i.state === state).length;
  return { from: report.from, to: report.to, checked: items.length, skipped: Math.max(0, report.items.length - RECONCILE_MAX),
    counts: { allocated: count('allocated'), pending: count('pending'), mismatch: count('mismatch'), missing: count('missing'), error: count('error') },
    allocated: sum('allocateAmount', (i) => i.state === 'allocated'), fees: sum('chargeFee', (i) => i.state === 'allocated'), items };
}

// ---------- status ----------
/**
 * Apply one ECPay status (a notice or a query) to the order. Older or repeated statuses are only kept as history.
 * Returns { applied, kind }.
 */
async function applyStatus(c, r, { code, message, statusAt, source }) {
  const [ins] = await c.query('INSERT IGNORE INTO order_logistics_events(order_id,logistics_id,rtn_code,rtn_msg,status_at,source) VALUES(?,?,?,?,?,?)',
    [r.order_id, r.logistics_id, code, String(message || '').slice(0, 200), statusAt, source]);
  if (ins.affectedRows !== 1) return { applied: false, kind: null };
  if (r.status_at && statusAt < String(r.status_at)) return { applied: false, kind: null };
  const kind = E.kindOf(code);
  await c.query('UPDATE order_logistics SET status_code=?,status_message=?,status_at=?,last_error=IF(last_error=?,NULL,last_error),version=version+1 WHERE order_id=?',
    [code, String(message || '').slice(0, 200) || `貨態 ${code}`, statusAt, NOT_FOUND, r.order_id]);
  // The pickup store closed: the member picks another one (ECPay then moves the parcel there).
  if (E.isStore(r.subtype) && r.logistics_id && E.NEEDS_NEW_STORE.has(code)) {
    const owner = await lockOrder(c, r.order_id);
    if (owner.order_status !== '已取消')
      await tell(c, owner, owner.payment_method === 'points' ? 'redemption_store_closed' : 'pickup_store_closed', `order:${r.order_id}:store-closed:${code}:${statusAt}`);
  }
  if (!kind) return { applied: true, kind };
  const o = await lockOrder(c, r.order_id);
  const s = await lockShipment(c, r.order_id);
  if (!s || o.order_status === '已取消') return { applied: true, kind };
  const orders = require('./orders');
  // The carrier has the parcel: dispatch like 確認出貨 (only an established, paid order).
  if (!s.shipped_at && ['shipped', 'arriving', 'delivered'].includes(kind)) {
    if (o.payment_method === 'points') {
      if (o.order_status !== '已成立' || !(await pointsShippable(c, o))) return { applied: true, kind }; // status kept only
      await dispatchPoints(c, o, s);
      return { applied: true, kind, dispatched: true };
    }
    try { await orders.dispatchLocked(c, o, s, { source: 'ecpay' }); }
    catch (e) { if (!e.status) throw e; return { applied: true, kind }; } // not dispatchable (e.g. unpaid): status kept only
    await followLinked(c, o, null, statusAt);
    const collection = await followCollection(c, await lockOrder(c, r.order_id), kind, statusAt);
    return { applied: true, kind, dispatched: true, ...(collection ? { collection } : {}) };
  }
  // Before the parcel is handed over (e.g. 訂單建立失敗, the store closed) only the logistics status changes: the
  // admin books again. Once dispatched, the shipment follows ECPay.
  if (!s.shipped_at) {
    const collection = await followCollection(c, o, kind, statusAt);
    return { applied: true, kind, ...(collection ? { collection } : {}) };
  }
  if (kind === 'shipped') { await followLinked(c, o, null, statusAt); return { applied: true, kind }; }
  const status = E.SHIPMENT_STATUS[kind];
  {
    await c.query(`UPDATE shipments SET logistics_status=?,delivered_at_basis=CASE WHEN ?='已送達' AND delivered_at IS NULL THEN 'UTC' ELSE delivered_at_basis END,
delivered_at=CASE WHEN ?='已送達' THEN COALESCE(delivered_at,?) ELSE delivered_at END,status_updated_at=?,status_updated_at_basis='UTC',source='ecpay' WHERE id=?`,
    [status, status, status, statusAt, statusAt, s.id]);
    await tell(c, o, o.payment_method === 'points' ? 'redemption_updated' : 'shipment_updated', `order:${o.id}:ecpay:${code}:${statusAt}`);
  }
  await followLinked(c, o, status, statusAt);
  const collection = await followCollection(c, o, kind, statusAt);
  return { applied: true, kind, ...(collection ? { collection } : {}) };
}

// ECPay's notice (form fields). Returns the reply ECPay expects: "1|OK", or "0|…" so ECPay sends it again.
async function notify(pool, fields, { env = process.env } = {}) {
  const cfg = E.config(env);
  if (!cfg.enabled) return '0|disabled';
  if (!E.verify(cfg, fields)) return '0|CheckMacValue Error';
  if (fields.MerchantID !== cfg.merchantId) return '0|MerchantID Error';
  const code = Number(fields.RtnCode);
  const statusAt = E.utcFromTaipei(fields.UpdateStatusDate);
  if (!Number.isInteger(code) || !statusAt || !/^[A-Za-z0-9]{1,32}$/.test(fields.AllPayLogisticsID || '')) return '0|Invalid';
  return transaction(pool, async (c) => {
    const [[r]] = await c.query("SELECT *,DATE_FORMAT(status_at,'%Y-%m-%d %H:%i:%s.%f') AS status_at FROM order_logistics WHERE logistics_id=? FOR UPDATE", [fields.AllPayLogisticsID]);
    if (!r) { console.warn({ event: 'ecpay_notice_unknown_parcel' }); return '1|OK'; } // not ours (or rebooked): nothing to retry
    await applyStatus(c, r, { code, message: fields.RtnMsg, statusAt, source: 'notify' });
    return '1|OK';
  });
}

// Recorded in last_error when ECPay has no such parcel: the admin panel says so and refreshStale stops asking about it.
const NOT_FOUND = '綠界查無此物流單';
// 更新物流狀態 (admin): ask ECPay for the latest status of the booked parcel.
async function refresh(pool, orderId, { env = process.env, fetchImpl } = {}) {
  const cfg = E.requireConfig(env);
  const r0 = await row(pool, orderId);
  if (!r0?.logistics_id) fail('請先建立物流單', 409, 'LOGISTICS_NOT_BOOKED');
  const { code } = await E.queryParcel(cfg, { logisticsId: r0.logistics_id }, { fetchImpl });
  // ECPay has no such parcel (e.g. booked on the test site): keep the last status rather than record "no status".
  if (code === null) {
    await pool.query('UPDATE order_logistics SET last_error=?,version=version+1 WHERE order_id=? AND logistics_id=? AND (last_error IS NULL OR last_error<>?)',
      [NOT_FOUND, orderId, r0.logistics_id, NOT_FOUND]);
    fail('綠界查無這張物流單（可能是在測試環境建立的），物流狀態維持不變', 404, 'LOGISTICS_NOT_FOUND');
  }
  return transaction(pool, async (c) => {
    const r = await row(c, orderId, { lock: true });
    if (r.logistics_id !== r0.logistics_id) fail('物流單已變更，請重新整理', 409, 'LOGISTICS_VERSION_CONFLICT');
    if (Number(r.status_code) !== code) {
      const [[now]] = await c.query("SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%d %H:%i:%s.%f') AS at");
      await applyStatus(c, r, { code, message: STATUS_TEXT.get(code) || `貨態代碼 ${code}`, statusAt: now.at, source: 'query' });
    }
    // Found again (e.g. ECPay was mid-maintenance): automatic checks resume.
    if (r.last_error === NOT_FOUND) await c.query('UPDATE order_logistics SET last_error=NULL,version=version+1 WHERE order_id=? AND last_error=?', [orderId, NOT_FOUND]);
    return view(await row(c, orderId), { admin: true });
  });
}
// The query answer carries only the code; these are the words for the codes that change the order.
const STATUS_TEXT = new Map([
  [300, '訂單處理中'], [310, '訂單上傳物流中'], [311, '訂單傳送物流成功'], [320, '郵局已確認資料，可列印'],
  [2068, '賣家已到門市寄件'], [3032, '賣家已到門市寄件'], [2030, '物流中心驗收成功'], [3024, '物流中心驗收成功'], [2041, '物流中心理貨中'],
  [2063, '包裹配達取件門市'], [2073, '包裹配達取件門市'], [3018, '包裹配達取件門市'], [3029, '包裹已配達指定取件門市'],
  [2067, '買家已到店取貨'], [3022, '買家已到店取貨'], [2074, '買家未取包裹，將退回物流中心'], [3020, '買家未取包裹，將退回物流中心'],
  [2037, '取件門市關轉，請重選門市'], [7011, '取件門市關轉，請重選門市'], [2104, '門市關轉，請重選門市'],
  [3001, '轉運中'], [3006, '配送中'], [3003, '配完'], [3301, '交寄郵件'], [3312, '貨件投遞中'], [3308, '投遞成功'],
  [4444, '訂單建立失敗'], [9999, '訂單取消'],
]);

// ---------- the pickup store closed: change it ----------
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max) : '');
/**
 * Member (userId): the store picked on ECPay's map is kept on the order, then ECPay is asked to move the parcel there
 * (7-ELEVEN / 全家). If ECPay refuses, or for 萊爾富 (changed in ECPay's back office), the request stays for the shop.
 * Admin: { expectedVersion } asks ECPay again with the member's store; { manual: true } records that the shop changed
 * it in ECPay's back office. Returns { changed, pending, logistics }.
 */
async function changeStore(pool, orderId, body, { userId = null, admin = false, env = process.env, fetchImpl } = {}) {
  const cfg = E.requireConfig(env);
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const allowed = admin ? ['expectedVersion', 'manual'] : ['service', 'storeId', 'storeName', 'storeAddress'];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) fail(`不支援的欄位：${k}`);
  const { r, manual } = await transaction(pool, async (c) => {
    const o = await lockOrder(c, orderId);
    if (userId !== null && Number(o.user_id) !== Number(userId)) fail('找不到訂單', 404, 'ORDER_NOT_FOUND');
    const r = await row(c, orderId, { lock: true });
    if (!r || !needsNewStore(r) || o.order_status === '已取消') fail('這筆訂單目前不需要更換取件門市', 409, 'LOGISTICS_STORE_NOT_CLOSED');
    if (admin) {
      if (b.expectedVersion !== String(r.version)) fail('物流資料已被更新，請重新整理後再試', 409, 'LOGISTICS_VERSION_CONFLICT');
      if (!r.requested_store_id) fail('會員尚未選擇新的取件門市', 409, 'LOGISTICS_STORE_NOT_REQUESTED');
      return { r, manual: b.manual === true };
    }
    if (b.service !== r.subtype) fail('門市與配送方式不符，請用「重新選擇門市」選同一家超商的門市', 400, 'LOGISTICS_STORE_MISMATCH');
    const name = clean(b.storeName, 100), address = clean(b.storeAddress, 200);
    if (!E.validStoreId(b.storeId) || !name) fail('請用「重新選擇門市」從超商地圖選取取貨門市', 400, 'LOGISTICS_STORE_REQUIRED');
    await c.query(`UPDATE order_logistics SET requested_store_id=?,requested_store_name=?,requested_store_address=?,requested_store_at=UTC_TIMESTAMP(3),
version=version+1 WHERE order_id=?`, [b.storeId, name, address || null, orderId]);
    return { r: { ...r, requested_store_id: b.storeId, requested_store_name: name, requested_store_address: address || null }, manual: false };
  });
  const answer = async (changed, pending) => ({ changed, pending, logistics: view(await row(pool, orderId), { admin }) });
  if (!manual) {
    if (!E.STORE_UPDATE_SUBTYPES.includes(r.subtype)) return answer(false, 'back_office');
    try { await E.updateStore(cfg, r, r.requested_store_id, { fetchImpl }); }
    catch (e) {
      await pool.query('UPDATE order_logistics SET last_error=?,version=version+1 WHERE order_id=?', [String(e.message || '更換門市失敗').slice(0, 200), orderId]);
      if (admin) throw e;
      return answer(false, 'shop'); // kept for the shop: it can try again or call ECPay
    }
  }
  return transaction(pool, async (c) => {
    await lockOrder(c, orderId);
    const cur = await row(c, orderId, { lock: true });
    if (cur.requested_store_id !== r.requested_store_id) fail('門市資料已被更新，請重新整理後再試', 409, 'LOGISTICS_VERSION_CONFLICT');
    // store_changed_at is compared with ECPay's status time (needsNewStore): never earlier than the closed notice,
    // whatever the two clocks say; a later closed notice still asks for a new store again.
    await c.query(`UPDATE order_logistics SET store_id=requested_store_id,store_name=requested_store_name,store_address=requested_store_address,
requested_store_id=NULL,requested_store_name=NULL,requested_store_address=NULL,requested_store_at=NULL,
store_changed_at=GREATEST(UTC_TIMESTAMP(3),COALESCE(status_at,UTC_TIMESTAMP(3))),
last_error=NULL,version=version+1 WHERE order_id=?`, [orderId]);
    if (r.requested_store_address) await c.query('UPDATE orders SET receiver_address=? WHERE id=?', [r.requested_store_address, orderId]);
    return { changed: true, pending: null, logistics: view(await row(c, orderId), { admin }) };
  });
}

// ---------- batch work (admin) ----------
const orderIds = (v) => {
  if (!Array.isArray(v) || !v.length || v.length > E.MAX_PRINT || v.some((x) => !/^[1-9]\d{0,9}$/.test(String(x))) || new Set(v.map(String)).size !== v.length)
    fail(`請選擇 1～${E.MAX_PRINT} 筆訂單`);
  return v.map(Number);
};
// Orders placed with 綠界物流 that are not shipped yet: to book (paid / ready), waiting for payment, or booked and
// waiting to be handed over. Newest last, at most 100.
async function pending(pool) {
  let rows;
  try {
    [rows] = await pool.query(`SELECT l.*,${DATES},o.order_status,o.payment_status,o.payment_method,o.user_id,
DATE_FORMAT(o.created_at,'%Y-%m-%d %H:%i:%s') AS order_created_at FROM order_logistics l JOIN orders o ON o.id=l.order_id
WHERE o.order_status='已成立' AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id=o.id AND s.shipped_at IS NOT NULL)
ORDER BY o.id LIMIT 100`);
  } catch (e) { if (e.code === 'ER_NO_SUCH_TABLE') return { items: [] }; throw e; }
  const items = [];
  for (const r of rows) {
    const ready = r.payment_method === 'points' ? await pointsShippable(pool, { id: r.order_id })
      : r.payment_method === 'cash_on_delivery' || r.payment_status === '已付款';
    const v = view(r, { admin: true });
    items.push({ orderId: String(r.order_id), createdAt: r.order_created_at, redemption: r.payment_method === 'points', ready,
      stage: v.booked && !v.canBook ? 'booked' : ready ? 'to_book' : 'unpaid', ...v });
  }
  return { items };
}
// Book several orders one after another (each one as 建立物流單, with its current data). 黑貓 needs a size and 郵局 a
// weight: the same values are used for every parcel of that kind in the batch.
async function bookMany(pool, body, options = {}) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  for (const k of Object.keys(b)) if (!['orderIds', 'weightKg', 'specification'].includes(k)) fail(`不支援的欄位：${k}`);
  const ids = orderIds(b.orderIds), results = [];
  for (const id of ids) {
    try {
      const r = await row(pool, id);
      if (!r) fail('這筆訂單不是用綠界物流的配送方式下單', 409);
      const extra = r.subtype === 'POST' ? { weightKg: b.weightKg } : r.subtype === 'TCAT' && b.specification ? { specification: b.specification } : {};
      const v = await book(pool, id, { expectedVersion: String(r.version), ...extra }, options);
      results.push({ orderId: String(id), ok: true, trackingNumber: v.trackingNumber });
    } catch (e) {
      if (!e.status) throw e;
      results.push({ orderId: String(id), ok: false, message: e.message });
    }
  }
  return { results, booked: results.filter((r) => r.ok).length };
}
// One label page for several parcels of the same carrier.
async function printMany(pool, body, { env = process.env } = {}) {
  const cfg = E.requireConfig(env);
  const ids = orderIds(body?.orderIds), rows = [];
  for (const id of ids) {
    const r = await row(pool, id);
    if (!r?.logistics_id) fail(`訂單 #${id} 尚未建立物流單`, 409, 'LOGISTICS_NOT_BOOKED');
    rows.push(r);
  }
  return E.printBatch(cfg, rows);
}

// ---------- scheduled refresh (commerce worker) ----------
/**
 * Asks ECPay about booked parcels that are not delivered or returned and have had no news for a while, in case a
 * notice was missed (e.g. during maintenance). Parcels booked in the last 45 days, oldest news first; a parcel ECPay
 * does not know (NOT_FOUND) is skipped until the admin asks again and ECPay finds it.
 */
async function refreshStale(pool, { env = process.env, fetchImpl, limit = 30, staleHours = 12 } = {}) {
  if (!E.config(env).enabled) return { status: 'disabled' };
  let rows;
  try {
    [rows] = await pool.query(`SELECT order_id,status_code FROM order_logistics WHERE logistics_id IS NOT NULL
AND booked_at>=UTC_TIMESTAMP(3)-INTERVAL 45 DAY AND (status_at IS NULL OR status_at<UTC_TIMESTAMP(3)-INTERVAL ? HOUR)
AND (last_error IS NULL OR last_error<>?) ORDER BY status_at LIMIT 200`, [staleHours, NOT_FOUND]);
  } catch (e) { if (e.code === 'ER_NO_SUCH_TABLE') return { status: 'disabled' }; throw e; }
  const open = rows.filter((r) => !['delivered', 'returned'].includes(E.kindOf(Number(r.status_code)))).slice(0, limit);
  const result = { status: 'processed', checked: 0, changed: 0, failed: 0 };
  for (const r of open) {
    try {
      const v = await refresh(pool, r.order_id, { env, fetchImpl });
      result.checked++;
      if (v.statusCode !== (r.status_code == null ? null : Number(r.status_code))) result.changed++;
    } catch (e) {
      result.failed++;
      if (!e.status || e.status >= 500) { if (result.failed >= 3) break; } // ECPay unreachable: try again next time
    }
  }
  return result;
}

module.exports = { codCollections, codReconcile, RECONCILE_MAX, recordAtCheckout, row, view, book, printForm, applyStatus, notify, refresh, defaultDistance, trackingNumber,
  needsNewStore, changeStore, pending, bookMany, printMany, refreshStale, NOT_FOUND };
