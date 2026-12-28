'use strict';
// 療程包堂 (080): plan editing and the refund value of unused sessions. SQL double, never MySQL.
const test = require('node:test'), assert = require('node:assert/strict');
const SP = require('../services/service-packages'), M = require('../services/money');
const admin = { id: 9, role: 'admin' }, member = { id: 1, role: 'member' }, now = new Date('2026-12-25T02:00:00.000Z');

function db({ version = '4', plans = [], missingTable = false, before087 = false } = {}) {
  const s = { version, plans: plans.map((p) => ({ bonus_sessions: 0, gift_note: null, ...p })), nextId: 20, calls: [] };
  const noColumn = (sql) => { if (before087 && sql.includes('bonus_sessions')) throw Object.assign(Error('no column'), { code: 'ER_BAD_FIELD_ERROR' }); };
  return { s, async query(sql, a = []) {
    s.calls.push(sql);
    if (sql.startsWith('SELECT p.id,p.price')) return [String(a[0]) === '11' ? [{ id: 11, price: '3000.00', member_price: null, sku_version: s.version }] : []];
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,sessions,price,member_price,status')) {
      if (missingTable) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      noColumn(sql);
      return [s.plans.map((p) => ({ ...p }))];
    }
    if (sql.startsWith("UPDATE service_packages SET status='inactive'")) { s.plans.find((p) => p.id === a[1]).status = 'inactive'; return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE service_packages SET price=?,member_price=?,bonus_sessions=?')) { Object.assign(s.plans.find((p) => p.id === a[5]), { price: a[0], member_price: a[1], bonus_sessions: a[2], gift_note: a[3], status: 'active' }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE service_packages SET price=')) { Object.assign(s.plans.find((p) => p.id === a[3]), { price: a[0], member_price: a[1], status: 'active' }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('INSERT INTO service_packages(product_id,sessions,price,member_price,bonus_sessions')) { s.plans.push({ id: String(s.nextId++), product_id: '11', sessions: a[1], price: a[2], member_price: a[3], bonus_sessions: a[4], gift_note: a[5], status: 'active' }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('INSERT INTO service_packages')) { s.plans.push({ id: String(s.nextId++), product_id: '11', sessions: a[1], price: a[2], member_price: a[3], bonus_sessions: 0, gift_note: null, status: 'active' }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE products SET sku_version')) { s.version = String(Number(s.version) + 1); return [{ affectedRows: 1 }]; }
    if (sql.includes('FROM service_packages WHERE product_id IN')) { noColumn(sql); return [s.plans.map((p) => ({ ...p, product_id: '11' })).sort((x, y) => x.sessions - y.sessions)]; }
    throw Error('Unexpected SQL: ' + sql);
  } };
}

test('後台 saves plans: new ones are added, changed ones updated, missing ones switched off, and the version moves', async () => {
  const c = db({ plans: [{ id: '1', sessions: 5, price: '14000.00', member_price: null, status: 'active' }, { id: '2', sessions: 10, price: '26000.00', member_price: null, status: 'active' }] });
  const r = await SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '13500', memberPrice: '12500' }, { sessions: 3, price: '8400' }] }, now);
  assert.equal(r.version, '5'); assert.equal(r.changed, 3);
  assert.deepEqual(r.packages.map((p) => [p.sessions, p.price, p.member_price, p.status]), [[3, '8400.00', null, 'active'], [5, '13500.00', '12500.00', 'active'], [10, '26000.00', null, 'inactive']]);
  const again = await SP.updatePlans(c, admin, '11', { expectedVersion: '5', packages: [{ sessions: 5, price: '13500', memberPrice: '12500' }, { sessions: 3, price: '8400' }] }, now);
  assert.equal(again.changed, 0); assert.equal(again.version, '5', 'saving the same plans does not renew quotes');
});

test('plan rules: admin only, version checked, 2–50 sessions, no repeats, whole prices with 會員價 not above 售價, 080 required', async () => {
  const c = db();
  await assert.rejects(SP.updatePlans(c, member, '11', { expectedVersion: '4', packages: [] }), { code: 'ADMIN_REQUIRED' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '3', packages: [] }), { code: 'SERVICE_VERSION_CONFLICT' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 1, price: '3000' }] }), { code: 'SERVICE_PACKAGE_SESSIONS_INVALID' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 51, price: '3000' }] }), { code: 'SERVICE_PACKAGE_SESSIONS_INVALID' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '1' }, { sessions: 5, price: '2' }] }), { code: 'SERVICE_PACKAGE_SESSIONS_INVALID' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '100', memberPrice: '120' }] }), { code: 'SERVICE_PACKAGE_PRICE_INVALID' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '100.5' }] }), { code: 'INTEGER_PRICE_REQUIRED' });
  await assert.rejects(SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '100', note: 'x' }] }), { code: 'SERVICE_PACKAGES_INVALID' });
  await assert.rejects(SP.updatePlans(db({ missingTable: true }), admin, '11', { expectedVersion: '4', packages: [] }), { code: 'SERVICE_PACKAGES_NOT_READY' });
});

test('unused sessions are valued at the plan average in whole dollars; used + unused is always what was paid', () => {
  const value = (paid, refunded, total, used) => M.formatCents(SP.unusedValueCents(paid, refunded, total, used));
  assert.equal(value('1000.00', 0, 3, 1), '666.00');
  assert.equal(value('25000.00', 0, 10, 3), '17500.00');
  assert.equal(value('1000.00', 0, 3, 0), '1000.00');
  assert.equal(value('1000.00', 0, 3, 3), '0.00');
  assert.equal(value('1000.00', '666.00', 3, 1), '0.00', 'what was refunded already is not returned again');
});

test('before 080: no plans and every treatment order reads as one session', async () => {
  const c = { async query(sql) {
    if (sql.includes('FROM service_packages')) throw Object.assign(Error('x'), { code: 'ER_NO_SUCH_TABLE' });
    if (sql.includes('sessions_total')) throw Object.assign(Error('x'), { code: 'ER_BAD_FIELD_ERROR' });
    if (sql.startsWith('SELECT CAST(order_id AS CHAR) AS order_id FROM service_entitlements')) return [[{ order_id: '30' }]];
    throw Error('Unexpected SQL: ' + sql);
  } };
  assert.equal((await SP.plansFor(c, ['11'])).size, 0);
  assert.deepEqual((await SP.sessionsFor(c, ['30'])).get('30'), { total: 1, used: 0, legacy: true });
  assert.deepEqual(await SP.completeSession(c, admin, '30', {}, now), { last: true, total: 1, done: 1 });
});

test('包堂加贈 (087): free sessions and a gift are saved per plan and checked', async () => {
  const c = db({ plans: [{ id: '1', sessions: 5, price: '14000.00', member_price: null, status: 'active' }] });
  const r = await SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '14000', bonusSessions: 1, giftNote: ' 保養組 ' }, { sessions: 10, price: '26000', bonusSessions: '2' }] }, now);
  assert.equal(r.changed, 2);
  assert.deepEqual(r.packages.map((p) => [p.sessions, p.bonus_sessions, p.gift_note]), [[5, 1, '保養組'], [10, 2, null]]);
  const again = await SP.updatePlans(c, admin, '11', { expectedVersion: '5', packages: [{ sessions: 5, price: '14000', bonusSessions: 1, giftNote: '保養組' }, { sessions: 10, price: '26000', bonusSessions: 2 }] }, now);
  assert.equal(again.changed, 0);
  const bad = (plan) => SP.updatePlans(db(), admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '100', ...plan }] });
  await assert.rejects(bad({ bonusSessions: 21 }), { code: 'SERVICE_PACKAGE_BONUS_INVALID' });
  await assert.rejects(bad({ bonusSessions: -1 }), { code: 'SERVICE_PACKAGE_BONUS_INVALID' });
  await assert.rejects(bad({ bonusSessions: 1.5 }), { code: 'SERVICE_PACKAGE_BONUS_INVALID' });
  await assert.rejects(SP.updatePlans(db(), admin, '11', { expectedVersion: '4', packages: [{ sessions: 45, price: '100', bonusSessions: 6 }] }), { code: 'SERVICE_PACKAGE_BONUS_INVALID' }, 'paid + free at most 50');
  await assert.rejects(bad({ giftNote: 'x'.repeat(101) }), { code: 'SERVICE_PACKAGE_GIFT_INVALID' });
  await assert.rejects(bad({ giftNote: 'a\nb' }), { code: 'SERVICE_PACKAGE_GIFT_INVALID' });
  await assert.rejects(bad({ giftNote: 5 }), { code: 'SERVICE_PACKAGES_INVALID' });
});

test('before 087: plans still save without extras, but a bonus or gift asks for the upgrade', async () => {
  const c = db({ before087: true, plans: [{ id: '1', sessions: 5, price: '14000.00', member_price: null, status: 'active' }] });
  const r = await SP.updatePlans(c, admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '13000' }, { sessions: 3, price: '8400' }] }, now);
  assert.equal(r.changed, 2);
  assert.ok(c.s.calls.every((q) => !/^(UPDATE|INSERT).*bonus_sessions/.test(q)));
  await assert.rejects(SP.updatePlans(db({ before087: true }), admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '100', bonusSessions: 1 }] }), { code: 'SERVICE_PACKAGES_NOT_READY' });
  await assert.rejects(SP.updatePlans(db({ before087: true }), admin, '11', { expectedVersion: '4', packages: [{ sessions: 5, price: '100', giftNote: '保養組' }] }), { code: 'SERVICE_PACKAGES_NOT_READY' });
});

test('refund of a plan with free sessions: only paid sessions are valued, and they are used first', () => {
  const v = (paid, refunded, s) => { const r = SP.refundValue(paid, refunded, s); return [M.formatCents(r.cents), r.paidLeft]; };
  assert.deepEqual(v('10000.00', 0, { total: 12, used: 0, bonus: 2 }), ['10000.00', 10]);
  assert.deepEqual(v('10000.00', 0, { total: 12, used: 4, bonus: 2 }), ['6000.00', 6]);
  assert.deepEqual(v('10000.00', 0, { total: 12, used: 10, bonus: 2 }), ['0.00', 0]);
  assert.deepEqual(v('10000.00', 0, { total: 12, used: 11, bonus: 2 }), ['0.00', 0], 'free sessions are never refunded');
  assert.deepEqual(v('1000.00', 0, { total: 3, used: 1 }), ['666.00', 2], 'without free sessions as before');
});

test('贈品已交付: admin only, once, and only when the order has a gift', async () => {
  const rows = { '30': { gift_note: '保養組', gift_given_at: null }, '31': { gift_note: null, gift_given_at: null } };
  const updates = [];
  const c = { async query(sql, a) {
    if (sql.startsWith('SELECT gift_note,gift_given_at FROM service_entitlements')) return [[rows[a[0]]].filter(Boolean)];
    if (sql.startsWith('UPDATE service_entitlements SET gift_given_at=?')) { updates.push(a); rows[a[2]].gift_given_at = a[0]; return [{ affectedRows: 1 }]; }
    throw Error('Unexpected SQL: ' + sql);
  } };
  await assert.rejects(SP.markGift(c, member, '30', now), { code: 'ADMIN_REQUIRED' });
  await assert.rejects(SP.markGift(c, admin, '31', now), { code: 'SERVICE_GIFT_NONE' });
  await assert.rejects(SP.markGift(c, admin, '32', now), { code: 'SERVICE_GIFT_NONE' });
  assert.deepEqual(await SP.markGift(c, admin, '30', now), { orderId: '30', giftGivenAt: now.toISOString() });
  assert.deepEqual(updates, [['2026-12-25 02:00:00.000', 9, '30']]);
  assert.deepEqual(await SP.markGift(c, admin, '30', now), { orderId: '30', alreadyGiven: true });
  assert.equal(updates.length, 1);
  const old = { async query() { throw Object.assign(Error('x'), { code: 'ER_BAD_FIELD_ERROR' }); } };
  await assert.rejects(SP.markGift(old, admin, '30', now), { code: 'SERVICE_GIFT_NOT_READY' });
});
