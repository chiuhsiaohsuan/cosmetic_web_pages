'use strict';
// 付款方式 (schema 068): the admin's switches, what the environment allows, and 超商取貨付款 marked paid at pickup.
const test = require('node:test');
const assert = require('node:assert/strict');
const PS = require('../services/payment-settings');
const O = require('../services/commerce-orders');

// ECPay's public stage merchants; not secrets.
const PAY = { ECPAY_PAYMENT_ENABLED: 'true', ECPAY_PAYMENT_ENV: 'stage', ECPAY_PAYMENT_MERCHANT_ID: '3002607',
  ECPAY_PAYMENT_HASH_KEY: 'pwFHCqoQZGmho4w6', ECPAY_PAYMENT_HASH_IV: 'EkRm7iFT261dpevs',
  ECPAY_PAYMENT_API_BASE: 'https://api.example.test', FRONTEND_URL: 'https://shop.example.test', ECPAY_PAYMENT_METHODS: 'Credit,ATM' };
const LOGISTICS = { ECPAY_LOGISTICS_ENABLED: 'true', ECPAY_LOGISTICS_ENV: 'stage', ECPAY_LOGISTICS_MERCHANT_ID: '2000933',
  ECPAY_LOGISTICS_HASH_KEY: 'XBERn1YOvpM9nfZc', ECPAY_LOGISTICS_HASH_IV: 'h1ONHk4P4yqbl5LK',
  ECPAY_LOGISTICS_API_BASE: 'https://api.example.test', FRONTEND_URL: 'https://shop.example.test',
  ECPAY_SENDER_NAME: '測試寄件', ECPAY_SENDER_CELLPHONE: '0912345678', ECPAY_SENDER_ZIP: '100', ECPAY_SENDER_ADDRESS: '臺北市中正區測試路一段一號' };

// A table of switches (or none: before 068).
function store({ missing = false, rows = [] } = {}) {
  const db = { rows: rows.map((r) => ({ version: '1', ...r })), log: [] };
  db.c = {
    async query(sql, a = []) {
      db.log.push(sql);
      if (missing) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      if (sql.startsWith('SELECT method,enabled')) return [db.rows.map((r) => ({ ...r }))];
      if (sql.startsWith('SELECT enabled,CAST(version')) return [[db.rows.find((r) => r.method === a[0])].filter(Boolean)];
      if (sql.startsWith('UPDATE payment_method_settings')) { const r = db.rows.find((x) => x.method === a[2]); Object.assign(r, { enabled: a[0], updated_by: a[1], version: String(Number(r.version) + 1) }); return [{ affectedRows: 1 }]; }
      if (sql.startsWith('INSERT INTO payment_method_settings')) { db.rows.push({ method: a[0], enabled: a[1], updated_by: a[2], version: '1' }); return [{ affectedRows: 1 }]; }
      throw Error('unexpected sql: ' + sql);
    },
  };
  return db;
}
const admin = { id: 1, role: 'admin' };

test('defaults: everything on except 超商取貨付款; before 068 the defaults hold and nothing can be changed', async () => {
  assert.deepEqual((await PS.read(store().c)).enabled, { bank_transfer: true, Credit: true, ATM: true, CVS: true, cash_on_delivery: false });
  const before = await PS.read(store({ missing: true }).c);
  assert.equal(before.ready, false); assert.equal(before.enabled.bank_transfer, true);
  await assert.rejects(PS.update(store({ missing: true }).c, admin, { method: 'CVS', enabled: false }), { code: 'PAYMENT_SETTINGS_SCHEMA_MISSING', status: 503 });
});

test('effective: a switch narrows what the environment allows; it never opens what the environment has closed', async () => {
  const env = { ...PAY, ...LOGISTICS };
  assert.deepEqual(await PS.effective(store().c, env), { bankTransfer: true, online: ['Credit', 'ATM'], cashOnDelivery: false });
  const on = store({ rows: [{ method: 'cash_on_delivery', enabled: 1 }, { method: 'ATM', enabled: 0 }, { method: 'bank_transfer', enabled: 0 }] });
  assert.deepEqual(await PS.effective(on.c, env), { bankTransfer: false, online: ['Credit'], cashOnDelivery: true });
  assert.deepEqual(await PS.effective(on.c, {}), { bankTransfer: false, online: [], cashOnDelivery: false }, '綠界 off in the environment');
  const view = await PS.adminView(on.c, PAY);
  assert.deepEqual(view.items.map((x) => [x.method, x.enabled, x.available, x.active]),
    [['bank_transfer', false, true, false], ['Credit', true, true, true], ['ATM', false, true, false], ['CVS', true, false, false], ['cash_on_delivery', true, false, false]]);
  assert.match(view.items.find((x) => x.method === 'CVS').reason, /ECPAY_PAYMENT_METHODS/);
  assert.match(view.items.find((x) => x.method === 'cash_on_delivery').reason, /綠界物流未啟用/);
  assert.doesNotMatch(JSON.stringify(view), /pwFHCqoQZGmho4w6|XBERn1YOvpM9nfZc/, 'no keys in the view');
});

test('update: admin only, known methods and booleans only, and the version read must still be current', async () => {
  const db = store();
  await assert.rejects(PS.update(db.c, { id: 2, role: 'member' }, { method: 'CVS', enabled: false }), { status: 403 });
  for (const bad of [{ method: 'Cash', enabled: false }, { method: 'CVS', enabled: 'no' }, { method: 'CVS', enabled: false, extra: 1 }, { method: 'CVS', enabled: false, version: 'x' }])
    await assert.rejects(PS.update(db.c, admin, bad), { code: 'PAYMENT_SETTING_INVALID' });
  await PS.update(db.c, admin, { method: 'cash_on_delivery', enabled: true, version: null });
  assert.deepEqual(db.rows.map((r) => [r.method, r.enabled, r.version]), [['cash_on_delivery', 1, '1']]);
  await assert.rejects(PS.update(db.c, admin, { method: 'cash_on_delivery', enabled: false, version: null }), { code: 'PAYMENT_SETTING_CONFLICT' });
  await PS.update(db.c, admin, { method: 'cash_on_delivery', enabled: false, version: '1' });
  assert.deepEqual([db.rows[0].enabled, db.rows[0].version], [0, '2']);
});

test('markCollected: an unpaid 取貨付款 order becomes 已付款 at the pickup time (status unchanged); anything else is left alone', async () => {
  const run = async (order) => {
    const db = { order: { id: 41, user_id: 5, payment_method: 'cash_on_delivery', payment_status: '未付款', order_status: '已出貨', ...order }, writes: [] };
    const c = { async query(sql, a = []) {
      if (sql.startsWith('SELECT * FROM orders')) return [[{ ...db.order }]];
      db.writes.push([sql.split(/[ (]/).slice(0, 3).join(' '), a]);
      return [{ affectedRows: 1 }];
    } };
    return { applied: await O.markCollected(c, 41, '2026-12-11 01:30:00.000'), writes: db.writes };
  };
  const ok = await run({});
  assert.equal(ok.applied, true);
  assert.deepEqual(ok.writes.slice(0, 2), [['UPDATE orders SET', ['2026-12-11 01:30:00.000', 41]], ['UPDATE commerce_order_terms SET', ['2026-12-11 01:30:00.000', 41]]]);
  assert.ok(ok.writes.some(([s, a]) => s === 'INSERT INTO commerce_notifications' && a.includes('payment_confirmed')));
  for (const other of [{ payment_method: 'bank_transfer' }, { payment_status: '已付款' }, { order_status: '已取消' }]) {
    const r = await run(other);
    assert.deepEqual([r.applied, r.writes], [false, []]);
  }
});

test('棄單控管: counts unclaimed 取貨付款 returns of the same account, mobile or e-mail within a year', async () => {
  const rows = [
    { user_id: 5, receiver_phone: '0911111111', receiver_email: 'a@example.test', payment_method: 'cash_on_delivery', order_status: '已取消', cancel_reason: PS.COD_RETURN_REASON },
    { user_id: 9, receiver_phone: '0922222222', receiver_email: '', payment_method: 'cash_on_delivery', order_status: '已取消', cancel_reason: PS.COD_RETURN_REASON },
    { user_id: 5, receiver_phone: '0911111111', receiver_email: '', payment_method: 'cash_on_delivery', order_status: '已取消', cancel_reason: '不要了' },
  ];
  let seen;
  const c = { async query(sql, a) {
    seen = sql;
    return [[{ n: rows.filter((o) => o.payment_method === 'cash_on_delivery' && o.order_status === '已取消' && o.cancel_reason === a[0]
      && (o.user_id === a[1] || o.receiver_phone === a[2] || (a[3] && o.receiver_email === a[3]))).length }]];
  } };
  assert.match(seen ?? '', /^$/);
  assert.equal(await PS.codReturns(c, { userId: 5, phone: '0900000000', email: '' }), 1, 'own account; a member cancellation is not a return');
  assert.equal(await PS.codReturns(c, { userId: 77, phone: '0922222222', email: 'x@example.test' }), 1, 'a guest with the same mobile');
  assert.equal(await PS.codReturns(c, { userId: 78, phone: '0933333333', email: '' }), 0, 'an empty e-mail never matches');
  assert.match(seen, /INTERVAL 365 DAY/);
  assert.equal(PS.COD_RETURN_LIMIT, 2);
  assert.equal(require('../services/payment-settings').COD_RETURN_REASON, '超商取貨付款未取件，包裹已退回');
});
