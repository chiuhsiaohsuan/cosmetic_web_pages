'use strict';
// 綠界金流: signing (ECPay's documented example), starting a payment, notices / numbers / queries, and the endpoints
// ECPay reaches (no network: ECPay is faked; the database is a small in-memory fake).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const P = require('../services/commerce-policy');
const E = require('../services/ecpay-payments');
const { createEcpayPaymentProviderRouter } = require('../routes/ecpay-payments');

// ECPay's public stage merchant for 金流 (developers.ecpay.com.tw 測試介接資訊); not a secret.
const ENV = Object.freeze({
  ECPAY_PAYMENT_ENABLED: 'true', ECPAY_PAYMENT_ENV: 'stage', ECPAY_PAYMENT_MERCHANT_ID: '3002607',
  ECPAY_PAYMENT_HASH_KEY: 'pwFHCqoQZGmho4w6', ECPAY_PAYMENT_HASH_IV: 'EkRm7iFT261dpevs',
  ECPAY_PAYMENT_API_BASE: 'https://api.example.test', FRONTEND_URL: 'https://shop.example.test',
});
const cfg = E.config(ENV);
const NOW = new Date('2026-12-15T02:00:00.000Z'); // 10:00 in Taiwan
const iso = (d) => new Date(d).toISOString().replace(/Z$/, '000Z'); // as dateColumns writes it (microseconds)

// ---------- a tiny database ----------
// Order 41 (cash) by default; `cash` adds more cash orders, `mall` redemptions that owe a shipping fee, `group` the
// 合併付款 group number for every order (52 groups 41 with the rest).
function fakeDb({ order = {}, terms = {}, payments = [], cash = [], mall = [], group = null, mallReady = true, settings = [] } = {}) {
  const termsOf = (id, t = {}) => ({ order_id: id, policy_version: P.VERSION, kind: 'physical', version: '1', created_at: iso(NOW.getTime() - 3600e3), payment_due_at: iso(NOW.getTime() + 20 * 3600e3), reported_at: null, ...t });
  const orders = new Map([[41, { order: { id: 41, user_id: 7, payment_method: 'bank_transfer', order_status: '待付款', payment_status: '未付款', total_amount: '1280.00', ...order }, terms: termsOf(41, terms) }]]);
  for (const o of cash) orders.set(o.id, { order: { user_id: 7, payment_method: 'bank_transfer', order_status: '待付款', payment_status: '未付款', total_amount: '500.00', ...o }, terms: termsOf(o.id, o.terms) });
  const redemptions = new Map();
  for (const r of mall) {
    orders.set(r.id, { order: { id: r.id, user_id: 7, payment_method: 'points', order_status: '已成立', payment_status: '未付款', shipped_at: null } });
    redemptions.set(r.id, { user_id: 7, payment_state: 'awaiting_payment', shipping_fee: 80, payment_due_at: iso(NOW.getTime() + 20 * 3600e3), ...r });
  }
  const groups = new Map(group ? [...orders.keys()].map((id) => [id, group]) : []);
  const db = {
    orders, redemptions,
    get order() { return orders.get(41).order; }, get terms() { return orders.get(41).terms; },
    payments: payments.map((p, i) => ({ id: String(i + 1), scope: 'order', order_id: 41, user_id: 7, status: 'started', amount: 1280, simulated: 0, ...p })),
    events: [], notices: [], log: [], locks: [],
  };
  const ids = (sql, args) => (/IN \(([?,]+)\)/.exec(sql)?.[1].split(',').length ? args : []);
  const c = {
    async query(sql, args = []) {
      db.log.push(sql.replace(/\s+/g, ' ').slice(0, 80));
      const one = (id) => orders.get(Number(id));
      if (/FROM payment_method_settings/.test(sql)) return [settings.map((s) => ({ version: '1', ...s }))];
      if (/^SELECT user_id FROM orders WHERE id=\?/.test(sql)) return [[one(args[0]) && { user_id: one(args[0]).order.user_id }]];
      if (/^SELECT \* FROM orders WHERE id=\? FOR UPDATE/.test(sql)) { db.locks.push(Number(args[0])); return [[one(args[0]) && { ...one(args[0]).order }]]; }
      if (/^SELECT id FROM orders WHERE id=\? FOR UPDATE/.test(sql)) { db.locks.push(Number(args[0])); return [[{ id: args[0] }]]; }
      if (/FROM commerce_order_terms t WHERE order_id=\? FOR UPDATE/.test(sql)) return [[one(args[0])?.terms && { ...one(args[0]).terms }]];
      if (/^SELECT CAST\(group_id AS CHAR\) AS group_id FROM order_payment_groups WHERE order_id=\?/.test(sql)) return [[groups.has(Number(args[0])) ? { group_id: String(groups.get(Number(args[0]))) } : undefined]];
      if (/^SELECT CAST\(order_id AS CHAR\) AS id FROM order_payment_groups WHERE group_id=\?/.test(sql)) return [[...groups].filter(([, g]) => String(g) === String(args[0])).map(([id]) => ({ id: String(id) })).sort((a, b) => a.id - b.id)];
      if (/FROM order_payment_groups WHERE order_id IN/.test(sql)) return [[...groups].filter(([id]) => args.includes(String(id))).map(([id, g]) => ({ order_id: String(id), group_id: String(g) }))];
      if (/^SELECT CAST\(id AS CHAR\) AS id,payment_method FROM orders WHERE id IN/.test(sql)) return [ids(sql, args).map(Number).filter((id) => orders.has(id)).sort((a, b) => a - b).map((id) => ({ id: String(id), payment_method: orders.get(id).order.payment_method }))];
      if (/information_schema\.COLUMNS/.test(sql)) return [[{ t: mallReady ? "enum('awaiting_payment','paid_online')" : "enum('awaiting_payment')" }]];
      if (/FROM points_redemption_orders r JOIN orders o/.test(sql)) { const r = redemptions.get(Number(args[0])), o = one(args[0])?.order; return [[r && { ...r, order_status: o.order_status, shipped_at: o.shipped_at }]]; }
      if (/^SELECT payment_state FROM points_redemption_orders/.test(sql)) return [[redemptions.get(Number(args[0]))]];
      if (/FROM ecpay_payments WHERE status='awaiting_payment'/.test(sql)) {
        const [at, scope, key, ...list] = args;
        return [[db.payments.find((p) => p.status === 'awaiting_payment' && (!p.expire_at || p.expire_at > at) &&
          ((p.scope === scope && String(p.order_id) === String(key)) || (p.scope === 'order' && list.includes(String(p.order_id)))))]];
      }
      if (/^INSERT INTO ecpay_payments\(/.test(sql)) {
        const [merchant_trade_no, scope, order_id, user_id, choose_payment, amount, status] = args;
        db.payments.push({ id: String(db.payments.length + 1), merchant_trade_no, scope, order_id, user_id, choose_payment, amount, status, simulated: 0 });
        return [{ insertId: db.payments.length }];
      }
      if (/^SELECT scope,CAST\(order_id AS CHAR\) AS order_id FROM ecpay_payments WHERE merchant_trade_no=\?/.test(sql)) { const p = db.payments.find((x) => x.merchant_trade_no === args[0]); return [[p && { scope: p.scope, order_id: String(p.order_id) }]]; }
      if (/FROM ecpay_payments p WHERE merchant_trade_no=\? FOR UPDATE/.test(sql)) return [[{ ...db.payments.find((p) => p.merchant_trade_no === args[0]) }]];
      if (/FROM ecpay_payments p\s+WHERE \(\(p\.scope='order'/.test(sql)) {
        const [id, g] = args.map(String);
        return [db.payments.filter((p) => (p.scope === 'order' && String(p.order_id) === id) || (p.scope === 'group' && String(p.order_id) === g)).filter((p) => !/status IN/.test(sql) || ['started', 'awaiting_payment'].includes(p.status)).reverse()];
      }
      if (/^SELECT scope,CAST\(order_id AS CHAR\) AS order_id,choose_payment,status FROM ecpay_payments/.test(sql)) {
        const n = (/scope='order' AND order_id IN \(([?,]+)\)/.exec(sql)[1].split(',').length), own = args.slice(0, n), grp = args.slice(n);
        return [db.payments.filter((p) => ['paid', 'awaiting_payment'].includes(p.status) && ((p.scope === 'order' && own.includes(String(p.order_id))) || (p.scope === 'group' && grp.includes(String(p.order_id)))))
          .sort((a, b) => (a.status === 'paid') - (b.status === 'paid') || a.id - b.id).map((p) => ({ ...p, order_id: String(p.order_id) }))];
      }
      if (/^INSERT INTO ecpay_payment_events/.test(sql)) { db.events.push({ source: args[1], code: args[2], fields: JSON.parse(args[4]) }); return [{}]; }
      if (/^UPDATE ecpay_payments SET status='paid'/.test(sql)) {
        const p = db.payments.find((x) => x.id === args[8]);
        Object.assign(p, { status: 'paid', paid_at: args[0], trade_no: args[1] ?? p.trade_no, payment_type: args[2], card_last4: args[3], simulated: args[4], applied_at: args[5] });
        return [{ affectedRows: 1 }];
      }
      if (/^UPDATE ecpay_payments SET status='awaiting_payment'/.test(sql)) {
        const p = db.payments.find((x) => x.id === args[8]);
        Object.assign(p, { status: 'awaiting_payment', bank_code: args[2], v_account: args[3], payment_no: args[4], expire_at: args[5] });
        return [{ affectedRows: 1 }];
      }
      if (/^UPDATE ecpay_payments SET status='failed'/.test(sql)) { const p = db.payments.find((x) => x.id === args[3]); if (p.status !== 'paid') p.status = 'failed'; return [{ affectedRows: 1 }]; }
      if (/^UPDATE commerce_order_terms t JOIN orders o/.test(sql)) {
        const o = one(args[1]);
        if (o.order.order_status === '待付款' && o.order.payment_status === '未付款' && P.sqlDate(P.fromSql(o.terms.payment_due_at)) < args[2]) o.terms.payment_due_at = iso(args[0].replace(' ', 'T') + 'Z');
        return [{ affectedRows: 1 }];
      }
      if (/^UPDATE commerce_order_terms SET payment_due_at=\?/.test(sql)) {
        const o = one(args[1]);
        if (P.sqlDate(P.fromSql(o.terms.payment_due_at)) < args[2]) o.terms.payment_due_at = iso(args[0].replace(' ', 'T') + 'Z');
        return [{ affectedRows: 1 }];
      }
      if (/^UPDATE orders SET payment_status='已付款'/.test(sql)) { Object.assign(one(args[1]).order, { payment_status: '已付款', order_status: '已成立', paid_at: args[0] }); return [{ affectedRows: 1 }]; }
      if (/^UPDATE commerce_order_terms SET bank_received_at/.test(sql)) { one(args[1]).terms.bank_received_at = args[0]; return [{ affectedRows: 1 }]; }
      if (/^UPDATE service_entitlements/.test(sql)) { db.entitlements = 'available'; return [{ affectedRows: 1 }]; }
      if (/^INSERT INTO commerce_notifications/.test(sql)) { db.notices.push(args[2]); return [{ affectedRows: 1 }]; }
      if (/^INSERT INTO member_notifications/.test(sql)) return [{ affectedRows: 1 }];
      if (/^INSERT INTO commerce_admin_audit/.test(sql)) { db.audit = args[2]; return [{}]; }
      if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
    throw Error('unexpected SQL: ' + sql.slice(0, 120));
    },
  };
  return { db, c };
}
const member = { id: 7, role: 'member' };
// A notice as ECPay would send it, signed with the stage keys.
const notice = (fields) => E.signed(cfg, { MerchantID: '3002607', StoreID: '', TradeAmt: '1280', CustomField1: '', ...fields });

test('configuration is closed unless complete; the reason names only setting names', () => {
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.host, 'https://payment-stage.ecpay.com.tw');
  assert.deepEqual([...cfg.methods], ['Credit', 'ATM', 'CVS']);
  assert.equal(E.config({}).enabled, false);
  const bad = E.config({ ...ENV, ECPAY_PAYMENT_HASH_IV: 'x', ECPAY_PAYMENT_METHODS: 'Credit,BARCODE' });
  assert.equal(bad.enabled, false);
  assert.match(bad.reason, /ECPAY_PAYMENT_HASH_IV/); assert.match(bad.reason, /ECPAY_PAYMENT_METHODS/);
  assert.doesNotMatch(bad.reason, /pwFHCqoQZGmho4w6/);
  assert.equal(E.config({ ...ENV, ECPAY_PAYMENT_ENV: 'production', ECPAY_PAYMENT_API_BASE: 'http://api.example.test' }).enabled, false, 'production needs https');
  assert.deepEqual([...E.config({ ...ENV, ECPAY_PAYMENT_METHODS: 'CVS,Credit' }).methods], ['Credit', 'CVS']);
});

test('CheckMacValue matches ECPay\'s documented SHA256 example; verify rejects tampering', () => {
  const example = { ChoosePayment: 'ALL', EncryptType: '1', ItemName: 'Apple iphone 15', MerchantID: '3002607', MerchantTradeDate: '2023/03/12 15:30:23',
    MerchantTradeNo: 'ecpay20230312153023', PaymentType: 'aio', ReturnURL: 'https://www.ecpay.com.tw/receive.php', TotalAmount: '30000', TradeDesc: '促銷方案' };
  assert.equal(E.macValue(example, 'pwFHCqoQZGmho4w6', 'EkRm7iFT261dpevs'), '6C51C9E6888DE861FD62FB1DD17029FC742634498FD813DC43D4243B5685B840');
  const signed = E.signed(cfg, example);
  assert.equal(E.verify(cfg, signed), true);
  assert.equal(E.verify(cfg, { ...signed, TotalAmount: '1' }), false);
  assert.equal(E.verify(cfg, { ...signed, CheckMacValue: signed.CheckMacValue.toLowerCase() }), true, 'case of the check code does not matter');
  assert.equal(E.verify(cfg, { ...example }), false);
});

test('trade numbers are unique, at most 20 letters and digits', () => {
  const a = E.tradeNo(1234567890, NOW.getTime()), b = E.tradeNo(1234567890, NOW.getTime());
  assert.match(a, /^[A-Z0-9]{1,20}$/); assert.ok(a.length <= 20);
  assert.ok(a !== b || E.tradeNo(1, 1) !== E.tradeNo(1, 1), 'random suffix');
});

test('start: a card payment form for an unpaid order of the buyer', async () => {
  const { db, c } = fakeDb();
  const form = await E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW });
  assert.equal(form.action, 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5');
  const f = form.fields;
  assert.equal(E.verify(cfg, f), true);
  assert.equal(f.TotalAmount, '1280'); assert.equal(f.ChoosePayment, 'Credit'); assert.equal(f.EncryptType, '1');
  assert.equal(f.MerchantTradeDate, '2026/12/15 10:00:00');
  assert.equal(f.ReturnURL, 'https://api.example.test/api/payments/ecpay/notify');
  assert.equal(f.OrderResultURL, 'https://api.example.test/api/payments/ecpay/result');
  assert.equal(f.NeedExtraPaidInfo, 'Y');
  assert.equal(f.ClientBackURL, 'https://shop.example.test/orders?orderId=41');
  assert.equal(f.PaymentInfoURL, undefined);
  assert.equal(db.payments.length, 1);
  assert.equal(db.payments[0].merchant_trade_no, f.MerchantTradeNo);
  assert.equal(db.payments[0].amount, 1280);
});

test('start: ATM and 超商代碼 take a number valid until the order\'s deadline', async () => {
  let { c } = fakeDb();
  const atm = (await E.start(c, member, 41, { method: 'ATM' }, { cfg, now: NOW })).fields;
  assert.equal(atm.ExpireDate, '1');
  assert.equal(atm.PaymentInfoURL, 'https://api.example.test/api/payments/ecpay/info');
  assert.equal(atm.ClientRedirectURL, 'https://api.example.test/api/payments/ecpay/result');
  assert.equal(atm.OrderResultURL, undefined);
  ({ c } = fakeDb());
  const cvs = (await E.start(c, member, 41, { method: 'CVS' }, { cfg, now: NOW })).fields;
  assert.equal(cvs.StoreExpireDate, String(20 * 60), '20 hours left → 1200 minutes');
});

test('start: refused for orders that cannot be paid online', async () => {
  const cases = [
    [{ order: { payment_status: '已付款', order_status: '已成立' } }, 'ECPAY_ALREADY_PAID'],
    [{ order: { payment_status: '待確認' } }, 'ECPAY_NOT_ALLOWED'],
    [{ order: { order_status: '已取消' } }, 'ECPAY_NOT_ALLOWED'],
    [{ order: { payment_method: 'cash_on_delivery' } }, 'ECPAY_NOT_ALLOWED'],
    [{ terms: { payment_due_at: iso(NOW.getTime() - 1) } }, 'PAYMENT_DEADLINE_PASSED'],
    [{ order: { total_amount: '0.00' } }, 'ECPAY_AMOUNT_INVALID'],
    [{ payments: [{ merchant_trade_no: 'P41A', choose_payment: 'ATM', status: 'awaiting_payment', expire_at: '2026-12-16 15:59:59.000' }] }, 'ECPAY_NUMBER_PENDING'],
  ];
  for (const [setup, code] of cases) {
    const { c } = fakeDb(setup);
    await assert.rejects(E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW }), { code }, code);
  }
  const { c } = fakeDb();
  await assert.rejects(E.start(c, member, 41, { method: 'BARCODE' }, { cfg, now: NOW }), { code: 'ECPAY_METHOD_INVALID' });
  await assert.rejects(E.start(c, { id: 8, role: 'member' }, 41, { method: 'Credit' }, { cfg, now: NOW }), { code: 'ORDER_NOT_FOUND' }, 'another member\'s order');
  await assert.rejects(E.start(c, member, 41, { method: 'Credit' }, { cfg: { enabled: false }, now: NOW }), { code: 'ECPAY_PAYMENT_DISABLED' });
});

test('start: a method switched off in 後台 › 付款方式 is refused', async () => {
  const { c } = fakeDb({ settings: [{ method: 'CVS', enabled: 0 }] });
  await assert.rejects(E.start(c, member, 41, { method: 'CVS' }, { cfg, now: NOW }), { code: 'ECPAY_METHOD_INVALID', message: /目前未開放/ });
  assert.ok(await E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW }));
});

test('start: near the deadline ATM / 超商代碼 are refused and a card payment keeps the order 30 minutes', async () => {
  const soon = { terms: { payment_due_at: iso(NOW.getTime() + 10 * 60e3) } };
  let { db, c } = fakeDb(soon);
  await assert.rejects(E.start(c, member, 41, { method: 'ATM' }, { cfg, now: NOW }), { code: 'ECPAY_TOO_LATE' });
  ({ db, c } = fakeDb(soon));
  await E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW });
  assert.equal(new Date(P.fromSql(db.terms.payment_due_at)).getTime(), NOW.getTime() + 30 * 60e3);
});

test('a paid notice marks the order paid once, like 確認收款', async () => {
  const { db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41TEST', choose_payment: 'Credit' }] });
  const paid = notice({ MerchantTradeNo: 'P41TEST', RtnCode: '1', RtnMsg: '交易成功', TradeNo: '2412151000001', PaymentDate: '2026/12/15 10:05:00',
    PaymentType: 'Credit_CreditCard', SimulatePaid: '0', card4no: '2222' });
  const r = await E.apply(c, cfg, paid, 'notify', { now: NOW });
  assert.equal(r.status, 'paid'); assert.equal(r.applied, true);
  assert.equal(db.order.payment_status, '已付款'); assert.equal(db.order.order_status, '已成立');
  assert.equal(db.order.paid_at, '2026-12-15 02:00:00.000', 'a payment time after now is capped at now');
  assert.deepEqual(db.notices, ['payment_confirmed']);
  const p = db.payments[0];
  assert.equal(p.status, 'paid'); assert.equal(p.trade_no, '2412151000001'); assert.equal(p.card_last4, '2222'); assert.ok(p.applied_at);
  assert.equal(db.events[0].source, 'notify'); assert.equal(db.events[0].fields.CheckMacValue, undefined, 'the check code is not kept');
  // ECPay sends the notice again (or the browser result arrives): nothing changes.
  const again = await E.apply(c, cfg, paid, 'result', { now: NOW });
  assert.equal(again.reason, 'already_recorded');
  assert.deepEqual(db.notices, ['payment_confirmed']);
  assert.equal(db.events.length, 2);
});

test('a paid notice for a service order opens booking', async () => {
  const { db, c } = fakeDb({ terms: { kind: 'service' }, payments: [{ merchant_trade_no: 'P41S', choose_payment: 'Credit' }] });
  await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41S', RtnCode: '1', PaymentDate: '2026/12/15 09:30:00', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(db.entitlements, 'available');
  assert.equal(db.order.paid_at, '2026-12-15 01:30:00.000');
});

test('paid notices that must not mark the order paid', async () => {
  // Wrong amount: kept as an event only.
  let { db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41A', choose_payment: 'Credit' }] });
  let r = await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41A', RtnCode: '1', TradeAmt: '1', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(r.reason, 'amount_mismatch'); assert.equal(db.order.payment_status, '未付款'); assert.equal(db.payments[0].status, 'started');
  // 模擬付款 on production: ignored.
  const prod = { ...cfg, mode: 'production' };
  ({ db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41B', choose_payment: 'Credit' }] }));
  r = await E.apply(c, prod, notice({ MerchantTradeNo: 'P41B', RtnCode: '1', SimulatePaid: '1' }), 'notify', { now: NOW });
  assert.equal(r.reason, 'simulated_ignored'); assert.equal(db.order.payment_status, '未付款');
  // 模擬付款 on stage: counts (for testing), and is marked simulated.
  ({ db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41C', choose_payment: 'Credit' }] }));
  r = await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41C', RtnCode: '1', SimulatePaid: '1' }), 'notify', { now: NOW });
  assert.equal(r.applied, true); assert.equal(db.payments[0].simulated, 1);
  // The order was cancelled meanwhile: the payment is recorded as paid but not applied (the admin refunds it).
  ({ db, c } = fakeDb({ order: { order_status: '已取消' }, payments: [{ merchant_trade_no: 'P41D', choose_payment: 'Credit' }] }));
  r = await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41D', RtnCode: '1', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(r.status, 'paid'); assert.equal(r.applied, false); assert.equal(r.reason, 'not_awaiting_payment');
  assert.equal(db.payments[0].status, 'paid'); assert.equal(db.payments[0].applied_at, null);
  assert.equal(db.order.order_status, '已取消');
  // Another merchant, or a trade number we never issued: ignored.
  ({ db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41E', choose_payment: 'Credit' }] }));
  assert.equal((await E.apply(c, cfg, { ...notice({ MerchantTradeNo: 'P41E', RtnCode: '1' }), MerchantID: '2000132' }, 'notify', { now: NOW })).known, false);
  assert.equal((await E.apply(c, cfg, notice({ MerchantTradeNo: 'P99X', RtnCode: '1' }), 'notify', { now: NOW })).known, false);
  assert.equal(db.events.length, 0);
});

test('ATM number issued: kept for the order page, and the order waits until ECPay\'s deadline', async () => {
  const { db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41ATM', choose_payment: 'ATM' }] });
  const r = await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41ATM', RtnCode: '2', RtnMsg: 'Get VirtualAccount Succeeded', TradeNo: '2412151000002',
    PaymentType: 'ATM_TAISHIN', BankCode: '812', vAccount: '9103522175887271', ExpireDate: '2026/12/16' }), 'info', { now: NOW });
  assert.equal(r.status, 'awaiting_payment');
  const p = db.payments[0];
  assert.equal(p.bank_code, '812'); assert.equal(p.v_account, '9103522175887271');
  assert.equal(p.expire_at, '2026-12-16 15:59:59.000', '2026/12/16 23:59:59 Taiwan');
  assert.equal(new Date(P.fromSql(db.terms.payment_due_at)).toISOString(), '2026-12-16T15:59:59.000Z');
  // Then the buyer pays at the ATM.
  await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41ATM', RtnCode: '1', PaymentDate: '2026/12/15 09:55:00', PaymentType: 'ATM_TAISHIN', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(db.order.payment_status, '已付款');
});

test('超商代碼 issued; a deadline earlier than the order\'s never shortens it', async () => {
  const { db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41CVS', choose_payment: 'CVS' }] });
  const before = db.terms.payment_due_at;
  await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41CVS', RtnCode: '10100073', PaymentNo: 'LLL24121500001', ExpireDate: '2026/12/15 12:00:00', PaymentType: 'CVS_CVS' }), 'result', { now: NOW });
  assert.equal(db.payments[0].payment_no, 'LLL24121500001');
  assert.equal(db.payments[0].expire_at, '2026-12-15 04:00:00.000');
  assert.equal(db.terms.payment_due_at, before);
  // A code meant for ATM on a 超商代碼 payment is not taken as a number.
  const { db: db2, c: c2 } = fakeDb({ payments: [{ merchant_trade_no: 'P41CV2', choose_payment: 'CVS' }] });
  await E.apply(c2, cfg, notice({ MerchantTradeNo: 'P41CV2', RtnCode: '2', BankCode: '812', vAccount: '9103522175887271' }), 'info', { now: NOW });
  assert.equal(db2.payments[0].status, 'failed');
});

test('failed card payment; ECPay still confirming (10300066) changes nothing', async () => {
  let { db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41F', choose_payment: 'Credit' }] });
  await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41F', RtnCode: '10300066', RtnMsg: '交易付款結果待確認中' }), 'result', { now: NOW });
  assert.equal(db.payments[0].status, 'started');
  await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41F', RtnCode: '10100248', RtnMsg: '拒絕交易' }), 'result', { now: NOW });
  assert.equal(db.payments[0].status, 'failed');
  assert.equal(db.order.payment_status, '未付款');
  // A failed attempt can still be paid later (ECPay's notice wins).
  await E.apply(c, cfg, notice({ MerchantTradeNo: 'P41F', RtnCode: '1', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(db.order.payment_status, '已付款');
  // An unanswered query (TradeStatus 0) changes nothing.
  ({ db, c } = fakeDb({ payments: [{ merchant_trade_no: 'P41G', choose_payment: 'Credit' }] }));
  await E.apply(c, cfg, E.noticeFromQuery({ MerchantID: '3002607', MerchantTradeNo: 'P41G', TradeStatus: '0', TradeAmt: '1280' }), 'query', { now: NOW });
  assert.equal(db.payments[0].status, 'started');
});

test('query: signed request, verified answer; ECPay\'s rate limit is reported', async () => {
  let sent;
  const answer = E.signed(cfg, { MerchantID: '3002607', MerchantTradeNo: 'P41Q', TradeNo: '2412151000003', TradeAmt: '1280', PaymentDate: '2026/12/15 09:58:00',
    PaymentType: 'Credit_CreditCard', TradeStatus: '1', ItemName: '訂單 41', HandlingCharge: '0', PaymentTypeChargeFee: '0', TradeDate: '2026/12/15 09:57:00', StoreID: '', CustomField1: '' });
  const fetchImpl = async (url, opts) => { sent = { url, body: Object.fromEntries(new URLSearchParams(opts.body)) }; return new Response(new URLSearchParams(answer).toString()); };
  const fields = await E.queryTrade(cfg, 'P41Q', { fetchImpl, now: NOW.getTime() });
  assert.equal(sent.url, 'https://payment-stage.ecpay.com.tw/Cashier/QueryTradeInfo/V5');
  assert.equal(sent.body.TimeStamp, String(NOW.getTime() / 1000));
  assert.equal(E.verify(cfg, sent.body), true);
  assert.equal(fields.TradeStatus, '1');
  assert.equal(E.noticeFromQuery(fields).RtnCode, '1');
  assert.equal(E.noticeFromQuery({ TradeStatus: '10200095' }).RtnCode, '10200095');
  await assert.rejects(E.queryTrade(cfg, 'P41Q', { fetchImpl: async () => new Response(new URLSearchParams({ ...answer, TradeAmt: '1' }).toString()) }), { code: 'ECPAY_PROVIDER_ERROR' });
  await assert.rejects(E.queryTrade(cfg, 'P41X', { fetchImpl: async () => new Response(new URLSearchParams(answer).toString()) }), { code: 'ECPAY_PROVIDER_ERROR' });
  await assert.rejects(E.queryTrade(cfg, 'P41Q', { fetchImpl: async () => new Response('', { status: 403 }) }), { code: 'ECPAY_RATE_LIMITED' });
});

test('serialize: the buyer sees the number and status; only the admin sees ECPay\'s references', () => {
  const row = { id: '3', choose_payment: 'ATM', amount: 1280, status: 'awaiting_payment', bank_code: '812', v_account: '9103522175887271', payment_no: null,
    expire_at: '2026-12-16T15:59:59.000000Z', paid_at: null, created_at: '2026-12-15T02:00:00.000000Z', merchant_trade_no: 'P41ATM', trade_no: '2412151000002', simulated: 0, applied_at: null };
  const buyer = E.serialize(row);
  assert.equal(buyer.methodName, 'ATM 轉帳'); assert.equal(buyer.vAccount, '9103522175887271'); assert.equal(buyer.expireAt, '2026-12-16T15:59:59.000Z');
  assert.equal(buyer.merchantTradeNo, undefined); assert.equal(buyer.tradeNo, undefined);
  const admin = E.serialize({ ...row, status: 'paid', paid_at: '2026-12-15T03:00:00.000000Z' }, { admin: true });
  assert.equal(admin.tradeNo, '2412151000002'); assert.equal(admin.needsReview, true, 'paid but not applied');
});

// ---------- 合併付款 and points-mall shipping fees (067) ----------
test('合併付款: one payment for the group total; the cash orders are paid, the redemption is left to the points mall', async () => {
  const setup = { cash: [{ id: 52, total_amount: '500.00', terms: { kind: 'service' } }], mall: [{ id: 40, shipping_fee: 80 }], group: 40 };
  let { db, c } = fakeDb(setup);
  const f = (await E.start(c, member, 52, { method: 'Credit' }, { cfg, now: NOW })).fields;
  assert.equal(f.TotalAmount, '1860', '1280 + 500 + 80');
  assert.equal(f.ItemName, '訂單 #41、#52、#40', 'no 訂單編號 in this fake (before 071): #id');
  assert.equal(f.ClientBackURL, 'https://shop.example.test/orders?orderId=41');
  assert.deepEqual(db.locks, [41, 52, 40], 'cash orders ascending, then the redemption');
  assert.equal(db.payments[0].scope, 'group'); assert.equal(db.payments[0].order_id, '40'); assert.equal(db.payments[0].amount, 1860);
  const told = [];
  const stop = E.onPaid((r) => told.push(r.paymentId));
  try {
    const paid = notice({ MerchantTradeNo: f.MerchantTradeNo, TradeAmt: '1860', RtnCode: '1', PaymentDate: '2026/12/15 09:58:00', SimulatePaid: '0' });
    const r = await E.apply(c, cfg, paid, 'notify', { now: NOW });
    assert.equal(r.status, 'paid'); assert.equal(r.applied, true); assert.equal(r.returnTo, '/orders?orderId=41');
    assert.equal(db.orders.get(41).order.payment_status, '已付款'); assert.equal(db.orders.get(52).order.payment_status, '已付款');
    assert.equal(db.entitlements, 'available', 'the treatment can be booked');
    assert.deepEqual(db.notices, ['payment_confirmed', 'payment_confirmed']);
    assert.ok(db.payments[0].applied_at);
    E.paidRecorded(r);
    assert.deepEqual(told, [db.payments[0].id], 'the points mall is told after the commit');
  } finally { stop(); }
  // The redemption was cancelled meanwhile: the cash orders are paid, the payment waits for the admin.
  ({ db, c } = fakeDb(setup));
  const g = (await E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW })).fields;
  db.redemptions.get(40).payment_state = 'cancelled';
  const r = await E.apply(c, cfg, notice({ MerchantTradeNo: g.MerchantTradeNo, TradeAmt: '1860', RtnCode: '1', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(r.applied, false); assert.equal(r.reason, 'redemption_not_awaiting_payment');
  assert.equal(db.payments[0].applied_at, null);
});

test('a redemption on its own: its shipping fee online, back to its own page; refused before 067 or once reported', async () => {
  let { db, c } = fakeDb({ mall: [{ id: 60, shipping_fee: 60 }] });
  const f = (await E.start(c, member, 60, { method: 'CVS' }, { cfg, now: NOW })).fields;
  assert.equal(f.TotalAmount, '60'); assert.equal(f.ClientBackURL, 'https://shop.example.test/member/points/mall/orders/60');
  assert.equal(f.StoreExpireDate, String(20 * 60), 'until the redemption\'s 24-hour deadline');
  assert.equal(db.payments[0].scope, 'order'); assert.equal(db.payments[0].order_id, '60');
  const r = await E.apply(c, cfg, notice({ MerchantTradeNo: f.MerchantTradeNo, TradeAmt: '60', RtnCode: '1', SimulatePaid: '0' }), 'notify', { now: NOW });
  assert.equal(r.applied, true); assert.equal(r.returnTo, '/member/points/mall/orders/60'); assert.equal(r.mall, true);
  ({ c } = fakeDb({ mall: [{ id: 60 }], mallReady: false }));
  await assert.rejects(E.start(c, member, 60, { method: 'Credit' }, { cfg, now: NOW }), { code: 'ECPAY_NOT_ALLOWED' }, 'before 067');
  for (const [state, code] of [['awaiting_review', 'ECPAY_NOT_ALLOWED'], ['paid_online', 'ECPAY_ALREADY_PAID'], ['cancelled', 'ECPAY_NOT_ALLOWED']]) {
    ({ c } = fakeDb({ mall: [{ id: 60, payment_state: state }] }));
    await assert.rejects(E.start(c, member, 60, { method: 'Credit' }, { cfg, now: NOW }), { code }, state);
  }
  ({ c } = fakeDb({ mall: [{ id: 60 }] }));
  await assert.rejects(E.start(c, { id: 8, role: 'member' }, 60, { method: 'Credit' }, { cfg, now: NOW }), { code: 'ORDER_NOT_FOUND' });
});

test('合併付款: one open number for the whole group; the number moves every cash order\'s deadline', async () => {
  const setup = { cash: [{ id: 52 }], group: 41 };
  let { db, c } = fakeDb({ ...setup, payments: [{ scope: 'group', order_id: 41, merchant_trade_no: 'P41G', choose_payment: 'ATM', status: 'awaiting_payment', expire_at: '2026-12-16 15:59:59.000' }] });
  await assert.rejects(E.start(c, member, 52, { method: 'CVS' }, { cfg, now: NOW }), { code: 'ECPAY_NUMBER_PENDING' });
  ({ db, c } = fakeDb({ ...setup, payments: [{ scope: 'order', order_id: 52, merchant_trade_no: 'P52A', choose_payment: 'CVS', status: 'awaiting_payment' }] }));
  await assert.rejects(E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW }), { code: 'ECPAY_NUMBER_PENDING' }, 'a number of one of its orders');
  ({ db, c } = fakeDb(setup));
  const f = (await E.start(c, member, 41, { method: 'ATM' }, { cfg, now: NOW })).fields;
  assert.equal(f.TotalAmount, '1780');
  await E.apply(c, cfg, notice({ MerchantTradeNo: f.MerchantTradeNo, TradeAmt: '1780', RtnCode: '2', BankCode: '812', vAccount: '9103522175887271', ExpireDate: '2026/12/16' }), 'info', { now: NOW });
  for (const id of [41, 52]) assert.equal(new Date(P.fromSql(db.orders.get(id).terms.payment_due_at)).toISOString(), '2026-12-16T15:59:59.000Z');
  // One order of the group already reported a transfer: the group cannot be paid online.
  ({ c } = fakeDb({ cash: [{ id: 52, payment_status: '待確認' }], group: 41 }));
  await assert.rejects(E.start(c, member, 41, { method: 'Credit' }, { cfg, now: NOW }), { code: 'ECPAY_NOT_ALLOWED' });
});

test('reading: an order shows its group\'s payments; the list marks every order of the group', async () => {
  const { c } = fakeDb({ cash: [{ id: 52 }, { id: 70 }], payments: [
    { scope: 'group', order_id: 41, merchant_trade_no: 'P41G', choose_payment: 'ATM', status: 'awaiting_payment', bank_code: '812', v_account: '9103522175887271' },
    { scope: 'order', order_id: 70, merchant_trade_no: 'P70A', choose_payment: 'Credit', status: 'paid', paid_at: '2026-12-15 01:00:00.000' }] });
  // 41 and 52 share group 41; 70 is on its own.
  const groupOnly = fakeDb({ cash: [{ id: 52 }], group: 41, payments: [{ scope: 'group', order_id: 41, merchant_trade_no: 'P41G', choose_payment: 'ATM', status: 'awaiting_payment' }] });
  const items = await E.forOrder(groupOnly.c, 52);
  assert.equal(items.length, 1); assert.equal(items[0].group, true); assert.equal(items[0].method, 'ATM');
  const open = await E.latestOpen(groupOnly.c, 52);
  assert.equal(open.merchant_trade_no, 'P41G');
  const list = await E.latestForOrders(groupOnly.c, ['41', '52', '99']);
  assert.deepEqual(list.get('41'), { method: 'ATM', methodName: 'ATM 轉帳', status: 'awaiting_payment', group: true });
  assert.deepEqual(list.get('52'), list.get('41')); assert.equal(list.has('99'), false);
  const own = await E.latestForOrders(c, ['70']);
  assert.equal(own.get('70').status, 'paid'); assert.equal(own.get('70').group, false);
});

// ---------- endpoints ECPay reaches ----------
async function serve(router, fn) {
  const app = express(); app.use('/api/payments/ecpay', router);
  const server = app.listen(0); await new Promise((r) => server.once('listening', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}/api/payments/ecpay`); } finally { server.close(); }
}
const post = (url, fields) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

test('notify / info: a bad check code is refused without touching the database; closed when disabled', async () => {
  const pool = { getConnection() { throw Error('database must not be used'); } };
  const noted = [], health = { noteCallbackFailure: (k) => noted.push(k) };
  await serve(createEcpayPaymentProviderRouter({ pool, env: ENV, health }), async (base) => {
    const forged = { ...notice({ MerchantTradeNo: 'P41TEST', RtnCode: '1' }), TradeAmt: '1' };
    for (const path of ['/notify', '/info']) {
      const res = await post(base + path, forged);
      assert.equal(res.status, 200); assert.equal(await res.text(), '0|CheckMacValue Error');
    }
    const result = await post(base + '/result', forged);
    assert.equal(result.status, 303); assert.equal(result.headers.get('location'), 'https://shop.example.test/orders?payment=error');
  });
  assert.deepEqual(noted, ['mac', 'mac'], 'refused server notices are counted for the admin alert');
  await serve(createEcpayPaymentProviderRouter({ pool, env: {} }), async (base) => {
    assert.equal(await (await post(base + '/notify', notice({ MerchantTradeNo: 'P1', RtnCode: '1' }))).text(), '0|Disabled');
  });
});

test('notify: a database failure asks ECPay to send again', async () => {
  const pool = { async getConnection() { throw Object.assign(Error('down'), { code: 'ECONNREFUSED' }); } };
  const noted = [];
  await serve(createEcpayPaymentProviderRouter({ pool, env: ENV, health: { noteCallbackFailure: (k) => noted.push(k) } }), async (base) => {
    const res = await post(base + '/notify', notice({ MerchantTradeNo: 'P41TEST', RtnCode: '1' }));
    assert.equal(await res.text(), '0|Retry');
  });
  assert.deepEqual(noted, ['apply']);
});

// ---------- paid but not on any order: 今日待辦 until the admin writes down how it was settled (070) ----------
test('unapplied payments wait until settled; settling is recorded once, with an audit line', async () => {
  const pay = (id, extra = {}) => ({ id: String(id), merchant_trade_no: 'P' + id, scope: 'order', order_id: 40 + id, user_id: 6, choose_payment: 'Credit', amount: 870,
    status: 'paid', trade_no: '24121510000' + id, paid_at: '2026-12-15T03:00:00.000000Z', applied_at: null, simulated: 0, ...extra });
  const db = { payments: [pay(1), pay(2), pay(3, { applied_at: '2026-12-15T03:00:01.000000Z' })], settled: [], audit: [], table: true };
  const c = { async query(sql, args = []) {
    if (/FROM ecpay_payment_settlements/.test(sql)) { if (!db.table) throw Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' }); return [db.settled.filter((s) => args.includes(s.id))]; }
    if (/INSERT INTO ecpay_payment_settlements/.test(sql)) { if (!db.table) throw Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' }); db.settled.push({ id: args[0], note: args[1], settled_at: '2026-12-16T01:00:00.000000Z' }); return [{}]; }
    if (/INSERT INTO commerce_admin_audit/.test(sql)) { db.audit.push(args); return [{}]; }
    if (/WHERE p.status='paid' AND p.applied_at IS NULL/.test(sql)) return [db.payments.filter((p) => p.status === 'paid' && !p.applied_at).map((p) => ({ ...p }))];
    if (/WHERE p.id=\? FOR UPDATE/.test(sql)) return [db.payments.filter((p) => p.id === args[0]).map((p) => ({ ...p }))];
    if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
    throw new Error('unexpected ' + sql);
  } };
  assert.deepEqual((await E.unapplied(c)).map((p) => [p.id, p.orderId, p.needsReview]), [['1', '41', true], ['2', '42', true]]);
  await assert.rejects(E.settle(c, { id: 1 }, '1', '  '), { code: 'ECPAY_SETTLE_NOTE' });
  await assert.rejects(E.settle(c, { id: 1 }, '3', '已退刷'), { code: 'ECPAY_SETTLE_NOT_NEEDED' });
  const done = await E.settle(c, { id: 1 }, '1', ' 已於綠界後台退刷 ');
  assert.equal(done.needsReview, false); assert.equal(done.settled.note, '已於綠界後台退刷');
  assert.deepEqual(db.audit.map((a) => [a[1], a[2]]), [[41, 'ecpay_payment_settled']]);
  assert.deepEqual((await E.unapplied(c)).map((p) => p.id), ['2']);
  await assert.rejects(E.settle(c, { id: 1 }, '1', '再一次'), { code: 'ECPAY_SETTLE_DONE' });
  db.table = false; // before 070: everything still waits, and settling says why it cannot
  assert.equal((await E.unapplied(c)).length, 2);
  await assert.rejects(E.settle(c, { id: 1 }, '2', '已退刷'), { code: 'ECPAY_SETTLE_UNAVAILABLE', status: 503 });
});
