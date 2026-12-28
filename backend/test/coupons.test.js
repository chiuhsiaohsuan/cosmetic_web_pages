'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../services/coupons');
const P = require('../services/commerce-policy');

const NOW = new Date('2026-12-10T04:00:00.000Z');
const coupon = (x = {}) => ({
  id: '7', name: '聖誕折 100', kind: 'code', code: 'XMAS2026', auto_issue: 'none', audience: 'all', discount_type: 'amount',
  amount_off: 100, percent_off_bps: null, max_discount: null, min_amount: null, valid_days: null, total_limit: null, per_buyer_limit: null,
  starts_at: '2026-12-01T00:00:00.000000Z', ends_at: '2027-01-01T00:00:00.000000Z', is_enabled: 1, version: '1', ...x,
});
/** A connection that answers the coupon queries from plain arrays and records every write. */
function conn({ coupons = [coupon()], given = [], redemptions = [], orders = 0, users = [] } = {}) {
  const writes = [];
  return {
    writes,
    async query(sql, args = []) {
      if (sql.includes('FROM coupons c WHERE c.code=?')) return [[coupons.find((x) => x.code === args[0])].filter(Boolean)];
      if (sql.includes('FROM coupons c WHERE c.id=?')) return [[coupons.find((x) => x.id === String(args[0]))].filter(Boolean)];
      if (sql.includes("FROM coupons c WHERE c.kind='member' AND c.auto_issue=?"))
        return [coupons.filter((x) => x.kind === 'member' && x.auto_issue === args[0] && x.is_enabled).slice(0, 1)];
      if (sql.includes('FROM member_coupons m WHERE m.id=? AND m.user_id=?'))
        return [given.filter((x) => x.id === args[0] && x.user_id === args[1])];
      if (sql.includes("FROM orders WHERE user_id=? AND order_status<>'已取消'")) return [[{ n: orders }]];
      if (sql.includes('FROM coupon_redemptions WHERE coupon_id=?')) {
        const live = redemptions.filter((r) => r.coupon_id === args[1] && r.status === 'active');
        return [[{ total: live.length, mine: live.filter((r) => r.buyer_key === args[0]).length }]];
      }
      if (sql.includes('FROM coupon_redemptions WHERE order_id=?')) return [redemptions.filter((r) => r.order_id === args[0] && r.status === 'active')];
      if (sql.startsWith('SELECT u.id FROM users u')) return [users];
      writes.push([sql.replace(/\s+/g, ' ').trim(), args]);
      if (sql.startsWith('INSERT INTO member_coupons')) {
        if (given.some((g) => g.issue_key === args[2])) throw Object.assign(Error('dup'), { code: 'ER_DUP_ENTRY' });
        given.push({ issue_key: args[2] });
        return [{ insertId: given.length }];
      }
      if (sql.startsWith('UPDATE member_coupons')) return [{ affectedRows: 1 }];
      return [{ affectedRows: 1 }];
    },
  };
}
const check = (c, x = {}) => C.evaluate(c, { owner: '5', member: true, phone: '0912345678', req: { code: 'XMAS2026' }, goodsCents: 150000n, shippingCents: 6000n, now: NOW, ...x });

test('a typed code is upper-cased; anything but { code } or { memberCouponId } is refused', () => {
  assert.deepEqual(C.request({ code: ' xmas2026 ' }), { code: 'XMAS2026' });
  assert.deepEqual(C.request({ memberCouponId: '12' }), { memberCouponId: '12' });
  assert.equal(C.request(undefined), null);
  for (const bad of [{ code: 'ab' }, { code: 'XMAS-2026' }, { memberCouponId: '0' }, { code: 'XMAS2026', memberCouponId: '1' }, 'XMAS2026'])
    assert.throws(() => C.request(bad), (e) => e.status === 400);
});

test('the coupon comes off after 滿額, spread over the lines in whole NT$; never more than the goods', () => {
  const r = P.pricing(['1000.00', '500.00', '333.00'], '60.00', 0, 10000n, null, 25000n);
  assert.equal(r.promotionDiscount, '100.00');
  assert.equal(r.couponDiscount, '250.00');
  assert.equal(r.subtotal, '1483.00');
  assert.equal(r.total, '1543.00');
  assert.deepEqual(r.itemPaidAmounts, ['809.00', '405.00', '269.00']);
  assert.equal(r.itemPaidAmounts.reduce((n, x) => n + Number(x), 0), 1483);
  const all = P.pricing(['100.00'], '60.00', 0, 0n, null, 50000n);
  assert.equal(all.couponDiscount, '100.00');
  assert.equal(all.total, '60.00');
  // No coupon: the pricing is exactly what it was before 063.
  assert.deepEqual(P.pricing(['100.00'], '0.00'), P.pricing(['100.00'], '0.00', 0, 0n, null, 0n));
  assert.throws(() => P.pricing(['100.00'], '0.00', 0, 0n, null, 150n), (e) => e.code === 'DISCOUNT_INVALID');
});

test('amount, percent (with cap) and free shipping coupons price as set', async () => {
  let r = await check(conn());
  assert.equal(r.ok, true);
  assert.equal(r.applied.discountCents, 10000n);
  assert.equal(r.applied.buyerKey, 'u:5');
  r = await check(conn({ coupons: [coupon({ discount_type: 'percent', amount_off: null, percent_off_bps: 1500 })] }));
  assert.equal(r.applied.discountCents, 22500n); // 15% of NT$1,500
  r = await check(conn({ coupons: [coupon({ discount_type: 'percent', amount_off: null, percent_off_bps: 1500, max_discount: 200 })] }));
  assert.equal(r.applied.discountCents, 20000n);
  r = await check(conn({ coupons: [coupon({ discount_type: 'free_shipping', amount_off: null })] }));
  assert.equal(r.applied.discountCents, 0n);
  assert.equal(r.applied.shippingWaivedCents, 6000n);
  r = await check(conn({ coupons: [coupon({ discount_type: 'free_shipping', amount_off: null })] }), { shippingCents: 0n });
  assert.deepEqual(r, { ok: false, message: '這筆訂單已免運費，不需要使用免運券' });
});

test('a code that is off, outside its dates, for members only, under its minimum or used up is refused with the reason', async () => {
  assert.equal((await check(conn({ coupons: [coupon({ is_enabled: 0 })] }))).message, '查無此優惠代碼，或已過期');
  assert.equal((await check(conn({ coupons: [coupon({ ends_at: '2026-12-10T03:00:00.000000Z' })] }))).message, '查無此優惠代碼，或已過期');
  assert.equal((await check(conn(), { req: { code: 'NOPE1' } })).message, '查無此優惠代碼，或已過期');
  assert.equal((await check(conn({ coupons: [coupon({ audience: 'members' })] }), { member: false })).message, '此優惠代碼限會員使用，請先登入會員');
  assert.equal((await check(conn({ coupons: [coupon({ min_amount: 2000 })] }))).message, '商品金額（行銷活動折扣後）未達 NT$2,000，無法使用');
  const used = [{ coupon_id: '7', status: 'active', buyer_key: 'u:9' }, { coupon_id: '7', status: 'released', buyer_key: 'u:5' }];
  assert.equal((await check(conn({ coupons: [coupon({ total_limit: 1 })], redemptions: used }))).message, '此優惠代碼已兌換完畢');
  assert.equal((await check(conn({ coupons: [coupon({ total_limit: 2 })], redemptions: used }))).ok, true, 'a released use does not count');
  assert.equal((await check(conn({ coupons: [coupon({ per_buyer_limit: 1 })], redemptions: [{ coupon_id: '7', status: 'active', buyer_key: 'u:5' }] }))).message, '您已使用過此優惠代碼');
  // A guest is counted by the phone number, whatever guest row the checkout used.
  const guest = await check(conn(), { member: false, owner: '77', phone: '0912-345-678' });
  assert.equal(guest.applied.buyerKey, C.buyerKey('88', false, '0912345678'));
});

test('a member coupon is the member\'s own, unused, within its days, still on; a 首購券 only before the first order', async () => {
  const mc = (x = {}) => ({ id: '3', user_id: '5', coupon_id: '8', source: 'birthday', status: 'available', valid_from: '2026-12-01T00:00:00.000000Z', valid_until: '2026-12-31T00:00:00.000000Z', ...x });
  const member = coupon({ id: '8', kind: 'member', code: null, audience: 'members', valid_days: 30, auto_issue: 'birthday' });
  const req = { memberCouponId: '3' };
  assert.equal((await check(conn({ coupons: [member], given: [mc()] }), { req })).applied.memberCouponId, '3');
  assert.equal((await check(conn({ coupons: [member], given: [mc({ user_id: '6' })] }), { req })).message, '找不到這張優惠券');
  assert.equal((await check(conn({ coupons: [member], given: [mc({ status: 'used' })] }), { req })).message, '這張優惠券已使用');
  assert.equal((await check(conn({ coupons: [member], given: [mc({ valid_until: '2026-12-09T00:00:00.000000Z' })] }), { req })).message, '這張優惠券已過期');
  assert.equal((await check(conn({ coupons: [{ ...member, is_enabled: 0 }], given: [mc()] }), { req })).message, '這張優惠券已停用');
  assert.equal((await check(conn({ coupons: [member], given: [mc({ source: 'first_order' })], orders: 1 }), { req })).message, '首購券限第一筆訂單使用');
  assert.equal((await check(conn({ coupons: [member], given: [mc()] }), { req, member: false })).message, '請先登入會員');
});

test('the order keeps the coupon and uses up a member coupon; cancelling before payment gives it back', async () => {
  const c = conn({ redemptions: [{ id: '4', order_id: '90', member_coupon_id: '3', status: 'active' }] });
  await C.record(c, { orderId: '91', owner: '5', applied: { couponId: '8', memberCouponId: '3', code: null, buyerKey: 'u:5', shippingWaivedCents: 0n }, discountCents: 12300n });
  assert.match(c.writes[0][0], /^INSERT INTO coupon_redemptions/);
  assert.deepEqual(c.writes[0][1], ['8', '3', '91', '5', 'u:5', null, 123, 0]);
  assert.match(c.writes[1][0], /SET status='used',used_order_id=\?/);
  assert.deepEqual(await C.release(c, '90'), { released: true });
  assert.match(c.writes[2][0], /UPDATE coupon_redemptions SET status='released'/);
  assert.match(c.writes[3][0], /UPDATE member_coupons SET status='available',used_order_id=NULL/);
  assert.deepEqual(c.writes[3][1], ['3', '90']);
  assert.deepEqual(await C.release(conn(), '1'), { released: false });
  // Before 063 is applied there is nothing to give back.
  const old = { query: async () => { throw Object.assign(Error("Table 'coupon_redemptions' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await C.release(old, '1'), { released: false });
});

test('生日券 once a year in the Taiwan birthday month, 首購券 once; each with a notice', async () => {
  const birthday = coupon({ id: '8', kind: 'member', code: null, auto_issue: 'birthday', valid_days: 30 });
  const first = coupon({ id: '9', kind: 'member', code: null, auto_issue: 'first_order', valid_days: 60 });
  const given = [];
  const c = conn({ coupons: [birthday, first], given, users: [{ id: 5 }] });
  // 2026-11-30T17:00Z is already 1 December in Taiwan.
  assert.deepEqual(C.taipei(new Date('2026-11-30T17:00:00.000Z')), { year: 2026, month: 12 });
  assert.equal(await C.issueAutomatic(c, { now: NOW }), 2);
  assert.deepEqual(given.map((g) => g.issue_key), ['birthday:2026:5', 'first_order:5']);
  const insert = c.writes.find(([sql]) => sql.startsWith('INSERT INTO member_coupons'));
  assert.equal(insert[1][5], '2027-01-09 04:00:00.000'); // valid for 30 days
  assert.equal(c.writes.filter(([sql]) => sql.startsWith('INSERT INTO commerce_notifications')).length, 2);
  assert.equal(await C.issueAutomatic(c, { now: NOW }), 0, 'the same keys are never given twice');
});

test('後台 input: code coupons need a code and audience; member coupons need days; amounts in range', () => {
  const base = { name: '聖誕', discountType: 'amount', amountOff: 100, startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' };
  const v = C.input({ ...base, code: 'xmas2026', audience: 'all', perBuyerLimit: 1 }, 'code');
  assert.equal(v.code, 'XMAS2026');
  assert.equal(v.perBuyerLimit, 1);
  const m = C.input({ ...base, discountType: 'percent', percentOff: 12, maxDiscount: 300, autoIssue: 'birthday', validDays: 31 }, 'member');
  assert.deepEqual([m.percentOffBps, m.maxDiscount, m.amountOff, m.audience, m.code], [1200, 300, null, 'members', null]);
  const fails = (body, kind, message) => assert.throws(() => C.input({ ...base, ...body }, kind), (e) => e.message === message);
  fails({ code: 'X1', audience: 'all' }, 'code', '優惠代碼為 4～20 個英文字母或數字');
  fails({ code: 'XMAS2026' }, 'code', '請選擇使用對象');
  fails({ autoIssue: 'none' }, 'member', '請填寫使用期限（天）');
  fails({ code: 'XMAS2026', audience: 'all', amountOff: 0 }, 'code', '折抵金額須為 1～1,000,000 的整數');
  fails({ code: 'XMAS2026', audience: 'all', discountType: 'percent', percentOff: 96 }, 'code', '折扣百分比須為 1～95 的整數');
  fails({ code: 'XMAS2026', audience: 'all', endsAt: base.startsAt }, 'code', '結束時間須晚於開始時間');
});

test('before 063 is applied checkout goes on without coupons, nothing is given and the wallet is empty', async () => {
  const old = { query: async () => { throw Object.assign(Error("Table 'cosmetic_v2.coupons' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.deepEqual(await check(old), { ok: false, message: '目前無法使用優惠券' });
  assert.equal(await C.issueAutomatic(old, { now: NOW }), 0);
  const pool = { getConnection: async () => ({ ...old, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} }) };
  assert.deepEqual(await C.wallet(pool, 5, NOW), { available: [], others: [] });
});

test('到期提醒: one in-app notice per coupon in its last 3 days, skipping coupons given less than a day ago', async () => {
  let seen;
  const c = {
    writes: [],
    async query(sql, args = []) {
      if (sql.includes("FROM member_coupons m JOIN coupons c ON c.id=m.coupon_id")) { seen = args; return [[{ id: '12', user_id: 5, name: '生日禮' }]]; }
      this.writes.push([sql.replace(/\s+/g, ' ').trim(), args]);
      return [{ affectedRows: 1 }];
    },
  };
  assert.equal(await C.remindExpiring(c, { now: NOW }), 1);
  assert.deepEqual(seen, ['2026-12-10 04:00:00.000', '2026-12-13 04:00:00.000', '2026-12-09 04:00:00.000', 100]);
  const notice = c.writes.find(([sql]) => sql.startsWith('INSERT INTO commerce_notifications'));
  assert.deepEqual([notice[1][1], notice[1][2]], ['coupon:12:expiring', 'coupon_expiring']);
  assert.match(notice[1][3], /3 天內到期/);
  assert.ok(c.writes.some(([sql]) => sql.startsWith('INSERT INTO member_notifications')), 'shown in 通知');
  const gone = { async query() { throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); } };
  assert.equal(await C.remindExpiring(gone, { now: NOW }), 0, 'before 063 the worker carries on');
});

test('可使用的優惠券: each open member coupon is checked against this order (usable with its discount, or why not)', async () => {
  const given = [
    { id: '21', coupon_id: '8', user_id: '5', source: 'manual', status: 'available', valid_from: '2026-12-01T00:00:00.000000Z', valid_until: '2026-12-20T00:00:00.000000Z' },
    { id: '22', coupon_id: '9', user_id: '5', source: 'manual', status: 'available', valid_from: '2026-12-01T00:00:00.000000Z', valid_until: '2026-12-30T00:00:00.000000Z' },
  ];
  const coupons = [coupon({ id: '8', kind: 'member', code: null, amount_off: 200 }), coupon({ id: '9', kind: 'member', code: null, min_amount: 3000 })];
  const base = conn({ coupons, given });
  const c = { async query(sql, args) {
    if (sql.includes("WHERE m.user_id=? AND m.status='available'")) return [[
      { id: '21', name: '會員折 200', discount_type: 'amount', amount_off: 200, percent_off_bps: null, max_discount: null, min_amount: null, valid_until: '2026-12-20T00:00:00.000000Z' },
      { id: '22', name: '滿 3000 折 100', discount_type: 'amount', amount_off: 100, percent_off_bps: null, max_discount: null, min_amount: 3000, valid_until: '2026-12-30T00:00:00.000000Z' }]];
    return base.query(sql, args);
  } };
  const list = await C.options(c, { owner: '5', goodsCents: 150000n, shippingCents: 6000n, now: NOW });
  assert.deepEqual(list.map((x) => [x.memberCouponId, x.usable, x.discount ?? x.message]),
    [['21', true, '200.00'], ['22', false, '商品金額（行銷活動折扣後）未達 NT$3,000，無法使用']]);
  assert.equal(base.writes.length, 0); // nothing recorded or locked
});

test('新增優惠碼 (082): a running code is kept once per member until it ends; used-up or unknown codes are refused', async () => {
  const pool = (c) => ({ getConnection: async () => ({ ...c, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} }) });
  const c = conn();
  const saved = await C.claim(pool(c), '5', { code: ' xmas2026 ' }, NOW);
  assert.equal(saved.name, '聖誕折 100');
  const [sql, args] = c.writes.find(([s]) => s.startsWith('INSERT INTO member_coupons'));
  assert.match(sql, /'code','available'/);
  assert.deepEqual([args[0], args[1], args[2], args[4]], ['7', '5', 'code:7:5', '2027-01-01 00:00:00.000']);
  await assert.rejects(C.claim(pool(c), '5', { code: 'XMAS2026' }, NOW), { status: 409, code: 'COUPON_CODE_SAVED' });
  await assert.rejects(C.claim(pool(conn()), '5', { code: 'NOPE2026' }, NOW), { status: 404 });
  await assert.rejects(C.claim(pool(conn({ coupons: [coupon({ kind: 'member', code: 'XMAS2026' })] })), '5', { code: 'XMAS2026' }, NOW), { status: 404 });
  await assert.rejects(C.claim(pool(conn({ coupons: [coupon({ ends_at: '2026-12-01T00:00:00.000000Z' })] })), '5', { code: 'XMAS2026' }, NOW), { status: 404 });
  const used = conn({ coupons: [coupon({ per_buyer_limit: 1 })], redemptions: [{ coupon_id: '7', status: 'active', buyer_key: 'u:5' }] });
  await assert.rejects(C.claim(pool(used), '5', { code: 'XMAS2026' }, NOW), /您已使用過/);
  await assert.rejects(C.claim(pool(conn()), '5', { code: 'x!' }, NOW), { status: 400 });
});

test('適用對象 (087): 商品, 療程 (單堂與包堂) or 商品與療程; free shipping never on a treatment', async () => {
  const list = [coupon({ code: 'CARE2026', scope: 'treatment' }), coupon({ code: 'BOTH2026', scope: 'all' }),
    coupon({ code: 'SHIP2026', scope: 'all', discount_type: 'free_shipping', amount_off: null }), coupon({ code: 'GOOD2026' })];
  const at = async (code, scope) => { const r = await check(conn({ coupons: list }), { req: { code }, scope, shippingCents: scope === 'goods' ? 6000n : 0n }); return r.ok ? 'ok' : r.message; };
  assert.equal(await at('CARE2026', 'treatment'), 'ok');
  assert.equal(await at('CARE2026', 'treatment_plan'), 'ok');
  assert.equal(await at('CARE2026', 'goods'), '此優惠券限療程使用');
  assert.equal(await at('BOTH2026', 'goods'), 'ok');
  assert.equal(await at('BOTH2026', 'treatment_plan'), 'ok');
  assert.equal(await at('GOOD2026', 'treatment'), '此優惠券限商品使用，不適用療程');
  assert.equal(await at('SHIP2026', 'goods'), 'ok');
  assert.equal(await at('SHIP2026', 'treatment'), '免運費優惠券不適用療程');
  assert.equal(C.terms(list[1]).scopeLabel, '商品與療程');
  assert.equal(C.terms(coupon()).scope, 'goods', 'before 087 every coupon is for goods');
});

test('療程首次體驗券 (087): like 首購券, given once to members with no treatment order, and only for their first 單堂', async () => {
  const trial = coupon({ id: '8', kind: 'member', code: null, audience: 'members', valid_days: 30, auto_issue: 'first_treatment', scope: 'treatment' });
  const mc = { id: '3', user_id: '5', coupon_id: '8', source: 'first_treatment', status: 'available', valid_from: '2026-12-01T00:00:00.000000Z', valid_until: '2026-12-31T00:00:00.000000Z' };
  const withServices = (n) => { const c = conn({ coupons: [trial], given: [{ ...mc }] }), base = c.query.bind(c);
    c.query = async (sql, a) => (sql.includes("t.kind='service'") && sql.startsWith('SELECT COUNT') ? [[{ n }]] : base(sql, a)); return c; };
  const at = async (n, scope) => { const r = await check(withServices(n), { req: { memberCouponId: '3' }, scope, shippingCents: 0n }); return r.ok ? 'ok' : r.message; };
  assert.equal(await at(0, 'treatment'), 'ok');
  assert.equal(await at(1, 'treatment'), '療程首次體驗券限第一次購買療程使用');
  assert.equal(await at(0, 'treatment_plan'), '療程首次體驗券限單堂使用，包堂方案不能使用');
  assert.equal(await at(0, 'goods'), '此優惠券限療程使用');
  // Given automatically, once, like 首購券.
  const given = [], c = conn({ coupons: [trial], given, users: [{ id: 5 }] }), base = c.query.bind(c), seen = [];
  c.query = async (sql, a) => { if (sql.includes("c.auto_issue=?")) seen.push(a[0]); return base(sql, a); };
  assert.equal(await C.issueAutomatic(c, { now: NOW }), 1);
  assert.deepEqual(given.map((g) => g.issue_key), ['first_treatment:5']);
  assert.ok(seen.includes('first_treatment'));
  const insert = c.writes.find(([sql]) => sql.startsWith('INSERT INTO member_coupons'));
  assert.equal(insert[1][3], 'first_treatment');
});

test('後台 input (087): 適用對象 is one of three; 療程券 not free shipping; 療程首次體驗券 is for 療程', () => {
  const base = { name: '療程', discountType: 'amount', amountOff: 300, startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z' };
  assert.equal(C.input({ ...base, code: 'TRY2026', audience: 'all' }, 'code').scope, 'goods');
  assert.equal(C.input({ ...base, code: 'TRY2026', audience: 'all', scope: 'treatment' }, 'code').scope, 'treatment');
  assert.equal(C.input({ ...base, autoIssue: 'first_treatment', validDays: 30, scope: 'treatment' }, 'member').autoIssue, 'first_treatment');
  const fails = (body, kind, message) => assert.throws(() => C.input({ ...base, ...body }, kind), (e) => e.message === message);
  fails({ code: 'TRY2026', audience: 'all', scope: 'treatment_trial' }, 'code', '請選擇適用對象');
  fails({ code: 'TRY2026', audience: 'all', scope: 'treatment', discountType: 'free_shipping' }, 'code', '療程券不能設為免運費');
  fails({ autoIssue: 'first_treatment', validDays: 30, scope: 'goods' }, 'member', '療程首次體驗券的適用對象請選「療程」');
});

test('不限時間 (087): no end is kept as the far end and shown as noEnd; a real end must still follow the start', () => {
  const base = { name: '首購', discountType: 'amount', amountOff: 100, startsAt: '2026-12-01T00:00:00.000Z', autoIssue: 'first_order', validDays: 30 };
  const v = C.input({ ...base, noEnd: true }, 'member');
  assert.equal(v.endsAt.toISOString(), C.OPEN_END);
  assert.equal(C.openEnded('9999-12-31T23:59:59.000Z'), true);
  assert.equal(C.openEnded('2027-01-01T00:00:00.000Z'), false);
  assert.throws(() => C.input({ ...base }, 'member'), (e) => e.message === '請填寫結束時間');
  assert.throws(() => C.input({ ...base, endsAt: '9999-12-31T23:59:59.000Z' }, 'member'), (e) => e.message === '結束時間不正確');
  assert.equal(C.input({ ...base, endsAt: '2027-01-01T00:00:00.000Z' }, 'member').endsAt.toISOString(), '2027-01-01T00:00:00.000Z');
});
