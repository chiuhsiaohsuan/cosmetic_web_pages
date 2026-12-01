'use strict';
const int = (v) => Number.isSafeInteger(v);

function remaining(lot) {
  return lot.points - (lot.allocated ?? 0);
}
function isUsable(lot, nowMs) {
  return (
    lot.effectiveAt != null &&
    lot.voidedAt == null &&
    lot.expiresAt != null &&
    new Date(lot.effectiveAt).getTime() <= nowMs &&
    new Date(lot.expiresAt).getTime() > nowMs &&
    remaining(lot) > 0
  );
}

// First-expiring-first-out. Ties on expiry are broken by earlier effective time, then lot id,
// so a plan is deterministic. Pure: callers lock lots in this same order before applying it.
function planFefo({ lots, need, now }) {
  if (!int(need) || need <= 0) throw new RangeError('扣點數必須為正整數');
  const nowMs = new Date(now).getTime();
  const ordered = lots
    .filter((lot) => isUsable(lot, nowMs))
    .sort(
      (a, b) =>
        new Date(a.expiresAt) - new Date(b.expiresAt) ||
        new Date(a.effectiveAt) - new Date(b.effectiveAt) ||
        (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0),
    );
  const allocations = [];
  let left = need;
  for (const lot of ordered) {
    if (left === 0) break;
    const take = Math.min(left, remaining(lot));
    allocations.push({ lotId: String(lot.id), points: take });
    left -= take;
  }
  return { allocations, shortfall: left };
}

// Verifies cached account balances against the immutable ledger and lot allocations.
// `lots[].allocated` must be the SUM of signed allocation points for that lot.
function reconcile({ account, transactions, lots, allocations = [], now }) {
  const issues = [];
  const sum = (key) => transactions.reduce((total, t) => total + t[key], 0);
  const ledger = { pending: sum('pendingDelta'), available: sum('availableDelta'), debt: sum('debtDelta') };
  for (const [name, value] of Object.entries(ledger))
    if (value < 0) issues.push({ code: 'NEGATIVE_LEDGER_BALANCE', field: name, value });
  for (const name of ['pending', 'available', 'debt'])
    if (account[name] !== ledger[name])
      issues.push({ code: 'ACCOUNT_LEDGER_MISMATCH', field: name, account: account[name], ledger: ledger[name] });

  let pendingFromLots = 0;
  let availableFromLots = 0;
  let expiredBacklog = 0;
  const nowMs = new Date(now).getTime();
  for (const lot of lots) {
    const left = remaining(lot);
    if (left < 0 || (lot.allocated ?? 0) < 0)
      issues.push({ code: 'LOT_OVER_ALLOCATED', lotId: String(lot.id), remaining: left });
    if (lot.effectiveAt != null && (lot.expiresAt == null || new Date(lot.expiresAt) <= new Date(lot.effectiveAt)))
      issues.push({ code: 'LOT_EXPIRY_INVALID', lotId: String(lot.id) });
    if (lot.voidedAt != null && left > 0)
      issues.push({ code: 'VOID_LOT_HAS_BALANCE', lotId: String(lot.id), remaining: left });
    if (lot.voidedAt != null) continue;
    if (lot.effectiveAt == null) pendingFromLots += left;
    else {
      availableFromLots += left;
      if (lot.expiresAt != null && new Date(lot.expiresAt).getTime() <= nowMs) expiredBacklog += left;
    }
  }
  if (pendingFromLots !== ledger.pending)
    issues.push({ code: 'LOTS_LEDGER_MISMATCH', field: 'pending', lots: pendingFromLots, ledger: ledger.pending });
  if (availableFromLots !== ledger.available)
    issues.push({ code: 'LOTS_LEDGER_MISMATCH', field: 'available', lots: availableFromLots, ledger: ledger.available });

  const perTxn = new Map();
  for (const a of allocations) perTxn.set(String(a.txnId), (perTxn.get(String(a.txnId)) ?? 0) + a.points);
  for (const t of transactions) {
    // A cancellation reversal releases original allocations with signed negative rows.
    // Debt-settlement reversals still consume points and therefore expect positive rows.
    const expected = t.type === 'reversal' ? -(t.pendingDelta + t.availableDelta) : Math.max(0, -(t.pendingDelta + t.availableDelta));
    const actual = perTxn.get(String(t.id)) ?? 0;
    if (actual !== expected)
      issues.push({ code: 'TXN_ALLOCATION_MISMATCH', txnId: String(t.id), expected, actual });
  }
  return { ok: issues.length === 0, issues, ledger, expiredBacklog };
}

module.exports = { remaining, planFefo, reconcile };
