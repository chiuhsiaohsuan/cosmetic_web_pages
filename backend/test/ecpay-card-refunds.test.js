'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const S = require('../services/commerce-store'), O = require('../services/commerce-orders'), E = require('../services/ecpay-payments');
const R = require('../services/ecpay-card-refunds');

// ECPay's published stage 金流 merchant (not a secret).
const env = { ECPAY_CARD_REFUND_ENABLED: 'true', ECPAY_PAYMENT_ENABLED: 'true', ECPAY_PAYMENT_ENV: 'stage', ECPAY_PAYMENT_MERCHANT_ID: '3002607',
  ECPAY_PAYMENT_HASH_KEY: 'pwFHCqoQZGmho4w6', ECPAY_PAYMENT_HASH_IV: 'EkRm7iFT261dpevs', ECPAY_PAYMENT_API_BASE: 'http://localhost:4300', FRONTEND_URL: 'http://localhost:4300' };
const cfg = E.config(env);
const admin = { id: 1, role: 'admin' };
const noon = () => new Date('2026-12-16T04:00:00Z'); // 12:00 Taipei

// In-memory rows for the queries the service sends.
function world({ goods = '500.00', shipping = 60, paid = 560, group = null, attempts = [] } = {}) {
  const db = { refund: { id: '7', order_id: '42', status: 'requested', goods_amount: goods, shipping_amount: shipping },
    payment: { id: '3', merchant_trade_no: 'P42ABC123', trade_no: '2612161200001', amount: paid, choose_payment: 'Credit', simulated: 0 },
    group, attempts: attempts.map((a) => ({ ...a })) };
  const c = { async query(sql, a = []) {
    if (/FROM commerce_refunds WHERE id=\?$/.test(sql)) return [[{ order_id: db.refund.order_id }]];
    if (/FROM commerce_refunds WHERE id=\? FOR UPDATE/.test(sql)) return [[db.refund]];
    if (/FROM ecpay_card_refunds WHERE refund_id=\? FOR UPDATE/.test(sql)) return [[db.attempts.find((x) => x.refund_id === a[0])].filter(Boolean)];
    if (/FROM order_payment_groups/.test(sql)) return [[db.group ? { group_id: db.group } : undefined].filter(Boolean)];
    if (/FROM ecpay_payments/.test(sql)) return [[db.payment].filter(Boolean)];
    if (/SUM\(amount\)/.test(sql)) return [[{ total: db.attempts.filter((x) => x.payment_id === a[0] && ['sending', 'done'].includes(x.status) && x.refund_id !== db.refund.id).reduce((s, x) => s + x.amount, 0) }]];
    if (/^INSERT INTO ecpay_card_refunds/.test(sql)) { db.attempts.push({ id: String(db.attempts.length + 1), refund_id: a[0], payment_id: a[1], amount: a[2], status: 'sending' }); return [{}]; }
    if (/^UPDATE ecpay_card_refunds SET status='sending'/.test(sql)) { Object.assign(db.attempts.find((x) => x.id === a[4]), { status: 'sending', amount: a[1] }); return [{}]; }
    if (/^UPDATE ecpay_card_refunds SET status=\?/.test(sql)) { Object.assign(db.attempts.find((x) => x.refund_id === a[5]), { status: a[0], actions: a[1], rtn_code: a[2], rtn_msg: a[3] }); return [{}]; }
    if (/stored_value_/.test(sql)) return [[]]; // 儲值金 (091): none here
    throw Error('unexpected ' + sql);
  } };
  return { db, c };
}
function stubs(t, c) {
  const saved = { transaction: S.transaction, locked: S.locked, decide: O.decideRefund };
  const decided = [];
  S.transaction = async (_pool, fn) => fn(c);
  S.locked = async () => ({});
  O.decideRefund = async (_c, actor, id, body) => { decided.push({ id, body }); return { refundId: id, status: 'approved', recovered: 0, debt: 0 }; };
  t.after(() => { S.transaction = saved.transaction; S.locked = saved.locked; O.decideRefund = saved.decide; });
  return decided;
}
// A fake DoAction that answers each Action in turn and records what was asked.
function ecpay(answers) {
  const asked = [];
  const fetchImpl = async (url, init) => {
    const f = Object.fromEntries(new URLSearchParams(init.body));
    asked.push(f);
    assert.equal(url, 'https://payment-stage.ecpay.com.tw/CreditDetail/DoAction');
    assert.ok(E.verify(cfg, f), 'signed with CheckMacValue');
    const a = answers[f.Action];
    if (a === 'down') throw Error('ECONNRESET');
    return { ok: true, status: 200, text: async () => new URLSearchParams({ MerchantID: '3002607', MerchantTradeNo: f.MerchantTradeNo, TradeNo: f.TradeNo, RtnCode: a ? '1' : '10200047', RtnMsg: a ? '成功' : '交易狀態不符' }).toString() };
  };
  return { asked, fetchImpl };
}

test('answers: key=value and "1|OK"; a wrong merchant or a bad CheckMacValue is unreadable', () => {
  assert.deepEqual(R.parseAnswer(cfg, 'MerchantID=3002607&RtnCode=1&RtnMsg=OK'), { code: 1, msg: 'OK' });
  assert.deepEqual(R.parseAnswer(cfg, '1|OK'), { code: 1, msg: 'OK' });
  assert.deepEqual(R.parseAnswer(cfg, '0|error_overDate'), { code: 0, msg: 'error_overDate' });
  assert.equal(R.parseAnswer(cfg, 'MerchantID=9&RtnCode=1'), null);
  assert.equal(R.parseAnswer(cfg, 'RtnCode=1&CheckMacValue=' + 'A'.repeat(64)), null);
  assert.equal(R.parseAnswer(cfg, '<html>'), null);
});
test('20:15–20:30 Taipei is ECPay closing time', () => {
  assert.equal(R.closingWindow(new Date('2026-12-16T12:14:59Z')), false);
  assert.equal(R.closingWindow(new Date('2026-12-16T12:15:00Z')), true);
  assert.equal(R.closingWindow(new Date('2026-12-16T12:29:59Z')), true);
  assert.equal(R.closingWindow(new Date('2026-12-16T12:30:00Z')), false);
});
test('switched off unless ECPAY_CARD_REFUND_ENABLED=true and 綠界金流 is configured', async () => {
  assert.equal(R.enabled(env), true);
  assert.equal(R.enabled({ ...env, ECPAY_CARD_REFUND_ENABLED: '1' }), false);
  assert.equal(R.enabled({ ...env, ECPAY_PAYMENT_ENABLED: 'false' }), false);
  await assert.rejects(R.refund({}, admin, '7', { env: { ...env, ECPAY_CARD_REFUND_ENABLED: '' } }), { code: 'CARD_REFUND_DISABLED' });
  await assert.rejects(R.refund({}, { id: 2, role: 'member' }, '7', { env }), { status: 403 });
});
test('a closed trade: R for the refund amount, then the 退款 is approved with 綠界刷退 + trade number', async (t) => {
  const { db, c } = world({ goods: '300.00', shipping: 0, paid: 560 });
  const decided = stubs(t, c);
  const { asked, fetchImpl } = ecpay({ R: true });
  const r = await R.refund({}, admin, '7', { env, fetchImpl, now: noon });
  assert.deepEqual(asked.map((f) => [f.Action, f.TotalAmount, f.MerchantTradeNo, f.TradeNo]), [['R', '300', 'P42ABC123', '2612161200001']]);
  assert.equal(db.attempts[0].status, 'done');
  assert.deepEqual(decided, [{ id: '7', body: { approved: true, refundReference: '綠界刷退 2612161200001' } }]);
  assert.equal(r.cardRefund.actions, 'R');
});
test('the whole trade before ECPay closed it: R refused, N releases the authorisation', async (t) => {
  const { db, c } = world();
  stubs(t, c);
  const { asked, fetchImpl } = ecpay({ R: false, N: true });
  await R.refund({}, admin, '7', { env, fetchImpl, now: noon });
  assert.deepEqual(asked.map((f) => f.Action), ['R', 'N']);
  assert.equal(db.attempts[0].actions, 'RN');
});
test('the whole trade in 要關帳: R and N refused, E then N', async (t) => {
  const { db, c } = world();
  stubs(t, c);
  const asked = [];
  let n = 0; const answers = { R: false, E: true };
  const seq = async (url, init) => { const f = Object.fromEntries(new URLSearchParams(init.body)); asked.push(f);
    const ok = f.Action === 'N' ? n++ > 0 : answers[f.Action];
    return { ok: true, status: 200, text: async () => `${ok ? 1 : 0}|${ok ? 'OK' : 'refused'}` }; };
  await R.refund({}, admin, '7', { env, fetchImpl: seq, now: noon });
  assert.deepEqual(asked.map((f) => f.Action), ['R', 'N', 'E', 'N']);
  assert.equal(db.attempts[0].status, 'done');
});
test('a partial refund before the trade is closed is refused (no N: that would drop the whole payment)', async (t) => {
  const { db, c } = world({ goods: '100.00', shipping: 0 });
  const decided = stubs(t, c);
  const { asked, fetchImpl } = ecpay({ R: false, N: true });
  await assert.rejects(R.refund({}, admin, '7', { env, fetchImpl, now: noon }), (e) => e.code === 'CARD_REFUND_REFUSED' && /交易狀態不符/.test(e.message) && /明天再試/.test(e.message));
  assert.deepEqual(asked.map((f) => f.Action), ['R']);
  assert.equal(db.attempts[0].status, 'failed');
  assert.equal(decided.length, 0);
});
test('no answer from ECPay: left as sending, never sent again; the admin settles it by hand', async (t) => {
  const { db, c } = world();
  const decided = stubs(t, c);
  const { asked, fetchImpl } = ecpay({ R: 'down' });
  await assert.rejects(R.refund({}, admin, '7', { env, fetchImpl, now: noon }), { code: 'CARD_REFUND_OUTCOME_UNKNOWN' });
  assert.equal(db.attempts[0].status, 'sending');
  await assert.rejects(R.refund({}, admin, '7', { env, fetchImpl, now: noon }), { code: 'CARD_REFUND_OUTCOME_UNKNOWN' });
  assert.equal(asked.length, 1);
  assert.equal(decided.length, 0);
});
test('refunded on the card but the approval fails: says the money is back; the next try approves only', async (t) => {
  const { db, c } = world();
  const decided = stubs(t, c);
  O.decideRefund = async () => { throw Object.assign(Error('點數保留中'), { status: 409 }); };
  const { asked, fetchImpl } = ecpay({ R: true });
  await assert.rejects(R.refund({}, admin, '7', { env, fetchImpl, now: noon }), (e) => e.code === 'CARD_REFUND_APPROVAL_PENDING' && /已刷退 NT\$ 560/.test(e.message) && /點數保留中/.test(e.message) && /不會重複刷退/.test(e.message));
  assert.equal(db.attempts[0].status, 'done');
  O.decideRefund = async (_c, _a, id) => { decided.push(id); return { refundId: id, status: 'approved' }; };
  await R.refund({}, admin, '7', { env, fetchImpl, now: noon });
  assert.equal(asked.length, 1, 'ECPay asked once');
  assert.deepEqual(decided, ['7']);
});
test('already refunded on the card but not yet approved: approves without asking ECPay again', async (t) => {
  const { c } = world({ attempts: [{ id: '1', refund_id: '7', payment_id: '3', amount: 560, status: 'done', actions: 'R' }] });
  const decided = stubs(t, c);
  const { asked, fetchImpl } = ecpay({});
  await R.refund({}, admin, '7', { env, fetchImpl, now: noon });
  assert.equal(asked.length, 0);
  assert.equal(decided.length, 1);
});
test('a failed attempt may be tried again; refusals: not a card, over the trade, cents, closing time', async (t) => {
  const w = world({ attempts: [{ id: '1', refund_id: '7', payment_id: '3', amount: 560, status: 'failed' }] });
  stubs(t, w.c);
  await R.refund({}, admin, '7', { env, fetchImpl: ecpay({ R: true }).fetchImpl, now: noon });
  assert.equal(w.db.attempts[0].status, 'done');

  const atm = world(); atm.db.payment.choose_payment = 'ATM'; S.transaction = async (_p, fn) => fn(atm.c);
  await assert.rejects(R.refund({}, admin, '7', { env, now: noon }), { code: 'CARD_REFUND_NOT_CARD' });
  const over = world({ attempts: [{ id: '1', refund_id: '6', payment_id: '3', amount: 100, status: 'done' }] }); S.transaction = async (_p, fn) => fn(over.c);
  await assert.rejects(R.refund({}, admin, '7', { env, now: noon }), (e) => e.code === 'CARD_REFUND_AMOUNT' && /560/.test(e.message));
  const cents = world({ goods: '99.50' }); S.transaction = async (_p, fn) => fn(cents.c);
  await assert.rejects(R.refund({}, admin, '7', { env, now: noon }), { code: 'CARD_REFUND_AMOUNT' });
  const late = world(); S.transaction = async (_p, fn) => fn(late.c);
  await assert.rejects(R.refund({}, admin, '7', { env, now: () => new Date('2026-12-16T12:20:00Z') }), { code: 'CARD_REFUND_CLOSING' });
  assert.equal(late.db.attempts.length, 0);
});

test('退款審核 list: a part of a card payment made today can be refunded online from the next day (Taipei)', async () => {
  const { db, c } = world({ goods: '200.00', shipping: 0, paid: 560 });
  db.payment.paid_at = '2026-12-16T01:00:00.000000Z'; // 09:00 Taipei, today
  const late = new Date('2026-12-16T15:30:00Z'); // 23:30 Taipei, still the payment day
  assert.deepEqual([...await R.retryDays(c, [db.refund], late)], [['7', '2026-12-17']]);
  assert.equal((await R.retryDays(c, [db.refund], new Date('2026-12-16T16:00:00Z'))).size, 0, 'the next day in Taipei');
  assert.equal((await R.retryDays(c, [{ ...db.refund, goods_amount: '500.00', shipping_amount: 60 }], noon())).size, 0, 'the whole payment: N works the same day');
  assert.equal((await R.retryDays(c, [{ ...db.refund, status: 'approved' }], noon())).size, 0);
  db.payment.choose_payment = 'ATM';
  assert.equal((await R.retryDays(c, [db.refund], noon())).size, 0, 'not a card');
});
