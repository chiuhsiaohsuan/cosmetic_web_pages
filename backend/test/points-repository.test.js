'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const repo = require('../services/points-repository');
const { createPointsRouters } = require('../routes/points');
const { expiresAt, lastValidDate } = require('../services/points-calendar');

const NOW = new Date('2026-10-22T04:00:00.000Z');
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const rem = (l) => l.points - 0;

// In-memory stand-in for the SQL used by points-repository / routes. It understands only those
// statements; any unknown statement throws so a changed query cannot silently pass.
function makeDb() {
  const s = {
    lots: [],
    allocs: [],
    txns: [],
    accounts: new Map(),
    items: [],
    products: [],
    rules: [],
    audit: [],
    seq: { lot: 100, txn: 1000, rule: 1 },
    lastInsert: null,
  };
  const hooks = { failCommit: false, commits: 0, sql: [] };
  let snap = null;
  const parseUtc = (v) => new Date(String(v).replace(' ', 'T') + 'Z');
  const lotRow = (l) => ({
    lotId: l.id,
    sourceType: l.sourceType,
    lotPoints: l.points,
    allocated: s.allocs.filter((x) => x.lotId === l.id).reduce((t, x) => t + x.points, 0),
    maturesAt: l.maturesAt,
    effectiveAt: l.effectiveAt,
    expiresAt: l.expiresAt,
    voidedAt: l.voidedAt,
  });
  const byFefo = (a, b) =>
    (a.expiresAt == null) - (b.expiresAt == null) ||
    new Date(a.expiresAt) - new Date(b.expiresAt) ||
    new Date(a.effectiveAt) - new Date(b.effectiveAt) ||
    (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  const dup = () => Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
  const c = {
    async beginTransaction() {
      snap = structuredClone(s);
    },
    async commit() {
      hooks.commits++;
      if (hooks.failCommit) throw new Error('connection lost');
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
      hooks.sql.push(q);
      if (q.startsWith('SET TRANSACTION')) return [[]];
      if (q.startsWith('INSERT INTO points_accounts')) {
        if (!s.accounts.has(a[0])) s.accounts.set(a[0], { pending: 0, available: 0, debt: 0 });
        return [{}];
      }
      if (q.startsWith('SELECT user_id FROM points_accounts')) return [[{ user_id: a[0] }]];
      if (q.includes('FROM points_accounts WHERE user_id=?') && q.includes('AS pending')) {
        const x = s.accounts.get(a[0]);
        return [x ? [x] : []];
      }
      if (q.startsWith('UPDATE points_accounts SET pending_points=pending_points+?')) {
        s.accounts.get(a[1]).pending += a[0];
        return [{}];
      }
      if (q.startsWith('UPDATE points_accounts SET available_points=available_points-?')) {
        const x = s.accounts.get(a[1]);
        if (x.available < a[0]) throw new Error('unsigned underflow');
        x.available -= a[0];
        return [{}];
      }
      if (q.includes('FROM points_lots l LEFT JOIN')) {
        let lots = s.lots.filter((l) => l.userId === a[0]);
        if (q.includes('l.points > COALESCE(a.allocated,0)'))
          lots = lots.filter((l) => l.points > lotRow(l).allocated);
        if (q.includes('l.effective_at IS NOT NULL AND l.voided_at IS NULL AND l.expires_at>?'))
          lots = lots.filter((l) => l.effectiveAt && !l.voidedAt && new Date(l.expiresAt) > parseUtc(a[2]));
        return [lots.sort(byFefo).map(lotRow)];
      }
      if (q.startsWith("SELECT CAST(id AS CHAR) AS lotId FROM points_lots WHERE source_type='order_earn'")) {
        const l = s.lots.find((x) => x.sourceRef === a[0]);
        return [[l ? { lotId: l.id } : undefined].filter(Boolean)];
      }
      if (q.startsWith('INSERT INTO points_lots')) {
        if (s.lots.some((l) => l.sourceRef === a[1])) throw dup();
        s.lots.push({
          id: String(s.seq.lot++),
          userId: a[0],
          sourceType: 'order_earn',
          sourceRef: a[1],
          points: a[3],
          maturesAt: parseUtc(a[4]).toISOString(),
          effectiveAt: null,
          expiresAt: null,
          voidedAt: null,
        });
        return [{}];
      }
      if (q.includes('SUM(pending_delta),0')) {
        const t = s.txns.filter((x) => x.userId === a[0]);
        const sum = (k) => t.reduce((n, x) => n + x[k], 0);
        return [[{ pending: sum('pendingDelta'), available: sum('availableDelta'), debt: sum('debtDelta') }]];
      }
      if (q.includes('GROUP BY type')) {
        const out = new Map();
        for (const x of s.txns.filter((t) => t.userId === a[0] && ['redeem', 'expire', 'revoke'].includes(t.type)))
          out.set(x.type, (out.get(x.type) ?? 0) - (x.pendingDelta + x.availableDelta));
        return [[...out].map(([type, total]) => ({ type, total }))];
      }
      if (q.includes('FROM points_transactions t WHERE t.user_id=?') && q.includes('ORDER BY t.id DESC')) {
        let rows = s.txns.filter((x) => x.userId === a[0]);
        if (q.includes('AND t.id<?')) rows = rows.filter((x) => BigInt(x.id) < BigInt(a[1]));
        rows.sort((x, y) => (BigInt(x.id) < BigInt(y.id) ? 1 : -1));
        return [rows.slice(0, 21).map((x) => ({ ...x, orderId: x.orderId == null ? null : String(x.orderId) }))];
      }
      if (q.includes('FROM points_transactions t WHERE t.user_id=? ORDER BY t.id'))
        return [s.txns.filter((x) => x.userId === a[0]).sort((x, y) => (BigInt(x.id) < BigInt(y.id) ? -1 : 1))];
      if (q.includes('FROM points_transactions WHERE idem_key=?')) {
        const x = s.txns.find((t) => t.key === a[0]);
        return [x ? [{ id: x.id, requestHash: x.hash }] : []];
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
          lotId: a[4],
          orderId: a[5],
          key: a[6],
          hash: a[7],
          createdAt: iso(NOW.getTime()),
        });
        return [{}];
      }
      if (q.startsWith('INSERT INTO points_allocations')) {
        if (s.allocs.some((x) => x.txnId === a[0] && x.lotId === a[1])) throw dup();
        s.allocs.push({ txnId: a[0], lotId: a[1], points: a[2] });
        return [{}];
      }
      if (q.includes('FROM points_allocations al JOIN points_transactions t') && q.includes('AS expiresAt')) {
        const t = s.txns.find((x) => x.userId === a[0] && x.id === a[1]);
        const rows = t ? s.allocs.filter((x) => x.txnId === t.id) : [];
        return [
          rows
            .map((x) => ({ x, l: s.lots.find((l) => l.id === x.lotId) }))
            .sort((p, q2) => byFefo(p.l, q2.l))
            .map(({ x, l }) => ({ lotId: x.lotId, allocPoints: x.points, expiresAt: l.expiresAt })),
        ];
      }
      if (q.includes('FROM points_allocations al JOIN points_transactions t') && q.includes('AS txnId')) {
        const mine = new Set(s.txns.filter((x) => x.userId === a[0]).map((x) => x.id));
        return [s.allocs.filter((x) => mine.has(x.txnId)).map((x) => ({ txnId: x.txnId, allocPoints: x.points }))];
      }
      if (q.includes('FROM points_redemption_items i JOIN products p')) {
        const at = parseUtc(a[0]);
        let rows = s.items.filter((i) => {
          const p = s.products.find((x) => x.id === i.productId);
          return (
            i.status === 'active' &&
            p?.status === 'active' &&
            (!i.startsAt || new Date(i.startsAt) <= at) &&
            (!i.endsAt || new Date(i.endsAt) > at)
          );
        });
        if (q.includes('AND p.id>?')) rows = rows.filter((i) => BigInt(i.productId) > BigInt(a[2]));
        if (q.includes('AND p.id=?')) rows = rows.filter((i) => String(i.productId) === a[2]);
        if (q.includes('ORDER BY p.id ASC LIMIT 51') || q.includes('AND p.id=?'))
          rows.sort((x, y) => x.productId - y.productId);
        return [
          rows.map((i) => {
            const p = s.products.find((x) => x.id === i.productId);
            return {
              productId: String(i.productId),
              name: p.name,
              image: p.image,
              category: p.category,
              pointsCost: i.pointsCost,
              perOrderLimit: i.perOrderLimit,
              shippingMode: i.shippingMode,
              shippingFee: i.shippingFee,
              freeShippingMinPoints: i.freeShippingMinPoints,
              inStock: p.stock >= 1 ? 1 : 0,
            };
          }),
        ];
      }
      if (q.startsWith('INSERT INTO points_rules')) {
        s.rules.push({ id: String(s.seq.rule), name: a[0], status: 'draft', earnPoints: a[1], perAmount: a[2], minOrderAmount: a[3], grantEvent: a[4], maturityDays: a[5], createdBy: a[6] });
        s.lastInsert = String(s.seq.rule++);
        return [{}];
      }
      if (q.startsWith('SELECT CAST(LAST_INSERT_ID()')) return [[{ id: s.lastInsert }]];
      if (q.includes("FROM points_rules ORDER BY (status='active') DESC,id DESC")) return [[...s.rules].reverse().sort((a,b)=>(b.status==='active')-(a.status==='active'))];
      if (q.startsWith('INSERT INTO points_admin_audit')) {
        s.audit.push({ actor: a[0], action: a[1], type: a[2], ref: a[3], before: a[4], after: a[5] });
        return [{}];
      }
      if (q.startsWith('SELECT * FROM products WHERE id=?'))
        return [s.products.filter((p) => p.id === a[0]).map((p) => ({ ...p,catalog_visibility:'points_only' }))];
      if (q.includes('FROM points_redemption_items WHERE product_id=? FOR UPDATE')) {
        const i = s.items.find((x) => x.productId === a[0]);
        return [i ? [i] : []];
      }
      if (q.startsWith('INSERT INTO points_redemption_items')) {
        const next = { productId: a[0], pointsCost: a[1], status: a[2], perOrderLimit: a[3], shippingMode: a[4], shippingFee: a[5], freeShippingMinPoints: a[6], startsAt: a[7] && parseUtc(a[7]).toISOString(), endsAt: a[8] && parseUtc(a[8]).toISOString(), updatedBy: a[9] };
        const at = s.items.findIndex((x) => x.productId === a[0]);
        if (at >= 0) s.items[at] = next;
        else s.items.push(next);
        return [{}];
      }
      if (q.includes('FROM points_redemption_items i JOIN products p ORDER BY')) return [[]];
      throw new Error('fake DB: unsupported SQL ' + q.slice(0, 80));
    },
  };
  return {
    s,
    hooks,
    c,
    pool: { getConnection: async () => c, query: (q, a) => c.query(q, a) },
  };
}

// Seed a lot together with the ledger rows the real flow would have written.
function seedLot(db, { id, userId, points, effective = NOW.getTime() - 10 * DAY, expires, used = 0 }) {
  const lotId = String(id);
  db.s.lots.push({
    id: lotId,
    userId,
    sourceType: 'order_earn',
    sourceRef: 'seed-' + lotId,
    points,
    maturesAt: iso(effective),
    effectiveAt: effective === null ? null : iso(effective),
    expiresAt: effective === null ? null : iso(expires ?? expiresAt(effective).getTime()),
    voidedAt: null,
  });
  const txn = (type, pendingDelta, availableDelta) =>
    db.s.txns.push({ id: String(db.s.seq.txn++), userId, type, pendingDelta, availableDelta, debtDelta: 0, lotId, orderId: null, key: type + lotId, hash: 'h', createdAt: iso(NOW.getTime()) });
  txn('earn', points, 0);
  if (effective !== null) txn('activate', -points, points);
  if (used) {
    txn('redeem', 0, -used);
    const t = db.s.txns.at(-1);
    db.s.allocs.push({ txnId: t.id, lotId, points: used });
  }
  const acct = db.s.accounts.get(userId) ?? { pending: 0, available: 0, debt: 0 };
  if (effective === null) acct.pending += points;
  else acct.available += points - used;
  db.s.accounts.set(userId, acct);
}

test('FEFO consumes the earliest-expiring lot first across several lots and reconciles', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 50, expires: NOW.getTime() + 300 * DAY });
  seedLot(db, { id: 2, userId: 7, points: 30, expires: NOW.getTime() + 40 * DAY });
  const preview = await repo.previewFefo(db.c, 7, 40, { now: NOW });
  assert.deepEqual(preview.allocations, [
    { lotId: '2', points: 30 },
    { lotId: '1', points: 10 },
  ]);
  assert.equal(db.s.allocs.length, 0, 'preview writes nothing');
  const r = await repo.postRedemptionDebit(db.c, { userId: 7, need: 40, requestKey: 'redeem-key-0000001', now: NOW });
  assert.equal(r.status, 'posted');
  assert.deepEqual(r.allocations, preview.allocations);
  assert.deepEqual(
    (await repo.listAllocations(db.c, 7, r.txnId)).map((x) => [x.lotId, x.points]),
    [['2', 30], ['1', 10]],
  );
  const summary = await repo.getSummary(db.c, 7, { now: NOW });
  assert.equal(summary.available, 40);
  assert.equal(summary.lifetime.redeemed, 40);
  const check = await repo.reconcileMember(db.c, 7, { now: NOW });
  assert.equal(check.ok, true, JSON.stringify(check.issues));
});

test('pending lots can never be spent and a failed debit writes nothing', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 100, effective: null });
  const before = db.s.txns.length;
  await assert.rejects(
    repo.postRedemptionDebit(db.c, { userId: 7, need: 1, requestKey: 'redeem-key-0000001', now: NOW }),
    { code: 'POINTS_INSUFFICIENT', status: 409 },
  );
  assert.equal(db.s.txns.length, before);
  assert.equal(db.s.allocs.length, 0);
  const s = await repo.getSummary(db.c, 7, { now: NOW });
  assert.deepEqual([s.pending, s.available], [100, 0]);
});

test('same event twice never debits or earns twice; different content under one key conflicts', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 100 });
  const args = { userId: 7, need: 30, requestKey: 'redeem-key-0000001', now: NOW };
  const first = await repo.postRedemptionDebit(db.c, args);
  const replay = await repo.postRedemptionDebit(db.c, args);
  assert.equal(replay.status, 'replayed');
  assert.equal(replay.txnId, first.txnId);
  assert.equal(db.s.txns.filter((t) => t.type === 'redeem').length, 1);
  assert.equal(db.s.allocs.length, 1);
  assert.equal(db.s.accounts.get(7).available, 70);
  await assert.rejects(repo.postRedemptionDebit(db.c, { ...args, need: 31 }), { code: 'POINTS_IDEMPOTENCY_CONFLICT' });
  await assert.rejects(repo.postRedemptionDebit(db.c, { ...args, requestKey: 'short' }), { code: 'POINTS_IDEMPOTENCY_INVALID' });

  const earn = { userId: 8, orderId: 55, points: 12, ruleId: '3', maturesAt: NOW, now: NOW };
  const a = await repo.postEarn(db.c, earn);
  const b = await repo.postEarn(db.c, earn);
  assert.equal(a.status, 'posted');
  assert.equal(b.status, 'replayed');
  assert.equal(db.s.lots.filter((l) => l.sourceRef === '55').length, 1);
  assert.equal(db.s.accounts.get(8).pending, 12);
  await assert.rejects(repo.postEarn(db.c, { ...earn, points: 13 }), { code: 'POINTS_IDEMPOTENCY_CONFLICT' });
  const state = await repo.getSummary(db.c, 8, { now: NOW });
  assert.deepEqual([state.pending, state.available], [12, 0]);
});

test('debt blocks debit; inconsistent lots/ledger fail closed instead of showing numbers', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 100 });
  db.s.txns.push({ id: '9000', userId: 7, type: 'adjust', pendingDelta: 0, availableDelta: 0, debtDelta: 5, key: 'd', hash: 'h', createdAt: iso(NOW.getTime()) });
  await assert.rejects(
    repo.postRedemptionDebit(db.c, { userId: 7, need: 1, requestKey: 'redeem-key-0000001', now: NOW }),
    { code: 'POINTS_DEBT' },
  );
  const other = makeDb();
  seedLot(other, { id: 1, userId: 7, points: 100 });
  other.s.allocs.push({ txnId: 'x', lotId: '1', points: 10 }); // allocation with no ledger entry
  await assert.rejects(repo.getSummary(other.c, 7, { now: NOW }), { code: 'POINTS_LEDGER_INCONSISTENT', status: 503 });
  const audit = await repo.reconcileMember(other.c, 7, { now: NOW });
  assert.equal(audit.ok, false);
  assert.ok(audit.issues.some((i) => i.code === 'LOTS_LEDGER_MISMATCH'));
  const cache = makeDb();
  seedLot(cache, { id: 1, userId: 7, points: 100 });
  cache.s.accounts.get(7).available = 999; // tampered cache is detected, never trusted
  assert.equal((await repo.getSummary(cache.c, 7, { now: NOW })).available, 100);
  const found = await repo.reconcileMember(cache.c, 7, { now: NOW });
  assert.ok(found.issues.some((i) => i.code === 'ACCOUNT_LEDGER_MISMATCH'));
});

test('transaction outcomes: rollback restores state, unknown COMMIT is reported and never retried', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 100 });
  let works = 0;
  await assert.rejects(
    repo.runTransaction(db.pool, async (c) => {
      works++;
      await repo.postRedemptionDebit(c, { userId: 7, need: 10, requestKey: 'redeem-key-0000001', now: NOW });
      throw new Error('stock update failed');
    }),
    (e) => e.pointsOutcome === 'rolled_back',
  );
  assert.equal(db.s.txns.filter((t) => t.type === 'redeem').length, 0);
  assert.equal(db.s.accounts.get(7).available, 100);

  const done = await repo.runTransaction(db.pool, (c) =>
    repo.postRedemptionDebit(c, { userId: 7, need: 10, requestKey: 'redeem-key-0000002', now: NOW }),
  );
  assert.equal(done.outcome, 'committed');
  assert.equal(done.value.status, 'posted');

  db.hooks.failCommit = true;
  db.hooks.commits = 0;
  works = 0;
  await assert.rejects(
    repo.runTransaction(db.pool, async (c) => {
      works++;
      return repo.postRedemptionDebit(c, { userId: 7, need: 5, requestKey: 'redeem-key-0000003', now: NOW });
    }),
    (e) => e.code === 'POINTS_COMMIT_UNKNOWN' && e.status === 503 && e.pointsOutcome === 'unknown',
  );
  assert.equal(works, 1);
  assert.equal(db.hooks.commits, 1);
});

test('expiry boundary: a lot is usable strictly before expires_at, in leap-year and month-end cases', async () => {
  const db = makeDb();
  const effective = Date.parse('2028-02-29T04:00:00Z');
  const expires = expiresAt(effective).getTime();
  assert.equal(lastValidDate(iso(expires)), '2029-02-28');
  seedLot(db, { id: 1, userId: 7, points: 20, effective, expires });
  const justBefore = new Date(expires - 1);
  const atExpiry = new Date(expires);
  assert.equal((await repo.getSummary(db.c, 7, { now: justBefore })).available, 20);
  const s = await repo.getSummary(db.c, 7, { now: atExpiry });
  assert.equal(s.available, 0);
  assert.equal(s.expiredAwaitingWriteOff, 20);
  assert.equal(s.timeZone, 'Asia/Taipei');
  await assert.rejects(
    repo.postRedemptionDebit(db.c, { userId: 7, need: 1, requestKey: 'redeem-key-0000001', now: atExpiry }),
    { code: 'POINTS_INSUFFICIENT' },
  );
});

test('summary buckets 30/7 day windows and lists expiring lots with notice windows', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 10, expires: NOW.getTime() + 5 * DAY });
  seedLot(db, { id: 2, userId: 7, points: 20, expires: NOW.getTime() + 20 * DAY });
  seedLot(db, { id: 3, userId: 7, points: 40, expires: NOW.getTime() + 200 * DAY });
  const s = await repo.getSummary(db.c, 7, { now: NOW });
  assert.deepEqual([s.available, s.expiring.within7, s.expiring.within30], [70, 10, 30]);
  assert.equal(s.expiring.nextExpiryAt,iso(NOW.getTime()+5*DAY));
  const list = await repo.listExpiring(db.c, 7, { now: NOW, days: 30 });
  assert.deepEqual(list.items.map((x) => [x.lotId, x.remaining, x.noticeWindow]), [['1', 10, 7], ['2', 20, 30]]);
  await assert.rejects(repo.listExpiring(db.c, 7, { now: NOW, days: 0 }), { code: 'POINTS_RANGE_INVALID' });
  const empty = await repo.listExpiring(db.c, 99, { now: NOW });
  assert.deepEqual(empty.items, []);
});
test('pending batch read is owner-scoped, numerically ordered and never activates matured lots',async()=>{
 const db=makeDb();seedLot(db,{id:'9007199254740994',userId:7,points:40,effective:null});seedLot(db,{id:'9007199254740993',userId:7,points:20,effective:null});seedLot(db,{id:'99',userId:8,points:999,effective:null});
 db.s.lots[0].maturesAt=iso(NOW.getTime()+DAY);db.s.lots[1].maturesAt=iso(NOW.getTime()+DAY);const before=structuredClone(db.s);
 const early=await repo.listPending(db.c,7,{now:NOW,limit:1});assert.equal(early.items[0].lotId,'9007199254740993');assert.equal(early.items[0].remaining,20);assert.equal(early.items[0].awaitingActivation,false);assert.equal(early.hasMore,true);
 const due=await repo.listPending(db.c,7,{now:new Date(NOW.getTime()+DAY)});assert.ok(due.items.every(x=>x.awaitingActivation));assert.equal(due.items.length,2);assert.deepEqual(db.s,before);
 await assert.rejects(repo.listPending(db.c,7,{now:NOW,limit:0}),{code:'POINTS_RANGE_INVALID'});
 db.s.txns.push({id:'99999',userId:7,pendingDelta:1,availableDelta:0,debtDelta:0});await assert.rejects(repo.listPending(db.c,7,{now:NOW}),{code:'POINTS_LEDGER_INCONSISTENT'});
});
test('precise expiry is reported and removed from available balance at the exact instant without a worker',async()=>{
 const db=makeDb(),expiry=NOW.getTime()+12345;seedLot(db,{id:1,userId:7,points:10,expires:expiry});
 const before=await repo.getSummary(db.c,7,{now:new Date(expiry-1)});assert.equal(before.available,10);assert.equal(before.expiring.nextExpiryAt,iso(expiry));
 const after=await repo.getSummary(db.c,7,{now:new Date(expiry)});assert.equal(after.available,0);assert.equal(after.expiredAwaitingWriteOff,10);assert.equal(after.expiring.nextExpiryAt,null);
});
test('pending endpoint is authenticated, owner-scoped and read-only even with a forged user query',async()=>{
 const db=makeDb();seedLot(db,{id:1,userId:7,points:40,effective:null});seedLot(db,{id:2,userId:8,points:999,effective:null});const before=structuredClone(db.s),app=await boot(db,{POINTS_ENABLED:'true'});
 try{assert.equal((await app.call('/api/member/points/pending')).status,401);
  const response=await app.call('/api/member/points/pending?user_id=8',{user:7});assert.equal(response.status,200);const result=await response.json();assert.deepEqual(result.items.map(x=>[x.lotId,x.remaining]),[['1',40]]);
  assert.equal((await app.call('/api/member/points/pending',{user:7,method:'POST',body:{points:999}})).status,404);
  assert.deepEqual(db.s,before);
 }finally{await app.close();}
});

test('transaction cursor pages have no gaps or duplicates and sort numerically', async () => {
  const db = makeDb();
  for (let i = 9; i < 9 + 45; i++)
    db.s.txns.push({ id: String(i), userId: 1, type: 'earn', pendingDelta: 1, availableDelta: 0, debtDelta: 0, orderId: null, key: 'a' + i, hash: 'h', createdAt: iso(NOW.getTime()) });
  for (let i = 200; i < 205; i++)
    db.s.txns.push({ id: String(i), userId: 2, type: 'earn', pendingDelta: 1, availableDelta: 0, debtDelta: 0, orderId: null, key: 'b' + i, hash: 'h', createdAt: iso(NOW.getTime()) });
  const seen = [];
  let cursor;
  do {
    const page = await repo.listTransactions(db.c, 1, { before: cursor });
    seen.push(...page.items.map((x) => x.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  assert.equal(seen.length, 45);
  assert.equal(new Set(seen).size, 45);
  assert.deepEqual(seen, Array.from({ length: 45 }, (_, i) => String(53 - i)));
  assert.ok(db.hooks.sql.some((q) => q.includes('ORDER BY t.id DESC')), 'orders by the numeric column');
  await assert.rejects(repo.listTransactions(db.c, 1, { before: '12abc' }), { code: 'POINTS_CURSOR_INVALID' });
  assert.equal((await repo.listTransactions(db.c, 3)).items.length, 0);
});

test('ids: BIGINT stays a string, out-of-range and non-decimal input is rejected', () => {
  assert.equal(repo.parseId('9007199254740993'), '9007199254740993');
  for (const bad of ['0', '-1', '1e3', '01', '18446744073709551616', 5, null, ''])
    assert.throws(() => repo.parseId(bad), { code: 'POINTS_ID_INVALID' });
  assert.equal(repo.parseIntId('42'), 42);
  for (const bad of [0, -1, 2147483648, 1.5, 'x', '2147483648'])
    assert.throws(() => repo.parseIntId(bad), { code: 'POINTS_ID_INVALID' });
  for (const bad of [0, -3, 1.2, 2147483648, '5', NaN])
    assert.throws(() => repo.parsePoints(bad), { code: 'POINTS_AMOUNT_INVALID' });
  assert.throws(() => repo.sqlUtc('not a date'), { code: 'POINTS_TIME_INVALID' });
  assert.equal(repo.sqlUtc('2026-10-22T04:00:00.123Z'), '2026-10-22 04:00:00.123');
});

test('members cannot see each other: ownership scoped allocations, summary and transactions', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 100 });
  seedLot(db, { id: 2, userId: 8, points: 5 });
  const r = await repo.postRedemptionDebit(db.c, { userId: 7, need: 10, requestKey: 'redeem-key-0000001', now: NOW });
  assert.deepEqual(await repo.listAllocations(db.c, 8, r.txnId), []);
  assert.equal((await repo.getSummary(db.c, 8, { now: NOW })).available, 5);
  assert.ok((await repo.listTransactions(db.c, 8)).items.every((t) => t.type !== 'redeem'));
});

// ---- HTTP -----------------------------------------------------------------------------------
async function boot(db, env, opts = {}) {
  const { member, mall, admin } = createPointsRouters({
    pool: opts.pool ?? db.pool,
    env,
    now: () => NOW,
    verifyToken(req, res, next) {
      const user = Number(req.get('X-Mock-Member'));
      if (!user) return res.sendStatus(401);
      req.user = { id: user, role: req.get('X-Mock-Role') ?? 'member' };
      next();
    },
    verifyAdmin: (req, res, next) => (req.user.role === 'admin' ? next() : res.sendStatus(403)),
  });
  const app = express();
  app.use(express.json());
  app.use('/api/member/points', member);
  app.use('/api/points-mall', mall);
  app.use('/api/admin/points', admin);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (path, { method = 'GET', body, user, role } = {}) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Mock-Member': String(user) } : {}), ...(role ? { 'X-Mock-Role': role } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { call, close: () => new Promise((r) => server.close(r)) };
}
const on = { POINTS_ENABLED: 'true', POINTS_MALL_ENABLED: 'true' };

test('SQL contract: every INSERT column exists in the 011 draft, no DELETE, summary never reads the cache', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ddl = fs.readFileSync(path.join(__dirname, '../migrations/011_member_points.proposed.sql'), 'utf8');
  const sources = ['../services/points-repository.js', '../routes/points.js'].map((f) =>
    fs.readFileSync(path.join(__dirname, f), 'utf8'),
  );
  const tables = new Map();
  for (const m of ddl.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\) ENGINE=InnoDB/g)) tables.set(m[1], m[2]);
  let inserts = 0;
  for (const src of sources) {
    for (const m of src.matchAll(/INSERT INTO (points_\w+)\(([^)]*)\)/g)) {
      inserts++;
      assert.ok(tables.has(m[1]), 'unknown table ' + m[1]);
      for (const col of m[2].split(',').map((x) => x.trim()))
        assert.match(tables.get(m[1]), new RegExp('^\\s*' + col + ' ', 'm'), `${m[1]}.${col}`);
    }
    assert.ok(!/\bDELETE\s+FROM\b/i.test(src), 'application code never deletes');
  }
  assert.equal(inserts, 8);
  const repoSrc = sources[0];
  const summary = repoSrc.slice(repoSrc.indexOf('async function getSummary'), repoSrc.indexOf('async function listExpiring'));
  assert.ok(!/points_accounts/.test(summary), 'getSummary must not read the cached account row');
  for (const t of ['points_transactions', 'points_allocations', 'points_admin_audit'])
    assert.ok(!new RegExp('UPDATE ' + t).test(repoSrc + sources[1]), t + ' is append-only');
});

test('member API: disabled, unauthenticated, empty and service-error states are distinct', async () => {
  const db = makeDb();
  let app = await boot(db, {});
  try {
    assert.equal((await app.call('/api/member/points/summary')).status, 401);
    const off = await app.call('/api/member/points/summary', { user: 7 });
    assert.equal(off.status, 503);
    assert.deepEqual(await off.json(), { code: 'POINTS_DISABLED', enabled: false, message: '此功能尚未開放' });
    assert.equal(off.headers.get('cache-control'), 'no-store');
  } finally {
    await app.close();
  }
  app = await boot(db, on);
  try {
    const empty = await app.call('/api/member/points/summary', { user: 7 });
    assert.equal(empty.status, 200);
    const body = await empty.json();
    assert.deepEqual([body.pending, body.available, body.debt], [0, 0, 0]);
    assert.equal((await (await app.call('/api/member/points/transactions', { user: 7 })).json()).items.length, 0);
    assert.equal((await app.call('/api/member/points/transactions?before=abc', { user: 7 })).status, 400);
    assert.equal((await app.call('/api/member/points/expiring?days=400', { user: 7 })).status, 400);
    assert.equal((await app.call('/api/member/points/expiring?days=x', { user: 7 })).status, 400);
  } finally {
    await app.close();
  }
  app = await boot(db, on, { pool: { getConnection: async () => { throw new Error('db down'); } } });
  try {
    const bad = await app.call('/api/member/points/summary', { user: 7 });
    assert.equal(bad.status, 503);
    assert.equal((await bad.json()).code, 'POINTS_UNAVAILABLE');
  } finally {
    await app.close();
  }
});

test('member API: only own data, no write surface, client-supplied identity ignored', async () => {
  const db = makeDb();
  seedLot(db, { id: 1, userId: 7, points: 100, expires: NOW.getTime() + 3 * DAY });
  seedLot(db, { id: 2, userId: 8, points: 5 });
  const app = await boot(db, on);
  try {
    const mine = await (await app.call('/api/member/points/summary?user_id=8&userId=8', { user: 7 })).json();
    assert.equal(mine.available, 100);
    assert.equal(mine.expiring.within7, 100);
    const theirs = await (await app.call('/api/member/points/summary', { user: 8 })).json();
    assert.equal(theirs.available, 5);
    const exp = await (await app.call('/api/member/points/expiring', { user: 7 })).json();
    assert.equal(exp.items.length, 1);
    assert.equal(exp.timeZone, 'Asia/Taipei');
    const tx = await (await app.call('/api/member/points/transactions', { user: 7 })).json();
    assert.ok(tx.items.length > 0 && tx.nextCursor === null);
    for (const path of ['summary', 'transactions', 'expiring', 'redemptions', 'adjust', 'balance'])
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await app.call('/api/member/points/' + path, { method, body: { points: 999 }, user: 7 });
        assert.equal(res.status, path === 'redemptions' && method === 'POST' ? 503 : 404, `${method} ${path}`);
        if (path === 'redemptions' && method === 'POST') assert.equal((await res.json()).code, 'REDEMPTION_NOT_OPEN');
      }
    assert.equal((await repo.getSummary(db.c, 7, { now: NOW })).available, 100);
  } finally {
    await app.close();
  }
});

test('points mall: public for visitors, hides unpublished items, never exposes stock counts', async () => {
  const db = makeDb();
  const product = (id, status = 'active', stock = 9) => db.s.products.push({ id, name: 'P' + id, image: 'i.png', category: 'c', status, stock });
  const item = (productId, extra = {}) =>
    db.s.items.push({ productId, pointsCost: 50, status: 'active', perOrderLimit: 2, shippingMode: 'free', shippingFee: null, freeShippingMinPoints: null, startsAt: null, endsAt: null, ...extra });
  product(1); item(1);
  product(2); item(2, { status: 'draft' });
  product(3); item(3, { status: 'paused' });
  product(4, 'inactive'); item(4);
  product(5); item(5, { startsAt: iso(NOW.getTime() + DAY) });
  product(6); item(6, { endsAt: iso(NOW.getTime() - DAY) });
  product(7, 'active', 0); item(7);
  product(8); item(8, { shippingMode: 'restricted' });
  product(9); // no redemption setting
  seedLot(db, { id: 1, userId: 7, points: 80 });
  const closed = await boot(db, { POINTS_ENABLED: 'true' });
  try {
    const res = await closed.call('/api/points-mall/items');
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'POINTS_MALL_DISABLED');
  } finally {
    await closed.close();
  }
  const app = await boot(db, on);
  try {
    const res = await app.call('/api/points-mall/items');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
    const body = await res.json();
    assert.deepEqual(body.items.map((x) => x.productId), ['1', '7', '8']);
    assert.equal(body.member.loggedIn, false);
    assert.ok(body.items.every((x) => x.eligibility.reason === 'LOGIN_REQUIRED' && x.eligibility.canRedeem === false));
    assert.ok(body.items.every((x) => !('stock' in x)));
    assert.equal(body.items[1].inStock, false);
    assert.equal(body.items[2].shipping.redeemable, false);
    assert.equal(body.items[0].stockIsAdvisory, true);

    for (const hidden of [2, 3, 4, 5, 6, 9]) assert.equal((await app.call('/api/points-mall/items/' + hidden)).status, 404, 'hidden ' + hidden);
    assert.equal((await app.call('/api/points-mall/items/abc')).status, 400);
    const one = await (await app.call('/api/points-mall/items/1')).json();
    assert.equal(one.item.name, 'P1');

    const asMember = await app.call('/api/points-mall/items', { user: 7 });
    assert.equal(asMember.headers.get('cache-control'), 'private, no-store');
    const mine = await asMember.json();
    assert.deepEqual([mine.member.status, mine.member.available], ['ok', 80]);
    assert.equal(mine.items[0].eligibility.reason, 'REDEMPTION_NOT_OPEN', 'no redemption before the flag is on');
    const open = await boot(db, { ...on, POINTS_REDEMPTION_ENABLED: 'true' });
    try {
      const o = await (await open.call('/api/points-mall/items', { user: 7 })).json();
      assert.deepEqual(o.items.map((x) => x.eligibility.reason), ['REDEMPTION_NOT_OPEN', 'REDEMPTION_NOT_OPEN', 'REDEMPTION_NOT_OPEN']);
      assert.equal(o.redemptionOpen, false, 'P3 HTTP writes remain sealed even if the flag is set');
      assert.ok(o.items.every(x => x.eligibility.canRedeem === false));
      const poor = await (await open.call('/api/points-mall/items', { user: 9 })).json();
      assert.equal(poor.items[0].eligibility.reason, 'REDEMPTION_NOT_OPEN');
    } finally {
      await open.close();
    }
    assert.equal((await app.call('/api/points-mall/redeem', { method: 'POST', user: 7 })).status, 404);
    assert.equal((await app.call('/api/points-mall/items', { method: 'POST', user: 7 })).status, 404);
  } finally {
    await app.close();
  }
});

test('admin API: admin only, rules are saved as drafts with audit, item settings validated', async () => {
  const db = makeDb();
  db.s.products.push({ id: 5, name: 'P5', status: 'active', stock: 3 });
  const app = await boot(db, on);
  const rule = { name: '預設', earnPoints: 1, perAmount: 100, minOrderAmount: 0, grantEvent: 'payment_confirmed', maturityDays: 7 };
  try {
    assert.equal((await app.call('/api/admin/points/rules')).status, 401);
    assert.equal((await app.call('/api/admin/points/rules', { user: 7 })).status, 403);
    assert.equal((await app.call('/api/admin/points/rules', { method: 'POST', body: rule, user: 7 })).status, 403);
    const made = await app.call('/api/admin/points/rules', { method: 'POST', body: rule, user: 1, role: 'admin' });
    assert.equal(made.status, 200);
    const created = (await made.json()).rule;
    assert.equal(created.status, 'draft');
    assert.equal(db.s.rules.length, 1);
    assert.equal(db.s.audit[0].action, 'rule_create_draft');
    assert.ok(/^[a-f0-9]{64}$/.test(db.s.audit[0].after));
    assert.equal((await app.call('/api/admin/points/rules', { method: 'POST', body: { ...rule, earnPoints: 0 }, user: 1, role: 'admin' })).status, 400);
    assert.equal((await app.call('/api/admin/points/rules', { method: 'POST', body: { ...rule, status: 'active' }, user: 1, role: 'admin' })).status, 400);
    assert.equal((await app.call('/api/admin/points/rules/1/activate', { method: 'POST', user: 1, role: 'admin' })).status, 404, 'activation is not exposed yet');
    assert.equal((await (await app.call('/api/admin/points/rules', { user: 1, role: 'admin' })).json()).items.length, 1);

    const body = { pointsCost: 120, status: 'draft', perOrderLimit: 1, shippingMode: 'restricted' };
    const put = (id, b, user = 1, role = 'admin') => app.call('/api/admin/points/items/' + id, { method: 'PUT', body: b, user, role });
    assert.equal((await put(5, body, 7, 'member')).status, 403);
    assert.equal((await put(5, body)).status, 200);
    assert.equal(db.s.items[0].pointsCost, 120);
    assert.equal((await put(5, { ...body, pointsCost: 0 })).status, 400);
    assert.equal((await put(5, { ...body, shippingMode: 'fixed' })).status, 400, 'fixed fee needs an amount');
    assert.equal((await put(5, { ...body, stock: 50 })).status, 400, 'stock cannot be written here');
    assert.equal((await put(99, body)).status, 404);
    assert.equal(db.s.products[0].stock, 3);
    assert.equal(db.s.audit.filter((x) => x.action === 'item_upsert').length, 1);
    for(const extra of [{family_id:'9007199254740993',sku_version:'1'},{product_kind:'appointment_service'},{product_kind:'service_package'}]){
      const original=structuredClone(db.s.products[0]);Object.assign(db.s.products[0],extra);
      assert.equal((await put(5,body)).status,409);assert.equal(db.s.audit.filter(x=>x.action==='item_upsert').length,1);db.s.products[0]=original;
    }
    const check = await app.call('/api/admin/points/members/7/reconciliation', { user: 1, role: 'admin' });
    assert.equal((await check.json()).ok, true);
    assert.equal((await app.call('/api/admin/points/members/0/reconciliation', { user: 1, role: 'admin' })).status, 400);
  } finally {
    await app.close();
  }
});
