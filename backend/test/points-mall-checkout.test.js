'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Checkout = require('../services/points-mall-checkout');
const Payment = require('../services/points-mall-payment-policy');
const Shipping = require('../services/points-mall-policy');
const CalendarSnapshot = require('../services/points-mall-calendar-snapshot');
const CalendarVersion = require('../services/points-mall-calendar-version');

// Small transaction fake for orchestration. Real hold/stock SQL units are covered in
// points-mall-hold-store.test.js; this fake is not evidence of MySQL constraint behavior.
function calendarCsv(year, holidays = []) {
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += 86400000) {
    const date = new Date(day), iso = date.toISOString().slice(0, 10);
    const off = holidays.includes(iso) || date.getUTCDay() === 0 || date.getUTCDay() === 6;
    rows.push(`${iso.replaceAll('-', '')},${weekdays[date.getUTCDay()]},${off ? 2 : 0},`);
  }
  return rows.join('\n');
}
function fixture(shipping = { mode: 'fixed' }, { tierLimit = {}, ...extra } = {}) {
  let data = { tables: {}, balance: 1000, holds: {}, stock: { '30': 5, '31': 5 }, calls: [] };
  let time = '2026-11-18T00:00:00.000Z', fault, tail = Promise.resolve(), commits = 0;
  const sqlCalls = [];
  let calendarState = 'approved';
  const calendarVersions = [CalendarVersion.prepare(calendarCsv(2026), 2026),
    CalendarVersion.prepare(calendarCsv(2026, ['2026-11-20']), 2026)];
  const iso = value => value === null ? null : value.replace(' ', 'T') + '000Z';
  const rows = table => data.tables[table] ??= [];
  const ok = () => [{ affectedRows: 1 }];
  const pool = { async getConnection() {
    let snapshot, unlock;
    return {
      async beginTransaction() {
        const prior = tail; tail = new Promise(resolve => { unlock = resolve; }); await prior;
        snapshot = structuredClone(data);
      },
      async commit() { if (fault === 'commit') throw Error('lost commit'); commits++; unlock(); },
      async rollback() { data = snapshot; unlock(); },
      release() {}, destroy() { unlock?.(); },
      async query(sql, args = []) {
        sqlCalls.push(sql);
        if (extra.realCalendar && sql.startsWith('SELECT calendar_year FROM points_mall_calendar_years'))
          return [[calendarState === 'missing' || args[0] !== 2026 ? undefined : { calendar_year: 2026 }]];
        if (extra.realCalendar && sql.startsWith('SELECT CAST(s.version_id AS CHAR)')) {
          const alternate = calendarState === 'alternate';
          return [[{ versionId: alternate ? '2' : '1', revision: alternate ? '2' : '1',
            updatedAt: alternate ? '2026-11-18T01:00:00.000Z' : '2026-01-02T00:00:00.000Z',
            eventAt: calendarState === 'ambiguous' ? '2026-01-03T00:00:00.000Z' :
              alternate ? '2026-11-18T01:00:00.000Z' : '2026-01-02T00:00:00.000Z' }]];
        }
        if (extra.realCalendar && sql.startsWith('SELECT CAST(v.id AS CHAR)')) {
          if (calendarState === 'unapproved') return [[undefined]];
          const version = calendarVersions[Number(args[1]) - 1];
          return [[{ ...version, year: 2026, versionId: String(args[1]),
            rawCsv: calendarState === 'incomplete' ? version.rawCsv.split('\n').slice(0, 3).join('\n') : version.rawCsv,
            importedAt: '2026-01-01T00:00:00.000Z', approvedBy: '1',
            approvedAt: calendarState === 'lateApproval' ? '2026-12-01T00:00:00.000Z' : '2026-01-02T00:00:00.000Z' }]];
        }
        if (sql.startsWith('SET ') || sql.startsWith('INSERT INTO points_accounts')) return ok();
        if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: args[0] }]];
        if (sql.includes('SUM(pending_delta)')) return [[{ pending: 0, available: data.balance, debt: 0 }]];
        if (sql.startsWith('SELECT role,status')) return [[{ role: args[0] === '2' ? 'admin' : 'member', status: 'active', is_deleted: 0, auth_version: 1 }]];
        if (sql.startsWith('SELECT product_id FROM points_redemption_items')) {
          // The checkout account has SELECT only on offers, which it never mutates.
          assert.ok(sql.endsWith(' FOR SHARE'), 'Offer reads retain a lock without requiring write privileges');
          return [[{ product_id: args[0] }]];
        }
        if (sql.startsWith('SELECT email')) return [[{ email: 'member@example.com' }]];
        if (sql.startsWith('INSERT INTO ')) {
          const [, table, names] = /^INSERT INTO (\w+)\(([^)]+)\)/.exec(sql);
          const row = Object.fromEntries(names.split(',').map((name, i) => [name, args[i]]));
          if (table === 'order_requests' && rows(table).some(r => r.scope === row.scope && r.request_key === row.request_key))
            throw Object.assign(Error('duplicate'), { code: 'ER_DUP_ENTRY' });
          if (fault === table) throw Error('write failed: ' + table);
          if (table === 'points_mall_payment_events' && rows(table).some(r => r.event_key === row.event_key))
            throw Object.assign(Error('duplicate payment event'), { code: 'ER_DUP_ENTRY' });
          const id = String(rows(table).length + 10); row.id = id;
          if (table === 'order_requests') row.result_json = null;
          rows(table).push(row); return [{ affectedRows: 1, insertId: id }];
        }
        if (sql.startsWith('SELECT payload_hash')) return [[rows('order_requests').find(r => r.scope === args[0] && r.request_key === args[1])]];
        if (sql.startsWith('SELECT CAST(user_id AS CHAR) AS ownerId')) {
          const r = rows('orders').find(r => r.id === args[0]);
          return [[r && { ...r, ownerId: r.user_id, shipped_at: r.shipped_at ?? null }]];
        }
        if (sql.startsWith('SELECT r.*')) {
          const r = rows('points_redemption_orders').find(r => r.order_id === args[0]);
          return [[r && { ...r, paymentId: r.active_payment_id, createdAt: iso(r.created_at), paymentDueAt: iso(r.payment_due_at) }]];
        }
        if (sql.startsWith('SELECT product_snapshot')) return [rows('order_items').filter(r => r.order_id === args[0])];
        if (sql.startsWith('SELECT p.*')) {
          const r = rows('payments').find(r => r.id === args[0] && r.order_id === args[1]);
          return [[r && { ...r, submittedAt: iso(r.mall_submitted_at), transferredAt: iso(r.mall_transfer_at), reviewDueAt: iso(r.mall_review_due_at) }]];
        }
        if (sql.startsWith('SELECT calendar_year')) return [rows('points_mall_payment_calendar_snapshots').filter(r => r.payment_id === args[0])
          .map(r => ({ year: r.calendar_year, versionId: r.version_id, revision: r.revision }))];
        if (sql.startsWith('SELECT calendar_sha256')) return [[{ digest: 'a'.repeat(64) }]];
        if (sql.startsWith('UPDATE order_requests')) {
          const r = rows('order_requests').find(r => r.scope === args[1] && r.request_key === args[2]); r.result_json = args[0]; return ok();
        }
        // 綠界金流 (067): online payments (own or 合併付款 group) as the mall account reads them.
        if (sql.startsWith('SELECT CAST(p.id AS CHAR) AS id,p.status')) {
          const g = rows('order_payment_groups').find(r => r.order_id === args[1])?.group_id;
          return [rows('ecpay_payments').filter(p => (p.scope === 'order' && p.order_id === args[0]) || (p.scope === 'group' && g && p.order_id === g))];
        }
        // 合併付款: cash orders of the redemption's group still waiting for payment (member cancel goes through 我的訂單).
        if (sql.startsWith('SELECT COUNT(*) AS n FROM order_payment_groups g JOIN orders o')) {
          const g = rows('order_payment_groups').find(r => r.order_id === args[0])?.group_id;
          const open = g ? rows('order_payment_groups').filter(r => r.group_id === g).map(r => rows('orders').find(o => o.id === r.order_id))
            .filter(o => o && o.payment_method !== 'points' && o.order_status === '待付款') : [];
          return [[{ n: open.length }]];
        }
        if (sql.startsWith('SELECT CAST(group_id AS CHAR) AS groupId FROM order_payment_groups')) {
          const g = rows('order_payment_groups').find(r => r.order_id === args[0]); return [[g && { groupId: g.group_id }]];
        }
        if (sql.startsWith('SELECT CAST(r.order_id AS CHAR) AS id FROM points_redemption_orders r')) {
          const paid = (id) => { const g = rows('order_payment_groups').find(r => r.order_id === id)?.group_id;
            return rows('ecpay_payments').some(p => p.status === 'paid' && ((p.scope === 'order' && p.order_id === id) || (p.scope === 'group' && g && p.order_id === g))); };
          return [rows('points_redemption_orders').filter(r => r.payment_state === 'awaiting_payment' && paid(r.order_id)).map(r => ({ id: r.order_id }))];
        }
        if (sql.startsWith('SELECT payment_state FROM points_redemption_orders')) return [[rows('points_redemption_orders').find(r => r.order_id === args[0])]];
        // The order view (inspect).
        if (sql.startsWith('SELECT CAST(o.id AS CHAR) AS orderId,CAST(o.user_id AS CHAR) AS ownerId,\no.order_status')) {
          const o = rows('orders').find(x => x.id === args[0]), p = rows('points_redemption_orders').find(x => x.order_id === args[0]);
          return [[o && p && { orderId: o.id, ownerId: o.user_id, orderStatus: o.order_status, shipped_at: o.shipped_at ?? null, shippedAt: null,
            paymentId: p.active_payment_id ?? null, debitTxnId: p.debit_txn_id ?? null, paymentState: p.payment_state, totalPoints: p.points_spent,
            shippingFee: p.shipping_fee, paymentDueAt: iso(p.payment_due_at), createdAt: iso(p.created_at) }]];
        }
        if (sql.startsWith('SELECT CAST(id AS CHAR) AS paymentId,status')) return [rows('payments').filter(p => p.order_id === args[0])];
        if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,carrier_name') && !sql.includes('FOR UPDATE')) return [[rows('shipments').find(r => r.order_id === args[0])]];
        if (sql.startsWith('SELECT CAST(cash_order_id AS CHAR) AS cashId')) return [[undefined]];
        if (sql.startsWith('UPDATE points_redemption_orders') && sql.includes("payment_state='paid_online'")) {
          const r = rows('points_redemption_orders').find(r => r.order_id === args[1] && r.payment_state === 'awaiting_payment');
          if (!r) return [{ affectedRows: 0 }];
          Object.assign(r, { debit_txn_id: args[0], payment_state: 'paid_online', shipping_payment_status: 'paid' }); return ok();
        }
        if (sql.startsWith('UPDATE points_redemption_orders')) {
          if (sql.includes('debit_txn_id=?')) {
            const r = rows('points_redemption_orders').find(r => r.order_id === args[3]);
            Object.assign(r, { debit_txn_id: args[0], payment_state: args[1], shipping_payment_status: args[2] });
          } else if (sql.includes("SET payment_state='awaiting_review'")) {
            Object.assign(rows('points_redemption_orders').find(r => r.order_id === args[1]), { payment_state: 'awaiting_review', active_payment_id: args[0] });
          } else if (sql.includes("SET payment_state='awaiting_payment'")) {
            Object.assign(rows('points_redemption_orders').find(r => r.order_id === args[0]), { payment_state: 'awaiting_payment', active_payment_id: null });
          } else rows('points_redemption_orders').find(r => r.order_id === args[1]).payment_state = args[0];
          return ok();
        }
        if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,carrier_name')) {
          assert.ok(sql.endsWith('FOR UPDATE'));
          const s = rows('shipments').find(r => r.order_id === args[0]); return [[s && { ...s, shipped_at: s.shipped_at ?? null }]];
        }
        if (sql.startsWith('SELECT CAST(o.id AS CHAR) AS orderId,CAST(o.user_id AS CHAR) AS ownerId,p.points_spent')) {
          assert.ok(!sql.includes('FOR UPDATE') && !sql.includes('FOR SHARE'), 'candidate listing is a plain read');
          return [rows('points_redemption_orders').filter(r => r.payment_state === 'awaiting_payment' && r.payment_due_at <= args[0] &&
            rows('orders').find(o => o.id === r.order_id)?.order_status === '已成立')
            .map(r => ({ orderId: r.order_id, ownerId: r.user_id, totalPoints: r.points_spent, shippingFee: r.shipping_fee, paymentDueAt: iso(r.payment_due_at) }))];
        }
        if (sql.startsWith('SELECT CAST(o.id AS CHAR) AS orderId,CAST(p.active_payment_id AS CHAR) AS paymentId')) {
          return [rows('points_redemption_orders').filter(r => r.payment_state === 'awaiting_review').map(r => ({ r, p: rows('payments').find(p => p.id === r.active_payment_id) }))
            .filter(x => x.p && x.p.mall_review_due_at < args[0]).map(x => ({ orderId: x.r.order_id, paymentId: x.p.id, reviewDueAt: iso(x.p.mall_review_due_at) }))];
        }
        if (sql.startsWith('UPDATE shipments')) {
          const r = rows('shipments').find(r => r.id === args.at(-2) && r.order_id === args.at(-1) && r.shipped_at == null);
          if (!r) return [{ affectedRows: 0 }];
          if (sql.includes("logistics_status='運送中'")) Object.assign(r, { logistics_status: '運送中', shipped_at: args[0] });
          else Object.assign(r, { carrier_name: args[0], carrier_code: args[1], tracking_number: args[2], tracking_url: args[3] });
          return ok();
        }
        if (sql.startsWith('UPDATE orders')) {
          const r = rows('orders').find(r => r.id === args.at(-1));
          if (sql.includes("order_status='已出貨'")) {
            if (r.order_status !== '已成立' || r.shipped_at) return [{ affectedRows: 0 }];
            Object.assign(r, { order_status: '已出貨', shipped_at: args[0] }); return ok();
          }
          if (sql.includes('cancelled_at')) r.order_status = '\u5df2\u53d6\u6d88'; else r.payment_status = '\u5df2\u4ed8\u6b3e';
          return ok();
        }
        if (sql === 'SELECT role,tier FROM users WHERE id=?') { data.calls.push('tier'); return [[{ role: 'member', tier: tierLimit.user ?? 'white' }]]; }
        if (sql.startsWith('UPDATE payments')) { rows('payments').find(r => r.id === args.at(-1)).status = sql.includes('confirmed_at') ? '\u5df2\u78ba\u8a8d' : '\u5df2\u9000\u56de'; return ok(); }
        throw Error('Unmodelled SQL: ' + sql);
      },
    };
  } };
  const active = id => { if (data.holds[id]?.state !== 'active') throw Error('hold inactive'); return data.holds[id]; };
  const units = {
    catalog: { async lockCatalog() {} },
    metadata: { async metadata(_c, id) { return { family_id: '1', name: 'SKU ' + id, variant_label: 'A', product_code: 'P' + id, options_json: {}, price: '100.00' }; } },
    read: { repository() { return { async offer(id) { return { active: true, kind: 'fixed_physical', policyVersion: Shipping.VERSION,
      temperature: 'ambient', deliveryCodes: ['post'], stock: data.stock[id], perOrderLimit: 5, pointsEach: 100,
      offerVersion: '1', skuVersion: '1', familyVersion: '1', memberLimitUnit: 'unlimited', memberLimitScope: 'sku_lifetime',
      ...(tierLimit.min ? { minTier: id === '31' ? tierLimit.min : 'white' } : {}) }; } }; } },
    points: {
      async reserve(_c, i) { if (i.points > data.balance - Object.values(data.holds).filter(h => h.state === 'active').reduce((s, h) => s + h.points, 0)) throw Error('insufficient');
        data.holds[i.orderId] = { points: i.points, state: 'active' }; data.calls.push('points.reserve'); },
      async consume(_c, i) { const h = active(i.orderId); h.state = 'consumed'; data.balance -= h.points; data.calls.push('points.consume'); return { txnId: '100', points: h.points }; },
      async release(_c, i) { active(i.orderId).state = 'released'; data.calls.push('points.release'); return { releasedPoints: data.holds[i.orderId].points, expiredPoints: 0 }; },
      async refund(_c, i) { const h = data.holds[i.orderId]; assert.equal(h.state, 'consumed'); data.balance += h.points; return { orderId: i.orderId, restoredPoints: h.points, expiredPoints: 0 }; },
    },
    stock: {
      async reserveAll(_c, i) { for (const item of i.items) { if (fault === item.skuId || data.stock[item.skuId] < item.quantity) throw Error('stock conflict'); data.stock[item.skuId] -= item.quantity; }
        data.holds[i.orderId].items = i.items; data.calls.push('stock.reserveAll'); },
      async assertComplete(_c, i) { assert.equal(data.holds[i.orderId].state, i.state); assert.equal(data.holds[i.orderId].items.length, 2); },
      async consume() { if (fault === 'consume') throw Error('stock consume failed'); data.calls.push('stock.consume'); },
      async release(_c, i) { for (const item of data.holds[i.orderId].items) data.stock[item.skuId] += item.quantity; data.calls.push('stock.release'); },
      async refund(_c, i) { for (const item of data.holds[i.orderId].items) data.stock[item.skuId] += item.quantity; },
    },
    calendar: {
      async submit(_c, state, body, clock) {
        const at = clock().toISOString();
        if (at >= state.paymentDueAt) throw Object.assign(Error('late'), { code: 'POINTS_MALL_PAYMENT_DEADLINE_PASSED' });
        return { state: { ...state, report: { ...body, submittedAt: at, reviewDueAt: '2026-11-20T09:00:00.000Z' } }, calendarVersions: [{ year: 2026, versionId: '1', revision: '1' }] };
      },
      async verify() { if (fault === 'calendar') throw Error('calendar invalid'); },
    },
  };
  if (extra.realCalendar) units.calendar = CalendarSnapshot;
  const app = Checkout.create({ pool, verifyTarget: async () => ({ verified: true, kind: 'isolated', reservationPayment038: true }), shipping, units, clock: () => new Date(time), ...extra });
  return { app, data: () => data, rows, time: at => { time = at; }, fault: value => { fault = value; },
    calendar: value => { calendarState = value; }, commits: () => commits, sqlCalls: () => sqlCalls };
}
const member = { ownerId: '1', authVersion: 1 }, admin = { ownerId: '2', authVersion: 1 };
const key = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const body = (fee = '80.00') => ({ items: ['30', '31'].map(skuId => ({ skuId, quantity: 2, pointsEach: 100, offerVersion: '1', skuVersion: '1', familyVersion: '1' })),
  deliveryCode: 'post', expectedShippingFee: fee, destination: { recipientName: 'Test member', phone: '0912345678', county: '\u81fa\u5317\u5e02', district: '\u4e2d\u6b63\u5340', postalCode: '100', detail: 'Test road 1', dataVersion: require('../services/data/taiwan-postal-areas.json').version } });

test('multi-SKU reservation holds aggregate points and each SKU without debiting, replay is immutable', async () => {
  const f = fixture(), result = await f.app.redeem(member, body(), key(1));
  assert.equal(result.reservedPoints, 400); assert.equal(result.paymentDueAt, '2026-11-19T00:00:00.000Z');
  assert.equal(f.data().balance, 1000); assert.deepEqual(f.data().stock, { '30': 3, '31': 3 });
  assert.equal((await f.app.redeem(member, body(), key(1))).replayed, true);
  await assert.rejects(f.app.redeem(member, { ...body(), expectedShippingFee: '0.00' }, key(1)), { code: 'POINTS_MALL_IDEMPOTENCY_CONFLICT' });
  assert.equal(f.rows('orders').length, 1);
});
test('限定兌換 (084): a tier-limited offer refuses lower tiers before any hold, and only then reads the member tier', async () => {
  const plain = fixture();
  await plain.app.redeem(member, body(), key(1));
  assert.equal(plain.data().calls.includes('tier'), false);
  for (const [min, user, ok] of [['blue', 'white', false], ['red', 'blue', false], ['blue', 'blue', true], ['blue', 'red', true], ['red', 'red', true]]) {
    const f = fixture({ mode: 'fixed' }, { tierLimit: { min, user } });
    if (ok) assert.equal((await f.app.redeem(member, body(), key(1))).reservedPoints, 400, min + '/' + user);
    else {
      await assert.rejects(f.app.redeem(member, body(), key(1)), { code: 'POINTS_TIER_REQUIRED' }, min + '/' + user);
      assert.deepEqual(f.data().holds, {}); assert.deepEqual(f.data().stock, { '30': 5, '31': 5 });
      assert.equal(f.rows('orders').length, 0);
    }
  }
});
test('paid redeem checks the real approved calendar in its transaction and rolls back on invalid coverage', async () => {
  for (const [calendar, code] of [['missing', 'POINTS_CALENDAR_SELECTION_MISSING'],
    ['unapproved', 'POINTS_CALENDAR_VERSION_NOT_APPROVED'], ['ambiguous', 'POINTS_CALENDAR_SELECTION_TIME_INVALID'],
    ['lateApproval', 'POINTS_CALENDAR_SELECTION_TIME_INVALID'], ['incomplete', 'POINTS_CALENDAR_INCOMPLETE']]) {
    const f = fixture({ mode: 'fixed' }, { realCalendar: true });
    f.calendar(calendar);
    await assert.rejects(f.app.redeem(member, body(), key(1)), { code }, calendar);
    assert.equal(f.commits(), 0, calendar);
    assert.deepEqual(f.sqlCalls().filter(sql => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)), [], `${calendar}: no SQL write attempted`);
    for (const table of ['order_requests', 'orders', 'order_items', 'points_redemption_orders'])
      assert.equal(f.rows(table).length, 0, `${calendar}: ${table}`);
    assert.deepEqual(f.data().holds, {}, calendar);
    assert.deepEqual(f.data().stock, { '30': 5, '31': 5 }, calendar);
  }
});
test('paid redeem rejects missing next-year calendar before committing any order or hold', async () => {
  const f = fixture({ mode: 'fixed' }, { realCalendar: true });
  f.time('2026-12-29T12:00:00.000Z');
  await assert.rejects(f.app.redeem(member, body(), key(1)), { code: 'POINTS_CALENDAR_SELECTION_MISSING' });
  assert.equal(f.commits(), 0);
  assert.equal(f.rows('order_requests').length, 0);
  assert.equal(f.rows('orders').length, 0);
  assert.deepEqual(f.data().holds, {});
});
test('calendar becoming invalid after a valid paid order blocks the next paid redeem but not free redeem', async () => {
  const paid = fixture({ mode: 'fixed' }, { realCalendar: true });
  await paid.app.redeem(member, body(), key(1));
  paid.calendar('missing');
  assert.equal((await paid.app.redeem(member, body(), key(1))).replayed, true);
  await assert.rejects(paid.app.redeem(member, body(), key(2)), { code: 'POINTS_CALENDAR_SELECTION_MISSING' });
  assert.equal(paid.commits(), 2);
  assert.equal(paid.rows('orders').length, 1);
  assert.equal(paid.rows('order_requests').length, 1);
  for (const shipping of [{ mode: 'free' }, { mode: 'threshold_free', pointsThreshold: 400 }]) {
    const free = fixture(shipping, { realCalendar: true });
    free.calendar('missing');
    assert.equal((await free.app.redeem(member, body('0.00'), key(1))).paymentState, 'no_payment_required');
    assert.equal(free.commits(), 1);
  }
});
test('existing paid order submits under a later approved selection, and invalid selection fails closed', async () => {
  const changed = fixture({ mode: 'fixed' }, { realCalendar: true });
  const original = await changed.app.redeem(member, body(), key(1));
  changed.calendar('alternate'); changed.time('2026-11-18T02:00:00.000Z');
  const submitted = await changed.app.command(member, 'submit', { orderId: original.orderId, expectedState: 'awaiting_payment',
    amount: '80.00', transferredAt: '2026-11-18T01:00:00.000Z', accountLast5: '12345' }, key(2));
  assert.equal(submitted.paymentState, 'awaiting_review');
  assert.equal(changed.rows('points_mall_payment_calendar_snapshots')[0].revision, '2');

  const invalid = fixture({ mode: 'fixed' }, { realCalendar: true });
  const order = await invalid.app.redeem(member, body(), key(1));
  invalid.calendar('missing'); invalid.time('2026-11-18T02:00:00.000Z');
  await assert.rejects(invalid.app.command(member, 'submit', { orderId: order.orderId, expectedState: 'awaiting_payment',
    amount: '80.00', transferredAt: '2026-11-18T01:00:00.000Z', accountLast5: '12345' }, key(2)),
  { code: 'POINTS_CALENDAR_SELECTION_MISSING' });
  assert.equal(invalid.rows('payments').length, 0);
  assert.equal(invalid.rows('points_mall_payment_calendar_snapshots').length, 0);
  assert.equal(invalid.rows('order_requests').length, 1);
  assert.equal(invalid.rows('points_redemption_orders')[0].payment_state, 'awaiting_payment');
});
test('free and threshold-free consume both holds atomically, without payment rows or deadline', async () => {
  for (const shipping of [{ mode: 'free' }, { mode: 'threshold_free', pointsThreshold: 400 }]) {
    const f = fixture(shipping), r = await f.app.redeem(member, body('0.00'), key(1));
    assert.equal(r.paymentState, 'no_payment_required'); assert.equal(r.pointsSpent, 400); assert.equal(r.paymentDueAt, null);
    assert.equal(f.data().balance, 600); assert.deepEqual(f.data().stock, { '30': 3, '31': 3 });
    assert.equal(f.rows('payments').length, 0); assert.equal(f.rows('points_mall_payment_events').length, 0);
    assert.equal(f.rows('points_mall_payment_calendar_snapshots').length, 0);
    assert.deepEqual(f.data().calls, ['points.reserve', 'stock.reserveAll', 'points.consume', 'stock.consume']);
  }
});
test('second SKU, consume and audit failures roll back all business state and request result', async () => {
  for (const failure of ['31', 'consume', 'commerce_admin_audit']) {
    const f = fixture({ mode: 'free' }); f.fault(failure);
    await assert.rejects(f.app.redeem(member, body('0.00'), key(1)), /stock conflict|stock consume failed|write failed/);
    assert.equal(f.data().balance, 1000); assert.deepEqual(f.data().stock, { '30': 5, '31': 5 });
    assert.equal(f.rows('orders').length, 0); assert.equal(f.rows('order_requests').length, 0); assert.equal(f.commits(), 0);
  }
});
test('report, rejection and confirmation preserve deadline and consume stock only once', async () => {
  const f = fixture(); const r = await f.app.redeem(member, body(), key(1));
  const submit = () => ({ orderId: r.orderId, expectedState: 'awaiting_payment', amount: '80.00', transferredAt: '2026-11-18T01:00:00.000Z', accountLast5: '12345' });
  f.time('2026-11-18T02:00:00.000Z');
  const p = await f.app.command(member, 'submit', submit(), key(2));
  assert.equal(f.data().balance, 1000);
  await assert.rejects(f.app.command(member, 'cancel', { orderId: r.orderId, expectedState: 'awaiting_review', paymentId: p.paymentId, reason: 'cancel' }, key(9)), { code: 'POINTS_MALL_PAYMENT_MANUAL_REVIEW_REQUIRED' });
  await f.app.command(admin, 'reject', { orderId: r.orderId, expectedState: 'awaiting_review', paymentId: p.paymentId, reason: 'wrong report' }, key(3));
  const p2 = await f.app.command(member, 'submit', submit(), key(4));
  assert.notEqual(p2.paymentId, p.paymentId);
  const confirm = { orderId: r.orderId, expectedState: 'awaiting_review', paymentId: p2.paymentId, amount: '80.00', bankReceivedAt: '2026-11-18T01:00:00.000Z', reference: 'BANK-1' };
  await assert.rejects(f.app.command(member, 'confirm', confirm, key(5)), { code: 'POINTS_MALL_FORBIDDEN' });
  const paid = await f.app.command(admin, 'confirm', confirm, key(5));
  assert.equal(paid.paymentState, 'paid'); assert.equal(f.data().balance, 600);
  assert.equal((await f.app.command(admin, 'confirm', confirm, key(5))).replayed, true);
  await assert.rejects(f.app.command(admin, 'confirm', confirm, key(6)), { code: 'POINTS_CHECKOUT_CONFLICT' });
  assert.deepEqual(f.data().stock, { '30': 3, '31': 3 });
  assert.equal(f.rows('points_redemption_orders')[0].payment_due_at, '2026-11-19 00:00:00.000');
  const refunded = await f.app.command(admin, 'refund', { orderId: r.orderId, expectedState: 'paid', paymentId: p2.paymentId, reason: 'return' }, key(7));
  assert.equal(refunded.shippingRefundRequired, true);
  assert.equal(f.data().balance, 1000); assert.deepEqual(f.data().stock, { '30': 5, '31': 5 });
  assert.equal(f.rows('points_redemption_orders')[0].payment_state, 'paid');
});
test('exact 24-hour boundary denies report, expiry releases once and cancellation races are serialized', async () => {
  const f = fixture(); const r = await f.app.redeem(member, body(), key(1));
  const cancel = { orderId: r.orderId, expectedState: 'awaiting_payment', reason: 'cancel' };
  await assert.rejects(f.app.command(admin, 'expire', { orderId: r.orderId, expectedState: 'awaiting_payment' }, key(2)), { code: 'POINTS_MALL_PAYMENT_NOT_DUE' });
  f.time('2026-11-19T00:00:00.000Z');
  await assert.rejects(f.app.command(member, 'submit', { orderId: r.orderId, expectedState: 'awaiting_payment', amount: '80.00', transferredAt: '2026-11-18T02:00:00.000Z', accountLast5: '12345' }, key(3)), { code: 'POINTS_MALL_PAYMENT_DEADLINE_PASSED' });
  const results = await Promise.allSettled([
    f.app.command(admin, 'expire', { orderId: r.orderId, expectedState: 'awaiting_payment' }, key(4)),
    f.app.command(member, 'cancel', cancel, key(5)),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.data().balance, 1000); assert.deepEqual(f.data().stock, { '30': 5, '31': 5 });
  assert.equal(f.data().calls.filter(c => c === 'points.release').length, 1);
});
test('unshipped free order refund credits and returns once, preserving consumed evidence', async () => {
  const f = fixture({ mode: 'free' }); const r = await f.app.redeem(member, body('0.00'), key(1));
  const b = { orderId: r.orderId, expectedState: 'no_payment_required', reason: 'refund' };
  const refunded = await f.app.command(admin, 'refund', b, key(2));
  assert.equal(refunded.restoredPoints, 400); assert.equal(refunded.shippingRefundRequired, false);
  assert.equal((await f.app.command(admin, 'refund', b, key(2))).replayed, true);
  await assert.rejects(f.app.command(admin, 'refund', b, key(3)), { code: 'POINTS_ORDER_TERMINAL' });
  assert.equal(f.data().balance, 1000); assert.deepEqual(f.data().stock, { '30': 5, '31': 5 });
  assert.equal(f.data().holds[r.orderId].state, 'consumed');
});
test('concurrent redemptions cannot oversell; unknown commit halts further commands', async () => {
  const f = fixture(); const larger = body(); larger.items.forEach(i => { i.quantity = 3; });
  const results = await Promise.allSettled([f.app.redeem(member, larger, key(1)), f.app.redeem(member, larger, key(2))]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(f.rows('orders').length, 1);
  const unknown = fixture(); unknown.fault('commit');
  await assert.rejects(unknown.app.redeem(member, body(), key(1)), { outcome: 'unknown', retryAllowed: false });
  await assert.rejects(unknown.app.redeem(member, body(), key(1)), { code: 'POINTS_CHECKOUT_HALTED' });
  unknown.fault(null);
  assert.equal((await unknown.app.lookup(member, 'redeem', key(1))).status, 'committed');
});
test('simultaneous requests sharing a key create one order and one reservation', async () => {
  const f = fixture();
  const results = await Promise.all([f.app.redeem(member, body(), key(1)), f.app.redeem(member, body(), key(1))]);
  assert.equal(results.filter(r => r.replayed).length, 1);
  assert.equal(f.rows('orders').length, 1); assert.deepEqual(f.data().stock, { '30': 3, '31': 3 });
});

test('HTTP quote supplies server prices and versions, rejects injected fields, and never reserves', async () => {
  const f = fixture({mode:'threshold_free',pointsThreshold:400});
  const b = body(); const input = {items:b.items.map(({skuId,quantity})=>({skuId,quantity})),deliveryCode:b.deliveryCode,destination:b.destination};
  const q = await f.app.quote(member,input);
  assert.equal(q.totalPoints,400); assert.equal(q.shippingFee,'0.00'); assert.equal(q.paymentRequired,false);
  assert.equal(q.request.items[0].pointsEach,100); assert.equal(q.reservation,false);
  assert.equal(f.data().balance,1000); assert.equal(f.rows('orders').length,0);
  await assert.rejects(f.app.quote(member,{...input,items:[{...input.items[0],pointsEach:1}]}));
  await assert.rejects(f.app.redeem(member,{...q.request,items:q.request.items.map(i=>({...i,pointsEach:1}))},key(50)),{code:'POINTS_OFFER_CHANGED'});
  await assert.rejects(f.app.quote({...member,authVersion:0},input),{code:'POINTS_MALL_FORBIDDEN'});
});


test('shipment stays closed unless fulfillment is explicitly enabled', async () => {
  const f = fixture({ mode: 'free' }); const r = await f.app.redeem(member, body('0.00'), key(1));
  await assert.rejects(f.app.command(admin, 'delivery', { orderId: r.orderId, expectedState: 'no_payment_required', carrierName: 'C', trackingNumber: 'T1' }, key(2)),
    { code: 'POINTS_FULFILLMENT_NOT_OPEN', status: 503 });
  assert.equal(f.rows('shipments').length, 0);
  assert.throws(() => Checkout.create({ pool: { getConnection() {} }, verifyTarget() {}, shipping: { mode: 'free' }, fulfillment: 'true' }));
});
test('admin delivery then ship: debited-only, versioned, idempotent, atomic, and terminal afterwards', async () => {
  const f = fixture({ mode: 'free' }, { fulfillment: true }); const r = await f.app.redeem(member, body('0.00'), key(1));
  const base = { orderId: r.orderId, expectedState: 'no_payment_required' };
  const save = (extra, n, actor = admin) => f.app.command(actor, 'delivery', { ...base, carrierName: 'Synthetic Carrier', trackingNumber: 'TRK-1', ...extra }, key(n));
  await assert.rejects(save({}, 2, member), { code: 'POINTS_MALL_FORBIDDEN' });
  await assert.rejects(f.app.command(admin, 'ship', base, key(3)), { code: 'POINTS_SHIPMENT_DATA_INCOMPLETE' });
  await assert.rejects(save({ trackingUrl: 'http://track.example/1' }, 4), { code: 'POINTS_SHIPMENT_INPUT_INVALID', status: 400 });
  await assert.rejects(save({ trackingNumber: '  ' }, 5), { code: 'POINTS_SHIPMENT_INPUT_INVALID' });
  const d1 = await save({ trackingUrl: 'https://track.example/1' }, 6);
  assert.equal(d1.logisticsStatus, '待交寄'); assert.match(d1.dispatchVersion, /^[a-f0-9]{64}$/);
  await assert.rejects(save({ trackingNumber: 'TRK-2' }, 7), { code: 'POINTS_SHIPMENT_VERSION_CONFLICT' });
  const d2 = await save({ trackingNumber: 'TRK-2', expectedDispatchVersion: d1.dispatchVersion }, 8);
  assert.notEqual(d2.dispatchVersion, d1.dispatchVersion); assert.equal(f.rows('shipments').length, 1);
  await assert.rejects(f.app.command(admin, 'ship', { ...base, expectedDispatchVersion: d1.dispatchVersion }, key(9)), { code: 'POINTS_SHIPMENT_VERSION_CONFLICT' });
  // Audit failure inside the same transaction leaves order and shipment unshipped.
  f.fault('commerce_admin_audit');
  await assert.rejects(f.app.command(admin, 'ship', { ...base, expectedDispatchVersion: d2.dispatchVersion }, key(10)), /write failed/);
  f.fault(undefined);
  assert.equal(f.rows('orders')[0].order_status, '已成立'); assert.equal(f.rows('shipments')[0].shipped_at, undefined);
  const ship = { ...base, expectedDispatchVersion: d2.dispatchVersion };
  const shipped = await f.app.command(admin, 'ship', ship, key(11));
  assert.equal(shipped.orderStatus, 'shipped'); assert.equal(f.rows('orders')[0].order_status, '已出貨');
  assert.equal(f.rows('shipments')[0].logistics_status, '運送中');
  assert.ok(f.rows('commerce_admin_audit').some(a => a.action === 'points_mall_ship'));
  assert.equal((await f.app.command(admin, 'ship', ship, key(11))).replayed, true);
  for (const [action, b] of [['ship', ship], ['delivery', { ...base, carrierName: 'C', trackingNumber: 'T', expectedDispatchVersion: d2.dispatchVersion }],
    ['refund', { ...base, reason: 'after shipment' }]])
    await assert.rejects(f.app.command(admin, action, b, key(20 + action.length)), { code: 'POINTS_ORDER_TERMINAL' });
  assert.equal(f.data().balance, 600); assert.deepEqual(f.data().stock, { '30': 3, '31': 3 });
});
test('unpaid or under-review orders cannot receive delivery data or be shipped; member cancel blocked after shipment', async () => {
  const f = fixture({ mode: 'fixed' }, { fulfillment: true }); const r = await f.app.redeem(member, body(), key(1));
  await assert.rejects(f.app.command(admin, 'delivery', { orderId: r.orderId, expectedState: 'awaiting_payment', carrierName: 'C', trackingNumber: 'T' }, key(2)),
    { code: 'POINTS_SHIPMENT_NOT_READY' });
  f.time('2026-11-18T02:00:00.000Z');
  const p = await f.app.command(member, 'submit', { orderId: r.orderId, expectedState: 'awaiting_payment', amount: '80.00', transferredAt: '2026-11-18T01:00:00.000Z', accountLast5: '12345' }, key(3));
  await assert.rejects(f.app.command(admin, 'ship', { orderId: r.orderId, expectedState: 'awaiting_review', paymentId: p.paymentId }, key(4)), { code: 'POINTS_SHIPMENT_NOT_READY' });
  await f.app.command(admin, 'confirm', { orderId: r.orderId, expectedState: 'awaiting_review', paymentId: p.paymentId, amount: '80.00', bankReceivedAt: '2026-11-18T01:00:00.000Z', reference: 'B' }, key(5));
  const paid = { orderId: r.orderId, expectedState: 'paid', paymentId: p.paymentId };
  const d = await f.app.command(admin, 'delivery', { ...paid, carrierName: 'C', trackingNumber: 'T' }, key(6));
  await f.app.command(admin, 'ship', { ...paid, expectedDispatchVersion: d.dispatchVersion }, key(7));
  await assert.rejects(f.app.command(member, 'cancel', { ...paid, reason: 'late' }, key(8)), { code: 'POINTS_ORDER_TERMINAL' });
});
test('綠界金流 (067): a shipping fee paid online debits once; open numbers keep the redemption; refund and shipping as paid', async () => {
  const f = fixture({ mode: 'fixed' }, { fulfillment: true }); const r = await f.app.redeem(member, body(), key(1));
  const pay = (status, extra = {}) => f.rows('ecpay_payments').push({ id: String(f.rows('ecpay_payments').length + 1), scope: 'order', order_id: r.orderId, status,
    expireAt: null, createdAt: '2026-11-18T00:10:00.000000Z', paidAt: null, ...extra });
  // Nothing paid yet: nothing to settle.
  assert.deepEqual(await f.app.syncOnline(), []);
  assert.equal((await f.app.settleOnline(r.orderId)).status, 'waiting');
  // An ATM number that can still be paid: no transfer report, no cancel, no expiry (even after the 24 hours).
  pay('awaiting_payment', { expireAt: '2026-11-19T15:59:59.000000Z' });
  f.time('2026-11-18T02:00:00.000Z');
  assert.equal((await f.app.inspect(member, r.orderId)).onlinePayment, 'open');
  assert.deepEqual((await f.app.inspect(member, r.orderId)).actions, []);
  await assert.rejects(f.app.command(member, 'submit', { orderId: r.orderId, expectedState: 'awaiting_payment', amount: '80.00', transferredAt: '2026-11-18T01:00:00.000Z', accountLast5: '12345' }, key(2)), { code: 'POINTS_MALL_ONLINE_PAYMENT_OPEN' });
  await assert.rejects(f.app.command(member, 'cancel', { orderId: r.orderId, expectedState: 'awaiting_payment', reason: 'cancel' }, key(3)), { code: 'POINTS_MALL_ONLINE_PAYMENT_OPEN' });
  f.time('2026-11-19T01:00:00.000Z');
  assert.deepEqual((await f.app.expirable(admin)).due, [], 'not listed for expiry while the number is open');
  await assert.rejects(f.app.command(admin, 'expire', { orderId: r.orderId, expectedState: 'awaiting_payment' }, key(4)), { code: 'POINTS_MALL_ONLINE_PAYMENT_OPEN' });
  // Paid at the convenience store after the 24 hours (the number was issued in time): settled once.
  Object.assign(f.rows('ecpay_payments')[0], { status: 'paid', paidAt: '2026-11-19T00:30:00.000000Z' });
  const settled = await f.app.syncOnline();
  assert.deepEqual(settled.map(x => [x.orderId, x.status]), [[r.orderId, 'settled']]);
  assert.equal(f.data().balance, 600); assert.deepEqual(f.data().calls.filter(c => c === 'points.consume' || c === 'stock.consume'), ['points.consume', 'stock.consume']);
  const row = f.rows('points_redemption_orders')[0];
  assert.equal(row.payment_state, 'paid_online'); assert.equal(row.shipping_payment_status, 'paid'); assert.equal(row.active_payment_id, null);
  assert.equal(f.rows('orders')[0].payment_status, '已付款');
  assert.equal(f.rows('payments').length, 0, 'no transfer report is written');
  assert.deepEqual(await f.app.syncOnline(), [], 'repeating is harmless');
  assert.equal((await f.app.settleOnline(r.orderId)).status, 'unchanged');
  // Shipped and refunded like a transfer-paid redemption.
  const view = await f.app.inspect(admin, r.orderId, true);
  assert.equal(view.paymentState, 'paid_online'); assert.deepEqual(view.actions, ['delivery', 'refund']);
  const refunded = await f.app.command(admin, 'refund', { orderId: r.orderId, expectedState: 'paid_online', reason: 'return' }, key(5));
  assert.equal(refunded.shippingRefundRequired, true); assert.equal(f.data().balance, 1000);
});
test('綠界金流 (067): a 合併付款 group payment settles its redemption; a started card payment holds expiry 30 minutes', async () => {
  const f = fixture(); const r = await f.app.redeem(member, body(), key(1));
  f.rows('order_payment_groups').push({ order_id: r.orderId, group_id: r.orderId }, { order_id: '99', group_id: r.orderId });
  f.rows('ecpay_payments').push({ id: '1', scope: 'group', order_id: r.orderId, status: 'started', expireAt: null, createdAt: '2026-11-18T23:50:00.000000Z', paidAt: null });
  f.time('2026-11-19T00:10:00.000Z');
  await assert.rejects(f.app.command(admin, 'expire', { orderId: r.orderId, expectedState: 'awaiting_payment' }, key(2)), { code: 'POINTS_MALL_ONLINE_PAYMENT_OPEN' });
  assert.equal((await f.app.inspect(member, r.orderId)).groupId, r.orderId);
  f.time('2026-11-19T00:30:00.000Z');
  assert.equal((await f.app.expirable(admin)).due.length, 1, 'the card payment was abandoned: due again');
  Object.assign(f.rows('ecpay_payments')[0], { status: 'paid', paidAt: '2026-11-19T00:05:00.000000Z' });
  assert.equal((await f.app.settleOnline(r.orderId)).status, 'settled');
  assert.equal(f.rows('points_redemption_orders')[0].payment_state, 'paid_online');
  // Settling never touches a redemption that is no longer awaiting its fee.
  const g = fixture(); const s = await g.app.redeem(member, body(), key(1));
  g.rows('ecpay_payments').push({ id: '1', scope: 'order', order_id: s.orderId, status: 'paid', expireAt: null, createdAt: '2026-11-18T00:10:00.000000Z', paidAt: '2026-11-18T00:20:00.000000Z' });
  g.time('2026-11-19T00:00:00.000Z');
  g.rows('ecpay_payments')[0].status = 'failed';
  await g.app.command(admin, 'expire', { orderId: s.orderId, expectedState: 'awaiting_payment' }, key(2));
  g.rows('ecpay_payments')[0].status = 'paid';
  assert.deepEqual(await g.app.syncOnline(), [], 'an expired redemption is left for the admin');
});
test('合併付款: a member cannot cancel a grouped redemption alone while the group\'s cash orders are unpaid; once they are cancelled it can', async () => {
  const f = fixture(); const r = await f.app.redeem(member, body(), key(1));
  f.rows('order_payment_groups').push({ order_id: '99', group_id: '99' }, { order_id: r.orderId, group_id: '99' });
  f.rows('orders').push({ id: '99', payment_method: 'bank_transfer', order_status: '待付款', payment_status: '未付款' });
  await assert.rejects(f.app.command(member, 'cancel', { orderId: r.orderId, expectedState: 'awaiting_payment', reason: 'x' }, key(2)), { code: 'POINTS_MALL_GROUP_CANCEL' });
  f.rows('orders').find(o => o.id === '99').order_status = '已取消';
  const done = await f.app.command(member, 'cancel', { orderId: r.orderId, expectedState: 'awaiting_payment', reason: 'x' }, key(3));
  assert.equal(done.paymentState, 'cancelled');
});
test('admin batch expiry: only due unpaid orders expire, each via the expire command; review-overdue is remind-only; replay is safe', async () => {
  const f = fixture(); const one = () => ({ ...body(), items: body().items.map(i => ({ ...i, quantity: 1 })) });
  const a = await f.app.redeem(member, one(), key(1));
  f.time('2026-11-18T12:00:00.000Z'); const b = await f.app.redeem(member, one(), key(2));
  const c = await f.app.redeem(member, one(), key(3));
  await f.app.command(member, 'submit', { orderId: c.orderId, expectedState: 'awaiting_payment', amount: '80.00', transferredAt: '2026-11-18T12:00:00.000Z', accountLast5: '12345' }, key(4));
  f.time('2026-11-19T06:00:00.000Z');
  await assert.rejects(f.app.expirable(member), { code: 'POINTS_MALL_FORBIDDEN' });
  const list = await f.app.expirable(admin);
  assert.deepEqual(list.due.map(d => d.orderId), [a.orderId]); assert.deepEqual(list.reviewOverdue, []);
  await assert.rejects(f.app.expireBatch(admin, { orderIds: [a.orderId, a.orderId] }, key(9)), { code: 'POINTS_BATCH_DUPLICATE_ORDER', status: 400 });
  await assert.rejects(f.app.expireBatch(member, { orderIds: [a.orderId] }, key(9)), { code: 'POINTS_MALL_FORBIDDEN' });
  const r = await f.app.expireBatch(admin, { orderIds: [a.orderId, b.orderId, c.orderId] }, key(10));
  assert.deepEqual(r.results.map(x => [x.orderId, x.status, x.code]), [[a.orderId, 'expired', undefined],
    [b.orderId, 'skipped', 'POINTS_MALL_PAYMENT_NOT_DUE'], [c.orderId, 'skipped', 'POINTS_CHECKOUT_CONFLICT']]);
  assert.deepEqual(r.counts, { requested: 3, expired: 1, skipped: 2, failed: 0, notAttempted: 0 }); assert.equal(r.complete, false);
  assert.equal(f.rows('orders').find(o => o.id === c.orderId).order_status, '已成立');
  assert.equal(f.rows('points_redemption_orders').find(x => x.order_id === c.orderId).payment_state, 'awaiting_review');
  const again = await f.app.expireBatch(admin, { orderIds: [a.orderId, b.orderId, c.orderId] }, key(10));
  assert.equal(again.results[0].replayed, true); assert.equal(again.results[0].requestKey, r.results[0].requestKey);
  assert.equal(f.data().calls.filter(x => x === 'points.release').length, 1);
  assert.ok(f.rows('commerce_admin_audit').some(x => x.action === 'points_mall_expire' && x.order_id === a.orderId));
  f.time('2026-11-20T10:00:00.000Z');
  const later = await f.app.expirable(admin);
  assert.deepEqual(later.due.map(d => d.orderId), [b.orderId]); assert.deepEqual(later.reviewOverdue.map(x => x.orderId), [c.orderId]);
  const r2 = await f.app.expireBatch(admin, { orderIds: [b.orderId, c.orderId] }, key(11));
  assert.deepEqual(r2.results.map(x => x.status), ['expired', 'skipped']); // awaiting_review is never closed
});
test('batch expiry stops on a non-definite failure and reports the remaining orders as not attempted', async () => {
  const f = fixture(); const one = () => ({ ...body(), items: body().items.map(i => ({ ...i, quantity: 1 })) });
  const a = await f.app.redeem(member, one(), key(1)), b = await f.app.redeem(member, one(), key(2));
  f.time('2026-11-19T06:00:00.000Z'); f.fault('points_mall_payment_events');
  const r = await f.app.expireBatch(admin, { orderIds: [a.orderId, b.orderId] }, key(5));
  assert.deepEqual(r.results.map(x => [x.status, x.code]), [['failed', 'POINTS_CHECKOUT_UNAVAILABLE'], ['not_attempted', undefined]]);
  assert.equal(f.rows('orders').filter(o => o.order_status === '已取消').length, 0); assert.equal(f.data().calls.filter(x => x === 'points.release').length, 0);
  assert.equal(r.complete, false); assert.deepEqual(r.counts, { requested: 2, expired: 0, skipped: 0, failed: 1, notAttempted: 1 });
});

// ---------- admin-managed delivery methods (schema 050) ----------
const Methods = require('../services/shipping-methods');
function methodSource(options) {
  // Mutable so a test can edit a method after an order exists, like an admin would.
  const state = { options };
  return { state, source: { kind: 'test', async find(_c, code) { return state.options.find(o => o.code === code) || null; },
    async list() { return [...state.options]; } } };
}
const storeBody = () => ({ ...body('60.00'), destination: { recipientName: 'Test member', phone: '0912345678', storeId: '123456',
  storeName: 'Synthetic store', storeAddress: 'Synthetic road 1' } });

test('delivery fee and label come from the method source and are snapshotted on the order', async () => {
  const m = methodSource([{ code: 'post', label: '郵局（後台）', fee: '95.00', destination: 'address' }]);
  const f = fixture({ mode: 'fixed' }, { deliveryMethods: m.source });
  await assert.rejects(f.app.redeem(member, body('80.00'), key(901)), { code: 'POINTS_SHIPPING_FEE_CHANGED' });
  const r = await f.app.redeem(member, body('95.00'), key(902));
  assert.equal(r.shippingFee, '95.00');
  const snap = JSON.parse(f.rows('order_items').at(-1).product_snapshot);
  assert.deepEqual(snap.delivery, { code: 'post', label: '郵局（後台）', destination: 'address' });
  assert.equal(snap.shipping.fee, '95.00');
  // A later admin edit does not invalidate the existing order: the member can still cancel it.
  m.state.options = [{ code: 'post', label: '郵局', fee: '120.00', destination: 'address' }];
  const cancelled = await f.app.command(member, 'cancel', { orderId: r.orderId, expectedState: 'awaiting_payment', reason: 'changed mind' }, key(903));
  assert.equal(cancelled.paymentState, 'cancelled');
});

test('a zero-fee method is free shipping: points are consumed at once and no payment is due', async () => {
  const m = methodSource([{ code: 'post', label: '免運', fee: '0.00', destination: 'address' }]);
  const f = fixture({ mode: 'fixed' }, { deliveryMethods: m.source });
  const r = await f.app.redeem(member, body('0.00'), key(904));
  assert.equal(r.paymentDueAt, null); assert.equal(r.paymentState, 'no_payment_required');
  assert.equal(f.rows('points_redemption_orders').at(-1).shipping_payment_status, 'not_required');
});

test('unknown or removed methods are refused; store methods need a store recipient', async () => {
  const m = methodSource([{ code: 'post', label: '超商', fee: '60.00', destination: 'store' }]);
  const f = fixture({ mode: 'fixed' }, { deliveryMethods: m.source });
  await assert.rejects(f.app.redeem(member, body('60.00'), key(905)), { code: 'INVALID_FIELDS' });
  const r = await f.app.redeem(member, storeBody(), key(906));
  assert.equal(r.shippingFee, '60.00');
  assert.equal(JSON.parse(f.rows('order_items').at(-1).product_snapshot).recipient.kind, 'store');
  m.state.options = [];
  await assert.rejects(f.app.redeem(member, storeBody(), key(907)), { code: 'POINTS_DELIVERY_INVALID' });
  await assert.rejects(f.app.redeem(member, { ...storeBody(), deliveryCode: 'Post' }, key(908)), { code: 'POINTS_DELIVERY_INVALID' });
  assert.deepEqual(await f.app.deliveryOptions(), []);
});

test('default source keeps the original fixed options', async () => {
  const f = fixture();
  assert.deepEqual((await f.app.deliveryOptions()).map(o => [o.code, o.fee]), Shipping.DELIVERY.map(o => [o.code, o.fee]));
  assert.equal(typeof Methods.staticSource, 'function');
});

// ---------- 綠界物流 (schema 061) ----------
test('綠界物流: ECPay receiver rules apply at quote and redeem; a redemption placed on its own records its store or address', async () => {
  const m = methodSource([{ code: 'post', label: '7-11', fee: '60.00', destination: 'store', ecpay: 'UNIMARTC2C' }]);
  const f = fixture({ mode: 'fixed' }, { deliveryMethods: m.source });
  // "Test member" has a space: not a name ECPay accepts.
  await assert.rejects(f.app.redeem(member, storeBody(), key(910)), { code: 'LOGISTICS_RECIPIENT_INVALID' });
  await assert.rejects(f.app.quote(member, { items: [{ skuId: '30', quantity: 1 }], deliveryCode: 'post', destination: storeBody().destination }),
    { code: 'LOGISTICS_RECIPIENT_INVALID' });
  assert.equal(f.rows('orders').length, 0);
  const store = { recipientName: '王小明', phone: '0912-345-678', storeId: '131386', storeName: '測試門市', storeAddress: '臺北市測試路一號' };
  const r = await f.app.redeem(member, { ...storeBody(), destination: store }, key(911));
  const row = f.rows('order_logistics').at(-1);
  assert.deepEqual([row.order_id, row.subtype, row.receiver_name, row.receiver_phone, row.store_id, row.store_name, row.store_address, row.zip, row.address],
    [r.orderId, 'UNIMARTC2C', '王小明', '0912345678', '131386', '測試門市', '臺北市測試路一號', null, null]);
  // The snapshot says so: the admin page points to the order page for booking.
  assert.equal(JSON.parse(f.rows('order_items').at(-1).product_snapshot).delivery.ecpay, 'UNIMARTC2C');
  // A store code ECPay could not have sent is refused.
  await assert.rejects(f.app.redeem(member, { ...storeBody(), destination: { ...store, storeId: '台北-1' } }, key(912)), { code: 'LOGISTICS_STORE_REQUIRED' });
});

test('綠界物流: home delivery keeps zip + address; methods without ECPay record nothing', async () => {
  const m = methodSource([{ code: 'post', label: '黑貓', fee: '95.00', destination: 'address', ecpay: 'TCAT' }]);
  const f = fixture({ mode: 'fixed' }, { deliveryMethods: m.source });
  const named = { ...body('95.00'), destination: { ...body().destination, recipientName: '王小明', detail: '測試路一段一號' } };
  const r = await f.app.redeem(member, named, key(913));
  const row = f.rows('order_logistics').at(-1);
  assert.deepEqual([row.order_id, row.subtype, row.store_id, row.zip, row.address], [r.orderId, 'TCAT', null, '100', '臺北市中正區測試路一段一號']);
  m.state.options = [{ code: 'post', label: '郵局', fee: '95.00', destination: 'address' }];
  await f.app.redeem(member, body('95.00'), key(914));
  assert.equal(f.rows('order_logistics').length, 1);
  assert.equal('ecpay' in JSON.parse(f.rows('order_items').at(-1).product_snapshot).delivery, false);
});
