'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const repo = require('../services/points-repository');
const life = require('../services/points-lifecycle');
const { expiresAt } = require('../services/points-calendar');
const { createPointsRouters } = require('../routes/points');

const NOW = new Date('2026-03-10T04:00:00.000Z');
const DAY = 86400000;
const ENV = { POINTS_ENABLED: 'true', IN_APP_NOTIFICATIONS_ENABLED: 'true' };
const iso = (ms) => new Date(ms).toISOString();
const parseUtc = (v) => new Date(String(v).replace(' ', 'T') + 'Z');
const dup = () => Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });

// In-memory stand-in for exactly the SQL the lifecycle service uses; unknown SQL throws.
function makeDb() {
  const s = {
    lots: [],
    allocs: [],
    txns: [],
    accounts: new Map(),
    notes: [],
    orders: new Map(),
    items: new Map(),
    rules: [],
    redemption: new Set(),
    seq: { lot: 100, txn: 1000 },
  };
  const hooks = { failCommitAt: null, commits: 0 };
  let snap = null;
  const used = (lotId) => s.allocs.filter((x) => x.lotId === lotId).reduce((n, x) => n + x.points, 0);
  const cancelled = (l) => l.sourceType === 'order_earn' && s.orders.get(l.sourceRef)?.status === '已取消';
  const lotById = (id, userId) => s.lots.find((l) => l.id === String(id) && l.userId === Number(userId));
  const acct = (id) => s.accounts.get(Number(id));
  const c = {
    async beginTransaction() {
      snap = structuredClone(s);
    },
    async commit() {
      hooks.commits++;
      if (hooks.failCommitAt === hooks.commits) throw new Error('connection lost');
      snap = null;
    },
    async rollback() {
      if (!snap) return;
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, snap);
      snap = null;
    },
    release() {},
    async query(sql, a = []) {
      if (sql.startsWith('SELECT order_id FROM points_mall_point_holds'))
        throw Object.assign(Error('pre-035 fixture'), { code: 'ER_NO_SUCH_TABLE', errno: 1146 });
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('SET TRANSACTION')) return [[]];
      if (q.startsWith('INSERT INTO points_accounts')) {
        if (!s.accounts.has(a[0])) s.accounts.set(a[0], { pending: 0, available: 0, debt: 0 });
        return [{}];
      }
      if (q.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: a[0] }]];
      if (q.startsWith('SELECT * FROM orders')) {
        const o = s.orders.get(String(a[0]));
        return [o ? [{ id: a[0], user_id: o.userId, order_status: o.status, payment_status: o.paymentStatus, points_earn_policy: o.policy }] : []];
      }
      if (q.startsWith('SELECT order_status FROM orders')) {
        const o = s.orders.get(String(a[0]));
        return [o ? [{ order_status: o.status }] : []];
      }
      if (q.startsWith('SELECT order_id FROM points_redemption_orders'))
        return [s.redemption.has(String(a[0])) ? [{ order_id: a[0] }] : []];
      if (q.includes("FROM points_rules WHERE status='active'"))
        return [s.rules.filter((r) => r.status === 'active').map((r) => ({ ...r }))];
      if (q.includes('FROM order_items WHERE order_id=?'))
        return [[{ cents: String(s.items.get(String(a[0])) ?? 0) }]];
      if (q.includes('FROM points_transactions WHERE idem_key=?')) {
        const x = s.txns.find((t) => t.key === a[0]);
        return [x ? [{ id: x.id, requestHash: x.hash }] : []];
      }
      if (q.startsWith('INSERT INTO points_lots')) {
        if (s.lots.some((l) => l.sourceRef === a[1])) throw dup();
        s.lots.push({
          id: String(s.seq.lot++),
          userId: a[0],
          sourceType: 'order_earn',
          sourceRef: a[1],
          ruleId: a[2],
          points: a[3],
          maturesAt: parseUtc(a[4]).toISOString(),
          effectiveAt: null,
          expiresAt: null,
          voidedAt: null,
        });
        return [{}];
      }
      if (q.startsWith("SELECT CAST(id AS CHAR) AS lotId FROM points_lots WHERE source_type='order_earn'")) {
        const l = s.lots.find((x) => x.sourceRef === a[0]);
        return [l ? [{ lotId: l.id }] : []];
      }
      if (q.startsWith('INSERT INTO points_transactions')) {
        if (s.txns.some((t) => t.key === a[6])) throw dup();
        s.txns.push({
          id: String(s.seq.txn++),
          userId: a[0],
          type: a[1],
          pendingDelta: a[2],
          availableDelta: a[3],
          debtDelta: 0,
          lotId: a[4] == null ? null : String(a[4]),
          orderId: a[5],
          key: a[6],
          hash: a[7],
          reason: a[8],
        });
        return [{}];
      }
      if (q.startsWith('INSERT INTO points_allocations')) {
        if (s.allocs.some((x) => x.txnId === a[0] && x.lotId === String(a[1]))) throw dup();
        s.allocs.push({ txnId: a[0], lotId: String(a[1]), points: a[2] });
        return [{}];
      }
      if (q.startsWith('UPDATE points_accounts SET pending_points=pending_points+?')) {
        acct(a[1]).pending += a[0];
        return [{}];
      }
      if (q.startsWith('UPDATE points_accounts SET pending_points=pending_points-?,available_points=available_points+?')) {
        const x = acct(a[2]);
        if (x.pending < a[0]) throw new Error('unsigned underflow');
        x.pending -= a[0];
        x.available += a[1];
        return [{}];
      }
      if (q.startsWith('UPDATE points_accounts SET available_points=available_points-?')) {
        const x = acct(a[1]);
        if (x.available < a[0]) throw new Error('unsigned underflow');
        x.available -= a[0];
        return [{}];
      }
      if (q.startsWith('SELECT CAST(id AS CHAR) AS id,source_type AS sourceType')) {
        const l = lotById(a[0], a[1]);
        return [l ? [{ ...l, sourceRef: l.sourceRef }] : []];
      }
      if (q.startsWith('SELECT points,DATE_FORMAT(expires_at')) {
        const l = lotById(a[0], a[1]);
        return [l ? [{ points: l.points, expiresAt: l.expiresAt, voidedAt: l.voidedAt, effectiveAt: l.effectiveAt }] : []];
      }
      if (q.startsWith('UPDATE points_lots SET effective_at=?,expires_at=?')) {
        const l = s.lots.find((x) => x.id === String(a[2]) && x.effectiveAt === null);
        if (l) {
          l.effectiveAt = parseUtc(a[0]).toISOString();
          l.expiresAt = parseUtc(a[1]).toISOString();
        }
        return [{ affectedRows: l ? 1 : 0 }];
      }
      if (q.includes('AS SIGNED) AS used FROM points_allocations WHERE lot_id=?'))
        return [[{ used: String(used(String(a[0]))) }]];
      if (q.includes('FROM points_lots l WHERE l.effective_at IS NULL') && q.includes('ORDER BY l.matures_at')) {
        const at = parseUtc(a[0]);
        const rows = s.lots
          .filter((l) => !l.effectiveAt && !l.voidedAt && new Date(l.maturesAt) <= at && !cancelled(l))
          .sort((x, y) => new Date(x.maturesAt) - new Date(y.maturesAt) || Number(x.id) - Number(y.id))
          .slice(0, a[1]);
        return [rows.map((l) => ({ lotId: l.id, userId: l.userId }))];
      }
      if (q.includes('WHERE l.expires_at IS NOT NULL AND l.expires_at<=?') && q.includes('ORDER BY l.expires_at,l.id')) {
        const at = parseUtc(a[0]);
        const rows = s.lots
          .filter((l) => l.expiresAt && new Date(l.expiresAt) <= at && !l.voidedAt && l.points > used(l.id))
          .sort((x, y) => new Date(x.expiresAt) - new Date(y.expiresAt) || Number(x.id) - Number(y.id))
          .slice(0, a[1]);
        return [rows.map((l) => ({ lotId: l.id, userId: l.userId }))];
      }
      if (q.includes('WHERE l.id>CAST(? AS UNSIGNED)')) {
        const from = parseUtc(a[1]);
        const to = parseUtc(a[2]);
        const rows = s.lots
          .filter(
            (l) =>
              BigInt(l.id) > BigInt(a[0]) && l.effectiveAt && !l.voidedAt && new Date(l.expiresAt) > from &&
              new Date(l.expiresAt) <= to && l.points > used(l.id),
          )
          .sort((x, y) => (BigInt(x.id) < BigInt(y.id) ? -1 : 1))
          .slice(0, a[3]);
        return [rows.map((l) => ({ lotId: l.id, userId: l.userId, expiresAt: l.expiresAt }))];
      }
      if (q.includes('AS dueForActivation')) {
        const at = parseUtc(a[0]);
        const pend = s.lots.filter((l) => !l.effectiveAt && !l.voidedAt);
        return [
          [
            {
              dueForActivation: pend.filter((l) => new Date(l.maturesAt) <= at && !cancelled(l)).length,
              heldCancelledSource: pend.filter(cancelled).length,
              dueForExpiry: s.lots.filter((l) => l.expiresAt && new Date(l.expiresAt) <= at && !l.voidedAt && l.points > used(l.id)).length,
            },
          ],
        ];
      }
      if (q.startsWith('INSERT INTO member_notifications')) {
        if (s.notes.some((n) => n.userId === a[0] && n.key === a[1])) throw dup();
        s.notes.push({ userId: a[0], key: a[1], kind: a[2], category: a[3], ref: a[4] });
        return [{}];
      }
      if (q.startsWith('SELECT kind,reference_id FROM member_notifications')) {
        const n = s.notes.find((x) => x.userId === a[0] && x.key === a[1]);
        return [n ? [{ kind: n.kind, reference_id: n.ref }] : []];
      }
      // Debit path (reused from P1 so the lifecycle can be raced against redemption).
      if (q.includes('SUM(pending_delta),0')) {
        const t = s.txns.filter((x) => x.userId === a[0]);
        const sum = (k) => t.reduce((n, x) => n + x[k], 0);
        return [[{ pending: sum('pendingDelta'), available: sum('availableDelta'), debt: sum('debtDelta') }]];
      }
      if (q.includes('FROM points_lots l LEFT JOIN')) {
        const at = parseUtc(a[2]);
        const rows = s.lots
          .filter((l) => l.userId === a[0] && l.effectiveAt && !l.voidedAt && new Date(l.expiresAt) > at && l.points > used(l.id))
          .sort((x, y) => new Date(x.expiresAt) - new Date(y.expiresAt) || Number(x.id) - Number(y.id));
        return [
          rows.map((l) => ({
            lotId: l.id, sourceType: l.sourceType, lotPoints: l.points, allocated: used(l.id),
            maturesAt: l.maturesAt, effectiveAt: l.effectiveAt, expiresAt: l.expiresAt, voidedAt: l.voidedAt,
          })),
        ];
      }
      throw new Error('unsupported SQL in fake: ' + q.slice(0, 120));
    },
  };
  return { s, hooks, c, pool: { getConnection: async () => c, query: (q, a) => c.query(q, a) } };
}

function seedRule(db, over = {}) {
  db.s.rules.push({ id: '7', status: 'active', earnPoints: 1, perAmount: 100, minOrderAmount: 0, grantEvent: 'payment_confirmed', maturityDays: 7, ...over });
}
function seedOrder(db, id, { userId = 1, status = '已成立', cents = 123450 } = {}) {
  db.s.orders.set(String(id), { userId, status });
  db.s.items.set(String(id), cents);
}
const grant = (db, orderId, event = 'payment_confirmed', now = NOW, env = ENV) =>
  repo.runTransaction(db.pool, (c) => life.grantForOrderEvent(c, { orderId, event }, { env, now }));

// Invariant: account cache = ledger sums = lot remainders (effective lots) / pending lots.
function assertConsistent(db, userId) {
  const t = db.s.txns.filter((x) => x.userId === userId);
  const sum = (k) => t.reduce((n, x) => n + x[k], 0);
  const lots = db.s.lots.filter((l) => l.userId === userId);
  const left = (l) => l.points - db.s.allocs.filter((x) => x.lotId === l.id).reduce((n, x) => n + x.points, 0);
  const a = db.s.accounts.get(userId) ?? { pending: 0, available: 0 };
  assert.equal(sum('pendingDelta'), a.pending, 'ledger pending = account');
  assert.equal(sum('availableDelta'), a.available, 'ledger available = account');
  assert.equal(lots.filter((l) => !l.effectiveAt).reduce((n, l) => n + left(l), 0), a.pending, 'pending lots');
  assert.equal(lots.filter((l) => l.effectiveAt).reduce((n, l) => n + left(l), 0), a.available, 'effective lots');
}

test('earn: disabled flag does nothing; no rule / wrong event / guest / cancelled / redemption order earn nothing', async () => {
  const db = makeDb();
  seedOrder(db, 1);
  assert.equal((await grant(db, 1, 'payment_confirmed', NOW, {})).value.status, 'disabled');
  assert.equal((await grant(db, 1)).value.reason, 'NO_ACTIVE_RULE');
  seedRule(db, { grantEvent: 'order_completed' });
  assert.equal((await grant(db, 1)).value.reason, 'EVENT_MISMATCH');
  db.s.rules[0].grantEvent = 'payment_confirmed';
  seedOrder(db, 2, { userId: null });
  seedOrder(db, 3, { status: '已取消' });
  seedOrder(db, 4);
  db.s.redemption.add('4');
  assert.equal((await grant(db, 2)).value.reason, 'NO_MEMBER');
  assert.equal((await grant(db, 3)).value.reason, 'ORDER_CANCELLED');
  assert.equal((await grant(db, 4)).value.reason, 'REDEMPTION_ORDER');
  assert.equal(db.s.lots.length + db.s.txns.length + db.s.notes.length, 0);
});

test('earn: points come from the admin rule, maturity from the rule, snapshot kept, one lot per order', async () => {
  const db = makeDb();
  seedRule(db, { earnPoints: 3, perAmount: 50, maturityDays: 10 });
  seedOrder(db, 1, { cents: 123450 });
  const first = (await grant(db, 1)).value;
  assert.equal(first.status, 'posted');
  assert.equal(first.points, 74); // floor(1234.50 * 3 / 50)
  const lot = db.s.lots[0];
  assert.equal(lot.ruleId, '7');
  assert.equal(lot.maturesAt, iso(NOW.getTime() + 10 * DAY));
  assert.equal(lot.effectiveAt, null);
  assert.match(db.s.txns[0].reason, /^rule:7;event:payment_confirmed;basis_cents:123450$/);
  assert.deepEqual(db.s.notes.map((n) => [n.kind, n.category, n.ref]), [['points_pending', 'points', lot.id]]);
  assertConsistent(db, 1);

  // Replay of the same event: nothing new.
  assert.equal((await grant(db, 1)).value.status, 'replayed');
  assert.equal(db.s.lots.length, 1);
  assert.equal(db.s.txns.length, 1);
  assert.equal(db.s.notes.length, 1);

  // Admin changes the rule afterwards and the event is re-delivered much later: the first grant is
  // final (replayed, order transaction not failed). The repository itself still rejects different
  // content under the same event key.
  db.s.rules[0] = { ...db.s.rules[0], id: '8', earnPoints: 9 };
  const later = new Date(NOW.getTime() + 40 * DAY);
  assert.equal((await grant(db, 1, 'payment_confirmed', later)).value.status, 'replayed');
  await assert.rejects(
    repo.runTransaction(db.pool, (c) =>
      repo.postEarn(c, { userId: 1, orderId: 1, points: 9, ruleId: '8', maturesAt: new Date(NOW.getTime() + 10 * DAY), now: later }),
    ),
    (e) => e.code === 'POINTS_IDEMPOTENCY_CONFLICT' && e.pointsOutcome === 'rolled_back',
  );
  assert.equal(db.s.lots.length, 1);
  assert.equal(db.s.txns.length, 1);
  assert.equal(db.s.lots[0].ruleId, '7');
  assert.equal(db.s.lots[0].points, 74);
});

test('earn: below the rule minimum earns nothing; order_completed rules ignore payment events', async () => {
  const db = makeDb();
  seedRule(db, { minOrderAmount: 2000, grantEvent: 'order_completed' });
  seedOrder(db, 1, { cents: 150000 });
  assert.equal((await grant(db, 1, 'payment_confirmed')).value.reason, 'EVENT_MISMATCH');
  assert.equal((await grant(db, 1, 'order_completed')).value.reason, 'BELOW_THRESHOLD');
  assert.equal(db.s.lots.length, 0);
});

test('earn: a rolled back order transaction leaves no points, ledger row or notification', async () => {
  const db = makeDb();
  seedRule(db);
  seedOrder(db, 1);
  await assert.rejects(
    repo.runTransaction(db.pool, async (c) => {
      await life.grantForOrderEvent(c, { orderId: 1, event: 'payment_confirmed' }, { env: ENV, now: NOW });
      throw new Error('order update failed');
    }),
    (e) => e.pointsOutcome === 'rolled_back',
  );
  assert.equal(db.s.lots.length + db.s.txns.length + db.s.notes.length, 0);
  assert.equal(db.s.accounts.get(1)?.pending ?? 0, 0);
});

test('earn: unknown COMMIT is reported as unknown and never retried', async () => {
  const db = makeDb();
  seedRule(db);
  seedOrder(db, 1);
  db.hooks.failCommitAt = 1;
  await assert.rejects(grant(db, 1), (e) => e.code === 'POINTS_COMMIT_UNKNOWN' && e.pointsOutcome === 'unknown');
  assert.equal(db.hooks.commits, 1);
});

test('earn: in-app notification flag off still posts points and writes no notification', async () => {
  const db = makeDb();
  seedRule(db);
  seedOrder(db, 1);
  assert.equal((await grant(db, 1, 'payment_confirmed', NOW, { POINTS_ENABLED: 'true' })).value.status, 'posted');
  assert.equal(db.s.notes.length, 0);
  assertConsistent(db, 1);
});

async function earned(db, orderId = 1, userId = 1) {
  seedOrder(db, orderId, { userId });
  await grant(db, orderId);
  return db.s.lots.find((l) => l.sourceRef === String(orderId));
}
const AFTER_MATURITY = new Date(NOW.getTime() + 7 * DAY);

test('activation: not before matures_at; then effective_at=matures_at, 12 month expiry, ledger and notification', async () => {
  const db = makeDb();
  seedRule(db);
  const lot = await earned(db);
  const early = await life.activateDueLots(db.pool, { env: ENV, now: new Date(AFTER_MATURITY.getTime() - 1) });
  assert.equal(early.processed.length, 0);
  assert.equal(db.s.lots[0].effectiveAt, null);

  // The scheduler ran 3 days late: the clock still starts at matures_at.
  const late = new Date(AFTER_MATURITY.getTime() + 3 * DAY);
  const res = await life.activateDueLots(db.pool, { env: ENV, now: late });
  assert.deepEqual(res.processed, [{ lotId: lot.id, status: 'activated' }]);
  assert.equal(lot.effectiveAt, iso(AFTER_MATURITY.getTime()));
  assert.equal(lot.expiresAt, expiresAt(AFTER_MATURITY, 12).toISOString());
  const t = db.s.txns.at(-1);
  assert.deepEqual([t.type, t.pendingDelta, t.availableDelta], ['activate', -lot.points, lot.points]);
  assert.deepEqual(db.s.notes.map((n) => n.kind), ['points_pending', 'points_available']);
  assertConsistent(db, 1);

  // Re-running is a no-op: no second ledger row, no second notification.
  const again = await life.activateDueLots(db.pool, { env: ENV, now: late });
  assert.equal(again.processed.length, 0);
  assert.equal(db.s.txns.length, 2);
  assert.equal(db.s.notes.length, 2);
});

test('activation: a run later than the 12 month window activates and expires in one transaction', async () => {
  const db = makeDb();
  seedRule(db);
  const lot = await earned(db);
  const veryLate = new Date(expiresAt(AFTER_MATURITY, 12).getTime() + DAY);
  const res = await life.activateDueLots(db.pool, { env: ENV, now: veryLate });
  assert.deepEqual(res.processed, [{ lotId: lot.id, status: 'activated_expired' }]);
  assert.equal(lot.effectiveAt, iso(AFTER_MATURITY.getTime()));
  assert.equal(db.s.accounts.get(1).available, 0);
  assert.deepEqual(db.s.txns.map((x) => x.type), ['earn', 'activate', 'expire']);
  assert.deepEqual(db.s.notes.map((n) => n.kind), ['points_pending']);
  assertConsistent(db, 1);
  assert.equal((await life.activateDueLots(db.pool, { env: ENV, now: veryLate })).processed.length, 0);
  assert.equal((await life.expireDueLots(db.pool, { env: ENV, now: veryLate })).processed.length, 0);
});

test('activation: replay of an activated lot through the unit returns the stored entry', async () => {
  const db = makeDb();
  seedRule(db);
  const lot = await earned(db);
  await life.activateDueLots(db.pool, { env: ENV, now: AFTER_MATURITY });
  const { value } = await repo.runTransaction(db.pool, (c) =>
    life.activateLot(c, { lotId: lot.id, userId: 1 }, { env: ENV, now: AFTER_MATURITY }),
  );
  assert.equal(value.status, 'replayed');
  assert.equal(db.s.txns.filter((x) => x.type === 'activate').length, 1);
});

test('activation: pending points cannot be redeemed; they can once activated', async () => {
  const db = makeDb();
  seedRule(db);
  const lot = await earned(db);
  const debit = (now, key) =>
    repo.runTransaction(db.pool, (c) =>
      repo.postRedemptionDebit(c, { userId: 1, need: 1, requestKey: key, now }),
    );
  await assert.rejects(debit(AFTER_MATURITY, 'redeem-key-aaaaaaaaaaaa'), (e) => e.code === 'POINTS_INSUFFICIENT');
  assert.equal(db.s.txns.filter((x) => x.type === 'redeem').length, 0);
  await life.activateDueLots(db.pool, { env: ENV, now: AFTER_MATURITY });
  const ok = (await debit(AFTER_MATURITY, 'redeem-key-bbbbbbbbbbbb')).value;
  assert.equal(ok.status, 'posted');
  assert.equal(lot.points - 1, db.s.accounts.get(1).available);
  assertConsistent(db, 1);
});

test('activation: a lot whose source order was cancelled is held for an admin decision, never promoted or revoked', async () => {
  const db = makeDb();
  seedRule(db);
  const lot = await earned(db);
  db.s.orders.get('1').status = '已取消';
  const res = await life.activateDueLots(db.pool, { env: ENV, now: AFTER_MATURITY });
  assert.equal(res.processed.length, 0);
  assert.equal(lot.effectiveAt, null);
  const status = await life.lifecycleStatus(db.pool, { env: ENV, now: AFTER_MATURITY });
  assert.deepEqual(status, { enabled: true, dueForActivation: 0, heldCancelledSource: 1, dueForExpiry: 0 });
  // Even if the order is cancelled between selection and locking, the unit refuses.
  db.s.orders.get('1').status = '已成立';
  const cand = { lotId: lot.id, userId: 1 };
  db.s.orders.get('1').status = '已取消';
  const { value } = await repo.runTransaction(db.pool, (c) =>
    life.activateLot(c, cand, { env: ENV, now: AFTER_MATURITY }),
  );
  assert.equal(value.status, 'held_cancelled');
  assert.equal(db.s.txns.filter((x) => x.type === 'revoke' || x.type === 'reversal').length, 0);
});

test('activation: interrupted run recovers; unknown COMMIT is reported, not retried, other lots continue', async () => {
  const db = makeDb();
  seedRule(db);
  await earned(db, 1, 1);
  await earned(db, 2, 2);
  const commitsBefore = db.hooks.commits;
  db.hooks.failCommitAt = commitsBefore + 1;
  const run1 = await life.activateDueLots(db.pool, { env: ENV, now: AFTER_MATURITY });
  assert.equal(run1.unknown.length, 1);
  assert.equal(run1.processed.length, 1);
  assert.equal(db.hooks.commits, commitsBefore + 2, 'one commit per lot, no retry');
  const run2 = await life.activateDueLots(db.pool, { env: ENV, now: AFTER_MATURITY });
  assert.equal(run2.processed.length, 1);
  assert.equal(db.s.txns.filter((x) => x.type === 'activate').length, 2);
  assertConsistent(db, 1);
  assertConsistent(db, 2);
});

function activeLot(db, { id, userId = 1, points = 100, effective, used = 0 }) {
  const lotId = String(id);
  db.s.lots.push({
    id: lotId, userId, sourceType: 'order_earn', sourceRef: 'seed-' + lotId, ruleId: '7', points,
    maturesAt: iso(effective), effectiveAt: iso(effective), expiresAt: expiresAt(effective, 12).toISOString(), voidedAt: null,
  });
  const txn = (type, p, av) =>
    db.s.txns.push({ id: String(db.s.seq.txn++), userId, type, pendingDelta: p, availableDelta: av, debtDelta: 0, lotId, key: type + lotId, hash: 'h' });
  txn('earn', points, 0);
  txn('activate', -points, points);
  if (used) {
    txn('redeem', 0, -used);
    db.s.allocs.push({ txnId: db.s.txns.at(-1).id, lotId, points: used });
  }
  const a = db.s.accounts.get(userId) ?? { pending: 0, available: 0, debt: 0 };
  a.available += points - used;
  db.s.accounts.set(userId, a);
  return db.s.lots.at(-1);
}

test('expiry: only the unused remainder expires, at the exact boundary, as a ledger row with a full-remainder allocation', async () => {
  const db = makeDb();
  const eff = new Date('2025-02-28T16:00:00.000Z'); // 2025-03-01 Taipei
  const lot = activeLot(db, { id: 1, effective: eff.getTime(), points: 100, used: 30 });
  const exp = new Date(lot.expiresAt);
  assert.equal(lot.expiresAt, '2026-03-01T16:00:00.000Z');

  const before = await life.expireDueLots(db.pool, { env: ENV, now: new Date(exp.getTime() - 1) });
  assert.equal(before.processed.length, 0);
  const at = await life.expireDueLots(db.pool, { env: ENV, now: exp });
  assert.deepEqual(at.processed, [{ lotId: '1', status: 'expired' }]);
  const t = db.s.txns.at(-1);
  assert.deepEqual([t.type, t.pendingDelta, t.availableDelta], ['expire', 0, -70]);
  assert.deepEqual(db.s.allocs.at(-1), { txnId: t.id, lotId: '1', points: 70 });
  assert.equal(db.s.lots.length, 1, 'lot is kept');
  assert.equal(db.s.accounts.get(1).available, 0);
  assertConsistent(db, 1);

  const again = await life.expireDueLots(db.pool, { env: ENV, now: new Date(exp.getTime() + DAY) });
  assert.equal(again.processed.length, 0);
  assert.equal(db.s.txns.filter((x) => x.type === 'expire').length, 1);
});

test('expiry: month-end and leap-year lots expire after the clamped anniversary day', async () => {
  const db = makeDb();
  const leap = activeLot(db, { id: 1, effective: new Date('2023-02-28T16:00:00.000Z').getTime() }); // 2023-03-01 TPE... -> 2024-03-01
  const feb29 = activeLot(db, { id: 2, userId: 2, effective: new Date('2024-02-28T16:00:00.000Z').getTime() }); // 2024-02-29 TPE
  assert.equal(leap.expiresAt, '2024-03-01T16:00:00.000Z');
  assert.equal(feb29.expiresAt, '2025-02-28T16:00:00.000Z'); // clamped to 2025-02-28
});

test('expiry vs redemption: debit first leaves only the remainder to expire; debit after the instant gets nothing', async () => {
  const db = makeDb();
  const lot = activeLot(db, { id: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime(), points: 100 });
  const exp = new Date(lot.expiresAt);
  const debit = (now, key, need) =>
    repo.runTransaction(db.pool, (c) => repo.postRedemptionDebit(c, { userId: 1, need, requestKey: key, now }));
  await debit(new Date(exp.getTime() - 1), 'redeem-key-cccccccccccc', 40);
  await assert.rejects(debit(exp, 'redeem-key-dddddddddddd', 1), (e) => e.code === 'POINTS_INSUFFICIENT');
  const res = await life.expireDueLots(db.pool, { env: ENV, now: exp });
  assert.equal(res.processed[0].status, 'expired');
  assert.equal(db.s.txns.find((x) => x.type === 'expire').availableDelta, -60);
  assert.equal(db.s.accounts.get(1).available, 0);
  assertConsistent(db, 1);
});

test('expiry: a lot already fully used is never written off; a lot used after selection is re-checked under lock', async () => {
  const db = makeDb();
  const lot = activeLot(db, { id: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime(), points: 10, used: 10 });
  const now = new Date(new Date(lot.expiresAt).getTime() + 1);
  assert.equal((await life.expireDueLots(db.pool, { env: ENV, now })).processed.length, 0);
  const { value } = await repo.runTransaction(db.pool, (c) => life.expireLot(c, { lotId: '1', userId: 1 }, { now }));
  assert.equal(value.status, 'nothing_to_expire');
  assert.equal(db.s.txns.filter((x) => x.type === 'expire').length, 0);
});

test('expiry: other members are untouched and an over-allocated lot fails closed', async () => {
  const db = makeDb();
  const a = activeLot(db, { id: 1, userId: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime() });
  activeLot(db, { id: 2, userId: 2, effective: new Date('2025-09-01T00:00:00.000Z').getTime() });
  const res = await life.expireDueLots(db.pool, { env: ENV, now: new Date(new Date(a.expiresAt).getTime() + 1) });
  assert.equal(res.processed.length, 1);
  assert.equal(db.s.accounts.get(1).available, 0);
  assert.equal(db.s.accounts.get(2).available, 100);

  const bad = makeDb();
  const lot = activeLot(bad, { id: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime(), used: 100 });
  bad.s.allocs.push({ txnId: 'x', lotId: '1', points: 5 });
  const out = await life.expireDueLots(bad.pool, { env: ENV, now: new Date(new Date(lot.expiresAt).getTime() + 1) });
  assert.equal(out.processed.length, 0);
});

test('reminders: none early, one per window per lot, 30 and 7 are distinct, used-up lots skipped', async () => {
  const db = makeDb();
  const lot = activeLot(db, { id: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime() });
  const exp = new Date(lot.expiresAt).getTime();
  activeLot(db, { id: 2, effective: new Date('2025-03-01T00:00:00.000Z').getTime(), used: 100 });
  const remind = (now) => life.remindExpiring(db.pool, { env: ENV, now: new Date(now) });
  await remind(exp - 31 * DAY);
  assert.equal(db.s.notes.length, 0);
  await remind(exp - 29 * DAY);
  await remind(exp - 20 * DAY);
  assert.deepEqual(db.s.notes.map((n) => n.kind), ['points_expiring_30']);
  await remind(exp - 6 * DAY);
  await remind(exp - 1 * DAY);
  assert.deepEqual(db.s.notes.map((n) => n.kind), ['points_expiring_30', 'points_expiring_7']);
  await remind(exp);
  assert.equal(db.s.notes.length, 2, 'nothing at or after expiry');
  assert.equal(db.s.txns.length, 5, 'reminders never touch the ledger (2 + 3 seeded rows)');
});

test('reminders: a missed 30-day window is not back-filled; notification flag off writes nothing', async () => {
  const db = makeDb();
  const lot = activeLot(db, { id: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime() });
  const exp = new Date(lot.expiresAt).getTime();
  await life.remindExpiring(db.pool, { env: ENV, now: new Date(exp - 3 * DAY) });
  assert.deepEqual(db.s.notes.map((n) => n.kind), ['points_expiring_7']);
  const off = makeDb();
  const l2 = activeLot(off, { id: 1, effective: new Date('2025-03-01T00:00:00.000Z').getTime() });
  await life.remindExpiring(off.pool, { env: { POINTS_ENABLED: 'true' }, now: new Date(new Date(l2.expiresAt).getTime() - DAY) });
  assert.equal(off.s.notes.length, 0);
});

test('reminders: id-cursor paging reaches every lot even when earlier lots were already notified', async () => {
  const db = makeDb();
  for (let i = 1; i <= 5; i++) activeLot(db, { id: i, userId: i, effective: new Date('2025-03-01T00:00:00.000Z').getTime() });
  const now = new Date(new Date(db.s.lots[0].expiresAt).getTime() - 5 * DAY);
  let after = null;
  let pages = 0;
  do {
    const r = await life.remindExpiring(db.pool, { env: ENV, now, limit: 2, after });
    after = r.nextCursor;
    pages++;
  } while (after);
  assert.equal(pages, 3);
  assert.equal(db.s.notes.length, 5);
  // A second full pass duplicates nothing.
  do {
    after = (await life.remindExpiring(db.pool, { env: ENV, now, limit: 2, after })).nextCursor;
  } while (after);
  assert.equal(db.s.notes.length, 5);
});

test('lifecycle runners: disabled when POINTS_ENABLED is off; batch size validated', async () => {
  const db = makeDb();
  assert.deepEqual(await life.activateDueLots(db.pool, { env: {} }), { enabled: false });
  assert.deepEqual(await life.expireDueLots(db.pool, { env: {} }), { enabled: false });
  assert.deepEqual(await life.remindExpiring(db.pool, { env: {} }), { enabled: false });
  await assert.rejects(life.activateDueLots(db.pool, { env: ENV, limit: 0 }), (e) => e.code === 'POINTS_BATCH_INVALID');
  await assert.rejects(life.expireDueLots(db.pool, { env: ENV, limit: 201 }), (e) => e.code === 'POINTS_BATCH_INVALID');
});

test('admin lifecycle API: off by default, admin only, runs one task per call', async () => {
  const db = makeDb();
  seedRule(db);
  await earned(db);
  const verifyToken = (req, res, next) => {
    if (req.headers['x-user'] === undefined) return res.status(401).json({ code: 'AUTH' });
    req.user = { id: Number(req.headers['x-user']), role: req.headers['x-role'] ?? 'user' };
    next();
  };
  const verifyAdmin = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ code: 'FORBIDDEN' }));
  const call = async (env, path, { method = 'GET', headers = {}, body } = {}) => {
    const app = express();
    app.use(express.json());
    const r = createPointsRouters({ pool: db.pool, verifyToken, verifyAdmin, env, now: () => AFTER_MATURITY });
    app.use('/api/admin/points', r.admin);
    const server = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/points${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json() };
    } finally {
      server.close();
    }
  };
  const admin = { 'x-user': '9', 'x-role': 'admin' };
  const on = { ...ENV, POINTS_LIFECYCLE_ENABLED: 'true' };
  const closed = await call(ENV, '/lifecycle/activate', { method: 'POST', headers: admin });
  assert.equal(closed.status, 503);
  assert.equal(closed.json.code, 'POINTS_LIFECYCLE_DISABLED');
  assert.equal((await call(on, '/lifecycle/activate', { method: 'POST', headers: { 'x-user': '1' } })).status, 403);
  assert.equal((await call(on, '/lifecycle/activate', { method: 'POST' })).status, 401);
  assert.equal((await call(on, '/lifecycle/bogus', { method: 'POST', headers: admin })).status, 404);
  const status = await call(on, '/lifecycle/status', { headers: admin });
  assert.equal(status.json.dueForActivation, 1);
  const run = await call(on, '/lifecycle/activate', { method: 'POST', headers: admin, body: { limit: 10 } });
  assert.equal(run.status, 200);
  assert.equal(run.json.processed.length, 1);
  assert.equal((await call(on, '/lifecycle/activate', { method: 'POST', headers: admin, body: { limit: 0 } })).status, 400);
});

// Versioned earn tests use an explicitly approved synthetic policy, never production settings.
const EARN = require('../services/points-earn-policy');
const EARN_ENV = { ...ENV, NODE_ENV:'test', POINTS_EARN_POLICY_TEST_APPROVED:'true',
  POINTS_EARN_POLICY_VERSION:EARN.VERSION, POINTS_EARN_POLICY_SHIPPING:'excluded', POINTS_EARN_POLICY_OLD_ORDERS:'preserve' };
const policySnapshot = () => ({ version:'spend-ntd-1-point-v1', ruleId:'7', grantEvent:'payment_confirmed', maturityDays:7,
  minOrderAmount:0, shipping:'excluded', oldOrders:'preserve' });
test('new policy earns at the fixed 1:1 rate and matures at Taipei day 8 midnight', async () => {
  const db = makeDb();
  seedRule(db, { earnPoints: 1, perAmount: 1, minOrderAmount: 0,
    grantEvent: 'order_completed', maturityDays: 8 });
  seedOrder(db, 1, { cents: 100 });
  Object.assign(db.s.orders.get('1'), {
    policy: { version: EARN.VERSION, ruleId: '7', grantEvent: 'order_completed',
      maturityDays: 8, minOrderAmount: 0, shipping: 'excluded', oldOrders: 'preserve' },
    status: '已完成'
  });
  const result = (await grant(
    db, 1, 'order_completed', new Date('2026-03-10T10:00:00.000Z'), EARN_ENV
  )).value;
  assert.equal(result.status, 'posted');
  assert.equal(db.s.lots[0].points, 1);
  assert.equal(db.s.lots[0].maturesAt, '2026-03-17T16:00:00.000Z');
});
test('versioned earn: sum cents once, pin eligibility rule, post once and preserve historical ledger (SQL double)', async () => {
  const db=makeDb();seedRule(db,{earnPoints:1,perAmount:1});seedOrder(db,1,{cents:120});
  Object.assign(db.s.orders.get('1'),{policy:policySnapshot(),paymentStatus:'\u5df2\u4ed8\u6b3e'});
  const first=(await grant(db,1,'payment_confirmed',NOW,EARN_ENV)).value;
  assert.equal(first.points,1);assert.equal(db.s.txns.length,1);assertConsistent(db,1);
  const prior=structuredClone(db.s.txns);db.s.rules[0]={...db.s.rules[0],id:'8',earnPoints:99};
  assert.equal((await grant(db,1,'payment_confirmed',NOW,EARN_ENV)).value.status,'replayed');
  assert.deepEqual(db.s.txns,prior);assert.match(db.s.txns[0].reason,/spend-ntd-1-point-v1/);
});
test('versioned earn: unpaid/production/unapproved snapshots cannot authorize posting',async()=>{
  for(const [paymentStatus,env,reason] of [['\u672a\u4ed8\u6b3e',EARN_ENV,'ORDER_EVENT_NOT_ELIGIBLE'],['\u5df2\u4ed8\u6b3e',{...EARN_ENV,NODE_ENV:'production'},'POLICY_PENDING']]){
    const db=makeDb();seedOrder(db,1,{cents:3998});Object.assign(db.s.orders.get('1'),{policy:policySnapshot(),paymentStatus});
    assert.equal((await grant(db,1,'payment_confirmed',NOW,env)).value.reason,reason);assert.equal(db.s.txns.length,0);
  }
});
test('versioned earn: later active ratio does not reprice a pinned ungranted order',async()=>{
  const db=makeDb();seedRule(db,{id:'8',earnPoints:99});seedOrder(db,1,{cents:3998});
  Object.assign(db.s.orders.get('1'),{policy:policySnapshot(),paymentStatus:'\u5df2\u4ed8\u6b3e'});
  assert.equal((await grant(db,1,'payment_confirmed',NOW,EARN_ENV)).value.points,39);
  assert.equal(db.s.lots[0].ruleId,'7');
});
test('new policy capture is disabled by default, production blocked, and snapshot is write-once',async()=>{
  let calls=0;const c={query:async(sql,args)=>{calls++;if(sql.startsWith('SELECT'))return [[{id:'7',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8}]];return [{affectedRows:1}];}};
  assert.equal(await EARN.captureForNewOrder(c,1,{env:{}}),null);assert.equal(calls,0);
  await assert.rejects(EARN.captureForNewOrder(c,1,{env:{...EARN_ENV,NODE_ENV:'production'}}),{code:'POINTS_EARN_POLICY_PENDING'});
  const snapshot=await EARN.captureForNewOrder(c,1,{env:EARN_ENV});assert.equal(snapshot.version,EARN.VERSION);assert.equal(snapshot.grantEvent,'order_completed');assert.equal(snapshot.minOrderAmount,0);assert.equal(snapshot.maturityDays,8);
  assert.throws(()=>EARN.validateSnapshot({...snapshot,maturityDays:7}),{code:'POINTS_EARN_POLICY_PENDING'});
  await assert.rejects(EARN.captureForNewOrder({query:async sql=>sql.startsWith('SELECT')?c.query(sql):[{affectedRows:0}]},1,{env:EARN_ENV}),{code:'POINTS_EARN_POLICY_PENDING'});
});
  test('new earn policy rejects rules outside the approved fixed contract',async()=>{
   for(const change of [{earnPoints:2},{perAmount:2},{minOrderAmount:1},{grantEvent:'payment_confirmed'},{maturityDays:7}]){
    const c={query:async sql=>sql.startsWith('SELECT')?[[{id:'7',earnPoints:1,perAmount:1,minOrderAmount:0,grantEvent:'order_completed',maturityDays:8,...change}]]:[{affectedRows:1}]};
    await assert.rejects(EARN.captureForNewOrder(c,1,{env:EARN_ENV}),{code:'POINTS_EARN_POLICY_PENDING'});
   }
  });

test('versioned earn: committed-but-unacknowledged grant is found by original event key, never posted twice (SQL double)',async()=>{
  const db=makeDb();seedOrder(db,1,{cents:3998});Object.assign(db.s.orders.get('1'),{policy:policySnapshot(),paymentStatus:'\u5df2\u4ed8\u6b3e'});
  const commit=db.c.commit.bind(db.c);db.c.commit=async()=>{await commit();throw Error('synthetic lost commit acknowledgement');};
  await assert.rejects(grant(db,1,'payment_confirmed',NOW,EARN_ENV),e=>e.code==='POINTS_COMMIT_UNKNOWN'&&e.pointsOutcome==='unknown');
  db.c.commit=commit;assert.equal((await grant(db,1,'payment_confirmed',NOW,EARN_ENV)).value.status,'replayed');
  assert.equal(db.s.txns.length,1);assert.equal(db.s.lots.length,1);assert.equal(db.s.lots[0].points,39);assertConsistent(db,1);
});
