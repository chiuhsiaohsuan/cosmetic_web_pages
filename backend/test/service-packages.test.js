'use strict';
// 療程包堂 (080): plan editing and the refund value of unused sessions. SQL double, never MySQL.
const test = require('node:test'), assert = require('node:assert/strict');
const SP = require('../services/service-packages'), M = require('../services/money');
const admin = { id: 9, role: 'admin' }, member = { id: 1, role: 'member' }, now = new Date('2026-12-25T02:00:00.000Z');

function db({ version = '4', plans = [], missingTable = false } = {}) {
  const s = { version, plans: plans.map((p) => ({ ...p })), nextId: 20, calls: [] };
  return { s, async query(sql, a = []) {
    s.calls.push(sql);
    if (sql.startsWith('SELECT p.id,p.price')) return [String(a[0]) === '11' ? [{ id: 11, price: '3000.00', member_price: null, sku_version: s.version }] : []];
    if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,sessions,price,member_price,status FROM service_packages')) {
      if (missingTable) throw Object.assign(Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      return [s.plans.map((p) => ({ ...p }))];
    }
    if (sql.startsWith("UPDATE service_packages SET status='inactive'")) { s.plans.find((p) => p.id === a[1]).status = 'inactive'; return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE service_packages SET price=')) { Object.assign(s.plans.find((p) => p.id === a[3]), { price: a[0], member_price: a[1], status: 'active' }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('INSERT INTO service_packages')) { s.plans.push({ id: String(s.nextId++), product_id: '11', sessions: a[1], price: a[2], member_price: a[3], status: 'active' }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE products SET sku_version')) { s.version = String(Number(s.version) + 1); return [{ affectedRows: 1 }]; }
    if (sql.includes('FROM service_packages WHERE product_id IN')) return [s.plans.map((p) => ({ ...p, product_id: '11' })).sort((x, y) => x.sessions - y.sessions)];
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
