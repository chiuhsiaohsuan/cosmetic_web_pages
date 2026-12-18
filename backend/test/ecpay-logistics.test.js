'use strict';
// 綠界物流: signing, ECPay's rules, booking a parcel, status notices and the browser endpoints (no network: ECPay is faked).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const E = require('../services/ecpay-logistics');
const L = require('../services/ecpay-orders');
const { createEcpayLogisticsRouter } = require('../routes/ecpay-logistics');

// ECPay's public stage merchant (C2C and home delivery); not a secret.
const ENV = Object.freeze({
  ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_LOGISTICS_ENV: 'stage', ECPAY_LOGISTICS_MERCHANT_ID: '2000933',
  ECPAY_LOGISTICS_HASH_KEY: 'XBERn1YOvpM9nfZc', ECPAY_LOGISTICS_HASH_IV: 'h1ONHk4P4yqbl5LK',
  ECPAY_LOGISTICS_API_BASE: 'https://api.example.test', FRONTEND_URL: 'https://shop.example.test',
  ECPAY_SENDER_NAME: '測試寄件', ECPAY_SENDER_CELLPHONE: '0912345678', ECPAY_SENDER_ZIP: '100', ECPAY_SENDER_ADDRESS: '臺北市中正區測試路一段一號',
});
const cfg = E.config(ENV);

test('configuration is closed unless complete; the reason names only setting names', () => {
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.host, 'https://logistics-stage.ecpay.com.tw');
  assert.equal(E.config({}).enabled, false);
  const bad = E.config({ ...ENV, ECPAY_SENDER_NAME: '王', ECPAY_LOGISTICS_API_BASE: 'ftp://x' });
  assert.equal(bad.enabled, false);
  assert.match(bad.reason, /ECPAY_SENDER_NAME/); assert.match(bad.reason, /ECPAY_LOGISTICS_API_BASE/);
  assert.doesNotMatch(bad.reason, /XBERn1YOvpM9nfZc/);
  assert.equal(E.config({ ...ENV, ECPAY_LOGISTICS_ENV: 'production', ECPAY_LOGISTICS_API_BASE: 'http://api.example.test' }).enabled, false, 'production needs https');
});

test('CheckMacValue: sorted case-insensitively, .NET-style encoded, MD5 upper case; verify rejects tampering', () => {
  const p = { MerchantID: '2000933', b: 'x y', A: '(測試)!*~\'' };
  const mac = E.macValue(p, cfg.hashKey, cfg.hashIv);
  assert.match(mac, /^[0-9A-F]{32}$/);
  assert.equal(E.macValue({ A: p.A, MerchantID: p.MerchantID, b: p.b }, cfg.hashKey, cfg.hashIv), mac, 'order of keys does not matter');
  const signed = E.signed(cfg, p);
  assert.equal(E.verify(cfg, signed), true);
  assert.equal(E.verify(cfg, { ...signed, b: 'x z' }), false);
  assert.equal(E.verify(cfg, { ...signed, CheckMacValue: 'nothex' }), false);
});

test('ECPay name, mobile and store rules', () => {
  for (const ok of ['王小明', '歐陽娜娜', 'Amy Lin', 'ABCD']) assert.equal(E.validName(ok), true, ok);
  for (const bad of ['王', '王小明明明明', 'Ab', 'Amy1', '王-明', ' 王小明', 'ABCDEFGHIJK']) assert.equal(E.validName(bad), false, bad);
  assert.throws(() => E.checkRecipient('UNIMARTC2C', { name: '王小明', phone: '02-2345-6789', storeId: '131386' }), /09 開頭/);
  assert.throws(() => E.checkRecipient('UNIMARTC2C', { name: '王小明', phone: '0912-345-678', storeId: '' }), { code: 'LOGISTICS_STORE_REQUIRED' });
  assert.doesNotThrow(() => E.checkRecipient('UNIMARTC2C', { name: '王小明', phone: '0912-345-678', storeId: '131386' }));
  assert.throws(() => E.checkRecipient('TCAT', { name: '王小明', phone: '0912345678', city: '臺北市', district: '', address: '路' }), /7～60/);
  assert.doesNotThrow(() => E.checkRecipient('POST', { name: '王小明', phone: '0912345678', city: '臺北市', district: '信義區', address: '市府路一號' }));
});

test('times: ECPay writes Taiwan time; the database keeps UTC', () => {
  assert.equal(E.utcFromTaipei('2026/12/09 08:03:04'), '2026-12-09 00:03:04.000');
  assert.equal(E.utcFromTaipei('2026/12/09 03:00:00'), '2026-12-08 19:00:00.000');
  assert.equal(E.utcFromTaipei('bad'), null);
  assert.equal(E.taipeiStamp(new Date('2026-12-08T19:00:00Z')), '2026/12/09 03:00:00');
  assert.ok(E.tradeNo(123456, Date.now()).length <= 20);
});

test('status codes: what each kind does to the order', () => {
  assert.equal(E.kindOf(2068), 'shipped'); assert.equal(E.kindOf(3032), 'shipped');
  assert.equal(E.kindOf(2073), 'arriving'); assert.equal(E.kindOf(3018), 'arriving');
  assert.equal(E.kindOf(2067), 'delivered'); assert.equal(E.kindOf(3022), 'delivered'); assert.equal(E.kindOf(3003), 'delivered'); assert.equal(E.kindOf(3308), 'delivered');
  assert.equal(E.kindOf(2074), 'returned'); assert.equal(E.kindOf(3310), 'returned');
  assert.equal(E.kindOf(2037), 'problem'); assert.equal(E.kindOf(4444), 'problem');
  assert.equal(E.kindOf(300), null);
  assert.ok(E.NEEDS_NEW_STORE.has(7011));
  const all = Object.values(E.CODES).flat();
  assert.equal(new Set(all).size, all.length, 'a code belongs to one kind only');
});

// ---------- a fake ECPay ----------
function ecpay(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const fields = Object.fromEntries(new URLSearchParams(init.body));
    calls.push({ path: new URL(url).pathname, fields });
    assert.equal(E.verify(cfg, fields), true, 'every request is signed');
    const { status = 200, text } = handler(new URL(url).pathname, fields, calls.length);
    return { ok: status < 400, status, text: async () => text };
  };
  return { fetchImpl, calls };
}
const answer = (fields) => '1|' + new URLSearchParams(E.signed(cfg, fields)).toString();

test('createParcel: C2C and home requests carry ECPay fields; a refusal is reported in words', async () => {
  const fake = ecpay((path, f) => ({ text: answer({ MerchantID: f.MerchantID, MerchantTradeNo: f.MerchantTradeNo, RtnCode: '300', RtnMsg: '訂單處理中', AllPayLogisticsID: '3882489', CVSPaymentNo: 'D8869798', CVSValidationNo: '3005' }) }));
  const r = await E.createParcel(cfg, { orderId: 7, subtype: 'UNIMARTC2C', storeId: '131386', goodsAmount: 1280, receiverName: '王小明', receiverCellphone: '0987654321' }, { fetchImpl: fake.fetchImpl });
  assert.equal(r.AllPayLogisticsID, '3882489');
  const sent = fake.calls[0].fields;
  assert.equal(fake.calls[0].path, '/Express/Create');
  assert.deepEqual([sent.LogisticsType, sent.LogisticsSubType, sent.IsCollection, sent.ReceiverStoreID, sent.GoodsAmount, sent.ServerReplyURL],
    ['CVS', 'UNIMARTC2C', 'N', '131386', '1280', 'https://api.example.test/api/logistics/ecpay/notify']);
  const home = ecpay((path, f) => ({ text: answer({ MerchantTradeNo: f.MerchantTradeNo, RtnCode: '300', AllPayLogisticsID: '9', BookingNote: '100832457660' }) }));
  await E.createParcel(cfg, { orderId: 7, subtype: 'POST', zip: '110', address: '臺北市信義區市府路一號', weightKg: 1.25, goodsAmount: 900, receiverName: '王小明', receiverCellphone: '0987654321' }, { fetchImpl: home.fetchImpl });
  assert.deepEqual([home.calls[0].fields.LogisticsType, home.calls[0].fields.GoodsWeight, home.calls[0].fields.SenderZipCode], ['HOME', '1.25', '100']);
  await assert.rejects(E.createParcel(cfg, { orderId: 7, subtype: 'POST', zip: '110', address: '臺北市信義區市府路一號', goodsAmount: 900, receiverName: '王小明', receiverCellphone: '0987654321' }), { code: 'LOGISTICS_WEIGHT_INVALID' });
  await assert.rejects(E.createParcel(cfg, { orderId: 7, subtype: 'FAMIC2C', storeId: '1', goodsAmount: 20001, receiverName: '王小明', receiverCellphone: '0987654321' }), /20,000/);
  const refused = ecpay(() => ({ status: 500, text: '0|門市不存在，請重新選擇取貨門市' }));
  await assert.rejects(E.createParcel(cfg, { orderId: 7, subtype: 'UNIMARTC2C', storeId: '999999', goodsAmount: 100, receiverName: '王小明', receiverCellphone: '0987654321' }, { fetchImpl: refused.fetchImpl }),
    { code: 'LOGISTICS_CREATE_REJECTED', message: '綠界物流拒絕建立：門市不存在，請重新選擇取貨門市' });
  const forged = ecpay(() => ({ text: '1|AllPayLogisticsID=1&CheckMacValue=00000000000000000000000000000000' }));
  await assert.rejects(E.createParcel(cfg, { orderId: 7, subtype: 'FAMIC2C', storeId: '006598', goodsAmount: 100, receiverName: '王小明', receiverCellphone: '0987654321' }, { fetchImpl: forged.fetchImpl }), { code: 'LOGISTICS_PROVIDER_ERROR' });
});

test('queryParcel: "0|找不到訂單" means no such parcel; other refusals are errors', async () => {
  const missing = ecpay(() => ({ status: 500, text: '0|找不到訂單' }));
  assert.deepEqual(await E.queryParcel(cfg, { merchantTradeNo: 'CY1TX' }, { fetchImpl: missing.fetchImpl }), { code: null, fields: {} });
  assert.equal(missing.calls[0].fields.MerchantTradeNo, 'CY1TX');
  const down = ecpay(() => ({ status: 503, text: 'Service Unavailable' }));
  await assert.rejects(E.queryParcel(cfg, { logisticsId: '1' }, { fetchImpl: down.fetchImpl }), { code: 'LOGISTICS_PROVIDER_ERROR' });
  const ok = ecpay(() => ({ text: new URLSearchParams(E.signed(cfg, { AllPayLogisticsID: '1', LogisticsStatus: '2073' })).toString() }));
  assert.equal((await E.queryParcel(cfg, { logisticsId: '1' }, { fetchImpl: ok.fetchImpl })).code, 2073);
});

// ---------- orders: an in-memory database for the statements ecpay-orders and dispatch use ----------
function database({ order = {}, logistics = {}, shipment = null, points = null, linked = null } = {}) {
  const db = {
    order: { id: 41, user_id: 5, order_status: '已成立', payment_status: '已付款', payment_method: 'bank_transfer', total_amount: '1280.00', shipped_at: null, ...order },
    logistics: { order_id: 41, subtype: 'UNIMARTC2C', receiver_name: '王小明', receiver_phone: '0987654321', store_id: '131386', store_name: '測試門市', store_address: '臺北市測試路一號',
      zip: null, address: null, merchant_trade_no: null, logistics_id: null, cvs_payment_no: null, cvs_validation_no: null, booking_note: null,
      status_code: null, status_message: null, status_at: null, booked_at: null, last_error: null, version: 1, ...logistics },
    shipment, events: [], log: [], notices: [], clock: '2026-12-09 01:00:00.000',
    // A points-mall redemption: its points / shipping-fee state and its stock holds.
    points: points && { payment_state: 'no_payment_required', debit_txn_id: 9, holds: 2, consumed: 2, goodsValue: '1960.00', ...points },
    // Mixed checkout: redemption #42 linked to order #41 (same parcel).
    linked: linked && { order: { id: 42, user_id: 5, order_status: '已成立', payment_status: '已付款', payment_method: 'points', total_amount: '0.00', shipped_at: null, ...linked.order },
      shipment: linked.shipment ?? null, points: { payment_state: 'no_payment_required', debit_txn_id: 10, holds: 1, consumed: 1, ...linked.points } },
  };
  const isLinked = (id) => db.linked && Number(id) === 42;
  const pointsOf = (id) => (isLinked(id) ? db.linked.points : db.points);
  const shipmentById = (id) => [db.shipment, db.linked?.shipment].find((x) => x && x.id === id);
  const conn = {
    async query(sql, a = []) {
      db.log.push(sql.split(/\s+/).slice(0, 3).join(' '));
      if (sql.startsWith('SELECT * FROM orders')) return [[{ ...(isLinked(a[0]) ? db.linked.order : db.order) }]];
      if (sql.startsWith('SELECT redemption_order_id AS id FROM points_mall_order_links')) return [[db.linked && a[0] === 41 ? { id: 42 } : undefined].filter(Boolean)];
      if (/FROM order_logistics WHERE order_id=\?/.test(sql)) return [[db.logistics ? { ...db.logistics } : undefined].filter(Boolean)];
      if (/FROM order_logistics WHERE logistics_id=\?/.test(sql)) return [[db.logistics?.logistics_id === a[0] ? { ...db.logistics } : undefined].filter(Boolean)];
      if (sql.startsWith('SELECT * FROM shipments')) { const x = isLinked(a[0]) ? db.linked.shipment : db.shipment; return [[x ? { ...x } : undefined].filter(Boolean)]; }
      if (sql.startsWith('INSERT INTO shipments') && isLinked(a[0])) {
        db.linked.shipment = { id: 2, order_id: 42, carrier_name: a[1], carrier_code: a[2], tracking_number: a[3], tracking_url: a[4], logistics_status: '運送中', source: 'ecpay', shipped_at: a[5], delivered_at: null };
        return [{ insertId: 2 }];
      }
      if (sql.includes('UTC_TIMESTAMP(3)') && sql.startsWith('SELECT DATE_FORMAT')) return [[{ shipment_event_at: db.clock, at: db.clock }]];
      if (sql.startsWith('UPDATE order_logistics SET receiver_name')) {
        Object.assign(db.logistics, { receiver_name: a[0], receiver_phone: a[1], store_id: a[2], store_name: a[3], store_address: a[4], zip: a[5], address: a[6], merchant_trade_no: a[7], last_error: null, version: db.logistics.version + 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE order_logistics SET last_error=?,version=version+1 WHERE order_id=?')) { db.logistics.last_error = a[0]; db.logistics.version++; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE order_logistics SET requested_store_id=?')) {
        Object.assign(db.logistics, { requested_store_id: a[0], requested_store_name: a[1], requested_store_address: a[2], requested_store_at: db.clock, version: db.logistics.version + 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE order_logistics SET store_id=requested_store_id')) {
        const l = db.logistics;
        Object.assign(l, { store_id: l.requested_store_id, store_name: l.requested_store_name, store_address: l.requested_store_address,
          requested_store_id: null, requested_store_name: null, requested_store_address: null, requested_store_at: null,
          store_changed_at: [db.clock, String(l.status_at ?? '')].sort().at(-1), last_error: null, version: l.version + 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE orders SET receiver_address=?')) { db.order.receiver_address = a[0]; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('INSERT INTO member_notifications')) { db.notices.push({ userId: a[0], kind: a[2], reference: a[4] }); return [{ affectedRows: 1 }]; }
      if (sql.startsWith('SELECT order_id,status_code FROM order_logistics')) return [db.logistics.logistics_id && db.logistics.last_error !== a[1] ? [{ order_id: 41, status_code: db.logistics.status_code }] : []];
      if (sql.startsWith('UPDATE order_logistics SET last_error=NULL')) { if (db.logistics.last_error !== a[1]) return [{ affectedRows: 0 }]; db.logistics.last_error = null; db.logistics.version++; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE order_logistics SET last_error')) {
        if (db.logistics.merchant_trade_no !== a[a.length - 1]) return [{ affectedRows: 0 }];
        db.logistics.last_error = a[0]; if (sql.includes('merchant_trade_no=NULL')) db.logistics.merchant_trade_no = null; db.logistics.version++;
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE order_logistics SET logistics_id')) {
        Object.assign(db.logistics, { logistics_id: a[0], cvs_payment_no: a[1], cvs_validation_no: a[2], booking_note: a[3], status_code: a[4], status_message: a[5], status_at: db.clock, booked_at: db.clock, last_error: null, version: db.logistics.version + 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE order_logistics SET status_code')) {
        Object.assign(db.logistics, { status_code: a[0], status_message: a[1], status_at: a[2], version: db.logistics.version + 1 });
        if (sql.includes('last_error=IF(last_error=?,NULL,last_error)') && db.logistics.last_error === a[3]) db.logistics.last_error = null;
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT IGNORE INTO order_logistics_events')) {
        if (db.events.some((e) => e.logistics_id === a[1] && e.rtn_code === a[2] && e.status_at === a[4])) return [{ affectedRows: 0 }];
        db.events.push({ order_id: a[0], logistics_id: a[1], rtn_code: a[2], rtn_msg: a[3], status_at: a[4], source: a[5] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO shipments')) { db.shipment = { id: 1, order_id: a[0], carrier_name: a[1], carrier_code: a[2], tracking_number: a[3], tracking_url: a[4], logistics_status: '待交寄', source: 'ecpay', shipped_at: null, delivered_at: null }; return [{ insertId: 1 }]; }
      if (sql.startsWith('UPDATE shipments SET carrier_name')) { Object.assign(db.shipment, { carrier_name: a[0], carrier_code: a[1], tracking_number: a[2], tracking_url: a[3], source: 'ecpay' }); return [{ affectedRows: 1 }]; }
      if (sql.startsWith("UPDATE shipments SET logistics_status='運送中'")) { Object.assign(shipmentById(a.at(-1)), { logistics_status: '運送中', shipped_at: a[0], source: sql.includes("source='ecpay'") ? 'ecpay' : a[2] }); return [{ affectedRows: 1 }]; }
      if (sql.startsWith("UPDATE shipments SET carrier_name=?,carrier_code=?,tracking_number=?,tracking_url=?,logistics_status='運送中'")) {
        Object.assign(shipmentById(a.at(-1)), { carrier_name: a[0], carrier_code: a[1], tracking_number: a[2], tracking_url: a[3], logistics_status: '運送中', shipped_at: a[4], source: 'ecpay' });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT payment_state,debit_txn_id FROM points_redemption_orders')) { const p = pointsOf(a[0]); return [[p ? { payment_state: p.payment_state, debit_txn_id: p.debit_txn_id } : undefined].filter(Boolean)]; }
      if (sql.startsWith('SELECT COUNT(*) AS n')) { const p = pointsOf(a[0]); return [[{ n: p?.holds ?? 0, done: p?.consumed ?? null }]]; }
      if (sql.startsWith('SELECT COALESCE(SUM(quantity*regular_price_snapshot)')) return [[{ value: db.points.goodsValue }]];
      if (sql.startsWith('UPDATE shipments SET logistics_status=?')) {
        const x = shipmentById(a.at(-1));
        Object.assign(x, { logistics_status: a[0], source: 'ecpay', ...(a[0] === '已送達' && !x.delivered_at ? { delivered_at: a[3] } : {}) });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE orders SET order_status='已出貨'")) { const x = isLinked(a.at(-1)) ? db.linked.order : db.order; x.order_status = '已出貨'; x.shipped_at ??= a[0]; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('SELECT id FROM notification_outbox')) return [[{ id: 1 }]];
      if (sql.startsWith('INSERT INTO order_logistics')) { db.inserted = a; return [{ affectedRows: 1 }]; }
      throw Error('unexpected sql: ' + sql);
    },
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
  };
  db.pool = { ...conn, async getConnection() { return conn; } };
  return db;
}
const bookingAnswer = (path, f) => (path === '/Express/Create'
  ? { text: answer({ MerchantTradeNo: f.MerchantTradeNo, RtnCode: '300', RtnMsg: '訂單處理中(綠界已收到訂單資料)', AllPayLogisticsID: '3882489', CVSPaymentNo: 'D8869798', CVSValidationNo: '3005' }) }
  : { status: 500, text: '0|找不到訂單' });

test('checkout keeps the receiver and the store (or zip + address) for booking', async () => {
  const db = database();
  await L.recordAtCheckout(db.pool, 41, 'FAMIC2C', { name: '王小明', phone: '0912-345-678', storeId: '006598', storeName: '全家測試店', storeAddress: '臺北市' });
  assert.deepEqual(db.inserted, [41, 'FAMIC2C', '王小明', '0912345678', '006598', '全家測試店', '臺北市', null, null]);
  await L.recordAtCheckout(db.pool, 42, 'TCAT', { name: '王小明', phone: '0912345678', postalCode: '110', city: '臺北市', district: '信義區', address: '市府路一號' });
  assert.deepEqual(db.inserted.slice(4), [null, null, null, '110', '臺北市信義區市府路一號']);
});

test('book: paid order → parcel booked, shipment filled (待交寄), numbers shown; a second booking is refused', async () => {
  const db = database();
  const fake = ecpay(bookingAnswer);
  const v = await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl });
  assert.equal(v.booked, true); assert.equal(v.trackingNumber, 'D88697983005'); assert.equal(v.logisticsId, '3882489');
  assert.deepEqual(fake.calls.map((c) => c.path), ['/Express/Create']);
  assert.equal(fake.calls[0].fields.GoodsAmount, '1280');
  assert.deepEqual([db.shipment.carrier_name, db.shipment.tracking_number, db.shipment.logistics_status, db.shipment.source], ['7-ELEVEN 交貨便', 'D88697983005', '待交寄', 'ecpay']);
  assert.equal(db.order.order_status, '已成立', 'booking alone does not dispatch');
  await assert.rejects(L.book(db.pool, 41, { expectedVersion: String(db.logistics.version) }, { env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_ALREADY_BOOKED' });
});

test('book: unpaid, cancelled, stale version and closed logistics are refused before ECPay is called', async () => {
  const fake = ecpay(bookingAnswer);
  await assert.rejects(L.book(database({ order: { payment_status: '未付款' } }).pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl }), /先確認收款/);
  await assert.rejects(L.book(database({ order: { order_status: '已取消' } }).pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl }), /已取消/);
  await assert.rejects(L.book(database().pool, 41, { expectedVersion: '9' }, { env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_VERSION_CONFLICT' });
  await assert.rejects(L.book(database().pool, 41, { expectedVersion: '1', price: 1 }, { env: ENV, fetchImpl: fake.fetchImpl }), /不支援的欄位/);
  await assert.rejects(L.book(database().pool, 41, { expectedVersion: '1' }, { env: {}, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_DISABLED', status: 503 });
  assert.equal(fake.calls.length, 0);
});

test('book: a refusal frees the trade number; a lost answer keeps it and the next attempt asks ECPay first', async () => {
  const db = database();
  const refused = ecpay(() => ({ status: 500, text: '0|門市不存在，請重新選擇取貨門市' }));
  await assert.rejects(L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: refused.fetchImpl }), { code: 'LOGISTICS_CREATE_REJECTED' });
  assert.equal(db.logistics.merchant_trade_no, null); assert.match(db.logistics.last_error, /門市不存在/);
  // The shop picks another store and tries again; this time the answer is lost on the way back.
  const lost = async () => { throw Object.assign(new TypeError('fetch failed')); };
  await assert.rejects(L.book(db.pool, 41, { expectedVersion: String(db.logistics.version), storeId: '131386' }, { env: ENV, fetchImpl: lost }), { code: 'LOGISTICS_UNKNOWN', status: 502 });
  const kept = db.logistics.merchant_trade_no;
  assert.match(kept, /^CY41T/);
  // ECPay did book it: the next attempt finds it by trade number and does not book again.
  const found = ecpay((path, f) => ({ text: new URLSearchParams(E.signed(cfg, { MerchantTradeNo: f.MerchantTradeNo, AllPayLogisticsID: '777', LogisticsStatus: '300', CVSPaymentNo: 'D1', CVSValidationNo: '2' })).toString() }));
  const v = await L.book(db.pool, 41, { expectedVersion: String(db.logistics.version) }, { env: ENV, fetchImpl: found.fetchImpl });
  assert.deepEqual(found.calls.map((c) => [c.path, c.fields.MerchantTradeNo]), [['/Helper/QueryLogisticsTradeInfo/V5', kept]]);
  assert.equal(v.logisticsId, '777');
});

function notice(fields) { return E.signed(cfg, { MerchantID: '2000933', AllPayLogisticsID: '3882489', LogisticsSubType: 'UNIMARTC2C', ...fields }); }
async function booked() {
  const db = database();
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  return db;
}

test('notices: drop-off dispatches the order; arrival and pickup follow; repeats and older notices change nothing', async () => {
  const db = await booked();
  assert.equal(await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV }), '1|OK');
  assert.equal(db.order.order_status, '已出貨');
  assert.deepEqual([db.shipment.logistics_status, db.shipment.source], ['運送中', 'ecpay']);
  assert.equal(await L.notify(db.pool, notice({ RtnCode: '2073', RtnMsg: '包裹配達取件門市', UpdateStatusDate: '2026/12/10 15:00:00' }), { env: ENV }), '1|OK');
  assert.equal(db.shipment.logistics_status, '配送中');
  assert.equal(db.logistics.status_message, '包裹配達取件門市');
  // A late copy of the drop-off notice: kept as history, status stays.
  await L.notify(db.pool, notice({ RtnCode: '2030', RtnMsg: '物流中心驗收成功', UpdateStatusDate: '2026/12/09 20:00:00' }), { env: ENV });
  assert.equal(db.shipment.logistics_status, '配送中');
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/11 09:30:00' }), { env: ENV });
  assert.deepEqual([db.shipment.logistics_status, db.shipment.delivered_at], ['已送達', '2026-12-11 01:30:00.000']);
  const before = db.events.length;
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/11 09:30:00' }), { env: ENV });
  assert.equal(db.events.length, before, 'ECPay resends: stored once');
  assert.deepEqual(L.view(db.logistics), { service: 'UNIMARTC2C', carrier: '7-ELEVEN 交貨便', storePickup: true,
    store: { id: '131386', name: '測試門市', address: '臺北市測試路一號' }, booked: true, trackingNumber: 'D88697983005',
    status: '買家已到店取貨', statusKind: 'delivered', statusAt: '2026-12-11T01:30:00.000Z', needsNewStore: false, requestedStore: null });
});

test('notices: forged, foreign or malformed notices are refused; unknown parcels are acknowledged without changes', async () => {
  const db = await booked();
  const good = notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' });
  assert.equal(await L.notify(db.pool, { ...good, RtnCode: '2067' }, { env: ENV }), '0|CheckMacValue Error');
  assert.equal(await L.notify(db.pool, E.signed(cfg, { ...good, CheckMacValue: undefined, MerchantID: '1' }), { env: ENV }), '0|MerchantID Error');
  assert.equal(await L.notify(db.pool, notice({ RtnCode: '2068', UpdateStatusDate: 'yesterday' }), { env: ENV }), '0|Invalid');
  assert.equal(await L.notify(db.pool, notice({ AllPayLogisticsID: '1', RtnCode: '2068', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV }), '1|OK');
  assert.equal(await L.notify(db.pool, good, { env: {} }), '0|disabled');
  assert.equal(db.order.order_status, '已成立');
  assert.equal(db.events.length, 0);
});

// In-app notices are written only with IN_APP_NOTIFICATIONS_ENABLED=true.
async function withNotices(work) {
  const before = process.env.IN_APP_NOTIFICATIONS_ENABLED;
  process.env.IN_APP_NOTIFICATIONS_ENABLED = 'true';
  try { return await work(); } finally { if (before === undefined) delete process.env.IN_APP_NOTIFICATIONS_ENABLED; else process.env.IN_APP_NOTIFICATIONS_ENABLED = before; }
}
const closed = () => notice({ RtnCode: '2037', RtnMsg: '取件門市關轉，請重選門市', UpdateStatusDate: '2026/12/09 10:00:00' });
const newStore = { service: 'UNIMARTC2C', storeId: '222222', storeName: '新門市', storeAddress: '新北市測試路二號' };

test('store closed: the member is told to pick another store; no second parcel is booked', async () => {
  const db = await booked();
  await withNotices(() => L.notify(db.pool, closed(), { env: ENV }));
  assert.deepEqual(db.notices, [{ userId: 5, kind: 'pickup_store_closed', reference: '41' }]);
  assert.equal(db.order.order_status, '已成立');
  const v = L.view(db.logistics, { admin: true });
  assert.deepEqual([v.statusKind, v.needsNewStore, v.canBook, v.storeUpdateByApi], ['problem', true, false, true]);
  assert.equal(L.view(db.logistics).needsNewStore, true, 'the member sees it too');
  await assert.rejects(L.book(db.pool, 41, { expectedVersion: v.version }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl }), { code: 'LOGISTICS_STORE_CLOSED' });
});

test('store closed: the member picks a new 7-ELEVEN store and ECPay moves the parcel', async () => {
  const db = await booked();
  await L.notify(db.pool, closed(), { env: ENV });
  const fake = ecpay(() => ({ text: '1|OK' }));
  await assert.rejects(L.changeStore(db.pool, 41, newStore, { userId: 6, env: ENV, fetchImpl: fake.fetchImpl }), { status: 404 });
  await assert.rejects(L.changeStore(db.pool, 41, { ...newStore, service: 'FAMIC2C' }, { userId: 5, env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_STORE_MISMATCH' });
  await assert.rejects(L.changeStore(db.pool, 41, { ...newStore, storeId: '台北' }, { userId: 5, env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_STORE_REQUIRED' });
  const r = await L.changeStore(db.pool, 41, newStore, { userId: 5, env: ENV, fetchImpl: fake.fetchImpl });
  assert.deepEqual(fake.calls.map((c) => [c.path, c.fields.AllPayLogisticsID, c.fields.CVSPaymentNo, c.fields.CVSValidationNo, c.fields.StoreType, c.fields.ReceiverStoreID]),
    [['/Express/UpdateStoreInfo', '3882489', 'D8869798', '3005', '01', '222222']]);
  assert.deepEqual([r.changed, r.logistics.needsNewStore, r.logistics.store.name, db.order.receiver_address], [true, false, '新門市', '新北市測試路二號']);
  await assert.rejects(L.changeStore(db.pool, 41, newStore, { userId: 5, env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_STORE_NOT_CLOSED' });
});

test('store closed: if ECPay refuses, the choice waits for the shop, which asks ECPay again', async () => {
  const db = await booked();
  await L.notify(db.pool, closed(), { env: ENV });
  const r = await L.changeStore(db.pool, 41, newStore, { userId: 5, env: ENV, fetchImpl: ecpay(() => ({ status: 500, text: '0|門市暫停服務' })).fetchImpl });
  assert.deepEqual([r.changed, r.pending, r.logistics.requestedStore?.name], [false, 'shop', '新門市']);
  assert.match(db.logistics.last_error, /門市暫停服務/);
  await assert.rejects(L.changeStore(db.pool, 41, { expectedVersion: '1' }, { admin: true, env: ENV, fetchImpl: ecpay(() => ({ text: '1|OK' })).fetchImpl }), { code: 'LOGISTICS_VERSION_CONFLICT' });
  const a = await L.changeStore(db.pool, 41, { expectedVersion: String(db.logistics.version) }, { admin: true, env: ENV, fetchImpl: ecpay(() => ({ text: '1|OK' })).fetchImpl });
  assert.deepEqual([a.changed, a.logistics.store.id, a.logistics.lastError], [true, '222222', null]);
});

test('store closed: 萊爾富 is changed in ECPay\'s back office; the shop then records it', async () => {
  const db = database({ logistics: { subtype: 'HILIFEC2C', logistics_id: '55', cvs_payment_no: 'H1', booked_at: db0(), status_code: 2037, status_at: '2026-12-09 02:00:00.000' } });
  const fake = ecpay(() => ({ text: '1|OK' }));
  const r = await L.changeStore(db.pool, 41, { ...newStore, service: 'HILIFEC2C' }, { userId: 5, env: ENV, fetchImpl: fake.fetchImpl });
  assert.deepEqual([r.changed, r.pending, fake.calls.length], [false, 'back_office', 0]);
  assert.equal(L.view(db.logistics, { admin: true }).storeUpdateByApi, false);
  const a = await L.changeStore(db.pool, 41, { expectedVersion: String(db.logistics.version), manual: true }, { admin: true, env: ENV, fetchImpl: fake.fetchImpl });
  assert.deepEqual([a.changed, a.logistics.store.name, fake.calls.length], [true, '新門市', 0]);
});
function db0() { return '2026-12-09 01:00:00.000'; }

test('refresh asks ECPay and applies a newer status', async () => {
  const db = await booked();
  db.clock = '2026-12-10 07:00:00.000';
  const fake = ecpay(() => ({ text: new URLSearchParams(E.signed(cfg, { AllPayLogisticsID: '3882489', LogisticsStatus: '2068' })).toString() }));
  const v = await L.refresh(db.pool, 41, { env: ENV, fetchImpl: fake.fetchImpl });
  assert.equal(fake.calls[0].fields.AllPayLogisticsID, '3882489');
  assert.equal(v.status, '賣家已到門市寄件');
  assert.equal(db.order.order_status, '已出貨');
  assert.equal(db.events[0].source, 'query');
});

test('refresh: ECPay has no such parcel → refused, the last status kept and no event recorded', async () => {
  const db = await booked();
  db.clock = '2026-12-10 07:00:00.000';
  const before = { ...db.logistics }, events = db.events.length;
  const fake = ecpay(() => ({ text: '0|找不到該筆物流訂單' }));
  await assert.rejects(L.refresh(db.pool, 41, { env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_NOT_FOUND', status: 404 });
  assert.deepEqual([db.logistics.status_code, db.logistics.status_message, db.events.length], [before.status_code, before.status_message, events]);
  // Marked, shown to the admin, and no longer asked about automatically.
  assert.equal(db.logistics.last_error, L.NOT_FOUND);
  const v = L.view(db.logistics, { admin: true });
  assert.deepEqual([v.notFound, v.lastError], [true, null]);
  const r = await L.refreshStale(db.pool, { env: ENV, fetchImpl: fake.fetchImpl });
  assert.deepEqual([r.checked, r.changed, r.failed], [0, 0, 0]);
  assert.equal(fake.calls.length, 1);
  // Asked again by hand and found: the mark is cleared and automatic checks resume.
  const found = ecpay(() => ({ text: new URLSearchParams(E.signed(cfg, { AllPayLogisticsID: '3882489', LogisticsStatus: '2068' })).toString() }));
  await L.refresh(db.pool, 41, { env: ENV, fetchImpl: found.fetchImpl });
  assert.equal(db.logistics.last_error, null);
  assert.equal(L.view(db.logistics, { admin: true }).notFound, false);
});

test('the label is a signed form for the admin\'s browser', async () => {
  const db = await booked();
  const f = await L.printForm(db.pool, 41, { env: ENV });
  assert.equal(f.action, 'https://logistics-stage.ecpay.com.tw/Express/PrintUniMartC2COrderInfo');
  assert.deepEqual([f.fields.AllPayLogisticsID, f.fields.CVSPaymentNo, f.fields.CVSValidationNo], ['3882489', 'D8869798', '3005']);
  assert.equal(E.verify(cfg, f.fields), true);
  await assert.rejects(L.printForm(database().pool, 41, { env: ENV }), { code: 'LOGISTICS_NOT_BOOKED' });
});

// ---------- browser endpoints ----------
async function serve(t, options = {}) {
  const app = express();
  app.use('/api/logistics/ecpay', createEcpayLogisticsRouter({ pool: {}, env: ENV, ...options }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/api/logistics/ecpay`;
}

test('map: an auto-submitting form to ECPay\'s store map; unknown services are refused', async (t) => {
  const base = await serve(t);
  const ok = await fetch(base + '/map?service=FAMIC2C&mobile=1');
  const html = await ok.text();
  assert.equal(ok.status, 200);
  assert.match(html, /action="https:\/\/logistics-stage\.ecpay\.com\.tw\/Express\/map"/);
  assert.match(html, /name="LogisticsSubType" value="FAMIC2C"/);
  assert.match(html, /name="Device" value="1"/);
  assert.match(html, /name="ServerReplyURL" value="https:\/\/api\.example\.test\/api\/logistics\/ecpay\/map-reply"/);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/map?service=OKMARTC2C')).status, 404);
  assert.equal((await fetch(base + '/map?service=TCAT')).status, 404);
});

test('map-reply: the chosen store goes back to checkout; another merchant or a missing store is an error', async (t) => {
  const base = await serve(t);
  const post = (fields) => fetch(base + '/map-reply', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const r = await post({ MerchantID: '2000933', LogisticsSubType: 'UNIMARTC2C', CVSStoreID: '131386', CVSStoreName: '<b>測試</b>門市', CVSAddress: '臺北市測試路一號', ExtraData: '' });
  assert.equal(r.status, 303);
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://shop.example.test/checkout');
  assert.deepEqual(JSON.parse(Buffer.from(loc.searchParams.get('cvs'), 'base64url').toString()), { service: 'UNIMARTC2C', id: '131386', name: 'b測試/b門市', address: '臺北市測試路一號' });
  assert.equal((await post({ MerchantID: '1', LogisticsSubType: 'UNIMARTC2C', CVSStoreID: '131386', CVSStoreName: 'x' })).headers.get('location'), 'https://shop.example.test/checkout?cvsError=1');
  assert.equal((await post({ MerchantID: '2000933', LogisticsSubType: 'UNIMARTC2C', CVSStoreID: '', CVSStoreName: 'x' })).headers.get('location'), 'https://shop.example.test/checkout?cvsError=1');
});

test('store map for a closed pickup store: the order goes to ECPay as ExtraData and the reply returns to that order', async (t) => {
  const base = await serve(t);
  assert.match(await (await fetch(base + '/map?service=UNIMARTC2C&order=o41')).text(), /name="ExtraData" value="o41"/);
  assert.doesNotMatch(await (await fetch(base + '/map?service=UNIMARTC2C&order=x41')).text(), /ExtraData/);
  const post = (fields) => fetch(base + '/map-reply', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const store = { MerchantID: '2000933', LogisticsSubType: 'UNIMARTC2C', CVSStoreID: '131386', CVSStoreName: '門市' };
  assert.match((await post({ ...store, ExtraData: 'o41' })).headers.get('location'), /^https:\/\/shop\.example\.test\/orders\?orderId=41&cvs=/);
  assert.match((await post({ ...store, ExtraData: 'p27' })).headers.get('location'), /^https:\/\/shop\.example\.test\/member\/points\/mall\/orders\/27\?cvs=/);
  assert.equal((await post({ ...store, CVSStoreID: '', ExtraData: 'p27' })).headers.get('location'), 'https://shop.example.test/member/points/mall/orders/27?cvsError=1');
  assert.match((await post({ ...store, ExtraData: '//evil.test' })).headers.get('location'), /^https:\/\/shop\.example\.test\/checkout\?cvs=/);
});

test('store map from 會員中心 (常用超商門市): ExtraData m, the reply returns to the member address page', async (t) => {
  const base = await serve(t);
  assert.match(await (await fetch(base + '/map?service=FAMIC2C&order=m')).text(), /name="ExtraData" value="m"/);
  assert.doesNotMatch(await (await fetch(base + '/map?service=FAMIC2C&order=mx')).text(), /ExtraData/);
  const post = (fields) => fetch(base + '/map-reply', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const store = { MerchantID: '2000933', LogisticsSubType: 'FAMIC2C', CVSStoreID: '006598', CVSStoreName: '全家門市', ExtraData: 'm' };
  assert.match((await post(store)).headers.get('location'), /^https:\/\/shop\.example\.test\/member\/profile\?section=addresses&cvs=/);
  assert.equal((await post({ ...store, CVSStoreID: '' })).headers.get('location'), 'https://shop.example.test/member/profile?section=addresses&cvsError=1');
});

test('notify: answers ECPay in plain text; a failure asks ECPay to send again', async (t) => {
  const seen = [];
  const base = await serve(t, { notify: async (_pool, fields) => { seen.push(fields); if (fields.RtnCode === 'boom') throw Error('db'); return '1|OK'; } });
  const post = (fields) => fetch(base + '/notify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const ok = await post({ RtnCode: '2067' });
  assert.equal(await ok.text(), '1|OK'); assert.match(ok.headers.get('content-type'), /^text\/plain/);
  assert.equal(await (await post({ RtnCode: 'boom' })).text(), '0|Retry');
  assert.equal(seen[0].RtnCode, '2067');
});

// ---------- 點數商城單獨兌換的訂單 ----------
const POINTS_ENV = Object.freeze({ ...ENV, POINTS_MALL_FULFILLMENT_ENABLED: 'true' });
const redemption = (points = {}, order = {}) => database({ order: { payment_method: 'points', payment_status: '已付款', total_amount: '0.00', ...order }, points });

test('redemption: booked only when points and stock are taken and the fee is settled; ECPay is told the goods value', async () => {
  const fake = ecpay(bookingAnswer);
  await assert.rejects(L.book(redemption().pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl }), /出貨功能尚未開放/);
  await assert.rejects(L.book(redemption({ payment_state: 'awaiting_review', debit_txn_id: null }, { payment_status: '未付款' }).pool, 41, { expectedVersion: '1' },
    { env: POINTS_ENV, fetchImpl: fake.fetchImpl }), /完成扣點/);
  await assert.rejects(L.book(redemption({ consumed: 1 }).pool, 41, { expectedVersion: '1' }, { env: POINTS_ENV, fetchImpl: fake.fetchImpl }), /完成扣點/);
  assert.equal(fake.calls.length, 0);
  const db = redemption();
  const v = await L.book(db.pool, 41, { expectedVersion: '1' }, { env: POINTS_ENV, fetchImpl: fake.fetchImpl });
  assert.equal(v.booked, true);
  assert.equal(fake.calls[0].fields.GoodsAmount, '1960');
  assert.deepEqual([db.shipment.logistics_status, db.shipment.source], ['待交寄', 'ecpay']);
});

test('redemption: drop-off ships it like the points-mall 確認出貨 (no notices); later statuses follow', async () => {
  const db = redemption({ payment_state: 'paid' });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: POINTS_ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  assert.equal(await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV }), '1|OK');
  assert.equal(db.order.order_status, '已出貨');
  assert.deepEqual([db.shipment.logistics_status, db.shipment.source], ['運送中', 'ecpay']);
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/11 09:30:00' }), { env: ENV });
  assert.equal(db.shipment.logistics_status, '已送達');
  assert.deepEqual(db.notices, [], 'notices are off in this run');
});

test('redemption: a drop-off notice for one that is not ready keeps the status only', async () => {
  const db = redemption();
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: POINTS_ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  db.points.consumed = 1; // e.g. a hold changed after booking
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  assert.equal(db.order.order_status, '已成立');
  assert.equal(db.shipment.logistics_status, '待交寄');
  assert.equal(db.logistics.status_code, 2068);
});

// ---------- 合併寄送: the redemption linked to a general order ----------
test('linked redemption: dispatched with its general order (same parcel number), then follows its statuses', async () => {
  const db = database({ linked: {} });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  assert.equal(db.linked.order.order_status, '已成立', 'booking alone ships neither');
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  assert.deepEqual([db.order.order_status, db.linked.order.order_status], ['已出貨', '已出貨']);
  assert.deepEqual([db.linked.shipment.carrier_name, db.linked.shipment.tracking_number, db.linked.shipment.logistics_status, db.linked.shipment.source],
    ['7-ELEVEN 交貨便', 'D88697983005', '運送中', 'ecpay']);
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/11 09:30:00' }), { env: ENV });
  assert.deepEqual([db.linked.shipment.logistics_status, db.linked.shipment.delivered_at], ['已送達', '2026-12-11 01:30:00.000']);
});

test('linked redemption: not yet settled → left for the shop; settled later → shipped by the next notice', async () => {
  const db = database({ linked: { points: { payment_state: 'linked_hold', debit_txn_id: null, consumed: 0 } } });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  assert.deepEqual([db.order.order_status, db.linked.order.order_status, db.linked.shipment], ['已出貨', '已成立', null]);
  Object.assign(db.linked.points, { payment_state: 'no_payment_required', debit_txn_id: 10, consumed: 1 });
  await L.notify(db.pool, notice({ RtnCode: '2073', RtnMsg: '包裹配達取件門市', UpdateStatusDate: '2026/12/10 15:00:00' }), { env: ENV });
  assert.deepEqual([db.linked.order.order_status, db.linked.shipment.logistics_status], ['已出貨', '配送中']);
});

test('linked redemption: one the shop shipped by hand with another parcel number is left alone', async () => {
  const db = database({ linked: { order: { order_status: '已出貨', shipped_at: '2026-12-08 01:00:00.000' },
    shipment: { id: 2, order_id: 42, carrier_name: '郵局', tracking_number: 'P123', logistics_status: '運送中', shipped_at: '2026-12-08 01:00:00.000', source: 'manual' } } });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/11 09:30:00' }), { env: ENV });
  assert.deepEqual([db.linked.shipment.tracking_number, db.linked.shipment.logistics_status, db.linked.shipment.source], ['P123', '運送中', 'manual']);
});

test('redemption: the member is told when it ships and as it moves (redemption notices open the redemption page)', async () => {
  const db = redemption();
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: POINTS_ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  await withNotices(async () => {
    await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
    await L.notify(db.pool, notice({ RtnCode: '2073', RtnMsg: '包裹配達取件門市', UpdateStatusDate: '2026/12/10 15:00:00' }), { env: ENV });
  });
  assert.deepEqual(db.notices.map((n) => n.kind), ['redemption_dispatched', 'redemption_updated']);
});

// ---------- batch work and the scheduled refresh ----------
test('batch: several 7-ELEVEN labels on one page; mixed carriers or unbooked orders are refused', async () => {
  const rows = [41, 42, 43].map((id, i) => ({ order_id: id, subtype: 'UNIMARTC2C', logistics_id: String(100 + i), cvs_payment_no: 'D' + i, cvs_validation_no: '00' + i }));
  const form = E.printBatch(cfg, rows);
  assert.deepEqual([form.fields.AllPayLogisticsID, form.fields.CVSPaymentNo, form.fields.CVSValidationNo], ['100,101,102', 'D0,D1,D2', '000,001,002']);
  assert.equal(E.verify(cfg, form.fields), true);
  assert.throws(() => E.printBatch(cfg, [rows[0], { ...rows[1], subtype: 'FAMIC2C' }]), { code: 'LOGISTICS_PRINT_MIXED' });
  assert.throws(() => E.printBatch(cfg, [{ subtype: 'TCAT', logistics_id: '1' }, { subtype: 'POST', logistics_id: '2' }]), { code: 'LOGISTICS_PRINT_MIXED' });
  const db = database();
  await assert.rejects(L.printMany(db.pool, { orderIds: [41] }, { env: ENV }), { code: 'LOGISTICS_NOT_BOOKED' });
  await assert.rejects(L.printMany(db.pool, { orderIds: [] }, { env: ENV }), /1～20/);
});

test('batch booking: each order is booked on its own; one refusal does not stop the others', async () => {
  const db = database();
  const r = await L.bookMany(db.pool, { orderIds: [41] }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  assert.deepEqual(r, { results: [{ orderId: '41', ok: true, trackingNumber: 'D88697983005' }], booked: 1 });
  const again = await L.bookMany(db.pool, { orderIds: [41] }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  assert.deepEqual([again.booked, again.results[0].ok, again.results[0].message], [0, false, '這筆訂單已建立物流單']);
  await assert.rejects(L.bookMany(db.pool, { orderIds: [41], price: 1 }, { env: ENV }), /不支援的欄位/);
});

test('scheduled refresh: asks ECPay about parcels with no news; skipped when 綠界物流 is off', async () => {
  const db = await booked();
  assert.deepEqual(await L.refreshStale(db.pool, { env: {} }), { status: 'disabled' });
  const fake = ecpay(() => ({ text: new URLSearchParams(E.signed(cfg, { AllPayLogisticsID: '3882489', LogisticsStatus: '2068' })).toString() }));
  const r = await L.refreshStale(db.pool, { env: ENV, fetchImpl: fake.fetchImpl });
  assert.deepEqual(r, { status: 'processed', checked: 1, changed: 1, failed: 0 });
  assert.equal(db.order.order_status, '已出貨', 'a missed drop-off notice still dispatches the order');
  const down = await L.refreshStale(db.pool, { env: ENV, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.deepEqual([down.checked, down.failed], [0, 1]);
});

// ---------- 超商取貨付款 (cash_on_delivery): the store collects the order total ----------
test('createParcel: 取貨付款 sends IsCollection=Y with CollectionAmount = GoodsAmount; home delivery cannot collect', async () => {
  const fake = ecpay((path, f) => ({ text: answer({ MerchantTradeNo: f.MerchantTradeNo, RtnCode: '300', AllPayLogisticsID: '1', CVSPaymentNo: 'D1', CVSValidationNo: '2' }) }));
  await E.createParcel(cfg, { orderId: 7, subtype: 'FAMIC2C', storeId: '006598', goodsAmount: 1580, collection: true, receiverName: '王小明', receiverCellphone: '0987654321' }, { fetchImpl: fake.fetchImpl });
  const sent = fake.calls[0].fields;
  assert.deepEqual([sent.IsCollection, sent.CollectionAmount, sent.GoodsAmount], ['Y', '1580', '1580']);
  await E.createParcel(cfg, { orderId: 7, subtype: 'FAMIC2C', storeId: '006598', goodsAmount: 1580, receiverName: '王小明', receiverCellphone: '0987654321' }, { fetchImpl: fake.fetchImpl });
  assert.equal(fake.calls[1].fields.IsCollection, 'N'); assert.equal('CollectionAmount' in fake.calls[1].fields, false);
  await assert.rejects(E.createParcel(cfg, { orderId: 7, subtype: 'TCAT', zip: '110', address: '臺北市信義區市府路一號', goodsAmount: 900, collection: true, receiverName: '王小明', receiverCellphone: '0987654321' }), { code: 'LOGISTICS_COLLECTION_INVALID' });
});

const COD = { payment_method: 'cash_on_delivery', payment_status: '未付款', total_amount: '1580.00' };
test('book: an unpaid 取貨付款 order is booked with the order total collected; home delivery or a paid one is refused', async () => {
  const db = database({ order: COD });
  const fake = ecpay(bookingAnswer);
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl });
  assert.deepEqual([fake.calls[0].fields.IsCollection, fake.calls[0].fields.CollectionAmount, fake.calls[0].fields.GoodsAmount], ['Y', '1580', '1580']);
  await assert.rejects(L.book(database({ order: COD, logistics: { subtype: 'TCAT', store_id: null, store_name: null, store_address: null, zip: '110', address: '臺北市信義區市府路一號' } }).pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl }), { code: 'LOGISTICS_COLLECTION_INVALID' });
  await assert.rejects(L.book(database({ order: { ...COD, payment_status: '已付款' } }).pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: fake.fetchImpl }), /不是未付款/);
  assert.equal(fake.calls.length, 1);
});

// The two outcomes call commerce-orders.markCollected / sku-orders.cancel (each tested on its own); spied here.
function spyCollection(t) {
  const O = require('../services/commerce-orders'), R = require('../services/sku-orders');
  const calls = [];
  t.mock.method(O, 'markCollected', async (c, id, at) => { calls.push(['collected', id, at]); return true; });
  t.mock.method(R, 'cancel', async (c, owner, id, body, opts) => { require('../services/sku-validation').requestKey(opts.key); calls.push(['cancel', owner, id, body.reason, opts.key, opts.systemReturn]); return { cancelled: true }; });
  return calls;
}
test('notices: 取貨付款 picked up → paid at the pickup time; returned unclaimed → cancelled and restocked', async (t) => {
  const calls = spyCollection(t);
  let db = database({ order: COD });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  assert.equal(db.order.order_status, '已出貨', 'an unpaid 取貨付款 order is dispatched');
  assert.deepEqual(calls, []);
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/11 09:30:00' }), { env: ENV });
  assert.deepEqual(calls, [['collected', 41, '2026-12-11 01:30:00.000']]);
  calls.length = 0;
  db = database({ order: COD });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  await L.notify(db.pool, notice({ RtnCode: '2074', RtnMsg: '消費者逾期未取', UpdateStatusDate: '2026/12/18 23:00:00' }), { env: ENV });
  assert.deepEqual(calls, [['cancel', '5', '41', '超商取貨付款未取件，包裹已退回', 'cod-parcel-returned-order-41', true]]);
  // The drop-off notice never arrived (order still 已成立): the return still cancels it.
  calls.length = 0;
  db = database({ order: COD });
  await L.book(db.pool, 41, { expectedVersion: '1' }, { env: ENV, fetchImpl: ecpay(bookingAnswer).fetchImpl });
  await L.notify(db.pool, notice({ RtnCode: '2074', RtnMsg: '消費者逾期未取', UpdateStatusDate: '2026/12/18 23:00:00' }), { env: ENV });
  assert.deepEqual(calls, [['cancel', '5', '41', '超商取貨付款未取件，包裹已退回', 'cod-parcel-returned-order-41', true]]);
  // A paid order (bank transfer) that comes back is left to the shop.
  calls.length = 0;
  db = await booked();
  await L.notify(db.pool, notice({ RtnCode: '2068', RtnMsg: '賣家已到門市寄件', UpdateStatusDate: '2026/12/09 10:00:00' }), { env: ENV });
  await L.notify(db.pool, notice({ RtnCode: '2074', RtnMsg: '消費者逾期未取', UpdateStatusDate: '2026/12/18 23:00:00' }), { env: ENV });
  await L.notify(db.pool, notice({ RtnCode: '2067', RtnMsg: '買家已到店取貨', UpdateStatusDate: '2026/12/19 09:30:00' }), { env: ENV });
  assert.deepEqual(calls, []);
});

test('代收對帳: 取貨付款 collected between two Taipei dates, with the logistics number and the total', async () => {
  const asked = [];
  const pool = { async query(sql, a) { asked.push([sql, a]); return [[
    { orderId: '78', receiverName: '王小明', amount: '1340.00', collectedAt: '2026-12-22T02:30:00.000Z', subtype: 'UNIMARTC2C', logisticsId: '3907583', storeName: '測試門市', trackingNumber: 'D88718515521' },
    { orderId: '80', receiverName: '李小華', amount: '560.00', collectedAt: '2026-12-23T05:00:00.000Z', subtype: 'FAMIC2C', logisticsId: '3907590', storeName: '全家店', trackingNumber: '12345' }]]; } };
  const r = await L.codCollections(pool, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual([r.count, r.total, r.items.map((x) => x.carrier)], [2, 1900, ['7-ELEVEN 交貨便', '全家店到店']]);
  assert.deepEqual(asked[0][1], ['2026-11-30 16:00:00.000', '2026-12-31 16:00:00.000'], 'Taipei days in UTC');
  assert.match(asked[0][0], /payment_method='cash_on_delivery' AND o.payment_status='已付款'/);
  for (const bad of [{ from: '2026/12/01', to: '2026-12-31' }, { from: '2026-12-10', to: '2026-12-09' }, { from: '2026-01-01', to: '2026-12-31' }])
    await assert.rejects(L.codCollections(pool, bad), { status: 400 });
});

test('代收對帳 checked against ECPay: amount compared, paid out or not yet, missing and unreachable parcels said', async () => {
  const pool = { async query() { return [[
    { orderId: '78', amount: '1340.00', subtype: 'UNIMARTC2C', logisticsId: '3907583' },
    { orderId: '79', amount: '560.00', subtype: 'FAMIC2C', logisticsId: '3907584' },
    { orderId: '80', amount: '560.00', subtype: 'FAMIC2C', logisticsId: '3907590' },
    { orderId: '81', amount: '300.00', subtype: 'FAMIC2C', logisticsId: null },
    { orderId: '82', amount: '300.00', subtype: 'FAMIC2C', logisticsId: '3907599' }]]; } };
  const answers = {
    3907583: { CollectionAmount: '1340', CollectionAllocateAmount: '1310', CollectionAllocateDate: '2026/12/25', CollectionChargeFee: '30' },
    3907584: { CollectionAmount: '560', CollectionAllocateAmount: '0', CollectionAllocateDate: '', CollectionChargeFee: '0' },
    3907590: { CollectionAmount: '500', CollectionAllocateAmount: '480', CollectionAllocateDate: '2026/12/25', CollectionChargeFee: '20' },
  };
  const asked = [];
  const fetchImpl = async (url, init) => {
    const f = Object.fromEntries(new URLSearchParams(init.body)); asked.push([new URL(url).pathname, f.AllPayLogisticsID]);
    assert.ok(E.verify(cfg, f));
    if (f.AllPayLogisticsID === '3907599') throw Error('ECONNRESET');
    const a = answers[f.AllPayLogisticsID];
    return new Response(new URLSearchParams(E.signed(cfg, { MerchantID: '2000933', AllPayLogisticsID: f.AllPayLogisticsID, LogisticsStatus: '2067', ...a })).toString());
  };
  const r = await L.codReconcile(pool, { from: '2026-12-01', to: '2026-12-31' }, { env: ENV, fetchImpl });
  assert.deepEqual(r.items.map((i) => [i.orderId, i.state]), [['78', 'allocated'], ['79', 'pending'], ['80', 'mismatch'], ['81', 'missing'], ['82', 'error']]);
  assert.deepEqual(r.items[0], { orderId: '78', amount: 1340, collectionAmount: 1340, allocateAmount: 1310, allocateDate: '2026-12-25', chargeFee: 30, state: 'allocated' });
  assert.deepEqual([r.allocated, r.fees, r.counts], [1310, 30, { allocated: 1, pending: 1, mismatch: 1, missing: 1, error: 1 }]);
  assert.deepEqual(asked.map((a) => a[0]), Array(4).fill('/Helper/QueryLogisticsTradeInfo/V5'));
  await assert.rejects(L.codReconcile(pool, { from: '2026-12-01', to: '2026-12-31' }, { env: {}, fetchImpl }), { status: 503 });
});
