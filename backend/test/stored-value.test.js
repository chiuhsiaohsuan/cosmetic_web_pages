'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SV = require('../services/stored-value');

// A small in-memory stand-in for the 091 tables (accounts, entries, topups, uses, plans).
function fakeDb({ ready = true } = {}) {
  const db = { accounts: new Map(), entries: [], topups: [], uses: new Map(), plans: [], audit: [], notices: [] };
  const c = {
    db,
    async query(sql, a = []) {
      if (!ready && /stored_value_/.test(sql)) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      if (sql.startsWith('SELECT user_id FROM stored_value_accounts LIMIT 0')) return [[]];
      if (sql.startsWith('INSERT INTO stored_value_accounts')) { if (!db.accounts.has(String(a[0]))) db.accounts.set(String(a[0]), { principal: 0, bonus: 0 }); return [{}]; }
      if (sql.startsWith('SELECT principal,bonus FROM stored_value_accounts')) { const r = db.accounts.get(String(a[0])); return [r ? [{ ...r }] : []]; }
      if (sql.startsWith('UPDATE stored_value_accounts SET principal=?')) { db.accounts.set(String(a[3]), { principal: a[0], bonus: a[1] }); return [{}]; }
      if (sql.startsWith('INSERT INTO stored_value_entries')) { db.entries.push({ user: String(a[0]), kind: a[1], principal: a[2], bonus: a[3], after: a[4] + a[5], order: a[6], topup: a[7], refund: a[8], note: a[9] }); return [{}]; }
      if (sql.startsWith('INSERT INTO stored_value_topups')) { const id = String(db.topups.length + 1); db.topups.push({ id, sql, args: a, status: /'paid'/.test(sql) ? 'paid' : 'started' }); return [{ insertId: id }]; }
      if (sql.startsWith('SELECT id FROM users')) return [[{ id: a[0] }]];
      if (sql.startsWith('SELECT id,name,pay_amount,bonus_amount FROM stored_value_plans')) return [db.plans.filter((p) => p.id === a[0])];
      if (sql.startsWith('INSERT INTO commerce_notifications')) { db.notices.push({ user: String(a[0]), key: a[1], kind: a[2], text: JSON.parse(a[3]).text }); return [{}]; }
      if (sql.startsWith('INSERT INTO member_notifications')) return [{}];
      if (sql.startsWith('INSERT INTO commerce_admin_audit')) { db.audit.push(a); return [{}]; }
      if (sql.includes('FROM stored_value_order_uses WHERE status=\'used\' AND order_id IN')) return [[...db.uses].filter(([id, u]) => a.includes(id) && u.status === 'used').map(([id, u]) => ({ order_id: id, ...u }))];
      if (sql.includes("FROM stored_value_order_uses WHERE order_id=? AND status='used' FOR UPDATE")) { const u = db.uses.get(String(a[0])); return [u && u.status === 'used' ? [{ user_id: u.user, ...u }] : []]; }
      if (sql.startsWith("UPDATE stored_value_order_uses SET status='returned'")) { db.uses.get(String(a[1])).status = 'returned'; return [{}]; }
      if (sql.includes('FROM stored_value_topups t WHERE merchant_trade_no=?')) return [db.topups.filter((t) => t.no === a[0]).map((t) => ({ ...t.row, status: t.status }))];
      if (sql.startsWith("UPDATE stored_value_topups SET status='paid'")) { db.topups.find((t) => t.row.id === a[7]).status = 'paid'; return [{}]; }
      if (sql.startsWith("UPDATE stored_value_topups SET status='awaiting_payment'")) { const t = db.topups.find((x) => x.row.id === a[a.length - 1]); t.status = 'awaiting_payment'; t.vAccount = a[3]; return [{}]; }
      if (sql.startsWith("UPDATE stored_value_topups SET status='failed'")) { db.topups.find((x) => x.row.id === a[a.length - 1]).status = 'failed'; return [{}]; }
      throw Error('unexpected SQL: ' + sql.slice(0, 120));
    },
  };
  return c;
}
const admin = { id: 1, role: 'admin' };

test('a use takes 本金 first and 贈送金 only once 本金 is used up', () => {
  assert.deepEqual(SV.split(10000, 1000, 5500), { principal: 5500, bonus: 0 });
  assert.deepEqual(SV.split(10000, 1000, 10500), { principal: 10000, bonus: 500 });
  assert.deepEqual(SV.split(10000, 1000, 11000), { principal: 10000, bonus: 1000 });
  assert.deepEqual(SV.split(10000, 1000, 20000), { principal: 10000, bonus: 1000 });
  assert.deepEqual(SV.split(0, 300, 200), { principal: 0, bonus: 200 });
  assert.deepEqual(SV.split(300, 0, 200), { principal: 200, bonus: 0 });
  // Rounding never takes more of either than there is, and always adds up.
  for (const [p, b, x] of [[1, 2, 2], [7, 3, 5], [3, 7, 9], [9999, 1, 9999]]) {
    const s = SV.split(p, b, x);
    assert.equal(s.principal + s.bonus, Math.min(x, p + b));
    assert.ok(s.principal <= p && s.bonus <= b && s.principal >= 0 && s.bonus >= 0);
  }
});

test('a refund gives the balance its share (本金 and 贈送金 each in proportion), cumulative refunds add up exactly', () => {
  const use = { principal: 3000, bonus: 300, used: 3300 };
  // Order 5000: 3300 from the balance, 1700 paid by card. Refund all: the balance gets 3300 back, the card 1700.
  assert.deepEqual(SV.refundShare(use, { paid: 5000, before: 0, amount: 5000 }), { principal: 3000, bonus: 300, wallet: 3300, cash: 1700 });
  // In three parts the shares add up to the same.
  const parts = [1000, 1333, 2667].reduce((acc, amount) => {
    const s = SV.refundShare(use, { paid: 5000, before: acc.before, amount });
    return { before: acc.before + amount, p: acc.p + s.principal, b: acc.b + s.bonus, cash: acc.cash + s.cash };
  }, { before: 0, p: 0, b: 0, cash: 0 });
  assert.deepEqual(parts, { before: 5000, p: 3000, b: 300, cash: 1700 });
  // An order not paid with the balance: everything as usual.
  assert.deepEqual(SV.refundShare(undefined, { paid: 5000, before: 0, amount: 800 }), { principal: 0, bonus: 0, wallet: 0, cash: 800 });
});

test('門市儲值 credits 本金 + 贈送金 at once; 退還儲值金 pays back the 本金 and forfeits the 贈送金', async () => {
  const c = fakeDb();
  c.db.plans.push({ id: '3', name: '儲 10,000 送 1,000', pay_amount: 10000, bonus_amount: 1000 });
  const r = await SV.shopTopup(c, admin, '7', { planId: '3', note: '現金' });
  assert.deepEqual(r.balance, { principal: 10000, bonus: 1000, total: 11000 });
  await SV.shopTopup(c, admin, '7', { payAmount: 500 });
  assert.deepEqual(await SV.balance(c, '7'), { principal: 10500, bonus: 1000, total: 11500 });
  await assert.rejects(SV.shopTopup(c, admin, '7', { payAmount: 500, bonusAmount: 600 }), { code: 'STORED_VALUE_AMOUNT_INVALID' });
  await assert.rejects(SV.shopTopup(c, admin, '7', { payAmount: '500' }), { code: 'STORED_VALUE_AMOUNT_INVALID' });
  await assert.rejects(SV.shopTopup(c, { id: 7, role: 'member' }, '7', { payAmount: 500 }), { code: 'ADMIN_REQUIRED' });
  await assert.rejects(SV.withdraw(c, admin, '7', { note: '' , expectedPrincipal: 10500, expectedBonus: 1000 }), { code: 'STORED_VALUE_NOTE_REQUIRED' });
  await assert.rejects(SV.withdraw(c, admin, '7', { note: '已轉帳退還', expectedPrincipal: 10000, expectedBonus: 1000 }), { code: 'STORED_VALUE_CHANGED' });
  const w = await SV.withdraw(c, admin, '7', { note: '已轉帳退還', expectedPrincipal: 10500, expectedBonus: 1000 });
  assert.deepEqual(w, { refundedPrincipal: 10500, forfeitedBonus: 1000 });
  assert.deepEqual(await SV.balance(c, '7'), { principal: 0, bonus: 0, total: 0 });
  assert.deepEqual(c.db.entries.map((e) => [e.kind, e.principal, e.bonus, e.after]), [['topup', 10000, 1000, 11000], ['topup', 500, 0, 11500], ['withdraw', -10500, -1000, 0]]);
  // The member is told each time: 入帳 with the new balance, 退還 with the 本金 refunded and the 贈送金 forfeited.
  assert.deepEqual(c.db.notices.map((n) => n.kind), ['stored_value_added', 'stored_value_added', 'stored_value_withdrawn']);
  assert.equal(c.db.notices[0].text, '儲值金已入帳 NT$ 11,000（含贈送金 NT$ 1,000），目前可用餘額 NT$ 11,000，可用於支付療程費用。');
  assert.equal(c.db.notices[1].text, '儲值金已入帳 NT$ 500，目前可用餘額 NT$ 11,500，可用於支付療程費用。');
  assert.equal(c.db.notices[2].text, '您的儲值金已辦理退還：剩餘本金 NT$ 10,500 將另行退還給您，贈送金 NT$ 1,000 不退還，目前餘額為 NT$ 0。');
});

test('a cancelled unpaid order gives back exactly what it took, once', async () => {
  const c = fakeDb();
  c.db.accounts.set('7', { principal: 100, bonus: 10 });
  c.db.uses.set('55', { user: '7', principal: 900, bonus: 90, status: 'used' });
  assert.deepEqual(await SV.returnForCancelled(c, '55'), { returned: 990 });
  assert.equal(await SV.returnForCancelled(c, '55'), null);
  assert.deepEqual(await SV.balance(c, '7'), { principal: 1000, bonus: 100, total: 1100 });
  assert.equal(c.db.entries[0].kind, 'spend_return');
  // Before 091 nothing happens.
  assert.equal(await SV.returnForCancelled(fakeDb({ ready: false }), '55'), null);
  assert.deepEqual(await SV.usesFor(fakeDb({ ready: false }), ['55']), new Map());
});

test('綠界 top-up: a number is kept, the paid notice credits once with the exact amount only', async () => {
  const c = fakeDb();
  const cfg = { mode: 'stage' };
  c.db.topups.push({ no: 'T1ABC', status: 'started', row: { id: '1', user_id: '7', pay_amount: 3000, bonus_amount: 200, method: 'ATM', created_at: '2026-12-30T01:00:00.000000Z' } });
  const issued = await SV.applyTopup(c, cfg, { MerchantTradeNo: 'T1ABC', RtnCode: '2', TradeAmt: '3000', BankCode: '812', vAccount: '9103522175887', ExpireDate: '2027/01/02' }, 'info');
  assert.equal(issued.status, 'awaiting_payment');
  assert.equal(issued.returnTo, '/member/stored-value');
  assert.equal((await SV.applyTopup(c, cfg, { MerchantTradeNo: 'T1ABC', RtnCode: '1', TradeAmt: '2999' }, 'notify')).reason, 'amount_mismatch');
  assert.deepEqual(await SV.balance(c, '7'), { principal: 0, bonus: 0, total: 0 });
  const paid = await SV.applyTopup(c, cfg, { MerchantTradeNo: 'T1ABC', RtnCode: '1', TradeAmt: '3000', PaymentDate: '2026/12/30 10:00:00' }, 'notify');
  assert.equal(paid.status, 'paid');
  assert.equal((await SV.applyTopup(c, cfg, { MerchantTradeNo: 'T1ABC', RtnCode: '1', TradeAmt: '3000' }, 'notify')).reason, 'already_recorded');
  assert.deepEqual(await SV.balance(c, '7'), { principal: 3000, bonus: 200, total: 3200 });
  assert.equal(c.db.entries.length, 1);
  assert.deepEqual(c.db.notices.map((n) => [n.kind, n.key]), [['stored_value_added', 'sv_topup:1']]);
  // A simulated payment counts on stage only.
  c.db.topups.push({ no: 'T2ABC', status: 'started', row: { id: '2', user_id: '7', pay_amount: 1000, bonus_amount: 0, method: 'Credit', created_at: '2026-12-30T01:00:00.000000Z' } });
  assert.equal((await SV.applyTopup(c, { mode: 'production' }, { MerchantTradeNo: 'T2ABC', RtnCode: '1', TradeAmt: '1000', SimulatePaid: '1' }, 'notify')).reason, 'simulated_ignored');
  assert.deepEqual(await SV.applyTopup(c, cfg, { MerchantTradeNo: 'T9NONE', RtnCode: '1' }, 'notify'), { known: false });
});

test('MerchantTradeNo of a top-up starts with T (orders use P) and stays within 20 letters and digits', () => {
  const no = SV.tradeNo('1234567', Date.UTC(2026, 11, 30));
  assert.match(no, /^T1234567[0-9A-Z]{1,12}$/);
  assert.ok(no.length <= 20);
});

test('儲值方案: amounts are checked before anything is written', async () => {
  const c = fakeDb();
  await assert.rejects(SV.savePlan(c, admin, { name: '', payAmount: 1000 }), { code: 'STORED_VALUE_PLAN_INVALID' });
  await assert.rejects(SV.savePlan(c, admin, { name: 'x', payAmount: 99 }), { code: 'STORED_VALUE_PLAN_INVALID' });
  await assert.rejects(SV.savePlan(c, admin, { name: 'x', payAmount: 1000, bonusAmount: 1001 }), { code: 'STORED_VALUE_PLAN_INVALID' });
  await assert.rejects(SV.savePlan(c, { id: 2, role: 'member' }, { name: 'x', payAmount: 1000 }), { code: 'ADMIN_REQUIRED' });
  await assert.rejects(SV.savePlan(fakeDb({ ready: false }), admin, { name: 'x', payAmount: 1000 }), { code: 'STORED_VALUE_SCHEMA_MISSING' });
});

test('儲值方案上架期間 (092): members see only plans inside the Taipei dates; 後台 sees all with 未開始 / 已結束; before 092 dates are refused', async () => {
  const log = [];
  const rows = [
    { id: 1, name: '常態', pay_amount: 10000, bonus_amount: 1000, is_active: 1, sort_order: 0, version: '1', startDate: null, endDate: null },
    { id: 2, name: '新年', pay_amount: 20000, bonus_amount: 3000, is_active: 1, sort_order: 1, version: '1', startDate: '2027-01-01', endDate: '2027-01-31' },
    { id: 3, name: '聖誕', pay_amount: 5000, bonus_amount: 500, is_active: 1, sort_order: 2, version: '1', startDate: '2026-12-01', endDate: '2026-12-25' }];
  const c = { async query(sql, a = []) {
    log.push({ sql, a });
    if (sql.startsWith('SELECT user_id FROM stored_value_accounts LIMIT 0')) return [[]];
    if (/FROM stored_value_plans WHERE is_active=1 AND \(start_date IS NULL OR start_date<=\?\) AND \(end_date IS NULL OR end_date>=\?\)/.test(sql))
      return [rows.filter((r) => (!r.startDate || r.startDate <= a[0]) && (!r.endDate || r.endDate >= a[1]))];
    if (/DATE_FORMAT\(start_date/.test(sql)) return [rows];
    if (sql.startsWith('INSERT INTO stored_value_plans')) return [{ insertId: 9 }];
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  } };
  // 2026-12-31 20:00 Taipei = 2026-12-31 12:00 UTC: 新年 has not started, 聖誕 has ended.
  const now = new Date('2026-12-31T12:00:00Z');
  assert.deepEqual((await SV.plans(c, { now })).map((p) => p.name), ['常態']);
  assert.deepEqual(log.at(-1).a, ['2026-12-31', '2026-12-31']);
  assert.deepEqual((await SV.plans(c, { all: true, now })).map((p) => [p.name, p.period, p.startDate, p.endDate]),
    [['常態', 'current', null, null], ['新年', 'upcoming', '2027-01-01', '2027-01-31'], ['聖誕', 'ended', '2026-12-01', '2026-12-25']]);
  // 2027-01-01 00:30 Taipei is still 2026-12-31 in UTC: 新年 is on sale.
  assert.deepEqual((await SV.plans(c, { now: new Date('2026-12-31T16:30:00Z') })).map((p) => p.name), ['常態', '新年']);
  const admin = { id: 1, role: 'admin' };
  await SV.savePlan(c, admin, { name: '春節', payAmount: 10000, bonusAmount: 2000, startDate: '2027-02-01', endDate: '2027-02-10' });
  assert.match(log.at(-1).sql, /start_date,end_date/);
  assert.deepEqual(log.at(-1).a.slice(5, 7), ['2027-02-01', '2027-02-10']);
  await assert.rejects(SV.savePlan(c, admin, { name: 'x', payAmount: 1000, startDate: '2027-02-10', endDate: '2027-02-01' }), /結束日期不可早於開始日期/);
  await assert.rejects(SV.savePlan(c, admin, { name: 'x', payAmount: 1000, startDate: '2027-02-30' }), /開始日期格式不正確/);
  const noCol = Object.assign(Error("Unknown column 'start_date' in 'field list'"), { code: 'ER_BAD_FIELD_ERROR' });
  const old = { async query(sql) {
    if (sql.startsWith('SELECT user_id FROM stored_value_accounts LIMIT 0')) return [[]];
    if (/start_date/.test(sql)) throw noCol;
    if (sql.startsWith('SELECT id,name,pay_amount')) return [[rows[0]]];
    if (sql.startsWith('INSERT INTO stored_value_plans')) return [{ insertId: 9 }];
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  } };
  assert.deepEqual((await SV.plans(old, { now })).map((p) => [p.name, p.period]), [['常態', 'current']]);
  assert.deepEqual(await SV.savePlan(old, admin, { name: '常態', payAmount: 10000 }), { id: '9' });
  await assert.rejects(SV.savePlan(old, admin, { name: 'x', payAmount: 1000, endDate: '2027-01-31' }), { code: 'STORED_VALUE_PERIOD_SCHEMA_MISSING' });
});

test('療程頁的儲值方案 (public): only plans on sale today, without version, sort order or flags; nothing before 091', async () => {
  const rows = [
    { id: 1, name: '常態', pay_amount: 10000, bonus_amount: 1500, is_active: 1, sort_order: 0, version: '4', startDate: null, endDate: null },
    { id: 2, name: '新年', pay_amount: 20000, bonus_amount: 3000, is_active: 1, sort_order: 1, version: '1', startDate: '2027-01-01', endDate: '2027-01-31' }];
  const c = { async query(sql, a = []) {
    if (sql.startsWith('SELECT user_id FROM stored_value_accounts LIMIT 0')) return [[]];
    if (/FROM stored_value_plans WHERE is_active=1 AND /.test(sql)) return [rows.filter((r) => (!r.startDate || r.startDate <= a[0]) && (!r.endDate || r.endDate >= a[1]))];
    throw Error('unexpected SQL: ' + sql.slice(0, 80));
  } };
  assert.deepEqual(await SV.publicPlans(c, { now: new Date('2026-12-31T12:00:00Z') }), [{ id: '1', name: '常態', payAmount: 10000, bonusAmount: 1500, endDate: null }]);
  assert.deepEqual((await SV.publicPlans(c, { now: new Date('2027-01-05T04:00:00Z') })).map((p) => [p.name, p.endDate]), [['常態', null], ['新年', '2027-01-31']]);
  const before091 = { async query() { throw Object.assign(Error("Table 'stored_value_accounts' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await SV.publicPlans(before091), []);
});
