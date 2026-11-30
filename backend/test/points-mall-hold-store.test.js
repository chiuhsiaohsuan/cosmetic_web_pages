'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../services/points-mall-hold-store');
const Stock = require('../services/points-mall-stock-hold');

const now = '2026-11-15T00:00:00.000Z';
const dbTime = value => value === null ? null : value.replace('Z', '000Z');
function fixture() {
  let state = {
    orders: [{ id: '10', userId: '1', payment_method: 'points' }, { id: '11', userId: '1', payment_method: 'points' },
      { id: '12', userId: '1', payment_method: 'points' }],
    account: { pending_points: 0, available_points: 180, debt_points: 0 },
    ledger: { pending: 0, available: 180, debt: 0 }, redeemedPoints: 0,
    lots: [
      { id: '1', userId: '1', points: 100, effective_at: '2026-01-01T00:00:00.000Z', expires_at: '2026-11-20T00:00:00.000Z', voided_at: null },
      { id: '2', userId: '1', points: 100, effective_at: '2026-01-01T00:00:00.000Z', expires_at: '2026-12-01T00:00:00.000Z', voided_at: null },
    ],
    allocations: [{ lotId: '1', points: 20 }],
    holds: [], details: [], txns: [],
    items: [{ id: '20', orderId: '10', skuId: '30', quantity: 2 },
      { id: '21', orderId: '11', skuId: '30', quantity: 2 }],
    products: [{ id: '30', stock: 3, stockVersion: '0' }],
    stockHolds: [], movements: [], releaseEvents: [], impacts: [], expiries: [],
  };
  let fault = null;
  const queries = [];
  async function transaction(work) {
    const snapshot = structuredClone(state);
    const c = { async query(sql, args = []) {
      queries.push(sql.replace(/\s+/g, ' '));
      if (sql.startsWith('SELECT refund_id FROM points_mall_refund_hold_impacts')) return [state.impacts];
      if (sql.startsWith('SELECT order_id FROM points_mall_hold_release_events')) return [[state.releaseEvents.find(e => e.orderId === args[0] && e.userId === args[1])]];
      if (sql.startsWith('INSERT INTO points_mall_release_expiries')) {
        if (fault === 'release-evidence') throw Error('release evidence failed');
        state.expiries.push({ orderId: args[0], lotId: args[1], points: args[3] }); return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE points_mall_point_holds SET state='released'")) {
        const h = state.holds.find(h => h.orderId === args[1] && h.userId === args[2] && h.state === 'active');
        if (!h) return [{ affectedRows: 0 }]; h.state = 'released'; return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(a.lot_id AS CHAR) AS lotId,a.points,'))
        return [state.allocations.filter(a => a.txnId === args[0]).sort((a, b) => Number(a.lotId) - Number(b.lotId))
          .map(a => ({ ...a, sourceReversed: state.sourceReversed ? 1 : 0, refundPending: 0 }))];
      if (sql.startsWith('SELECT id FROM sku_inventory_movements WHERE event_key')) return [state.movements.filter(m => m.event === args[0])];
      if (sql.startsWith('UPDATE points_accounts SET available_points=available_points+')) {
        if (fault === 'refund-account') throw Error('refund account failed');
        state.account.available_points += args[0]; return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(user_id AS CHAR) AS userId,points,state'))
        return [[state.holds.find(h => h.orderId === args[0])]];
      if (sql.startsWith('SELECT CAST(user_id AS CHAR) AS userId,state'))
        return [[state.holds.find(h => h.orderId === args[0])]];
      if (sql.startsWith('SELECT CAST(user_id AS CHAR) AS userId,CAST(order_item_id'))
        return [state.stockHolds.filter(h => h.orderId === args[0]).sort((a, b) => Number(a.itemId) - Number(b.itemId))];
      if (sql.startsWith('SELECT CAST(order_item_id AS CHAR) AS itemId FROM points_mall_stock_holds'))
        return [state.stockHolds.filter(h => h.orderId === args[0]).map(h => ({ itemId: h.itemId }))];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS itemId,CAST(order_id'))
        return [state.items.filter(i => i.orderId === args[0]).sort((a, b) => Number(a.id) - Number(b.id))
          .map(i => ({ itemId: i.id, orderId: i.orderId, skuId: i.skuId, quantity: i.quantity }))];
      if (sql.startsWith('INSERT INTO points_mall_hold_release_events')) {
        if (state.releaseEvents.some(e => e.orderId === args[0])) throw Error('duplicate release event');
        state.releaseEvents.push({ orderId: args[0], userId: args[1], key: args[2] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(user_id AS CHAR) AS userId,CAST(order_id AS CHAR)') && sql.includes('FROM points_transactions')) {
        const txn = state.txns.find(t => t.id === args[0]);
        return [[txn && { userId: txn.userId, orderId: txn.orderId, type: 'redeem',
          pendingDelta: 0, availableDelta: txn.delta, debtDelta: 0,
          pending_delta: 0, available_delta: txn.delta, debt_delta: 0 }]];
      }
      if (sql.startsWith('SELECT t.type,CAST(t.user_id AS CHAR)')) {
        const txn = state.txns.find(t => t.id === args[0]);
        return [[txn && { type: txn.type, userId: txn.userId, lotId: txn.lotId,
          pendingDelta: 0, availableDelta: txn.delta, debtDelta: 0 }]];
      }
      if (sql.startsWith('SELECT CAST(user_id AS CHAR)')) return [[state.orders.find(o => o.id === args[0])]];
      if (sql.startsWith('INSERT INTO points_accounts')) return [{ affectedRows: 1 }];
      if (sql.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: args[0] }]];
      if (sql.startsWith('SELECT order_id FROM points_mall_point_holds')) return [[state.holds.find(h => h.orderId === args[0])]];
      if (sql.startsWith('SELECT order_id FROM points_mall_stock_holds')) return [[state.stockHolds.find(h => h.orderId === args[0])]];
      if (sql.startsWith('SELECT CAST(order_id AS CHAR)')) return [[state.items.find(i => i.id === args[0])]];
      if (sql.startsWith('SELECT stock,CAST(stock_version')) return [[state.products.find(p => p.id === args[0])]];
      if (sql.startsWith('SELECT CAST(product_id AS CHAR) AS skuId,movement_type')) {
        const m = state.movements.find(m => m.id === args[0]);
        return [[m && { skuId: m.skuId, type: m.type, delta: m.delta, stockBefore: m.before,
          stockAfter: m.after, itemId: m.itemId, eventKey: m.event }]];
      }
      if (sql.startsWith('UPDATE products SET stock=stock-')) {
        const p = state.products.find(product => product.id === args[1]);
        if (!p || p.stock < args[2] || p.stockVersion !== args[3]) return [{ affectedRows: 0 }];
        p.stock -= args[0]; p.stockVersion = String(BigInt(p.stockVersion) + 1n);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE products SET stock=stock+')) {
        const p = state.products.find(product => product.id === args[1]);
        if (!p || p.stockVersion !== args[2]) return [{ affectedRows: 0 }];
        p.stock += args[0]; p.stockVersion = String(BigInt(p.stockVersion) + 1n);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO sku_inventory_movements')) {
        if (fault === 'movement') throw Error('movement insert failed');
        state.movements.push({ id: String(state.movements.length + 100), skuId: args[0],
          type: sql.includes("'approved_return'") ? 'approved_return' : sql.includes("'mall_hold_release'") ? 'mall_hold_release' : 'mall_hold',
          delta: args[1], before: args[2], after: args[3], version: args[4], itemId: args[5], event: args[6] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(LAST_INSERT_ID()')) return [[{ id: state.movements.at(-1)?.id }]];
      if (sql.startsWith('INSERT INTO points_mall_stock_holds')) {
        if (fault === 'stock') throw Error('stock hold insert failed');
        state.stockHolds.push({ orderId: args[0], userId: args[1], itemId: args[2], skuId: args[3],
          quantity: args[4], movementId: args[5], state: 'active', createdAt: dbTime(args[6].replace(' ', 'T') + 'Z') });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE points_mall_stock_holds SET state='consumed'")) {
        if (fault === 'stock-consume') throw Error('stock consume failed');
        const h = state.stockHolds.find(h => h.itemId === args[2] && h.orderId === args[3] && h.userId === args[4] && h.state === 'active');
        if (!h) return [{ affectedRows: 0 }];
        h.state = 'consumed'; h.debitTxnId = args[1];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE points_mall_stock_holds SET')) {
        if (fault === 'finalize') throw Error('stock hold finalize failed');
        const h = state.stockHolds.find(h => h.itemId === args[3] && h.orderId === args[4] && h.state === 'active');
        if (!h) return [{ affectedRows: 0 }];
        h.state = 'released'; h.releaseMovementId = args[1]; h.releaseOrderId = args[2];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT pending_points,available_points')) return [[state.account]];
      if (sql.includes('SUM(pending_delta)')) return [[state.ledger]];
      if (sql.startsWith('SELECT CAST(id AS CHAR) AS id,request_hash AS requestHash FROM points_transactions')) {
        const txn = state.txns.find(t => t.key === args[0]);
        return [[txn && { id: txn.id, requestHash: txn.hash }]];
      }
      if (sql.startsWith('INSERT INTO points_transactions')) {
        if (fault === 'ledger') throw Error('ledger insert failed');
        if (sql.includes('VALUES(?,?,?,?,0,')) {
          state.txns.push({ id: String(state.txns.length + 1000), userId: String(args[0]), type: args[1],
            delta: args[3], lotId: args[4], orderId: String(args[5]), key: args[6], hash: args[7] });
          state.ledger.available += args[3]; return [{ affectedRows: 1 }];
        }
        const type = sql.includes("'expire'") ? 'expire' : 'redeem';
        state.txns.push({ id: String(state.txns.length + 1000), userId: args[0], delta: args[1],
          ...(type === 'expire' ? { type, lotId: args[2] } : { type, orderId: args[2] }),
          key: args[3], hash: args[4] });
        state.ledger.available += args[1];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO points_allocations')) {
        if (fault === 'allocation') throw Error('allocation insert failed');
        state.allocations.push({ txnId: args[0], lotId: args[1], points: args[2] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE points_accounts SET available_points=available_points-')) {
        if (fault === 'account') throw Error('account update failed');
        if (state.account.available_points < args[3] || (sql.includes('debt_points=0') && state.account.debt_points !== 0))
          return [{ affectedRows: 0 }];
        state.account.available_points -= args[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE points_mall_point_holds SET state='consumed'")) {
        if (fault === 'consume') throw Error('hold update failed');
        const h = state.holds.find(h => h.orderId === args[2] && h.userId === args[3] && h.state === 'active');
        if (!h) return [{ affectedRows: 0 }];
        h.state = 'consumed'; h.debitTxnId = args[1]; h.finalizedAt = dbTime(args[0].replace(' ', 'T') + 'Z');
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT CAST(lot_id AS CHAR) AS lotId,points FROM points_mall_point_hold_lots'))
        return [state.details.filter(d => d.orderId === args[0] && d.userId === args[1])
          .map(d => ({ lotId: d.lotId, points: d.points })).sort((a, b) => Number(a.lotId) - Number(b.lotId))];
      if (sql.startsWith('SELECT CAST(lot_id AS CHAR) AS lotId,points FROM points_allocations'))
        return [state.allocations.filter(a => a.txnId === args[0])
          .map(a => ({ lotId: a.lotId, points: a.points })).sort((a, b) => Number(a.lotId) - Number(b.lotId))];
      if (sql.startsWith('SELECT CAST(l.id AS CHAR)')) return [state.lots.filter(l => l.userId === args[0]).map(l => ({
        ...l, effective_at: dbTime(l.effective_at), expires_at: dbTime(l.expires_at), voided_at: dbTime(l.voided_at),
      }))];
      if (sql.startsWith('SELECT CAST(a.lot_id AS CHAR)')) {
        const totals = new Map();
        for (const a of state.allocations) totals.set(a.lotId, (totals.get(a.lotId) || 0) + a.points);
        return [[...totals].map(([lotId, points]) => ({ lotId, points }))];
      }
      if (sql.includes('AS redeemedPoints')) return [[{ redeemedPoints: state.redeemedPoints }]];
      if (sql.startsWith('SELECT CAST(h.order_id AS CHAR)')) {
        return [state.holds.filter(h => h.state === 'active').flatMap(h => {
          const details = state.details.filter(d => d.orderId === h.orderId);
          return (details.length ? details : [{ lotId: null, points: null }]).map(d => ({
            ...h, createdAt: h.createdAt ?? null, lotId: d.lotId, points: d.points, total: h.points,
            lotOwner: state.lots.find(l => l.id === d.lotId)?.userId ?? null,
          })).filter(row => row.userId === args[0] || row.lotOwner === args[1]);
        })];
      }
      if (sql.startsWith('INSERT INTO points_mall_point_holds')) {
        state.holds.push({ orderId: args[0], userId: args[1], points: args[2], state: 'active',
          createdAt: dbTime(args[3].replace(' ', 'T') + 'Z') });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO points_mall_point_hold_lots')) {
        if (fault === 'detail') throw Error('detail insert failed');
        state.details.push({ orderId: args[0], userId: args[1], lotId: args[2], points: args[3] });
        return [{ affectedRows: 1 }];
      }
      throw Error('Unexpected SQL: ' + sql);
    }};
    try { return await work(c); } catch (error) { state = snapshot; throw error; }
  }
  return { transaction, state: () => state, queries, fail: value => { fault = value; } };
}
const reserve = (f, orderId, points, clock = () => new Date(now)) =>
  f.transaction(c => Store.reserve(c, { userId: '1', orderId, points }, { clock }));

test('persists FEFO holds without posting a debit and excludes them from another reservation', async () => {
  const f = fixture();
  const first = await reserve(f, '10', 100);
  assert.deepEqual(first.allocations, [{ lotId: '1', points: 80 }, { lotId: '2', points: 20 }]);
  assert.deepEqual((await reserve(f, '11', 80)).allocations, [{ lotId: '2', points: 80 }]);
  assert.equal(f.state().account.available_points, 180);
  assert.equal(f.state().allocations.length, 1);
  await assert.rejects(reserve(f, '12', 1), { code: 'POINTS_INSUFFICIENT' });
  await assert.rejects(reserve(f, '10', 1), { code: 'POINTS_HOLD_ALREADY_EXISTS' });
  assert.ok(f.queries.findIndex(q => q.includes('FROM orders WHERE')) <
    f.queries.findIndex(q => q.startsWith('SELECT user_id FROM points_accounts')));
});

test('rechecks time after lot locks and rejects insufficient or indebted accounts', async () => {
  const f = fixture();
  await assert.rejects(reserve(f, '10', 101, () => {
    assert.ok(f.queries.some(q => q.includes('FROM points_lots l WHERE') && q.includes('FOR UPDATE')));
    return new Date('2026-11-20T00:00:00.000Z');
  }), { code: 'POINTS_INSUFFICIENT' });
  f.state().account.debt_points = 1; f.state().ledger.debt = 1;
  await assert.rejects(reserve(f, '10', 1), { code: 'POINTS_DEBT' });
  assert.equal(f.state().holds.length, 0);
});

test('rejects inconsistent ledger and incomplete or foreign-owned active holds', async () => {
  const f = fixture();
  f.state().ledger.available = 179;
  await assert.rejects(reserve(f, '10', 1), { code: 'POINTS_LEDGER_INCONSISTENT' });
  f.state().ledger.available = 180;
  f.state().holds.push({ orderId: '99', userId: '1', points: 10, state: 'active' });
  f.state().details.push({ orderId: '99', lotId: '1', points: 9 });
  await assert.rejects(reserve(f, '10', 1), { code: 'POINTS_HOLD_DATA_INVALID' });
  f.state().holds[0].userId = '2'; f.state().details[0].points = 10;
  await assert.rejects(reserve(f, '10', 1), { code: 'POINTS_HOLD_DATA_INVALID' });
  assert.equal(f.state().holds.length, 1);
});

test('refund recovery state locks the account and returns verified active holds and source usage', async () => {
  const f = fixture();
  await reserve(f, '10', 40);
  f.state().redeemedPoints = 15;
  const state = await f.transaction(c => Store.loadRefundRecoveryState(c, '1', '1'));
  assert.equal(state.sourceRedeemedPoints, 15);
  assert.equal(state.lots.find(lot => lot.id === '1').held, 40);
  assert.deepEqual(state.holds, [{ orderId: '10', total: 40, createdAt: '2026-11-15T00:00:00.000Z',
    allocations: [{ lotId: '1', points: 40 }] }]);
  const accountLock = f.queries.findIndex(query => query.startsWith('SELECT user_id FROM points_accounts'));
  const holdLock = f.queries.findIndex(query => query.includes('FROM points_mall_point_holds h') && query.endsWith('FOR UPDATE OF h,l FOR SHARE OF a'));
  const sourceUsage = f.queries.findIndex(query => query.includes('AS redeemedPoints'));
  assert.ok(accountLock >= 0 && accountLock < holdLock && holdLock < sourceUsage);
});

test('detail write failure rolls back the header in the caller transaction', async () => {
  const f = fixture();
  f.fail('detail');
  await assert.rejects(reserve(f, '10', 10), /detail insert failed/);
  assert.deepEqual(f.state().holds, []);
  assert.deepEqual(f.state().details, []);
});

test('point and stock holds share a transaction and stock is reserved, not sold', async () => {
  const f = fixture();
  async function create(orderId, itemId) {
    return f.transaction(async c => {
      await Store.reserve(c, { userId: '1', orderId, points: 40 }, { clock: () => new Date(now) });
      return Stock.reserve(c, { userId: '1', orderId, itemId, skuId: '30', quantity: 2, requestHash: 'a'.repeat(64) },
        { clock: () => new Date(now) });
    });
  }
  const result = await create('10', '20');
  assert.equal(result.movementId, '100');
  assert.equal(f.state().products[0].stock, 1);
  assert.deepEqual(f.state().movements.map(m => [m.type, m.delta, m.before, m.after]), [['mall_hold', -2, 3, 1]]);
  const before = structuredClone(f.state());
  await assert.rejects(create('11', '21'), { code: 'OUT_OF_STOCK' });
  assert.deepEqual(f.state(), before);
});

test('stock hold failure rolls back both the point hold and the stock decrement', async () => {
  for (const fault of ['movement', 'stock']) {
    const f = fixture(), before = structuredClone(f.state());
    f.fail(fault);
    await assert.rejects(f.transaction(async c => {
      await Store.reserve(c, { userId: '1', orderId: '10', points: 40 }, { clock: () => new Date(now) });
      await Stock.reserve(c, { userId: '1', orderId: '10', itemId: '20', skuId: '30', quantity: 2,
        requestHash: 'a'.repeat(64) }, { clock: () => new Date(now) });
    }), /insert failed/);
    assert.deepEqual(f.state(), before);
  }
});

test('stock hold rejects a mismatched order item and cannot be created twice', async () => {
  const f = fixture();
  await reserve(f, '10', 40);
  const input = { userId: '1', orderId: '10', itemId: '21', skuId: '30', quantity: 2, requestHash: 'a'.repeat(64) };
  await assert.rejects(f.transaction(c => Stock.reserve(c, input, { clock: () => new Date(now) })),
    { code: 'POINTS_STOCK_HOLD_ITEM_INVALID' });
  input.itemId = '20';
  await f.transaction(c => Stock.reserve(c, input, { clock: () => new Date(now) }));
  await assert.rejects(f.transaction(c => Stock.reserve(c, input, { clock: () => new Date(now) })),
    { code: 'POINTS_STOCK_HOLD_ALREADY_EXISTS' });
  assert.equal(f.state().products[0].stock, 1);
});

test('release verifies its original movement and returns stock exactly once', async () => {
  const f = fixture();
  await f.transaction(async c => {
    await Store.reserve(c, { userId: '1', orderId: '10', points: 40 }, { clock: () => new Date(now) });
    await Stock.reserve(c, { userId: '1', orderId: '10', itemId: '20', skuId: '30', quantity: 2,
      requestHash: 'a'.repeat(64) }, { clock: () => new Date(now) });
  });
  const input = { userId: '1', orderId: '10', actorId: null, requestHash: 'b'.repeat(64) };
  f.state().movements[0].delta = -1;
  await assert.rejects(f.transaction(c => Stock.release(c, input, { clock: () => new Date(now) })),
    { code: 'POINTS_STOCK_HOLD_MOVEMENT_INVALID' });
  f.state().movements[0].delta = -2;
  const result = await f.transaction(c => Stock.release(c, input, { clock: () => new Date(now) }));
  assert.equal(result.items[0].movementId, '101');
  assert.equal(f.state().products[0].stock, 3);
  assert.deepEqual(f.state().movements.map(m => [m.type, m.delta]), [['mall_hold', -2], ['mall_hold_release', 2]]);
  await assert.rejects(f.transaction(c => Stock.release(c, input, { clock: () => new Date(now) })),
    { code: 'POINTS_STOCK_HOLD_NOT_ACTIVE' });
  assert.equal(f.state().products[0].stock, 3);
});

test('release failure rolls back stock and its release movement', async () => {
  const f = fixture();
  await f.transaction(async c => {
    await Store.reserve(c, { userId: '1', orderId: '10', points: 40 }, { clock: () => new Date(now) });
    await Stock.reserve(c, { userId: '1', orderId: '10', itemId: '20', skuId: '30', quantity: 2,
      requestHash: 'a'.repeat(64) }, { clock: () => new Date(now) });
  });
  const before = structuredClone(f.state());
  f.fail('finalize');
  await assert.rejects(f.transaction(c => Stock.release(c, { userId: '1', orderId: '10', actorId: '1',
    requestHash: 'b'.repeat(64) }, { clock: () => new Date(now) })), /finalize failed/);
  assert.deepEqual(f.state(), before);
});

test('release rejects clock rollback and stock overflow without altering the hold', async () => {
  const f = fixture();
  await f.transaction(async c => {
    await Store.reserve(c, { userId: '1', orderId: '10', points: 40 }, { clock: () => new Date(now) });
    await Stock.reserve(c, { userId: '1', orderId: '10', itemId: '20', skuId: '30', quantity: 2,
      requestHash: 'a'.repeat(64) }, { clock: () => new Date(now) });
  });
  const input = { userId: '1', orderId: '10', actorId: null, requestHash: 'b'.repeat(64) };
  await assert.rejects(f.transaction(c => Stock.release(c, input, { clock: () => new Date('2026-11-14T23:59:59.999Z') })),
    { code: 'POINTS_STOCK_HOLD_CLOCK_INVALID' });
  f.state().products[0].stock = 2147483647;
  await assert.rejects(f.transaction(c => Stock.release(c, input, { clock: () => new Date(now) })),
    { code: 'POINTS_STOCK_HOLD_DATA_INVALID' });
  assert.equal(f.state().stockHolds[0].state, 'active');
  assert.equal(f.state().movements.length, 1);
});

test('consumes exactly the original held lots even after one expires', async () => {
  const f = fixture();
  await reserve(f, '10', 100);
  await reserve(f, '11', 30);
  const result = await f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date('2026-11-20T00:00:00.000Z') }));
  assert.deepEqual(result.allocations, [{ lotId: '1', points: 80 }, { lotId: '2', points: 20 }]);
  assert.equal(result.txnId, '1000');
  assert.equal(f.state().holds[0].state, 'consumed');
  assert.equal(f.state().holds[0].debitTxnId, result.txnId);
  assert.equal(f.state().holds[1].state, 'active');
  assert.equal(f.state().account.available_points, 80);
  assert.equal(f.state().ledger.available, 80);
  assert.deepEqual(f.state().allocations.slice(1).map(a => [a.lotId, a.points]), [['1', 80], ['2', 20]]);
  await assert.rejects(f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date('2026-11-20T00:00:00.000Z') })), { code: 'POINTS_HOLD_NOT_ACTIVE' });
  assert.equal(f.state().txns.length, 1);
});

test('consume blocks debt and invalid reservation time without changing the hold', async () => {
  const f = fixture();
  await reserve(f, '10', 40);
  f.state().account.debt_points = 1; f.state().ledger.debt = 1;
  await assert.rejects(f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date(now) })), { code: 'POINTS_MALL_DEBT_MANUAL_REVIEW_REQUIRED' });
  f.state().account.debt_points = 0; f.state().ledger.debt = 0;
  f.state().lots[0].expires_at = '2026-11-15T00:00:00.000Z';
  await assert.rejects(f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date(now) })), { code: 'POINTS_HOLD_DATA_INVALID' });
  f.state().lots[0].expires_at = '2026-12-01T00:00:00.000Z';
  f.state().lots[0].effective_at = '2026-11-16T00:00:00.000Z';
  await assert.rejects(f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date('2026-11-17T00:00:00.000Z') })), { code: 'POINTS_HOLD_DATA_INVALID' });
  assert.equal(f.state().holds[0].state, 'active');
  assert.equal(f.state().txns.length, 0);
});

test('consume rolls back ledger, allocations, balance and hold on each write failure', async () => {
  for (const fault of ['ledger', 'allocation', 'account', 'consume']) {
    const f = fixture();
    await reserve(f, '10', 100);
    const before = structuredClone(f.state());
    f.fail(fault);
    await assert.rejects(f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
      { clock: () => new Date(now) })), /failed/);
    assert.deepEqual(f.state(), before);
  }
});

test('consuming points and stock is atomic and never decreases stock a second time', async () => {
  const f = fixture();
  await f.transaction(async c => {
    await Store.reserve(c, { userId: '1', orderId: '10', points: 100 }, { clock: () => new Date(now) });
    await Stock.reserve(c, { userId: '1', orderId: '10', itemId: '20', skuId: '30', quantity: 2,
      requestHash: 'a'.repeat(64) }, { clock: () => new Date(now) });
  });
  const result = await f.transaction(async c => {
    const points = await Store.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
    const stock = await Stock.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
    return { points, stock };
  });
  assert.equal(result.stock.debitTxnId, result.points.txnId);
  assert.equal(f.state().stockHolds[0].state, 'consumed');
  assert.equal(f.state().stockHolds[0].debitTxnId, result.points.txnId);
  assert.equal(f.state().products[0].stock, 1);
  assert.equal(f.state().movements.length, 1);
  await assert.rejects(f.transaction(c => Stock.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date(now) })), { code: 'POINTS_STOCK_HOLD_NOT_ACTIVE' });
});

test('stock confirmation rejects mismatched debit allocations and rolls point consumption back', async () => {
  const f = fixture();
  await f.transaction(async c => {
    await Store.reserve(c, { userId: '1', orderId: '10', points: 100 }, { clock: () => new Date(now) });
    await Stock.reserve(c, { userId: '1', orderId: '10', itemId: '20', skuId: '30', quantity: 2,
      requestHash: 'a'.repeat(64) }, { clock: () => new Date(now) });
  });
  const before = structuredClone(f.state());
  await assert.rejects(f.transaction(async c => {
    await Store.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
    f.state().allocations.at(-1).points--;
    await Stock.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
  }), { code: 'POINTS_STOCK_HOLD_DEBIT_INVALID' });
  assert.deepEqual(f.state(), before);
  await assert.rejects(f.transaction(async c => {
    await Store.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
    f.state().txns[0].orderId = '11';
    await Stock.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
  }), { code: 'POINTS_STOCK_HOLD_DEBIT_INVALID' });
  assert.deepEqual(f.state(), before);
  await assert.rejects(f.transaction(async c => {
    await Store.consume(c, { userId: '1', orderId: '10' },
      { clock: () => new Date('2026-11-15T00:00:01.000Z') });
    await Stock.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
  }), { code: 'POINTS_STOCK_HOLD_CLOCK_INVALID' });
  assert.deepEqual(f.state(), before);
  f.fail('stock-consume');
  await assert.rejects(f.transaction(async c => {
    await Store.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
    await Stock.consume(c, { userId: '1', orderId: '10' }, { clock: () => new Date(now) });
  }), /stock consume failed/);
  assert.deepEqual(f.state(), before);
});

test('expiry writes off unheld points at the boundary and leaves reserved points redeemable', async () => {
  const f = fixture();
  await reserve(f, '10', 50);
  const expire = time => f.transaction(c => Store.expireUnheld(c, { userId: '1', lotId: '1' },
    { clock: () => new Date(time) }));
  assert.deepEqual(await expire('2026-11-19T23:59:59.999Z'), { status: 'not_due' });
  assert.deepEqual(await expire('2026-11-20T00:00:00.000Z'),
    { status: 'expired', txnId: '1000', points: 30, heldPoints: 50 });
  assert.equal(f.state().account.available_points, 150);
  assert.equal(f.state().ledger.available, 150);
  assert.equal(f.state().holds[0].state, 'active');
  assert.deepEqual(await expire('2026-11-20T00:00:01.000Z'), { status: 'replayed', txnId: '1000' });
  const redemption = await f.transaction(c => Store.consume(c, { userId: '1', orderId: '10' },
    { clock: () => new Date('2026-11-20T00:00:02.000Z') }));
  assert.deepEqual(redemption.allocations, [{ lotId: '1', points: 50 }]);
  assert.equal(f.state().account.available_points, 100);
});

test('expiry preserves fully held lots, runs despite debt, and rejects inconsistent replays', async () => {
  const fullyHeld = fixture();
  await reserve(fullyHeld, '10', 80);
  const expiry = f => f.transaction(c => Store.expireUnheld(c, { userId: '1', lotId: '1' },
    { clock: () => new Date('2026-11-20T00:00:00.000Z') }));
  assert.deepEqual(await expiry(fullyHeld), { status: 'nothing_to_expire' });
  assert.equal(fullyHeld.state().txns.length, 0);
  const f = fixture();
  await reserve(f, '10', 50);
  f.state().account.debt_points = 2; f.state().ledger.debt = 2;
  assert.equal((await expiry(f)).points, 30);
  f.state().holds[0].state = 'released';
  await assert.rejects(expiry(f), { code: 'POINTS_HOLD_EXPIRY_INCONSISTENT' });
  assert.equal(f.state().txns.length, 1);
});

test('expiry replay checks the original ledger and allocation, not only the idempotency key', async () => {
  const f = fixture();
  await reserve(f, '10', 50);
  const expire = () => f.transaction(c => Store.expireUnheld(c, { userId: '1', lotId: '1' },
    { clock: () => new Date('2026-11-20T00:00:00.000Z') }));
  await expire();
  f.state().txns[0].type = 'redeem';
  await assert.rejects(expire(), { code: 'POINTS_HOLD_EXPIRY_INCONSISTENT' });
  assert.equal(f.state().account.available_points, 150);
});

test('expiry failure rolls back ledger, allocation and account changes', async () => {
  for (const fault of ['ledger', 'allocation', 'account']) {
    const f = fixture();
    await reserve(f, '10', 50);
    const before = structuredClone(f.state());
    f.fail(fault);
    await assert.rejects(f.transaction(c => Store.expireUnheld(c, { userId: '1', lotId: '1' },
      { clock: () => new Date('2026-11-20T00:00:00.000Z') })), /failed/);
    assert.deepEqual(f.state(), before);
  }
});

      function multiFixture() {
        const f = fixture();
        f.state().products.push({ id: '41', stock: 5, stockVersion: '0' }, { id: '42', stock: 5, stockVersion: '0' });
        f.state().items.push({ id: '30', orderId: '12', skuId: '30', quantity: 1 },
          { id: '31', orderId: '12', skuId: '41', quantity: 2 }, { id: '32', orderId: '12', skuId: '42', quantity: 3 });
        const items = [{ itemId: '32', skuId: '42', quantity: 3 }, { itemId: '30', skuId: '30', quantity: 1 },
          { itemId: '31', skuId: '41', quantity: 2 }];
        const clock = { clock: () => new Date(now) };
        const hash = 'a'.repeat(64);
        const create = () => f.transaction(async c => {
          await Store.reserve(c, { userId: '1', orderId: '12', points: 100 }, clock);
          return Stock.reserveAll(c, { userId: '1', orderId: '12', items, requestHash: hash }, clock);
        });
        const consume = () => f.transaction(async c => {
          await Store.consume(c, { userId: '1', orderId: '12' }, clock);
          return Stock.consume(c, { userId: '1', orderId: '12' }, clock);
        });
        const release = () => f.transaction(c => Stock.release(c, { userId: '1', orderId: '12', actorId: null, requestHash: 'b'.repeat(64) }, clock));
        return { f, create, consume, release, items, clock, hash };
      }
      const stocks = f => f.state().products.map(p => p.stock);

      test('multi-SKU order reserves each item once with its own deterministic movement key', async () => {
        const { f, create, items, clock, hash } = multiFixture();
        const result = await create();
        assert.deepEqual(result.holds.map(h => h.itemId), ['30', '31', '32']);
        assert.deepEqual(stocks(f), [2, 3, 2]);
        assert.deepEqual(f.state().movements.map(m => m.event),
          ['points-mall-hold:12:30', 'points-mall-hold:12:31', 'points-mall-hold:12:32']);
        assert.equal((await f.transaction(c => Stock.assertComplete(c, { userId: '1', orderId: '12' }))).items.length, 3);
        const before = structuredClone(f.state());
        await assert.rejects(f.transaction(c => Stock.reserveAll(c, { userId: '1', orderId: '12', items, requestHash: hash }, clock)),
          { code: 'POINTS_STOCK_HOLD_ALREADY_EXISTS' });
        assert.deepEqual(f.state(), before);
      });

      test('multi-SKU consume marks every hold with the debit and never decrements stock again', async () => {
        const { f, create, consume } = multiFixture();
        await create();
        const result = await consume();
        assert.equal(result.items.length, 3);
        assert.ok(f.state().stockHolds.every(h => h.state === 'consumed' && h.debitTxnId === result.debitTxnId));
        assert.deepEqual(stocks(f), [2, 3, 2]);
        assert.equal(f.state().movements.length, 3);
        await assert.rejects(f.transaction(c => Stock.consume(c, { userId: '1', orderId: '12' }, { clock: () => new Date(now) })),
          { code: 'POINTS_STOCK_HOLD_NOT_ACTIVE' });
      });

      test('multi-SKU release restores each product once, one release event, release_order_id set', async () => {
        const { f, create, release } = multiFixture();
        await create();
        const result = await release();
        assert.equal(result.items.length, 3);
        assert.deepEqual(stocks(f), [3, 5, 5]);
        assert.equal(f.state().releaseEvents.length, 1);
        assert.ok(f.state().stockHolds.every(h => h.state === 'released' && h.releaseOrderId === '12'));
        assert.deepEqual(f.state().movements.slice(3).map(m => m.event),
          ['points-mall-hold-release:12:30', 'points-mall-hold-release:12:31', 'points-mall-hold-release:12:32']);
        const before = structuredClone(f.state());
        await assert.rejects(release(), { code: 'POINTS_STOCK_HOLD_NOT_ACTIVE' });
        assert.deepEqual(f.state(), before);
      });

      test('a failed second reservation rolls back points, stock and earlier holds', async () => {
        const f = multiFixture().f;
        f.state().products.find(p => p.id === '41').stock = 1;
        const before = structuredClone(f.state());
        await assert.rejects(f.transaction(async c => {
          const clock = { clock: () => new Date(now) };
          await Store.reserve(c, { userId: '1', orderId: '12', points: 100 }, clock);
          await Stock.reserve(c, { userId: '1', orderId: '12', itemId: '30', skuId: '30', quantity: 1, requestHash: 'a'.repeat(64) }, clock);
          await Stock.reserve(c, { userId: '1', orderId: '12', itemId: '31', skuId: '41', quantity: 2, requestHash: 'a'.repeat(64) }, clock);
        }), { code: 'OUT_OF_STOCK' });
        assert.deepEqual(f.state(), before);
      });

      test('mixed, missing and uncovered stock holds are never reported complete', async () => {
        const { f, create, consume, release, clock, hash } = multiFixture();
        await create();
        const holds = f.state().stockHolds;
        holds[1].state = 'consumed'; holds[1].debitTxnId = '1000';
        await assert.rejects(f.transaction(c => Stock.assertComplete(c, { userId: '1', orderId: '12' })), { code: 'POINTS_STOCK_HOLD_PARTIAL' });
        await assert.rejects(release(), { code: 'POINTS_STOCK_HOLD_PARTIAL' });
        await assert.rejects(consume(), { code: 'POINTS_STOCK_HOLD_PARTIAL' });
        f.state().stockHolds[1].state = 'active'; delete f.state().stockHolds[1].debitTxnId;
        const removed = f.state().stockHolds.splice(1, 1);
        await assert.rejects(release(), { code: 'POINTS_STOCK_HOLD_INCOMPLETE' });
        f.state().stockHolds.splice(1, 0, ...removed);
        const partial = multiFixture();
        await assert.rejects(partial.f.transaction(async c => {
          await Store.reserve(c, { userId: '1', orderId: '12', points: 100 }, clock);
          await Stock.reserveAll(c, { userId: '1', orderId: '12', items: partial.items.slice(0, 2), requestHash: hash }, clock);
        }), { code: 'POINTS_STOCK_HOLD_INCOMPLETE' });
        assert.equal(partial.f.state().stockHolds.length, 0);
      });

      test('stock holds reject crossed item, order, product, owner and debit links', async () => {
        const { f, create, release, clock, hash } = multiFixture();
        const wrong = patch => f.transaction(async c => {
          await Store.reserve(c, { userId: '1', orderId: '12', points: 100 }, clock);
          return Stock.reserveAll(c, { userId: '1', orderId: '12', items: patch(multiFixture().items), requestHash: hash }, clock);
        });
        await assert.rejects(wrong(items => items.map(i => i.itemId === '30' ? { ...i, skuId: '41' } : i)), { code: 'POINTS_STOCK_HOLD_ITEM_INVALID' });
        await assert.rejects(wrong(items => [...items.slice(0, 2), { itemId: '21', skuId: '30', quantity: 2 }]), { code: 'POINTS_STOCK_HOLD_ITEM_INVALID' });
        await assert.rejects(wrong(items => items.map(i => i.itemId === '31' ? { ...i, quantity: 1 } : i)), { code: 'POINTS_STOCK_HOLD_ITEM_INVALID' });
        await create();
        f.state().stockHolds[0].skuId = '41';
        await assert.rejects(release(), { code: 'POINTS_STOCK_HOLD_ITEM_INVALID' });
        f.state().stockHolds[0].skuId = '30';
        f.state().stockHolds[1].userId = '2';
        await assert.rejects(release(), { code: 'POINTS_STOCK_HOLD_NOT_ACTIVE' });
        f.state().stockHolds[1].userId = '1';
        await assert.rejects(f.transaction(async c => {
          await Store.consume(c, { userId: '1', orderId: '12' }, clock);
          f.state().txns[0].orderId = '10';
          await Stock.consume(c, { userId: '1', orderId: '12' }, clock);
        }), { code: 'POINTS_STOCK_HOLD_DEBIT_INVALID' });
        assert.ok(f.state().stockHolds.every(h => h.state === 'active'));
      });

test('member limit usage reads order_items so multi-SKU orders count each product', async () => {
  const calls = [];
  const c = { async query(sql, params) { calls.push({ sql, params }); return [[{ requests: '2', units: '5' }]]; } };
  assert.deepEqual(await Stock.memberUsage(c, { userId: '1', productId: '41' }), { requests: 2, units: 5 });
  assert.match(calls[0].sql, /JOIN order_items i ON i\.order_id=r\.order_id/);
  assert.match(calls[0].sql, /i\.product_id=\?/);
  assert.match(calls[0].sql, /payment_state NOT IN \('cancelled','expired','linked_released'\)/);
  // a legacy row is counted from the sidecar only when its order has no order_items (no double count)
  assert.match(calls[0].sql, /r\.order_item_id IS NULL AND r\.payment_state='legacy'\s+AND NOT EXISTS \(SELECT 1 FROM order_items x WHERE x\.order_id=r\.order_id\)/);
  assert.deepEqual(calls[0].params, ['1', '41', '1', '41']);
  await assert.rejects(Stock.memberUsage(c, { userId: '1', productId: 'x' }));
});

test('order cancellation releases stock and points once and expires released overdue lots', async () => {
  const { f, create, hash } = multiFixture(); await create();
  const opts = { clock: () => new Date('2026-11-20T00:00:00.000Z') };
  const cancel = () => f.transaction(async c => {
    await Stock.release(c, { userId: '1', orderId: '12', actorId: '1', requestHash: hash }, opts);
    return Store.release(c, { userId: '1', orderId: '12' }, opts);
  });
  const r = await cancel();
  assert.equal(r.releasedPoints, 100); assert.equal(r.expiredPoints, 80);
  assert.equal(f.state().account.available_points, 100);
  assert.equal(f.state().ledger.available, 100);
  assert.deepEqual(stocks(f), [3, 5, 5]);
  assert.equal(f.state().expiries.length, 1);
  const before = structuredClone(f.state()); await assert.rejects(cancel());
  assert.deepEqual(f.state(), before);
});
test('refund impact and expiry evidence failures roll the entire cancellation back', async () => {
  for (const fault of ['impact', 'release-evidence']) {
    const { f, create, hash } = multiFixture(); await create();
    if (fault === 'impact') f.state().impacts.push({ refund_id: '1' }); else f.fail(fault);
    const before = structuredClone(f.state());
    await assert.rejects(f.transaction(async c => {
      const opts = { clock: () => new Date('2026-11-20T00:00:00.000Z') };
      await Stock.release(c, { userId: '1', orderId: '12', actorId: '1', requestHash: hash }, opts);
      await Store.release(c, { userId: '1', orderId: '12' }, opts);
    }));
    assert.deepEqual(f.state(), before);
  }
});
test('consumed multi-SKU refund preserves expiry, credits once and returns every SKU once', async () => {
  const { f, create, consume, hash } = multiFixture(); await create(); await consume();
  const refund = () => f.transaction(async c => {
    const opts = { clock: () => new Date('2026-11-20T00:00:00.000Z') };
    const result = await Store.refund(c, { userId: '1', orderId: '12', actorId: '2' }, opts);
    await Stock.refund(c, { userId: '1', orderId: '12', actorId: '2', requestHash: hash }, opts);
    return result;
  });
  const r = await refund();
  assert.equal(r.restoredPoints, 20); assert.equal(r.expiredPoints, 80);
  assert.equal(f.state().account.available_points, 100); assert.equal(f.state().ledger.available, 100);
  assert.deepEqual(stocks(f), [3, 5, 5]);
  assert.ok(f.state().stockHolds.every(h => h.state === 'consumed'));
  const before = structuredClone(f.state()); await assert.rejects(refund()); assert.deepEqual(f.state(), before);
});
test('recovered refund source and stock refund failure never leave a partial credit', async () => {
  for (const fault of ['source', 'movement', 'refund-account']) {
    const { f, create, consume, hash } = multiFixture(); await create(); await consume();
    if (fault === 'source') f.state().sourceReversed = true; else f.fail(fault);
    const before = structuredClone(f.state());
    await assert.rejects(f.transaction(async c => {
      const opts = { clock: () => new Date(now) };
      await Store.refund(c, { userId: '1', orderId: '12', actorId: '2' }, opts);
      await Stock.refund(c, { userId: '1', orderId: '12', actorId: '2', requestHash: hash }, opts);
    }));
    assert.deepEqual(f.state(), before);
  }
});
